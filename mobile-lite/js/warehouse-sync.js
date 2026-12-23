// Bayan Warehouse («مخزني») - Shared Firestore Real-Time Sync, Atomic Transactions & Offline Queue.
// Used identically by Bayan Mobile Lite AND Desktop Bayan POS.
// Data paths (completely isolated from users/{serial}/accounting):
//   - users/{serial}/warehouse_items/{itemId}
//   - users/{serial}/warehouse_movements/{moveId}
//   - users/{serial}/warehouse_photos/{photoId} (shared photo gallery,
//     unrelated to items; upload/delete allowed from every app)
//   - users/{serial}/warehouse_settings/config (owner privacy settings)
//   - users/{serial}/warehouse_devices/{deviceId} (connected devices,
//     approval status & per-device permissions)
//   - users/{serial}/warehouse_notifications/{notificationId} (owner/product
//     notifications; in-app + browser while open until a push server exists)
//   - users/{serial}/shared_shortages/{id} («النواقص» shared list)
//   - users/{serial}/shared_shortage_reads/{deviceId} (who read it)
(function (global) {
    'use strict';

    var STORAGE_PREFIX = 'bayan_warehouse_v1_';
    var QUEUE_KEY = 'bayan_warehouse_pending_ops_v1';
    var ACTOR_KEY = 'bayan_warehouse_last_actor_v1';

    function safeJsonParse(raw, fallback) {
        try {
            var val = JSON.parse(raw);
            return val !== null && val !== undefined ? val : fallback;
        } catch (e) {
            return fallback;
        }
    }

    function safeSetLocalStorage(key, valueStr) {
        try {
            localStorage.setItem(key, valueStr);
            return true;
        } catch (e) {
            return false;
        }
    }

    // Compress an uploaded/camera image file to a lightweight JPEG DataURL (~15-45KB)
    // so Firestore documents stay small and sync fast on mobile networks.
    function compressImageFile(file, opts) {
        return new Promise(function (resolve, reject) {
            if (!file) return resolve('');
            var maxDim = (opts && opts.maxDim) || 420;
            var quality = (opts && opts.quality) || 0.68;
            var reader = new FileReader();
            reader.onerror = function () { reject(new Error('تعذر قراءة الصورة')); };
            reader.onload = function (ev) {
                var img = new Image();
                img.onerror = function () { reject(new Error('الصورة غير صالحة')); };
                img.onload = function () {
                    try {
                        var w = img.width || 1;
                        var h = img.height || 1;
                        if (w > maxDim || h > maxDim) {
                            var ratio = Math.min(maxDim / w, maxDim / h);
                            w = Math.max(1, Math.round(w * ratio));
                            h = Math.max(1, Math.round(h * ratio));
                        }
                        var canvas = document.createElement('canvas');
                        canvas.width = w;
                        canvas.height = h;
                        var ctx = canvas.getContext('2d');
                        ctx.fillStyle = '#ffffff';
                        ctx.fillRect(0, 0, w, h);
                        ctx.drawImage(img, 0, 0, w, h);
                        var dataUrl = canvas.toDataURL('image/jpeg', quality);
                        // If still larger than 90KB, compress harder
                        if (dataUrl.length > 90000) {
                            dataUrl = canvas.toDataURL('image/jpeg', 0.48);
                        }
                        resolve(dataUrl);
                    } catch (err) {
                        reject(err);
                    }
                };
                img.src = ev.target.result;
            };
            reader.readAsDataURL(file);
        });
    }

    function createWarehouseSyncClient(config) {
        var core = global.BayanWarehouseCore;
        if (!core) {
            throw new Error('BayanWarehouseCore must be loaded before warehouse-sync.js');
        }

        var getDb = config.getDb;
        var getSerial = config.getSerial;
        var deviceTag = config.deviceTag || 'mobile-lite';
        var role = config.role === 'admin' ? 'admin' : 'withdraw_only';
        var appType = config.appType || (role === 'admin' ? 'admin' : (deviceTag === 'desktop' ? 'desktop' : 'mobile'));
        var onStateChange = typeof config.onStateChange === 'function' ? config.onStateChange : function () {};
        var onSyncStatus = typeof config.onSyncStatus === 'function' ? config.onSyncStatus : function () {};
        var onConflict = typeof config.onConflict === 'function' ? config.onConflict : function () {};
        var onNotification = typeof config.onNotification === 'function' ? config.onNotification : function () {};

        function requireAdmin(actionLabel) {
            if (role === 'admin') return null;
            return {
                ok: false,
                code: 'ADMIN_ONLY',
                message: 'صلاحية ' + (actionLabel || 'الإدارة') + ' متاحة من لوحة تحكم البضاعة المستقلة لصاحب المحل بس'
            };
        }

        var activeSerial = '';
        var unsubItems = null;
        var unsubMovements = null;
        var unsubPhotos = null;
        var unsubSettings = null;
        var unsubDevices = null;
        var unsubOwnDevice = null;
        var unsubNotifications = null;
        var unsubShortages = null;
        var unsubShortageReads = null;
        var heartbeatTimer = null;
        var settingsDevicesSerial = '';
        var settingsRetryTimer = null;
        var settingsRetryCount = 0;
        var warehouseSettings = core.normalizeWarehouseSettings(null);
        var devicesMap = {};
        var currentDevice = null;
        var deviceNeedsName = false;
        var dataListenersSerial = '';
        var cloudItemsMap = {};
        var cloudMovementsMap = {};
        var cloudPhotosMap = {};
        var cloudNotificationsMap = {};
        var cloudShortagesMap = {};
        var cloudShortageReadsMap = {};
        var notificationsBaselineReady = false;
        var knownNotificationIds = {};
        var isFlushing = false;
        var isConnected = false;
        var lastError = '';
        var listenersAttached = false;

        function currentSerial() {
            return String((typeof getSerial === 'function' ? getSerial() : '') || '').trim();
        }

        function cacheKey(serial, part) {
            return STORAGE_PREFIX + serial + '_' + part;
        }

        function loadQueue() {
            var list = safeJsonParse(localStorage.getItem(QUEUE_KEY) || '[]', []);
            return Array.isArray(list) ? list : [];
        }

        function saveQueue(ops) {
            safeSetLocalStorage(QUEUE_KEY, JSON.stringify(Array.isArray(ops) ? ops : []));
        }

        function pendingOpsFor(serial) {
            if (!serial) return [];
            return loadQueue().filter(function (op) { return op && op.serial === serial; });
        }

        function saveLocalCache(serial) {
            if (!serial) return;
            var itemsList = Object.keys(cloudItemsMap).map(function (k) { return cloudItemsMap[k]; });
            var movsList = Object.keys(cloudMovementsMap).map(function (k) { return cloudMovementsMap[k]; });
            if (!safeSetLocalStorage(cacheKey(serial, 'items'), JSON.stringify(itemsList))) {
                // Quota fallback: strip photos from local cache only (cloud keeps full photos)
                var slim = itemsList.map(function (it) {
                    return Object.assign({}, it, { photoData: '' });
                });
                safeSetLocalStorage(cacheKey(serial, 'items'), JSON.stringify(slim));
            }
            // Keep latest 1000 movements in localStorage cache
            movsList.sort(function (a, b) {
                return (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0);
            });
            safeSetLocalStorage(cacheKey(serial, 'movements'), JSON.stringify(movsList.slice(0, 1000)));
            var photosList = Object.keys(cloudPhotosMap).map(function (k) { return cloudPhotosMap[k]; });
            if (!safeSetLocalStorage(cacheKey(serial, 'photos'), JSON.stringify(photosList))) {
                // Quota fallback: keep photo metadata locally, cloud keeps images
                var slimPhotos = photosList.map(function (ph) {
                    return Object.assign({}, ph, { photoData: '' });
                });
                safeSetLocalStorage(cacheKey(serial, 'photos'), JSON.stringify(slimPhotos));
            }
        }

        function loadLocalCache(serial) {
            cloudItemsMap = {};
            cloudMovementsMap = {};
            cloudPhotosMap = {};
            if (!serial) return;
            var cachedItems = safeJsonParse(localStorage.getItem(cacheKey(serial, 'items')) || '[]', []);
            if (Array.isArray(cachedItems)) {
                cachedItems.forEach(function (it) {
                    if (it && it.id) cloudItemsMap[String(it.id)] = it;
                });
            }
            var cachedMovs = safeJsonParse(localStorage.getItem(cacheKey(serial, 'movements')) || '[]', []);
            if (Array.isArray(cachedMovs)) {
                cachedMovs.forEach(function (m) {
                    if (m && m.id) cloudMovementsMap[String(m.id)] = m;
                });
            }
            var cachedPhotos = safeJsonParse(localStorage.getItem(cacheKey(serial, 'photos')) || '[]', []);
            if (Array.isArray(cachedPhotos)) {
                cachedPhotos.forEach(function (ph) {
                    if (ph && ph.id) cloudPhotosMap[String(ph.id)] = ph;
                });
            }
        }

        function notificationReadKey(serial) {
            return cacheKey(serial, 'notification_read_' + appType);
        }

        function readNotificationIds(serial) {
            var list = safeJsonParse(localStorage.getItem(notificationReadKey(serial)) || '[]', []);
            var map = {};
            if (Array.isArray(list)) list.forEach(function (id) { if (id) map[String(id)] = true; });
            return map;
        }

        function saveReadNotificationIds(serial, map) {
            var ids = Object.keys(map || {}).slice(-500);
            safeSetLocalStorage(notificationReadKey(serial), JSON.stringify(ids));
        }

        function visibleNotifications(serial) {
            if (!accessApproved()) return [];
            var read = readNotificationIds(serial);
            return Object.keys(cloudNotificationsMap)
                .map(function (k) { return cloudNotificationsMap[k]; })
                .filter(function (n) {
                    return n && core.canDeviceReceiveNotification(currentDevice, n);
                })
                .sort(function (a, b) {
                    return (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0);
                })
                .slice(0, 100)
                .map(function (n) {
                    return Object.assign({}, n, { read: Boolean(read[n.id]) });
                });
        }

        function buildNotification(input) {
            var now = (input && input.createdAt) || new Date().toISOString();
            var deviceId = currentDevice && currentDevice.id ? currentDevice.id : localDeviceId();
            return core.sanitizeWarehouseNotification(Object.assign({}, input || {}, {
                createdAt: now,
                createdByDeviceId: deviceId,
                createdByAppType: appType,
                excludeDeviceId: deviceId,
                pushRequestedAt: now
            }), now);
        }

        function accessApproved() {
            return role === 'admin' || core.deviceAccessState(currentDevice) === 'approved';
        }


        function mergedShortages(serial) {
            var map = Object.assign({}, cloudShortagesMap);
            pendingOpsFor(serial).forEach(function (op) {
                if (op.opType === 'add_shortages') (op.items || []).forEach(function (i) { map[i.id] = i; });
                if (op.opType === 'patch_shortages') (op.patches || []).forEach(function (pt) {
                    if (map[pt.id]) map[pt.id] = Object.assign({}, map[pt.id], pt.patch);
                });
            });
            return core.sortShortages(Object.keys(map).map(function (k) { return core.sanitizeShortageItem(map[k]); }));
        }
        function shortageReadsList() {
            return Object.keys(cloudShortageReadsMap).map(function (k) {
                return core.sanitizeShortageRead(cloudShortageReadsMap[k]);
            }).filter(function (r) { return r.deviceId; })
              .sort(function (a,b){ return String(b.lastReadAt||'').localeCompare(String(a.lastReadAt||'')); });
        }
        function actorName() {
            return (currentDevice && currentDevice.name) || suggestedDeviceName();
        }
        function getMergedState() {
            var serial = activeSerial || currentSerial();
            var pending = pendingOpsFor(serial);
            if (!accessApproved()) {
                // Pending/rejected devices never receive warehouse data in UI state.
                return {
                    serial: serial, itemsMap: {}, itemsByName: {}, items: [], allItems: [],
                    movementsMap: {}, movements: [], photosMap: {}, photos: [],
                    pendingCount: 0, syncStatus: computeSyncStatus(0),
                    settings: warehouseSettings, devices: devicesList(),
                    currentDevice: currentDevice,
                    deviceStatus: core.deviceAccessState(currentDevice),
                    deviceNeedsName: deviceNeedsName,
                    notifications: [], unreadNotificationCount: 0,
                    shortages: [], shortageReads: [], shortageReaderCount: 0,
                    canViewCostValue: false, canWithdraw: false
                };
            }
            var merged = core.applyPendingQueue(cloudItemsMap, cloudMovementsMap, pending);
            var itemsArr = Object.keys(merged.items).map(function (k) { return merged.items[k]; });
            var activeItems = itemsArr.filter(function (it) { return it && !it.deleted; });
            var movsArr = Object.keys(merged.movements).map(function (k) { return merged.movements[k]; });
            movsArr.sort(function (a, b) {
                return (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0);
            });
            var photosMap = Object.assign({}, cloudPhotosMap);
            pending.forEach(function (op) {
                if (op.opType === 'add_photo' && op.photo && op.photo.id) {
                    photosMap[String(op.photo.id)] = op.photo;
                }
                if (op.opType === 'delete_photo' && photosMap[String(op.photoId)]) {
                    photosMap[String(op.photoId)] = Object.assign({}, photosMap[String(op.photoId)], { deleted: true });
                }
            });
            var photosArr = Object.keys(photosMap)
                .map(function (k) { return photosMap[k]; })
                .filter(function (ph) { return ph && !ph.deleted; });
            photosArr.sort(function (a, b) {
                return (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0);
            });
            var notifications = visibleNotifications(serial);
            var itemsByName = {};
            activeItems.forEach(function (it) {
                itemsByName[it.normalizedName || core.normalizeArabic(it.name)] = it;
            });
            return {
                serial: serial,
                itemsMap: merged.items,
                itemsByName: itemsByName,
                items: activeItems,
                allItems: itemsArr,
                movementsMap: merged.movements,
                movements: movsArr,
                photosMap: photosMap,
                photos: photosArr,
                pendingCount: pending.length,
                syncStatus: computeSyncStatus(pending.length),
                settings: warehouseSettings,
                devices: devicesList(),
                currentDevice: currentDevice,
                deviceStatus: core.deviceAccessState(currentDevice),
                deviceNeedsName: deviceNeedsName,
                notifications: notifications,
                unreadNotificationCount: notifications.filter(function (n) { return !n.read; }).length,
                canViewCostValue: core.canViewCostValue(warehouseSettings, currentDevice),
                canWithdraw: core.canDeviceWithdraw(currentDevice),
                shortages: mergedShortages(serial),
                shortageReads: shortageReadsList(),
                shortageReaderCount: shortageReadsList().length
            };
        }


        function devicesList() {
            return Object.keys(devicesMap).map(function (k) { return devicesMap[k]; })
                .sort(function (a, b) {
                    var rank = { pending: 0, approved: 1, rejected: 2 };
                    var d = (rank[a.status] || 1) - (rank[b.status] || 1);
                    if (d !== 0) return d;
                    return String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || ''));
                });
        }

        function deviceStorageKey(part) {
            return STORAGE_PREFIX + 'device_' + appType + '_' + part;
        }

        function localDeviceId() {
            var id = '';
            try { id = localStorage.getItem(deviceStorageKey('id')) || ''; } catch (e) {}
            if (!id) {
                id = core.generateId('wh_device');
                safeSetLocalStorage(deviceStorageKey('id'), id);
            }
            return id;
        }

        function suggestedDeviceName() {
            if (appType === 'admin') return 'لوحة التحكم';
            if (appType === 'desktop') return 'الكمبيوتر';
            return 'موبايل';
        }

        function cachedDevice(serial) {
            try {
                var raw = localStorage.getItem(cacheKey(serial, 'device'));
                return raw ? core.sanitizeWarehouseDevice(JSON.parse(raw)) : null;
            } catch (e) { return null; }
        }

        function cacheCurrentDevice(serial) {
            if (serial && currentDevice) {
                safeSetLocalStorage(cacheKey(serial, 'device'), JSON.stringify(currentDevice));
            }
        }

        function applyCurrentDevice(device, serial) {
            var wasApproved = accessApproved();
            currentDevice = device ? core.sanitizeWarehouseDevice(device) : null;
            if (currentDevice) devicesMap[currentDevice.id] = currentDevice;
            cacheCurrentDevice(serial || activeSerial);
            var nowApproved = accessApproved();
            if (nowApproved && !wasApproved) attachDataListeners(serial || activeSerial);
            if (!nowApproved && wasApproved && role !== 'admin') detachDataListeners();
            emitState();
        }

        async function registerDevice(serial) {
            var db = typeof getDb === 'function' ? getDb() : null;
            var id = localDeviceId();
            var savedName = '';
            try { savedName = localStorage.getItem(deviceStorageKey('name')) || ''; } catch (e) {}
            deviceNeedsName = role !== 'admin' && !savedName;
            var now = new Date().toISOString();
            var local = cachedDevice(serial);
            if (local && local.id === id) {
                currentDevice = local;
                devicesMap[id] = local;
            }
            if (!db || (typeof navigator !== 'undefined' && !navigator.onLine)) {
                if (!currentDevice) {
                    currentDevice = core.sanitizeWarehouseDevice({
                        id: id, name: savedName || suggestedDeviceName(), appType: appType,
                        status: role === 'admin' ? 'approved' : 'pending',
                        firstSeenAt: now, lastSeenAt: now
                    });
                    devicesMap[id] = currentDevice;
                }
                emitState();
                return currentDevice;
            }
            try {
                var ref = db.collection('users').doc(serial).collection('warehouse_devices').doc(id);
                var snap = await ref.get();
                var existing = snap && snap.exists ? snap.data() : null;
                var device;
                if (existing) {
                    device = core.sanitizeWarehouseDevice(Object.assign({}, existing, {
                        id: id, appType: appType,
                        name: savedName || existing.name || suggestedDeviceName(),
                        lastSeenAt: now,
                        status: role === 'admin' ? 'approved' : existing.status
                    }));
                    if (existing.name && !savedName) {
                        // Name was already chosen on a previous open.
                        deviceNeedsName = false;
                        safeSetLocalStorage(deviceStorageKey('name'), existing.name);
                    }
                } else {
                    device = core.sanitizeWarehouseDevice({
                        id: id, name: savedName || suggestedDeviceName(), appType: appType,
                        status: role === 'admin' ? 'approved' : 'pending',
                        permissions: { viewCostValue: true, withdraw: true },
                        firstSeenAt: now, lastSeenAt: now,
                        approvedAt: role === 'admin' ? now : null,
                        approvedBy: role === 'admin' ? 'لوحة التحكم' : ''
                    });
                }
                await ref.set(device, { merge: true });
                applyCurrentDevice(device, serial);
                return device;
            } catch (err) {
                console.warn('[WarehouseSync] Device registration note:', err);
                if (!currentDevice) {
                    currentDevice = core.sanitizeWarehouseDevice({
                        id: id, name: savedName || suggestedDeviceName(), appType: appType,
                        status: role === 'admin' ? 'approved' : 'pending',
                        firstSeenAt: now, lastSeenAt: now
                    });
                    devicesMap[id] = currentDevice;
                }
                emitState();
                return currentDevice;
            }
        }

        function startHeartbeat(serial) {
            stopHeartbeat();
            if (typeof setInterval !== 'function') return;
            heartbeatTimer = setInterval(function () {
                if (!serial || serial !== activeSerial || !currentDevice) return;
                var db = typeof getDb === 'function' ? getDb() : null;
                if (!db || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
                var now = new Date().toISOString();
                currentDevice = Object.assign({}, currentDevice, { lastSeenAt: now });
                devicesMap[currentDevice.id] = currentDevice;
                cacheCurrentDevice(serial);
                db.collection('users').doc(serial).collection('warehouse_devices')
                    .doc(currentDevice.id).set({ lastSeenAt: now, appType: appType }, { merge: true })
                    .catch(function () {});
            }, 45000);
            if (heartbeatTimer && typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();
        }

        function stopHeartbeat() {
            if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
        }

        function relevantDeviceKey(d) {
            if (!d) return '';
            var p = core.sanitizeDevicePermissions(d.permissions);
            return [d.id, d.name, d.appType, d.status, p.viewCostValue, p.withdraw, d.nameChangeCount, d.nameChangeLimit,
                core.isDeviceOnline(d) ? 'online' : 'offline'].join('|');
        }

        function detachSettingsAndDevices() {
            if (unsubSettings) { try { unsubSettings(); } catch (e) {} unsubSettings = null; }
            if (unsubDevices) { try { unsubDevices(); } catch (e) {} unsubDevices = null; }
            if (unsubOwnDevice) { try { unsubOwnDevice(); } catch (e) {} unsubOwnDevice = null; }
            if (settingsRetryTimer) { clearTimeout(settingsRetryTimer); settingsRetryTimer = null; }
            settingsDevicesSerial = '';
        }

        // Live listeners for the owner privacy switch + this device's
        // permissions. A listener error used to be swallowed with an
        // empty callback and start() then refused to re-attach, so a
        // dead listener meant cost-value changes only appeared after
        // closing/reopening the app. Now errors schedule a re-attach
        // with backoff, and refreshSettingsAndDevice() re-reads both
        // docs whenever the app returns to the foreground/online.
        function attachSettingsAndDevices(serial) {
            var db = typeof getDb === 'function' ? getDb() : null;
            if (!db || !serial) return;
            if (settingsDevicesSerial === serial && unsubSettings &&
                (unsubDevices || unsubOwnDevice)) return;
            detachSettingsAndDevices();
            settingsDevicesSerial = serial;
            var userRef = db.collection('users').doc(serial);
            function onListenerError(err) {
                console.warn('[WarehouseSync] Settings/device listener error:', err);
                if (serial !== activeSerial) return;
                detachSettingsAndDevices();
                settingsRetryCount++;
                var delay = Math.min(30000, 1000 * Math.pow(2, Math.min(settingsRetryCount, 5)));
                settingsRetryTimer = setTimeout(function () {
                    settingsRetryTimer = null;
                    if (serial === activeSerial) {
                        attachSettingsAndDevices(serial);
                        refreshSettingsAndDevice(serial);
                    }
                }, delay);
                if (settingsRetryTimer && typeof settingsRetryTimer.unref === 'function') {
                    settingsRetryTimer.unref();
                }
            }
            var settingsRef = userRef.collection('warehouse_settings').doc('config');
            if (typeof settingsRef.onSnapshot === 'function') {
                unsubSettings = settingsRef.onSnapshot(function (snap) {
                    settingsRetryCount = 0;
                    var next = core.normalizeWarehouseSettings(
                        snap && snap.exists ? snap.data() : null);
                    var changed = next.showCostValue !== warehouseSettings.showCostValue;
                    warehouseSettings = next;
                    if (changed) emitState();
                }, onListenerError);
            }
            if (role === 'admin') {
                unsubDevices = userRef.collection('warehouse_devices').onSnapshot(function (snap) {
                    var next = {};
                    snap.forEach(function (doc) {
                        var d = core.sanitizeWarehouseDevice(Object.assign({}, doc.data() || {}, { id: doc.id }));
                        next[d.id] = d;
                    });
                    // Heartbeats rewrite lastSeenAt every 45s per device;
                    // re-rendering the whole admin shell for that alone
                    // could eat a checkbox tap. Only emit on real changes.
                    var before = Object.keys(devicesMap).sort().map(function (k) {
                        return relevantDeviceKey(devicesMap[k]);
                    }).join(';');
                    var after = Object.keys(next).sort().map(function (k) {
                        return relevantDeviceKey(next[k]);
                    }).join(';');
                    devicesMap = next;
                    if (currentDevice && next[currentDevice.id]) currentDevice = next[currentDevice.id];
                    if (before !== after) emitState();
                }, onListenerError);
            } else {
                var ownRef = userRef.collection('warehouse_devices').doc(localDeviceId());
                if (typeof ownRef.onSnapshot === 'function') {
                    unsubOwnDevice = ownRef.onSnapshot(function (snap) {
                        if (snap && snap.exists) {
                            var next = core.sanitizeWarehouseDevice(
                                Object.assign({}, snap.data() || {}, { id: snap.id || localDeviceId() }));
                            if (relevantDeviceKey(next) !== relevantDeviceKey(currentDevice)) {
                                applyCurrentDevice(next, serial);
                            } else {
                                currentDevice = next;
                                devicesMap[next.id] = next;
                                cacheCurrentDevice(serial);
                            }
                        }
                    }, onListenerError);
                }
            }
        }

        // One-shot re-read of the privacy switch + own device doc.
        // Runs on foreground/online/start so a change made while this
        // device was backgrounded (Android freezes listeners) shows
        // immediately on return, without closing/reopening the app.
        async function refreshSettingsAndDevice(serial) {
            serial = serial || activeSerial;
            var db = typeof getDb === 'function' ? getDb() : null;
            if (!db || !serial || serial !== activeSerial) return;
            var userRef = db.collection('users').doc(serial);
            try {
                var snap = await userRef.collection('warehouse_settings').doc('config').get();
                var next = core.normalizeWarehouseSettings(
                    snap && snap.exists ? snap.data() : null);
                if (next.showCostValue !== warehouseSettings.showCostValue) {
                    warehouseSettings = next;
                    emitState();
                } else {
                    warehouseSettings = next;
                }
            } catch (e) {}
            if (role !== 'admin') {
                try {
                    var own = await userRef.collection('warehouse_devices').doc(localDeviceId()).get();
                    if (own && own.exists) {
                        var device = core.sanitizeWarehouseDevice(
                            Object.assign({}, own.data() || {}, { id: own.id || localDeviceId() }));
                        if (relevantDeviceKey(device) !== relevantDeviceKey(currentDevice)) {
                            applyCurrentDevice(device, serial);
                        }
                    }
                } catch (e) {}
            }
        }

        function computeSyncStatus(pendingCount) {
            var online = typeof navigator !== 'undefined' ? navigator.onLine : true;
            if (!online) {
                return {
                    state: 'offline',
                    pendingCount: pendingCount,
                    label: pendingCount > 0
                        ? ('أوفلاين — محفوظ محليًا (' + pendingCount + ' في انتظار النت)')
                        : 'أوفلاين — يعرض آخر نسخة محفوظة'
                };
            }
            if (isFlushing) {
                return {
                    state: 'syncing',
                    pendingCount: pendingCount,
                    label: 'جاري مزامنة ' + Math.max(1, pendingCount) + ' حركة...'
                };
            }
            if (pendingCount > 0) {
                return {
                    state: 'pending',
                    pendingCount: pendingCount,
                    label: 'في انتظار المزامنة (' + pendingCount + ')' + (lastError ? ' — حاول تاني' : '')
                };
            }
            if (!isConnected && lastError) {
                return {
                    state: 'error',
                    pendingCount: 0,
                    label: 'تعذر الاتصال بالسحابة — ' + lastError
                };
            }
            return {
                state: 'synced',
                pendingCount: 0,
                label: 'متزامن لحظيًا ⚡'
            };
        }

        function emitState() {
            var state = getMergedState();
            onSyncStatus(state.syncStatus);
            onStateChange(state);
            return state;
        }

        function enqueueOp(op) {
            var list = loadQueue();
            if (!op.opId) op.opId = core.generateId('wh_op');
            list.push(op);
            saveQueue(list);
            return op;
        }

        function removeOpFromQueue(opId) {
            saveQueue(loadQueue().filter(function (o) { return o && o.opId !== opId; }));
        }

        // Execute one queued operation inside a single atomic Firestore Transaction.
        async function executeOpInTransaction(db, op) {
            var userRef = db.collection('users').doc(op.serial);
            var itemsCol = userRef.collection('warehouse_items');
            var movsCol = userRef.collection('warehouse_movements');
            var photosCol = userRef.collection('warehouse_photos');
            var notificationsCol = userRef.collection('warehouse_notifications');
            var shortagesCol = userRef.collection('shared_shortages');

            if (op.opType === 'add_photo') {
                var photoRef = photosCol.doc(op.photo.id);
                await db.runTransaction(async function (tx) {
                    var snap = await tx.get(photoRef);
                    if (!snap.exists) tx.set(photoRef, op.photo);
                });
                return { ok: true };
            }

            if (op.opType === 'delete_photo') {
                var delPhotoRef = photosCol.doc(op.photoId);
                await db.runTransaction(async function (tx) {
                    var snap = await tx.get(delPhotoRef);
                    var existing = snap.exists ? (snap.data() || {}) : { id: op.photoId };
                    tx.set(delPhotoRef, Object.assign({}, existing, {
                        id: op.photoId,
                        deleted: true,
                        deletedAt: op.deletedAt,
                        deletedBy: op.actor || ''
                    }), { merge: true });
                });
                return { ok: true };
            }

            if (op.opType === 'create_item') {
                var itemRef = itemsCol.doc(op.item.id);
                var initMov = op.initialMovement || null;
                var initMovRef = initMov ? movsCol.doc(initMov.id) : null;
                var notification = op.notification ? core.sanitizeWarehouseNotification(op.notification) : null;
                var notificationRef = notification ? notificationsCol.doc(notification.id) : null;

                await db.runTransaction(async function (tx) {
                    var itemSnap = await tx.get(itemRef);
                    var movSnap = initMovRef ? await tx.get(initMovRef) : null;
                    var notifSnap = notificationRef ? await tx.get(notificationRef) : null;
                    if (itemSnap.exists) {
                        // Already created (idempotent retry)
                        if (initMovRef && movSnap && !movSnap.exists) {
                            tx.set(initMovRef, initMov);
                        }
                        if (notificationRef && notification && (!notifSnap || !notifSnap.exists)) {
                            tx.set(notificationRef, notification);
                        }
                        return;
                    }
                    tx.set(itemRef, op.item);
                    if (initMovRef && initMov && (!movSnap || !movSnap.exists)) {
                        tx.set(initMovRef, initMov);
                    }
                    if (notificationRef && notification && (!notifSnap || !notifSnap.exists)) {
                        tx.set(notificationRef, notification);
                    }
                });
                return { ok: true };
            }

            if (op.opType === 'update_item') {
                var uRef = itemsCol.doc(op.itemId);
                var adj = op.adjustMovement || null;
                var adjRef = adj ? movsCol.doc(adj.id) : null;

                var conflictMsg = '';
                await db.runTransaction(async function (tx) {
                    var snap = await tx.get(uRef);
                    var adjSnap = adjRef ? await tx.get(adjRef) : null;
                    if (!snap.exists) {
                        conflictMsg = 'الصنف ده مش موجود على السيرفر';
                        return;
                    }
                    var existing = snap.data() || {};
                    if (existing.deleted) {
                        conflictMsg = 'الصنف ده اتمسح من جهاز تاني فتم إلغاء التعديل';
                        return;
                    }
                    var nextItem = Object.assign({}, existing, op.patch, {
                        id: existing.id || op.itemId,
                        quantity: existing.quantity, // keep authoritative quantity before adjustment
                        normalizedName: core.normalizeArabic((op.patch && op.patch.name) || existing.name),
                        updatedAt: op.updatedAt || new Date().toISOString(),
                        updatedBy: op.actor || existing.updatedBy || 'صاحب المحل',
                        lastDevice: op.device || deviceTag
                    });
                    if (adj && adjRef && (!adjSnap || !adjSnap.exists)) {
                        var adjRes = core.applyMovementToItem(nextItem, adj);
                        if (adjRes.ok) {
                            tx.set(uRef, adjRes.item, { merge: true });
                            tx.set(adjRef, adjRes.movement);
                            return;
                        }
                    }
                    tx.set(uRef, nextItem, { merge: true });
                });
                if (conflictMsg) return { ok: false, permanent: true, message: conflictMsg };
                return { ok: true };
            }

            if (op.opType === 'delete_item') {
                var dRef = itemsCol.doc(op.itemId);
                await db.runTransaction(async function (tx) {
                    var snap = await tx.get(dRef);
                    var existing = snap.exists ? (snap.data() || {}) : { id: op.itemId };
                    var delRes = core.applyItemDelete(existing, op.deletedAt, op.actor, op.device || deviceTag);
                    delRes.item.id = op.itemId;
                    tx.set(dRef, delRes.item, { merge: true });
                });
                return { ok: true };
            }

            if (op.opType === 'movement') {
                var m = op.movement;
                var mItemRef = itemsCol.doc(m.itemId);
                var mRef = movsCol.doc(m.id);
                var permError = null;

                await db.runTransaction(async function (tx) {
                    var itemSnap = await tx.get(mItemRef);
                    var movSnap = await tx.get(mRef);
                    if (movSnap.exists) {
                        // Idempotent: movement already applied previously
                        return;
                    }
                    if (!itemSnap.exists) {
                        permError = { code: 'ITEM_NOT_FOUND', message: 'الصنف «' + (m.itemName || '') + '» مش موجود على السيرفر' };
                        return;
                    }
                    var currentItem = itemSnap.data() || {};
                    var res = core.applyMovementToItem(currentItem, m);
                    if (!res.ok) {
                        permError = { code: res.code, message: res.message };
                        return;
                    }
                    tx.set(mItemRef, res.item, { merge: true });
                    tx.set(mRef, res.movement);
                });

                if (permError) {
                    return { ok: false, permanent: true, code: permError.code, message: permError.message };
                }
                return { ok: true };
            }


            if (op.opType === 'add_shortages') {
                var notif = op.notification ? core.sanitizeWarehouseNotification(op.notification) : null;
                await db.runTransaction(async function (tx) {
                    var snaps = [];
                    for (var i = 0; i < (op.items || []).length; i++) snaps.push(await tx.get(shortagesCol.doc(op.items[i].id)));
                    var nSnap = notif ? await tx.get(notificationsCol.doc(notif.id)) : null;
                    (op.items || []).forEach(function (item, idx) {
                        if (!snaps[idx].exists) tx.set(shortagesCol.doc(item.id), core.sanitizeShortageItem(item));
                    });
                    if (notif && (!nSnap || !nSnap.exists)) tx.set(notificationsCol.doc(notif.id), notif);
                });
                return { ok: true };
            }
            if (op.opType === 'patch_shortages') {
                await db.runTransaction(async function (tx) {
                    var snaps = [];
                    for (var i = 0; i < (op.patches || []).length; i++) snaps.push(await tx.get(shortagesCol.doc(op.patches[i].id)));
                    (op.patches || []).forEach(function (pt, idx) {
                        if (snaps[idx].exists) tx.set(shortagesCol.doc(pt.id), pt.patch, { merge: true });
                    });
                });
                return { ok: true };
            }
            return { ok: true };
        }

        async function flushQueue() {
            var serial = activeSerial || currentSerial();
            var db = typeof getDb === 'function' ? getDb() : null;
            if (!serial || !db || (typeof navigator !== 'undefined' && !navigator.onLine)) {
                emitState();
                return false;
            }
            if (isFlushing) return true;
            var pending = pendingOpsFor(serial);
            if (pending.length === 0) {
                emitState();
                return true;
            }

            isFlushing = true;
            lastError = '';
            emitState();

            try {
                while (true) {
                    var currentOps = pendingOpsFor(serial);
                    if (currentOps.length === 0) break;
                    var op = currentOps[0];
                    var result = await executeOpInTransaction(db, op);
                    if (result.ok) {
                        removeOpFromQueue(op.opId);
                    } else if (result.permanent) {
                        // Permanent business conflict (e.g., another device drained stock or deleted item while offline)
                        removeOpFromQueue(op.opId);
                        onConflict({ op: op, code: result.code, message: result.message });
                    } else {
                        break;
                    }
                }
                isConnected = true;
                lastError = '';
                return pendingOpsFor(serial).length === 0;
            } catch (err) {
                var code = err && err.code ? String(err.code) : '';
                if (code === 'permission-denied') {
                    lastError = 'صلاحيات Firestore مش مفعّلة للمخزن';
                } else {
                    lastError = 'خطأ شبكة مؤقت';
                }
                console.warn('[WarehouseSync] Flush error:', err);
                return false;
            } finally {
                isFlushing = false;
                emitState();
            }
        }

        function detachDataListeners() {
            if (unsubItems) { try { unsubItems(); } catch (e) {} unsubItems = null; }
            if (unsubMovements) { try { unsubMovements(); } catch (e) {} unsubMovements = null; }
            if (unsubPhotos) { try { unsubPhotos(); } catch (e) {} unsubPhotos = null; }
            if (unsubNotifications) { try { unsubNotifications(); } catch (e) {} unsubNotifications = null; }
            if (unsubShortages) { try { unsubShortages(); } catch (e) {} unsubShortages = null; }
            if (unsubShortageReads) { try { unsubShortageReads(); } catch (e) {} unsubShortageReads = null; }
            cloudShortagesMap = {}; cloudShortageReadsMap = {};
            notificationsBaselineReady = false;
            knownNotificationIds = {};
            cloudNotificationsMap = {};
            dataListenersSerial = '';
        }

        function stop() {
            detachDataListeners();
            detachSettingsAndDevices();
            stopHeartbeat();
            isConnected = false;
        }

        function attachDataListeners(serial) {
            if (!serial || dataListenersSerial === serial) return;
            if (!accessApproved()) return;
            var db = typeof getDb === 'function' ? getDb() : null;
            if (!db) return;
            dataListenersSerial = serial;
            var userRef = db.collection('users').doc(serial);

            unsubItems = userRef.collection('warehouse_items').onSnapshot(
                function (snap) {
                    var nextMap = {};
                    snap.forEach(function (doc) {
                        var data = doc.data() || {};
                        data.id = data.id || doc.id;
                        nextMap[String(data.id)] = data;
                    });
                    cloudItemsMap = nextMap;
                    isConnected = true;
                    lastError = '';
                    saveLocalCache(serial);
                    emitState();
                },
                function (err) {
                    console.warn('[WarehouseSync] Items listener error:', err);
                    if (err && err.code === 'permission-denied') {
                        lastError = 'صلاحيات Firestore مش مفعّلة للمخزن';
                    }
                    emitState();
                }
            );

            var movsQuery = userRef.collection('warehouse_movements');
            // Reads saver: only the latest 1000 movements are listened to,
            // not the whole history, to protect the free daily read quota.
            if (typeof movsQuery.orderBy === 'function') {
                try { movsQuery = movsQuery.orderBy('timestamp', 'desc').limit(1000); } catch (e) {}
            }
            unsubMovements = movsQuery.onSnapshot(
                function (snap) {
                    var nextMovs = {};
                    snap.forEach(function (doc) {
                        var data = doc.data() || {};
                        data.id = data.id || doc.id;
                        nextMovs[String(data.id)] = data;
                    });
                    cloudMovementsMap = nextMovs;
                    isConnected = true;
                    lastError = '';
                    saveLocalCache(serial);
                    emitState();
                },
                function (err) {
                    console.warn('[WarehouseSync] Movements listener error:', err);
                    if (err && err.code === 'permission-denied') {
                        lastError = 'صلاحيات Firestore مش مفعّلة للمخزن';
                    }
                    emitState();
                }
            );

            var notificationsQuery = userRef.collection('warehouse_notifications');
            if (typeof notificationsQuery.orderBy === 'function') {
                try { notificationsQuery = notificationsQuery.orderBy('createdAt', 'desc').limit(100); } catch (e) {}
            }
            unsubNotifications = notificationsQuery.onSnapshot(
                function (snap) {
                    var nextMap = {};
                    snap.forEach(function (doc) {
                        var data = core.sanitizeWarehouseNotification(
                            Object.assign({}, doc.data() || {}, { id: doc.id }));
                        nextMap[String(data.id)] = data;
                    });
                    var incoming = [];
                    if (notificationsBaselineReady) {
                        Object.keys(nextMap).forEach(function (id) {
                            if (!knownNotificationIds[id]) incoming.push(nextMap[id]);
                        });
                    }
                    cloudNotificationsMap = nextMap;
                    knownNotificationIds = {};
                    Object.keys(nextMap).forEach(function (id) { knownNotificationIds[id] = true; });
                    notificationsBaselineReady = true;
                    isConnected = true;
                    lastError = '';
                    var state = emitState();
                    incoming
                        .filter(function (n) {
                            return core.canDeviceReceiveNotification(currentDevice, n);
                        })
                        .sort(function (a, b) {
                            return (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0);
                        })
                        .forEach(function (n) { onNotification(n, state); });
                },
                function (err) {
                    console.warn('[WarehouseSync] Notifications listener error:', err);
                    emitState();
                }
            );


            unsubShortages = userRef.collection('shared_shortages').onSnapshot(function (snap) {
                var next = {};
                snap.forEach(function (doc) {
                    var d = core.sanitizeShortageItem(Object.assign({}, doc.data() || {}, { id: doc.id }));
                    next[d.id] = d;
                });
                cloudShortagesMap = next; isConnected = true; emitState();
            }, function (err) { console.warn('[WarehouseSync] Shortages listener error:', err); emitState(); });
            unsubShortageReads = userRef.collection('shared_shortage_reads').onSnapshot(function (snap) {
                var next = {};
                snap.forEach(function (doc) {
                    var d = core.sanitizeShortageRead(Object.assign({}, doc.data() || {}, { id: doc.id }));
                    if (d.deviceId) next[d.deviceId] = d;
                });
                cloudShortageReadsMap = next; emitState();
            }, function (err) { console.warn('[WarehouseSync] Shortage reads listener error:', err); });
            flushQueue();
        }

        function start(serialOverride) {
            var serial = String(serialOverride || currentSerial() || '').trim();
            if (!serial) {
                stop();
                activeSerial = '';
                cloudItemsMap = {};
                cloudMovementsMap = {};
                cloudPhotosMap = {};
                cloudNotificationsMap = {}; cloudShortagesMap = {}; cloudShortageReadsMap = {};
                currentDevice = null;
                devicesMap = {};
                emitState();
                return;
            }

            if (activeSerial === serial && settingsDevicesSerial === serial) {
                attachSettingsAndDevices(serial);
                refreshSettingsAndDevice(serial);
                flushQueue();
                emitState();
                return;
            }

            stop();
            activeSerial = serial;
            loadLocalCache(serial);
            var cached = cachedDevice(serial);
            if (cached && cached.id === localDeviceId()) {
                currentDevice = cached;
                devicesMap[cached.id] = cached;
            } else if (role === 'admin') {
                currentDevice = core.sanitizeWarehouseDevice({
                    id: localDeviceId(), name: 'لوحة التحكم', appType: 'admin', status: 'approved'
                });
                devicesMap[currentDevice.id] = currentDevice;
            }
            emitState();

            var db = typeof getDb === 'function' ? getDb() : null;
            if (!db) {
                lastError = 'Firebase غير مهيأ';
                emitState();
                return;
            }

            attachSettingsAndDevices(serial);
            registerDevice(serial).then(function () {
                if (serial === activeSerial && accessApproved()) attachDataListeners(serial);
            });
            if (accessApproved()) attachDataListeners(serial);
            startHeartbeat(serial);

            if (!listenersAttached && typeof window !== 'undefined') {
                listenersAttached = true;
                window.addEventListener('online', function () {
                    if (activeSerial) {
                        attachSettingsAndDevices(activeSerial);
                        refreshSettingsAndDevice(activeSerial);
                        registerDevice(activeSerial);
                    }
                    flushQueue();
                });
                window.addEventListener('focus', function () {
                    if (activeSerial) {
                        attachSettingsAndDevices(activeSerial);
                        refreshSettingsAndDevice(activeSerial);
                    }
                });
                if (typeof document !== 'undefined' && document.addEventListener) {
                    document.addEventListener('visibilitychange', function () {
                        if (!document.hidden && activeSerial) {
                            attachSettingsAndDevices(activeSerial);
                            refreshSettingsAndDevice(activeSerial);
                        }
                    });
                }
                window.addEventListener('offline', function () {
                    emitState();
                });
            }
        }


        // Reads saver: the photos gallery listener only starts when the
        // «الصور» tab is actually opened, not on every app start.
        function ensurePhotos() {
            var serial = activeSerial || currentSerial();
            if (!serial || unsubPhotos || !accessApproved()) return;
            var db = typeof getDb === 'function' ? getDb() : null;
            if (!db) return;
            var userRef = db.collection('users').doc(serial);
            unsubPhotos = userRef.collection('warehouse_photos').onSnapshot(
                function (snap) {
                    var nextPhotos = {};
                    snap.forEach(function (doc) {
                        var data = doc.data() || {};
                        data.id = data.id || doc.id;
                        nextPhotos[String(data.id)] = data;
                    });
                    cloudPhotosMap = nextPhotos;
                    isConnected = true;
                    lastError = '';
                    saveLocalCache(serial);
                    emitState();
                },
                function (err) {
                    console.warn('[WarehouseSync] Photos listener error:', err);
                    if (err && err.code === 'permission-denied') {
                        lastError = 'صلاحيات Firestore مش مفعّلة للمخزن';
                    }
                    emitState();
                }
            );
        }

        function clearForLogout(serialToClear) {
            stop();
            var serial = serialToClear || activeSerial;
            if (serial) {
                try {
                    localStorage.removeItem(cacheKey(serial, 'items'));
                    localStorage.removeItem(cacheKey(serial, 'movements'));
                    localStorage.removeItem(cacheKey(serial, 'photos'));
                } catch (e) {}
            }
            activeSerial = '';
            cloudItemsMap = {};
            cloudMovementsMap = {};
            cloudPhotosMap = {};
            cloudNotificationsMap = {}; cloudShortagesMap = {}; cloudShortageReadsMap = {};
            currentDevice = null;
            devicesMap = {};
            warehouseSettings = core.normalizeWarehouseSettings(null);
            emitState();
        }

        // ---------------- Public Actions ----------------

        async function createItem(input) {
            var denied = requireAdmin('إضافة صنف جديد');
            if (denied) return denied;
            var serial = activeSerial || currentSerial();
            if (!serial) return { ok: false, message: 'سجّل الدخول بالسيريال الأول' };

            var now = new Date().toISOString();
            var actor = String((input && input.actor) || 'صاحب المحل').trim() || 'صاحب المحل';
            var clean = core.sanitizeItemInput(Object.assign({}, input, {
                createdAt: now,
                createdBy: actor,
                updatedAt: now,
                updatedBy: actor,
                lastDevice: deviceTag
            }), now);

            if (!clean.name) {
                return { ok: false, code: 'EMPTY_NAME', message: 'اكتب اسم الصنف الأول' };
            }

            // Prevent duplicate active item with same normalized name
            var state = getMergedState();
            var dup = core.findItemByNormalizedName(state.items, clean.name);
            if (dup) {
                return {
                    ok: false,
                    code: 'DUPLICATE_NAME',
                    message: 'الصنف «' + dup.name + '» موجود بالفعل في المخزن — تقدر تسجل عليه وارد بدل ما تكرره',
                    existingItem: dup
                };
            }

            var initialMovement = null;
            if (clean.quantity > 0) {
                initialMovement = {
                    id: core.generateId('wh_mov'),
                    itemId: clean.id,
                    itemName: clean.name,
                    unit: clean.unit,
                    type: 'in',
                    quantity: clean.quantity,
                    delta: clean.quantity,
                    beforeQty: 0,
                    afterQty: clean.quantity,
                    actor: actor,
                    note: 'رصيد افتتاحي عند إضافة الصنف',
                    date: core.localDateStr(now),
                    timestamp: now,
                    device: deviceTag
                };
            }

            enqueueOp({
                opId: core.generateId('wh_op'),
                opType: 'create_item',
                serial: serial,
                item: clean,
                initialMovement: initialMovement,
                initialMovementId: initialMovement ? initialMovement.id : null,
                notification: buildNotification({
                    id: 'wh_notif_item_' + clean.id,
                    title: 'منتج جديد في المخزن: ' + clean.name,
                    body: 'اتضاف صنف جديد في المخزن: ' + clean.name +
                        (clean.quantity > 0 ? ' — الرصيد الافتتاحي ' + clean.quantity + ' ' + clean.unit : ''),
                    type: 'new_product',
                    createdAt: now,
                    createdBy: actor,
                    itemId: clean.id,
                    itemName: clean.name,
                    dedupeKey: 'new_product:' + clean.id
                }),
                createdAt: now
            });

            emitState();
            var synced = await flushQueue();
            return { ok: true, item: clean, synced: synced };
        }

        async function updateItem(itemId, patch, actor, adjustNote) {
            var denied = requireAdmin('تعديل الصنف والأسعار والجرد');
            if (denied) return denied;
            var serial = activeSerial || currentSerial();
            if (!serial) return { ok: false, message: 'سجّل الدخول بالسيريال الأول' };

            var state = getMergedState();
            var existing = state.itemsMap[String(itemId)];
            if (!existing || existing.deleted) {
                return { ok: false, code: 'ITEM_NOT_FOUND', message: 'الصنف مش موجود' };
            }

            var nextName = patch.name !== undefined ? String(patch.name).trim() : existing.name;
            if (!nextName) {
                return { ok: false, code: 'EMPTY_NAME', message: 'اكتب اسم الصنف الأول' };
            }

            // Check duplicate name against other active items
            var dup = state.items.find(function (it) {
                return String(it.id) !== String(itemId) && core.normalizeArabic(it.name) === core.normalizeArabic(nextName);
            });
            if (dup) {
                return { ok: false, code: 'DUPLICATE_NAME', message: 'في صنف تاني بنفس الاسم «' + dup.name + '»' };
            }

            var now = new Date().toISOString();
            var who = String(actor || 'صاحب المحل').trim() || 'صاحب المحل';
            var cleanPatch = {
                name: nextName,
                normalizedName: core.normalizeArabic(nextName),
                unit: patch.unit !== undefined ? (String(patch.unit).trim() || 'قطعة') : existing.unit,
                minStock: patch.minStock !== undefined ? Math.max(0, core.roundQty(patch.minStock)) : existing.minStock,
                sellPrice: patch.sellPrice !== undefined ? core.toOptionalPrice(patch.sellPrice) : existing.sellPrice,
                costPrice: patch.costPrice !== undefined ? core.toOptionalPrice(patch.costPrice) : existing.costPrice,
                photoData: patch.photoData !== undefined ? String(patch.photoData || '') : (existing.photoData || ''),
                updatedAt: now,
                updatedBy: who,
                lastDevice: deviceTag
            };

            var adjustMovement = null;
            if (patch.quantity !== undefined && patch.quantity !== null && patch.quantity !== '') {
                var targetQty = core.toNumber(patch.quantity, NaN);
                if (!Number.isFinite(targetQty) || targetQty < 0) {
                    return { ok: false, code: 'INVALID_QTY', message: 'الرصيد لازم يكون صفر أو أكبر' };
                }
                targetQty = core.roundQty(targetQty);
                if (targetQty !== core.roundQty(existing.quantity)) {
                    adjustMovement = {
                        id: core.generateId('wh_mov'),
                        itemId: String(itemId),
                        itemName: nextName,
                        unit: cleanPatch.unit,
                        type: 'adjust',
                        targetQuantity: targetQty,
                        actor: who,
                        note: String(adjustNote || 'تسوية جرد يدوي').trim(),
                        date: core.localDateStr(now),
                        timestamp: now,
                        device: deviceTag
                    };
                }
            }

            enqueueOp({
                opId: core.generateId('wh_op'),
                opType: 'update_item',
                serial: serial,
                itemId: String(itemId),
                patch: cleanPatch,
                adjustMovement: adjustMovement,
                actor: who,
                updatedAt: now,
                device: deviceTag
            });

            emitState();
            var synced = await flushQueue();
            return { ok: true, adjusted: Boolean(adjustMovement), synced: synced };
        }

        async function deleteItem(itemId, actor) {
            var denied = requireAdmin('حذف الصنف');
            if (denied) return denied;
            var serial = activeSerial || currentSerial();
            if (!serial) return { ok: false, message: 'سجّل الدخول بالسيريال الأول' };

            var now = new Date().toISOString();
            var who = String(actor || 'صاحب المحل').trim() || 'صاحب المحل';

            enqueueOp({
                opId: core.generateId('wh_op'),
                opType: 'delete_item',
                serial: serial,
                itemId: String(itemId),
                deletedAt: now,
                actor: who,
                device: deviceTag
            });

            emitState();
            var synced = await flushQueue();
            return { ok: true, synced: synced };
        }

        async function recordMovement(req) {
            if (req && req.type === 'out' && role !== 'admin') {
                if (!accessApproved()) {
                    return { ok: false, code: 'DEVICE_NOT_APPROVED', message: 'الجهاز ده لسه مستني موافقة صاحب المحل من لوحة التحكم' };
                }
                if (!core.canDeviceWithdraw(currentDevice)) {
                    return { ok: false, code: 'WITHDRAW_FORBIDDEN', message: 'صلاحية السحب مقفولة على الجهاز ده من لوحة التحكم' };
                }
            }
            if (!req || req.type !== 'out') {
                var label = req && req.type === 'in' ? 'تسجيل الوارد' : 'تسوية الجرد';
                var denied = requireAdmin(label);
                if (denied) return denied;
            }
            var serial = activeSerial || currentSerial();
            if (!serial) return { ok: false, message: 'سجّل الدخول بالسيريال الأول' };

            var state = getMergedState();
            var item = state.itemsMap[String(req.itemId)];
            var now = new Date().toISOString();
            var moveReq = {
                id: core.generateId('wh_mov'),
                itemId: String(req.itemId),
                type: req.type,
                quantity: req.quantity,
                targetQuantity: req.targetQuantity,
                actor: String(req.actor || '').trim() || 'صاحب المحل',
                note: String(req.note || '').trim(),
                date: core.localDateStr(now),
                timestamp: now,
                device: deviceTag
            };

            // Validate locally immediately so invalid/over-withdraw is rejected instantly
            var validation = core.applyMovementToItem(item, moveReq);
            if (!validation.ok) {
                return validation;
            }

            if (req.actor && String(req.actor).trim()) {
                safeSetLocalStorage(ACTOR_KEY, String(req.actor).trim());
            }

            enqueueOp({
                opId: core.generateId('wh_op'),
                opType: 'movement',
                serial: serial,
                movement: Object.assign({}, moveReq, {
                    itemName: item.name,
                    unit: item.unit || 'قطعة'
                })
            });

            emitState();
            var synced = await flushQueue();
            return { ok: true, movement: validation.movement, item: validation.item, synced: synced };
        }


        // Quick-add: create many items in as few Firestore writes as possible.
        // One batch commit per 200 items (items + opening movements) instead of
        // a transaction per item, to protect the free daily quota.
        async function createItemsBatch(inputs, actor) {
            var denied = requireAdmin('الإضافة السريعة');
            if (denied) return denied;
            var serial = activeSerial || currentSerial();
            if (!serial) return { ok: false, message: 'سجّل الدخول بالسيريال الأول' };
            var list = Array.isArray(inputs) ? inputs : [];
            if (list.length === 0) return { ok: false, message: 'مفيش أصناف جاهزة للحفظ' };

            var now = new Date().toISOString();
            var who = String(actor || 'صاحب المحل').trim() || 'صاحب المحل';
            var state = getMergedState();
            var seen = {};
            state.items.forEach(function (it) { seen[core.normalizeArabic(it.name)] = it.name; });

            var prepared = [];
            var skipped = [];
            list.forEach(function (input, idx) {
                var clean = core.sanitizeItemInput(Object.assign({}, input, {
                    createdAt: now, createdBy: who, updatedAt: now, updatedBy: who,
                    lastDevice: deviceTag
                }), now);
                if (!clean.name) { skipped.push({ index: idx, reason: 'الاسم فاضي' }); return; }
                if (seen[clean.normalizedName]) {
                    skipped.push({ index: idx, name: clean.name, reason: 'موجود بالفعل: ' + seen[clean.normalizedName] });
                    return;
                }
                seen[clean.normalizedName] = clean.name;
                var mov = null;
                if (clean.quantity > 0) {
                    mov = {
                        id: core.generateId('wh_mov'), itemId: clean.id, itemName: clean.name,
                        unit: clean.unit, type: 'in', quantity: clean.quantity, delta: clean.quantity,
                        beforeQty: 0, afterQty: clean.quantity, actor: who,
                        note: 'رصيد افتتاحي — إضافة سريعة', date: core.localDateStr(now),
                        timestamp: now, device: deviceTag
                    };
                }
                prepared.push({ item: clean, movement: mov });
            });
            if (prepared.length === 0) {
                return { ok: false, message: 'كل الأصناف مكررة أو ناقصة', skipped: skipped };
            }

            var db = typeof getDb === 'function' ? getDb() : null;
            var online = typeof navigator === 'undefined' || navigator.onLine;
            if (db && online && typeof db.batch === 'function') {
                try {
                    var userRef = db.collection('users').doc(serial);
                    for (var i = 0; i < prepared.length; i += 150) {
                        var chunk = prepared.slice(i, i + 150);
                        var batch = db.batch();
                        chunk.forEach(function (entry) {
                            batch.set(userRef.collection('warehouse_items').doc(entry.item.id), entry.item);
                            if (entry.movement) {
                                batch.set(userRef.collection('warehouse_movements').doc(entry.movement.id), entry.movement);
                            }
                            batch.set(
                                userRef.collection('warehouse_notifications').doc('wh_notif_item_' + entry.item.id),
                                buildNotification({
                                    id: 'wh_notif_item_' + entry.item.id,
                                    title: 'منتج جديد في المخزن: ' + entry.item.name,
                                    body: 'اتضاف صنف جديد في المخزن: ' + entry.item.name +
                                        (entry.item.quantity > 0 ? ' — الرصيد الافتتاحي ' + entry.item.quantity + ' ' + entry.item.unit : ''),
                                    type: 'new_product',
                                    createdAt: now,
                                    createdBy: who,
                                    itemId: entry.item.id,
                                    itemName: entry.item.name,
                                    dedupeKey: 'new_product:' + entry.item.id
                                })
                            );
                        });
                        await batch.commit();
                    }
                    return { ok: true, added: prepared.length, skipped: skipped, synced: true };
                } catch (err) {
                    console.warn('[WarehouseSync] Batch create failed, queueing instead:', err);
                }
            }
            // Offline / no batch support: queue each item, flush on reconnect
            prepared.forEach(function (entry) {
                enqueueOp({
                    opId: core.generateId('wh_op'), opType: 'create_item', serial: serial,
                    item: entry.item, initialMovement: entry.movement,
                    initialMovementId: entry.movement ? entry.movement.id : null,
                    notification: buildNotification({
                        id: 'wh_notif_item_' + entry.item.id,
                        title: 'منتج جديد في المخزن: ' + entry.item.name,
                        body: 'اتضاف صنف جديد في المخزن: ' + entry.item.name +
                            (entry.item.quantity > 0 ? ' — الرصيد الافتتاحي ' + entry.item.quantity + ' ' + entry.item.unit : ''),
                        type: 'new_product',
                        createdAt: now,
                        createdBy: who,
                        itemId: entry.item.id,
                        itemName: entry.item.name,
                        dedupeKey: 'new_product:' + entry.item.id
                    }),
                    createdAt: now
                });
            });
            emitState();
            var synced = await flushQueue();
            return { ok: true, added: prepared.length, skipped: skipped, synced: synced };
        }


        // Bulk price adjustment by percent, one batch commit per 200 items.
        async function bulkAdjustPrices(percent, fields) {
            var denied = requireAdmin('تعديل الأسعار الجماعي');
            if (denied) return denied;
            var serial = activeSerial || currentSerial();
            if (!serial) return { ok: false, message: 'سجّل الدخول بالسيريال الأول' };
            var pct = Number(percent);
            if (!Number.isFinite(pct) || pct === 0 || pct <= -100) {
                return { ok: false, message: 'اكتب نسبة صحيحة أكبر من -100' };
            }
            var useFields = (Array.isArray(fields) && fields.length ? fields : ['costPrice', 'wholesalePrice', 'retailPrice'])
                .filter(function (f) { return ['costPrice', 'wholesalePrice', 'retailPrice', 'sellPrice'].indexOf(f) !== -1; });
            var now = new Date().toISOString();
            var factor = 1 + pct / 100;
            var updates = [];
            getMergedState().items.forEach(function (item) {
                var patch = { updatedAt: now, updatedBy: 'صاحب المحل', lastDevice: deviceTag };
                var changed = false;
                useFields.forEach(function (f) {
                    if (item[f] !== null && item[f] !== undefined && Number.isFinite(Number(item[f]))) {
                        patch[f] = Math.round(Number(item[f]) * factor * 100) / 100;
                        changed = true;
                    }
                });
                if (patch.retailPrice !== undefined) patch.sellPrice = patch.retailPrice;
                if (changed) updates.push({ id: item.id, patch: patch });
            });
            if (updates.length === 0) return { ok: false, message: 'مفيش أصناف بأسعار تتعدل' };
            var db = typeof getDb === 'function' ? getDb() : null;
            var online = typeof navigator === 'undefined' || navigator.onLine;
            if (db && online && typeof db.batch === 'function') {
                try {
                    var userRef = db.collection('users').doc(serial);
                    for (var i = 0; i < updates.length; i += 200) {
                        var batch = db.batch();
                        updates.slice(i, i + 200).forEach(function (u) {
                            batch.set(userRef.collection('warehouse_items').doc(u.id), u.patch, { merge: true });
                        });
                        await batch.commit();
                    }
                    return { ok: true, updated: updates.length, synced: true };
                } catch (err) {
                    console.warn('[WarehouseSync] Bulk price batch failed:', err);
                    return { ok: false, message: 'تعذر تعديل الأسعار — جرّب تاني' };
                }
            }
            return { ok: false, message: 'تعديل الأسعار الجماعي محتاج نت' };
        }

        // Shared photo gallery: unrelated to items. Upload/delete only from
        // the owner admin app; mobile/desktop view photos read-only.
        async function addPhoto(input) {
            var denied = requireAdmin('رفع الصور');
            if (denied) return denied;
            var serial = activeSerial || currentSerial();
            if (!serial) return { ok: false, message: 'سجّل الدخول بالسيريال الأول' };
            var photoData = String((input && input.photoData) || '');
            if (!photoData) return { ok: false, code: 'EMPTY_PHOTO', message: 'اختار صورة الأول' };
            var now = new Date().toISOString();
            var photo = {
                id: core.generateId('wh_photo'),
                photoData: photoData,
                caption: String((input && input.caption) || '').trim(),
                actor: String((input && input.actor) || '').trim(),
                device: deviceTag,
                createdAt: now,
                deleted: false
            };
            enqueueOp({
                opId: core.generateId('wh_op'),
                opType: 'add_photo',
                serial: serial,
                photo: photo,
                createdAt: now
            });
            emitState();
            var synced = await flushQueue();
            return { ok: true, photo: photo, synced: synced };
        }

        async function deletePhoto(photoId, actor) {
            var denied = requireAdmin('حذف الصور');
            if (denied) return denied;
            var serial = activeSerial || currentSerial();
            if (!serial) return { ok: false, message: 'سجّل الدخول بالسيريال الأول' };
            var now = new Date().toISOString();
            enqueueOp({
                opId: core.generateId('wh_op'),
                opType: 'delete_photo',
                serial: serial,
                photoId: String(photoId),
                deletedAt: now,
                actor: String(actor || '').trim(),
                device: deviceTag
            });
            emitState();
            var synced = await flushQueue();
            return { ok: true, synced: synced };
        }


        async function sendNotification(input) {
            var denied = requireAdmin('إرسال إشعار');
            if (denied) return denied;
            var serial = activeSerial || currentSerial();
            if (!serial) return { ok: false, message: 'سجّل الدخول بالسيريال الأول' };
            var title = String((input && input.title) || '').trim();
            var body = String((input && input.body) || '').trim();
            if (!title) return { ok: false, code: 'EMPTY_NOTIFICATION_TITLE', message: 'اكتب عنوان الإشعار الأول' };
            if (!body) return { ok: false, code: 'EMPTY_NOTIFICATION_BODY', message: 'اكتب نص الإشعار الأول' };
            var type = input && input.type === 'alert' ? 'alert' : 'owner_message';
            var notification = buildNotification({
                title: title,
                body: body,
                type: type,
                createdBy: String((input && input.actor) || 'صاحب المحل').trim() || 'صاحب المحل'
            });
            notification.dedupeKey = notification.id;
            var db = typeof getDb === 'function' ? getDb() : null;
            if (!db || (typeof navigator !== 'undefined' && !navigator.onLine)) {
                return { ok: false, code: 'OFFLINE', message: 'إرسال الإشعار محتاج نت عشان يوصل للأجهزة' };
            }
            try {
                await db.collection('users').doc(serial).collection('warehouse_notifications')
                    .doc(notification.id).set(notification);
                return { ok: true, notification: notification };
            } catch (err) {
                return { ok: false, message: 'تعذر إرسال الإشعار — تأكد من النت وحاول تاني' };
            }
        }

        function markNotificationRead(notificationId) {
            var serial = activeSerial || currentSerial();
            if (!serial || !notificationId) return { ok: false };
            var read = readNotificationIds(serial);
            read[String(notificationId)] = true;
            saveReadNotificationIds(serial, read);
            emitState();
            return { ok: true };
        }

        function markAllNotificationsRead() {
            var serial = activeSerial || currentSerial();
            if (!serial) return { ok: false };
            var read = readNotificationIds(serial);
            visibleNotifications(serial).forEach(function (n) { read[n.id] = true; });
            saveReadNotificationIds(serial, read);
            emitState();
            return { ok: true };
        }

        async function setDeviceName(name) {
            var clean = String(name || '').trim().slice(0, 60);
            if (!clean) return { ok: false, message: 'اكتب اسم الجهاز الأول' };
            var device = currentDevice ? core.sanitizeWarehouseDevice(currentDevice) : null;
            var firstName = deviceNeedsName || !device || !device.name;
            if (device && device.name === clean) {
                deviceNeedsName = false;
                return { ok: true, unchanged: true,
                    remaining: core.deviceRenameRemaining(device) };
            }
            if (!firstName && role !== 'admin' && !core.canRenameDevice(device)) {
                return { ok: false, code: 'RENAME_LIMIT',
                    message: 'خلصت مرات تغيير اسم الجهاز المسموحة (' + device.nameChangeLimit +
                        '). اطلب من صاحب المحل يسمح لك من لوحة التحكم، قسم الأجهزة المتصلة.' };
            }
            var count = device ? device.nameChangeCount : 0;
            if (!firstName && role !== 'admin') count += 1;
            safeSetLocalStorage(deviceStorageKey('name'), clean);
            deviceNeedsName = false;
            if (currentDevice) {
                currentDevice = Object.assign({}, currentDevice,
                    { name: clean, nameChangeCount: count });
                devicesMap[currentDevice.id] = currentDevice;
                cacheCurrentDevice(activeSerial);
            }
            var serial = activeSerial || currentSerial();
            var db = typeof getDb === 'function' ? getDb() : null;
            if (serial && db && currentDevice) {
                try {
                    await db.collection('users').doc(serial).collection('warehouse_devices')
                        .doc(currentDevice.id).set(
                            { name: clean, nameChangeCount: count }, { merge: true });
                } catch (e) {}
            }
            emitState();
            return { ok: true, nameChangeCount: count,
                remaining: currentDevice ? core.deviceRenameRemaining(currentDevice) : 2 };
        }

        async function setDeviceNameLimit(deviceId, limit) {
            var denied = requireAdmin('سماح تغيير اسم الجهاز');
            if (denied) return denied;
            var cleanLimit = Math.max(0, Math.min(99, Math.floor(Number(limit) || 0)));
            var serial = activeSerial || currentSerial();
            var db = typeof getDb === 'function' ? getDb() : null;
            if (!serial || !db) return { ok: false, message: 'تعذر الحفظ — تأكد من النت' };
            try {
                await db.collection('users').doc(serial).collection('warehouse_devices')
                    .doc(String(deviceId)).set({ nameChangeLimit: cleanLimit }, { merge: true });
                if (devicesMap[deviceId]) {
                    devicesMap[deviceId] = Object.assign({}, devicesMap[deviceId],
                        { nameChangeLimit: cleanLimit });
                    emitState();
                }
                return { ok: true, nameChangeLimit: cleanLimit };
            } catch (err) {
                return { ok: false, message: 'تعذر حفظ سماح تغيير الاسم — حاول تاني' };
            }
        }

        async function setShowCostValue(show) {
            var denied = requireAdmin('إظهار وإخفاء قيمة المخزن بالتكلفة');
            if (denied) return denied;
            var serial = activeSerial || currentSerial();
            if (!serial) return { ok: false, message: 'سجّل الدخول بالسيريال الأول' };
            var next = {
                showCostValue: Boolean(show),
                updatedAt: new Date().toISOString(),
                updatedBy: 'لوحة التحكم'
            };
            warehouseSettings = core.normalizeWarehouseSettings(next);
            emitState();
            var db = typeof getDb === 'function' ? getDb() : null;
            if (!db) return { ok: false, message: 'تعذر الحفظ — Firebase غير مهيأ' };
            try {
                await db.collection('users').doc(serial).collection('warehouse_settings')
                    .doc('config').set(next, { merge: true });
                return { ok: true, settings: warehouseSettings };
            } catch (err) {
                return { ok: false, message: 'تعذر حفظ الإعداد — تأكد من النت وحاول تاني' };
            }
        }

        async function setDeviceStatus(deviceId, status) {
            var denied = requireAdmin('موافقة الأجهزة');
            if (denied) return denied;
            if (['pending', 'approved', 'rejected'].indexOf(status) === -1) {
                return { ok: false, message: 'حالة جهاز غير صحيحة' };
            }
            var serial = activeSerial || currentSerial();
            var db = typeof getDb === 'function' ? getDb() : null;
            if (!serial || !db) return { ok: false, message: 'تعذر الحفظ — تأكد من النت' };
            var now = new Date().toISOString();
            var patch = {
                status: status,
                approvedAt: status === 'approved' ? now : null,
                approvedBy: status === 'approved' ? 'لوحة التحكم' : ''
            };
            try {
                await db.collection('users').doc(serial).collection('warehouse_devices')
                    .doc(String(deviceId)).set(patch, { merge: true });
                if (devicesMap[deviceId]) {
                    devicesMap[deviceId] = Object.assign({}, devicesMap[deviceId], patch);
                    emitState();
                }
                return { ok: true };
            } catch (err) {
                return { ok: false, message: 'تعذر حفظ حالة الجهاز — حاول تاني' };
            }
        }

        async function setDevicePermissions(deviceId, patch) {
            var denied = requireAdmin('صلاحيات الأجهزة');
            if (denied) return denied;
            var serial = activeSerial || currentSerial();
            var db = typeof getDb === 'function' ? getDb() : null;
            if (!serial || !db) return { ok: false, message: 'تعذر الحفظ — تأكد من النت' };
            var existing = devicesMap[deviceId];
            var permissions = core.sanitizeDevicePermissions(Object.assign(
                {}, existing ? existing.permissions : {}, patch || {}));
            try {
                await db.collection('users').doc(serial).collection('warehouse_devices')
                    .doc(String(deviceId)).set({ permissions: permissions }, { merge: true });
                if (existing) {
                    devicesMap[deviceId] = Object.assign({}, existing, { permissions: permissions });
                    emitState();
                }
                return { ok: true, permissions: permissions };
            } catch (err) {
                return { ok: false, message: 'تعذر حفظ الصلاحيات — حاول تاني' };
            }
        }


        async function addShortages(text) {
            var serial = activeSerial || currentSerial();
            if (!serial) return { ok:false, message:'سجّل الدخول بالسيريال الأول' };
            if (!accessApproved()) return { ok:false, message:'الجهاز ده لسه مستني موافقة صاحب المحل' };
            var lines = core.parseShortageLines(text);
            if (!lines.length) return { ok:false, message:'اكتب صنف ناقص واحد على الأقل، كل صنف في سطر' };
            var existing = mergedShortages(serial);
            var maxOrder = existing.reduce(function(m,i){return Math.max(m,Number(i.sortOrder||0));},0);
            var now = new Date().toISOString();
            var items = lines.map(function(line, idx){
                return core.sanitizeShortageItem({ text:line, sortOrder:maxOrder+idx+1,
                    createdByDeviceId: localDeviceId(), createdByName: actorName(),
                    createdByAppType: appType, createdAt: now, updatedAt: now }, now);
            });
            var notification = buildNotification({
                title: 'نواقص جديدة في المحل (' + items.length + ')',
                body: items.slice(0,10).map(function(i,idx){return (idx+1)+'. '+i.text;}).join('\n') +
                    (items.length>10 ? '\nوغيرهم '+(items.length-10)+' صنف — افتح النواقص وشوف الكل' : ''),
                type:'shortage', createdAt:now, createdBy:actorName(),
                dedupeKey:'shortage:'+items[0].id });
            notification.dedupeKey = 'shortage:' + items[0].id;
            enqueueOp({ opId:core.generateId('wh_op'), opType:'add_shortages', serial:serial,
                items:items, notification:notification, createdAt:now });
            emitState();
            var synced = await flushQueue();
            return { ok:true, added:items.length, items:items, synced:synced };
        }
        async function patchShortages(patches) {
            var serial = activeSerial || currentSerial();
            if (!serial) return { ok:false, message:'سجّل الدخول بالسيريال الأول' };
            if (!accessApproved()) return { ok:false, message:'الجهاز ده لسه مستني موافقة صاحب المحل' };
            enqueueOp({ opId:core.generateId('wh_op'), opType:'patch_shortages', serial:serial,
                patches:patches, createdAt:new Date().toISOString() });
            emitState();
            var synced = await flushQueue();
            return { ok:true, synced:synced };
        }
        async function toggleShortage(id, done) {
            var now = new Date().toISOString();
            return patchShortages([{ id:String(id), patch:{
                done:Boolean(done),
                doneByDeviceId: done ? localDeviceId() : '',
                doneByName: done ? actorName() : '',
                doneAt: done ? now : null, updatedAt:now } }]);
        }
        async function deleteShortage(id) {
            var denied = requireAdmin('حذف صنف من النواقص'); if (denied) return denied;
            var now = new Date().toISOString();
            return patchShortages([{ id:String(id), patch:{ deleted:true, deletedAt:now,
                deletedByName:actorName(), updatedAt:now } }]);
        }
        async function clearDoneShortages() {
            var denied = requireAdmin('مسح النواقص اللي اتجابت'); if (denied) return denied;
            var now = new Date().toISOString();
            var patches = mergedShortages(activeSerial || currentSerial())
                .filter(function(i){return i.done;})
                .map(function(i){return {id:i.id,patch:{deleted:true,deletedAt:now,deletedByName:actorName(),updatedAt:now}};});
            if (!patches.length) return { ok:false, message:'مفيش نواقص متعلم عليها إنها اتجابت' };
            var res = await patchShortages(patches);
            res.cleared = patches.length; return res;
        }
        async function moveShortage(id, dir) {
            var denied = requireAdmin('ترتيب النواقص'); if (denied) return denied;
            var list = mergedShortages(activeSerial || currentSerial()).filter(function(i){return !i.done;});
            var idx = list.findIndex(function(i){return i.id===String(id);});
            var other = idx + (dir === 'up' ? -1 : 1);
            if (idx < 0 || other < 0 || other >= list.length) return { ok:false, message:'الصنف ده في أول أو آخر القائمة' };
            var now = new Date().toISOString();
            return patchShortages([
                { id:list[idx].id, patch:{ sortOrder:Number(list[other].sortOrder||0), updatedAt:now } },
                { id:list[other].id, patch:{ sortOrder:Number(list[idx].sortOrder||0), updatedAt:now } }]);
        }
        async function markShortagesRead() {
            var serial = activeSerial || currentSerial();
            if (!serial || !accessApproved()) return { ok:false };
            var now = new Date().toISOString();
            var prev = cloudShortageReadsMap[localDeviceId()] || {};
            var rec = core.sanitizeShortageRead({ id:localDeviceId(), deviceId:localDeviceId(),
                deviceName:actorName(), appType:appType, lastReadAt:now,
                readCount:Number(prev.readCount||0)+1 }, now);
            cloudShortageReadsMap[rec.deviceId] = rec; emitState();
            var db = typeof getDb === 'function' ? getDb() : null;
            if (!db || (typeof navigator !== 'undefined' && !navigator.onLine)) return { ok:true, synced:false };
            try {
                await db.collection('users').doc(serial).collection('shared_shortage_reads')
                    .doc(rec.deviceId).set(rec, { merge:true });
                return { ok:true, synced:true };
            } catch (e) { return { ok:true, synced:false }; }
        }
        function getLastActor() {
            return localStorage.getItem(ACTOR_KEY) || '';
        }

        return {
            start: start,
            stop: stop,
            clearForLogout: clearForLogout,
            flushQueue: flushQueue,
            getState: getMergedState,
            getRole: function () { return role; },
            createItem: createItem,
            createItemsBatch: createItemsBatch,
            bulkAdjustPrices: bulkAdjustPrices,
            ensurePhotos: ensurePhotos,
            updateItem: updateItem,
            deleteItem: deleteItem,
            recordMovement: recordMovement,
            addPhoto: addPhoto,
            deletePhoto: deletePhoto,
            getLastActor: getLastActor,
            setDeviceName: setDeviceName,
            setShowCostValue: setShowCostValue,
            refreshSettingsAndDevice: refreshSettingsAndDevice,
            setDeviceStatus: setDeviceStatus,
            setDevicePermissions: setDevicePermissions,
            setDeviceNameLimit: setDeviceNameLimit,
            sendNotification: sendNotification,
            markNotificationRead: markNotificationRead,
            markAllNotificationsRead: markAllNotificationsRead,
            addShortages: addShortages,
            toggleShortage: toggleShortage,
            deleteShortage: deleteShortage,
            clearDoneShortages: clearDoneShortages,
            moveShortage: moveShortage,
            markShortagesRead: markShortagesRead,
            compressImageFile: compressImageFile
        };
    }

    global.BayanWarehouseSync = {
        createClient: createWarehouseSyncClient,
        compressImageFile: compressImageFile
    };
})(typeof window !== 'undefined' ? window : globalThis);
