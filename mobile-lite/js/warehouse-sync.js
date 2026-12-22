// Bayan Warehouse («مخزني») - Shared Firestore Real-Time Sync, Atomic Transactions & Offline Queue.
// Used identically by Bayan Mobile Lite AND Desktop Bayan POS.
// Data paths (completely isolated from users/{serial}/accounting):
//   - users/{serial}/warehouse_items/{itemId}
//   - users/{serial}/warehouse_movements/{moveId}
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
        var onStateChange = typeof config.onStateChange === 'function' ? config.onStateChange : function () {};
        var onSyncStatus = typeof config.onSyncStatus === 'function' ? config.onSyncStatus : function () {};
        var onConflict = typeof config.onConflict === 'function' ? config.onConflict : function () {};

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
        var cloudItemsMap = {};
        var cloudMovementsMap = {};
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
        }

        function loadLocalCache(serial) {
            cloudItemsMap = {};
            cloudMovementsMap = {};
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
        }

        function getMergedState() {
            var serial = activeSerial || currentSerial();
            var pending = pendingOpsFor(serial);
            var merged = core.applyPendingQueue(cloudItemsMap, cloudMovementsMap, pending);
            var itemsArr = Object.keys(merged.items).map(function (k) { return merged.items[k]; });
            var activeItems = itemsArr.filter(function (it) { return it && !it.deleted; });
            var movsArr = Object.keys(merged.movements).map(function (k) { return merged.movements[k]; });
            movsArr.sort(function (a, b) {
                return (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0);
            });
            return {
                serial: serial,
                itemsMap: merged.items,
                items: activeItems,
                allItems: itemsArr,
                movementsMap: merged.movements,
                movements: movsArr,
                pendingCount: pending.length,
                syncStatus: computeSyncStatus(pending.length)
            };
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

            if (op.opType === 'create_item') {
                var itemRef = itemsCol.doc(op.item.id);
                var initMov = op.initialMovement || null;
                var initMovRef = initMov ? movsCol.doc(initMov.id) : null;

                await db.runTransaction(async function (tx) {
                    var itemSnap = await tx.get(itemRef);
                    var movSnap = initMovRef ? await tx.get(initMovRef) : null;
                    if (itemSnap.exists) {
                        // Already created (idempotent retry)
                        if (initMovRef && movSnap && !movSnap.exists) {
                            tx.set(initMovRef, initMov);
                        }
                        return;
                    }
                    tx.set(itemRef, op.item);
                    if (initMovRef && initMov && (!movSnap || !movSnap.exists)) {
                        tx.set(initMovRef, initMov);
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

        function stop() {
            if (unsubItems) {
                try { unsubItems(); } catch (e) {}
                unsubItems = null;
            }
            if (unsubMovements) {
                try { unsubMovements(); } catch (e) {}
                unsubMovements = null;
            }
            isConnected = false;
        }

        function start(serialOverride) {
            var serial = String(serialOverride || currentSerial() || '').trim();
            if (!serial) {
                stop();
                activeSerial = '';
                cloudItemsMap = {};
                cloudMovementsMap = {};
                emitState();
                return;
            }

            if (activeSerial === serial && unsubItems && unsubMovements) {
                flushQueue();
                emitState();
                return;
            }

            stop();
            activeSerial = serial;
            loadLocalCache(serial);
            emitState();

            var db = typeof getDb === 'function' ? getDb() : null;
            if (!db) {
                lastError = 'Firebase غير مهيأ';
                emitState();
                return;
            }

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

            unsubMovements = userRef.collection('warehouse_movements').onSnapshot(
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

            if (!listenersAttached && typeof window !== 'undefined') {
                listenersAttached = true;
                window.addEventListener('online', function () {
                    flushQueue();
                });
                window.addEventListener('offline', function () {
                    emitState();
                });
            }

            flushQueue();
        }

        function clearForLogout(serialToClear) {
            stop();
            var serial = serialToClear || activeSerial;
            if (serial) {
                try {
                    localStorage.removeItem(cacheKey(serial, 'items'));
                    localStorage.removeItem(cacheKey(serial, 'movements'));
                } catch (e) {}
            }
            activeSerial = '';
            cloudItemsMap = {};
            cloudMovementsMap = {};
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
            updateItem: updateItem,
            deleteItem: deleteItem,
            recordMovement: recordMovement,
            getLastActor: getLastActor,
            compressImageFile: compressImageFile
        };
    }

    global.BayanWarehouseSync = {
        createClient: createWarehouseSyncClient,
        compressImageFile: compressImageFile
    };
})(typeof window !== 'undefined' ? window : globalThis);
