// ============================================================
//  Bayan Warehouse Admin («لوحة تحكم مخزني») — Standalone Owner App v1.0.0
//  Gated strictly by Serial + Owner PIN (SHA-256 hash).
//  The ONLY app with role:'admin' (add/edit/delete/in/adjust/prices).
// ============================================================
(function (global) {
    'use strict';

    var ADMIN_VERSION = '1.0.15';
    var UNITS = ['قطعة', 'كرتونة', 'كيس', 'علبة', 'زجاجة', 'كيلو', 'لتر', 'دستة', 'باكو', 'شوال'];
    var LS_SERIAL_KEY = 'bayan_wh_admin_serial_v1';
    var LS_PIN_HASH_PREFIX = 'bayan_wh_admin_pin_hash_';
    var LEGACY_PIN_KEY = 'mobile_cashier_pin_hash';

    var firebaseConfig = {
        apiKey: "AIzaSyAajiGNjaZLq60BWMXuimDsAV_cpG4_LTs",
        authDomain: "ehab-accounting.firebaseapp.com",
        projectId: "ehab-accounting",
        storageBucket: "ehab-accounting.firebasestorage.app",
        messagingSenderId: "492106610625",
        appId: "1:492106610625:web:89b5af9e0de6f145ca6140"
    };

    var db = null;
    try {
        if (typeof firebase !== 'undefined') {
            if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
            db = firebase.firestore();
            try { db.enablePersistence({ synchronizeTabs: true }).catch(function () {}); } catch (e) {}
        }
    } catch (err) {
        console.warn('[WarehouseAdmin] Firebase init note:', err);
    }

    var state = {
        unlocked: false,
        serial: '',
        authStep: 'login', // 'login' | 'setup_pin'
        activeTab: 'items', // 'items' | 'live' | 'reports' | 'photos' | 'quick'
        quickRows: [],
        quickFocus: null,
        quickSaving: false,
        searchQuery: '',
        sortBy: 'alpha',
        stockFilter: 'all',
        itemsLimit: 120,
        reportStart: '',
        reportEnd: '',
        logItemId: '',
        logType: 'all',
        logQuery: '',
        editingItemId: null,
        flashKey: '',
        notificationTitle: '',
        notificationBody: '',
        notificationType: 'owner_message',
        notificationSending: false,
        draftPhotoData: '',
        moveItemId: null,
        moveType: 'in', // 'in' | 'adjust'
        syncState: {
            items: [],
            allItems: [],
            itemsMap: {},
            movements: [],
            pendingCount: 0,
            syncStatus: { state: 'synced', label: 'متزامن لحظيًا ⚡', pendingCount: 0 }
        }
    };

    var syncClient = null;

    function core() { return global.BayanWarehouseCore; }

    function esc(s) {
        return String(s === null || s === undefined ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function fmtNum(n) {
        var num = Number(n || 0);
        return Number.isFinite(num) ? num.toLocaleString('ar-EG', { maximumFractionDigits: 2 }) : '0';
    }

    function fmtDateTime(iso) {
        if (!iso) return '';
        try {
            var d = new Date(iso);
            return d.toLocaleDateString('ar-EG', { month: 'short', day: 'numeric' }) + ' • ' +
                d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
        } catch (e) {
            return iso;
        }
    }

    function deviceLabel(tag) {
        if (tag === 'desktop') return '💻 كمبيوتر';
        if (tag === 'warehouse-admin') return '👑 لوحة التحكم';
        if (tag === 'muse') return '🤖 Muse';
        return '📱 موبايل';
    }

    function showToast(msg, type) {
        var host = document.getElementById('wa-toast-host');
        if (!host) return;
        var el = document.createElement('div');
        el.className = 'wa-toast ' + (type || 'info');
        el.textContent = msg;
        host.appendChild(el);
        setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 3800);
    }

    async function hashPin(pin) {
        var text = 'bayan-lite-cashier:' + String(pin || '').trim();
        if (global.crypto && global.crypto.subtle) {
            var data = new TextEncoder().encode(text);
            var digest = await global.crypto.subtle.digest('SHA-256', data);
            return Array.from(new Uint8Array(digest)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
        }
        var h = 0;
        for (var i = 0; i < text.length; i++) {
            h = ((h << 5) - h) + text.charCodeAt(i);
            h |= 0;
        }
        return 'fb_' + Math.abs(h).toString(16);
    }

    function getLocalPinHash(serial) {
        return localStorage.getItem(LS_PIN_HASH_PREFIX + serial) || localStorage.getItem(LEGACY_PIN_KEY) || '';
    }

    function saveLocalPinHash(serial, hash) {
        try {
            localStorage.setItem(LS_PIN_HASH_PREFIX + serial, hash);
            localStorage.setItem(LEGACY_PIN_KEY, hash);
        } catch (e) {}
    }

    async function verifySerialExists(serial) {
        if (!serial || serial.length < 3) return { ok: false, reason: 'invalid' };
        var activeDb = getDb();
        if (!activeDb || (typeof navigator !== 'undefined' && !navigator.onLine)) {
            // Allow offline unlock ONLY if this serial was previously unlocked on this device
            var saved = localStorage.getItem(LS_SERIAL_KEY) || localStorage.getItem('app_auth_serial');
            if (saved === serial && getLocalPinHash(serial)) return { ok: true, offline: true };
            return { ok: false, reason: 'offline' };
        }
        try {
            var userDoc = await activeDb.collection('users').doc(serial).get();
            if (userDoc.exists) return { ok: true };
            var accSnap = await activeDb.collection('users').doc(serial).collection('accounting').limit(1).get();
            if (!accSnap.empty) return { ok: true };
            var whSnap = await activeDb.collection('users').doc(serial).collection('warehouse_items').limit(1).get();
            if (!whSnap.empty) return { ok: true };
            return { ok: false, reason: 'not-found' };
        } catch (err) {
            console.warn('[WarehouseAdmin] Serial check error:', err);
            return { ok: false, reason: 'error' };
        }
    }

    async function fetchStoredPinHash(serial) {
        var activeDb = getDb();
        if (activeDb && (typeof navigator === 'undefined' || navigator.onLine)) {
            try {
                var metaSnap = await activeDb.collection('users').doc(serial)
                    .collection('warehouse_meta').doc('admin_auth').get();
                if (metaSnap.exists && metaSnap.data() && metaSnap.data().pinHash) {
                    var cloudHash = String(metaSnap.data().pinHash);
                    saveLocalPinHash(serial, cloudHash);
                    return cloudHash;
                }
            } catch (e) {
                console.warn('[WarehouseAdmin] PIN meta read note:', e);
            }
        }
        return getLocalPinHash(serial);
    }

    async function persistPinHash(serial, hash) {
        saveLocalPinHash(serial, hash);
        var activeDb = getDb();
        if (activeDb && (typeof navigator === 'undefined' || navigator.onLine)) {
            try {
                await activeDb.collection('users').doc(serial)
                    .collection('warehouse_meta').doc('admin_auth')
                    .set({ pinHash: hash, updatedAt: new Date().toISOString() }, { merge: true });
            } catch (e) {
                console.warn('[WarehouseAdmin] PIN meta cloud save note:', e);
            }
        }
    }

    function getDb() {
        return typeof global.__WA_TEST_DB === 'function' ? global.__WA_TEST_DB() : db;
    }

    function setAuthError(msg) {
        var el = document.getElementById('wa-auth-error');
        if (!el) return;
        if (msg) {
            el.textContent = msg;
            el.style.display = 'block';
        } else {
            el.textContent = '';
            el.style.display = 'none';
        }
    }

    async function submitAuth() {
        setAuthError('');
        var serialInput = document.getElementById('wa-login-serial');
        var pinInput = document.getElementById('wa-login-pin');
        var confirmInput = document.getElementById('wa-login-pin-confirm');

        var serial = String((serialInput && serialInput.value) || '').trim().toUpperCase();
        var pin = String((pinInput && pinInput.value) || '').trim();

        if (!serial || serial.length < 3) {
            setAuthError('اكتب كود السيريال الصح الأول');
            return;
        }
        if (!/^\d{4,6}$/.test(pin)) {
            setAuthError('رمز PIN لازم يكون من 4 إلى 6 أرقام');
            return;
        }

        var serialCheck = await verifySerialExists(serial);
        if (!serialCheck.ok) {
            if (serialCheck.reason === 'offline' || serialCheck.reason === 'error') {
                setAuthError('تعذر التحقق من السيريال دلوقتي — تأكد من النت وحاول تاني');
            } else {
                setAuthError('كود السيريال ده مش مسجل في السيرفر — تأكد منه');
            }
            return;
        }

        var storedHash = await fetchStoredPinHash(serial);
        var enteredHash = await hashPin(pin);

        // First time setting up Owner PIN for this serial
        if (!storedHash) {
            if (state.authStep !== 'setup_pin') {
                state.authStep = 'setup_pin';
                var wrap = document.getElementById('wa-login-pin-confirm-wrap');
                var sub = document.getElementById('wa-auth-subtitle');
                var btn = document.getElementById('wa-auth-submit-btn');
                if (wrap) wrap.style.display = 'flex';
                if (sub) sub.textContent = 'أول مرة تفتح لوحة التحكم للسيريال ده — أكّد رمز PIN صاحب المحل لحفظه وحماية المخزن.';
                if (btn) btn.innerHTML = '<i class="fa-solid fa-shield-check"></i><span>حفظ رمز PIN والدخول</span>';
                if (confirmInput) { confirmInput.value = ''; confirmInput.focus(); }
                return;
            }
            var confirmPin = String((confirmInput && confirmInput.value) || '').trim();
            if (confirmPin !== pin) {
                setAuthError('رمز التأكيد مش مطابق — اكتب نفس الرقم مرتين');
                return;
            }
            await persistPinHash(serial, enteredHash);
            unlockAdmin(serial);
            showToast('✅ تم تعيين رمز PIN وفتح لوحة تحكم مخزني', 'success');
            return;
        }

        // Verify against stored owner PIN hash
        if (enteredHash !== storedHash) {
            setAuthError('❌ رمز PIN غير صحيح — ممنوع الدخول بدون رمز صاحب المحل');
            if (pinInput) pinInput.value = '';
            return;
        }

        unlockAdmin(serial);
        showToast('✅ أهلاً بك في لوحة تحكم مخزني', 'success');
    }

    function unlockAdmin(serial) {
        state.unlocked = true;
        state.serial = serial;
        state.authStep = 'login';
        try { localStorage.setItem(LS_SERIAL_KEY, serial); } catch (e) {}

        var today = core().localDateStr(new Date());
        if (!state.reportStart) state.reportStart = today;
        if (!state.reportEnd) state.reportEnd = today;

        var gate = document.getElementById('wa-auth-gate');
        var shell = document.getElementById('wa-app-shell');
        if (gate) gate.style.display = 'none';
        if (shell) shell.style.display = 'flex';

        initAdminSyncClient();
        syncClient.start(serial);
        renderAdminShell();
    }

    function lockAdmin() {
        state.unlocked = false;
        if (global.BayanWarehouseNotificationsUI) global.BayanWarehouseNotificationsUI.close('admin');
        if (syncClient) syncClient.stop();

        var shell = document.getElementById('wa-app-shell');
        var gate = document.getElementById('wa-auth-gate');
        if (shell) {
            shell.innerHTML = '';
            shell.style.display = 'none';
        }
        if (gate) gate.style.display = 'flex';

        var pinInput = document.getElementById('wa-login-pin');
        var confirmWrap = document.getElementById('wa-login-pin-confirm-wrap');
        if (pinInput) pinInput.value = '';
        if (confirmWrap) confirmWrap.style.display = 'none';
        state.authStep = 'login';
        setAuthError('');
        showToast('🔒 تم قفل لوحة التحكم بنجاح', 'info');
    }

    function initAdminSyncClient() {
        if (syncClient) return syncClient;
        syncClient = global.BayanWarehouseSync.createClient({
            getDb: getDb,
            getSerial: function () { return state.serial; },
            deviceTag: 'warehouse-admin',
            role: 'admin',
            onStateChange: function (st) {
                state.syncState = st;
                checkLowStockAlerts(st);
                if (global.BayanWarehouseNotificationsUI) {
                    global.BayanWarehouseNotificationsUI.update('admin', st);
                }
                if (global.BayanSharedNotes) global.BayanSharedNotes.update('admin', st);
                if (state.unlocked) renderAdminShell();
            },
            onNotification: function (notification, st) {
                if (global.BayanWarehouseNotificationsUI) {
                    global.BayanWarehouseNotificationsUI.handleIncoming('admin', notification, st);
                }
            },
            onSyncStatus: function (syncStatus) {
                state.syncState.syncStatus = syncStatus;
                var el = document.getElementById('wa-sync-indicator');
                if (el) {
                    el.className = 'wa-brand-sub state-' + syncStatus.state;
                    var t = el.querySelector('.wa-sync-label');
                    if (t) t.textContent = syncStatus.label;
                }
            },
            onConflict: function (conflict) {
                showToast('⚠️ تنبيه مزامنة: ' + (conflict.message || ''), 'error');
            }
        });
        if (global.BayanWarehousePhotos) {
            global.BayanWarehousePhotos.attach('admin', syncClient, showToast, renderAdminShell);
        }
        if (global.BayanSharedNotes) {
            global.BayanSharedNotes.attach('admin', syncClient, {
                toast: showToast, state: state.syncState, admin: true,
                containerId: 'wa-notes-container'
            });
        }
        if (global.BayanWarehouseNotificationsUI) {
            global.BayanWarehouseNotificationsUI.attach('admin', syncClient, {
                iconUrl: 'icons/icon-192x192.png',
                toast: showToast,
                state: state.syncState
            });
        }
        return syncClient;
    }

    // ------------------------------------------------------------
    // Render Unlocked Admin Shell (Only runs when state.unlocked === true)
    // ------------------------------------------------------------
    function renderAdminShell() {
        if (!state.unlocked) return;
        var shell = document.getElementById('wa-app-shell');
        if (!shell) return;

        var st = state.syncState;
        var today = core().localDateStr(new Date());
        var rep = core().buildPeriodReport(st.items, st.movements, state.reportStart || today, state.reportEnd || today, today);
        var syncStatus = st.syncStatus || { state: 'synced', label: 'متزامن لحظيًا ⚡' };

        var html = '' +
            '<header class="wa-header"><div class="wa-header-inner">' +
            '  <div class="wa-brand">' +
            '    <div class="wa-brand-icon"><i class="fa-solid fa-warehouse"></i></div>' +
            '    <div>' +
            '      <div class="wa-brand-title">لوحة تحكم مخزني <span style="font-size:11px;color:#0f766e;background:#ccfbf1;padding:2px 7px;border-radius:999px;">صاحب المحل</span></div>' +
            '      <div id="wa-sync-indicator" class="wa-brand-sub state-' + esc(syncStatus.state) + '">' +
            '        <span class="wa-dot"></span><span class="wa-sync-label">' + esc(syncStatus.label) + '</span>' +
            '        <span>• 🔑 ' + esc(state.serial) + '</span>' +
            '      </div>' +
            '    </div>' +
            '  </div>' +
            '  <div class="wa-header-actions">' +
            (global.BayanWarehouseNotificationsUI
                ? global.BayanWarehouseNotificationsUI.renderBell('admin', st) : '') +
            '    <button type="button" class="wa-btn primary" onclick="window.BayanWarehouseAdmin.openItemModal(null)"><i class="fa-solid fa-plus"></i> صنف جديد</button>' +
            '    <button type="button" class="wa-btn" onclick="window.BayanWarehouseAdmin.openChangePinModal()"><i class="fa-solid fa-key"></i> تغيير PIN</button>' +
            '    <button type="button" class="wa-btn danger" onclick="window.BayanWarehouseAdmin.lockAdmin()"><i class="fa-solid fa-lock"></i> قفل</button>' +
            '  </div>' +
            '</div></header>' +

            '<div class="wa-container">' +
            // Top Summary KPIs
            '<div class="wa-kpi-grid">' +
            '  <div class="wa-kpi blue"><div class="wa-kpi-label"><i class="fa-solid fa-boxes-stacked"></i> إجمالي الأصناف</div><div class="wa-kpi-val">' + fmtNum(rep.totalItems) + '</div><div class="wa-kpi-sub">إجمالي القطع: ' + fmtNum(rep.totalPieces) + '</div></div>' +
            '  <div class="wa-kpi amber" style="cursor:pointer;" onclick="window.BayanWarehouseAdmin.jumpToAlerts()"><div class="wa-kpi-label"><i class="fa-solid fa-triangle-exclamation"></i> خلص أو قرب يخلص</div><div class="wa-kpi-val">' + fmtNum(rep.alertCount) + '</div><div class="wa-kpi-sub">خلصان: ' + fmtNum(rep.outOfStockCount) + ' • قليل: ' + fmtNum(rep.lowStockCount) + '</div></div>' +
            '  <div class="wa-kpi green"><div class="wa-kpi-label"><i class="fa-solid fa-arrow-down"></i> دخل / خرج النهاردة</div><div class="wa-kpi-val">+' + fmtNum(rep.todayIn) + ' / -' + fmtNum(rep.todayOut) + '</div><div class="wa-kpi-sub">وارد وصادر اليوم لحظيًا</div></div>' +
            '  <div class="wa-kpi"><div class="wa-kpi-label"><i class="fa-solid fa-coins"></i> قيمة المخزن بالتكلفة</div><div class="wa-kpi-val" style="font-size:16px;">' + (st.canViewCostValue === false ? '🔒 مخفية للخصوصية' : (rep.costPricedCount > 0 ? ('تكلفة: ' + fmtNum(rep.totalCostValue) + ' ج.م') : 'بدون أسعار بعد')) + '</div><div class="wa-kpi-sub">' + (rep.sellPricedCount > 0 ? ('سعر البيع: ' + fmtNum(rep.totalSellValue) + ' ج.م') : 'ضيف الأسعار في الأصناف') + '</div>' +
            '  <div style="margin-top:8px;" class="' + (state.flashKey === 'global-cost' ? 'wa-flash' : '') + '">' + checkRow(!(st.settings && st.settings.showCostValue === false), 'إظهار قيمة المخزن بالتكلفة على كل الأجهزة', '👁️ ظاهرة', '🙈 مخفية', 'window.BayanWarehouseAdmin.toggleCostValue()') + '</div></div>' +
            '</div>' +

            // Tabs
            '<div class="wa-tabs">' +
            '  <button type="button" class="wa-tab-btn ' + (state.activeTab === 'items' ? 'active' : '') + '" onclick="window.BayanWarehouseAdmin.setTab(\'items\')"><i class="fa-solid fa-boxes-stacked"></i><span>إدارة الأصناف</span></button>' +
            '  <button type="button" class="wa-tab-btn ' + (state.activeTab === 'live' ? 'active' : '') + '" onclick="window.BayanWarehouseAdmin.setTab(\'live\')"><i class="fa-solid fa-bolt"></i><span>المتابعة اللحظية</span></button>' +
            '  <button type="button" class="wa-tab-btn ' + (state.activeTab === 'reports' ? 'active' : '') + '" onclick="window.BayanWarehouseAdmin.setTab(\'reports\')"><i class="fa-solid fa-chart-column"></i><span>التقارير والسجل</span></button>' +
            '  <button type="button" class="wa-tab-btn ' + (state.activeTab === 'photos' ? 'active' : '') + '" onclick="window.BayanWarehouseAdmin.setTab(\'photos\')"><i class="fa-solid fa-images"></i><span>الصور</span></button>' +
            '  <button type="button" class="wa-tab-btn ' + (state.activeTab === 'quick' ? 'active' : '') + '" onclick="window.BayanWarehouseAdmin.setTab(\'quick\')"><i class="fa-solid fa-bolt"></i><span>إضافة سريعة</span></button>' +
            '  <button type="button" class="wa-tab-btn ' + (state.activeTab === 'devices' ? 'active' : '') + '" onclick="window.BayanWarehouseAdmin.setTab(\'devices\')"><i class="fa-solid fa-mobile-screen"></i><span>الأجهزة المتصلة' + ((st.devices || []).filter(function (d) { return d.status === 'pending'; }).length ? ' (' + (st.devices || []).filter(function (d) { return d.status === 'pending'; }).length + ' مستني موافقة)' : '') + '</span></button>' +
            '  <button type="button" class="wa-tab-btn ' + (state.activeTab === 'notifications' ? 'active' : '') + '" onclick="window.BayanWarehouseAdmin.setTab(\'notifications\')"><i class="fa-solid fa-bell"></i><span>إرسال إشعار' + (st.unreadNotificationCount ? ' (' + st.unreadNotificationCount + ' جديد)' : '') + '</span></button>' +
            '  <button type="button" class="wa-tab-btn ' + (state.activeTab === 'notes' ? 'active' : '') + '" onclick="window.BayanWarehouseAdmin.setTab(\'notes\')"><i class="fa-solid fa-note-sticky"></i><span>الملاحظات والنواقص' + ((st.shortages || []).filter(function (i) { return !i.done; }).length ? ' (' + (st.shortages || []).filter(function (i) { return !i.done; }).length + ' ناقص)' : '') + '</span></button>' +
            '  <button type="button" class="wa-tab-btn ' + (state.activeTab === 'storage' ? 'active' : '') + '" onclick="window.BayanWarehouseAdmin.setTab(\'storage\')"><i class="fa-solid fa-database"></i><span>مساحة السيرفر</span></button>' +
            '</div>';

        if (state.activeTab === 'items') {
            html += renderItemsTab(st);
        } else if (state.activeTab === 'live') {
            html += renderLiveTab(st);
        } else if (state.activeTab === 'quick') {
            html += renderQuickTab();
        } else if (state.activeTab === 'devices') {
            html += renderDevicesTab(st);
        } else if (state.activeTab === 'notifications') {
            html += renderNotificationsTab(st);
        } else if (state.activeTab === 'notes') {
            html += '<div id="wa-notes-container"></div>';
        } else if (state.activeTab === 'storage') {
            html += renderStorageTab(st);
        } else if (state.activeTab === 'photos') {
            initAdminSyncClient().ensurePhotos();
            html += global.BayanWarehousePhotos
                ? global.BayanWarehousePhotos.render('admin', st.photos)
                : '<div class="wa-card"><div class="wa-empty">الصور غير متاحة دلوقتي</div></div>';
        } else {
            html += renderReportsTab(st, rep);
        }

        html += '</div>';
        shell.innerHTML = html;
        if (state.activeTab === 'notes' && global.BayanSharedNotes) {
            global.BayanSharedNotes.renderInto('admin', 'wa-notes-container');
        }
        ensureModals();
    }

    function renderItemsTab(st) {
        var filtered = core().searchItems(st.items, state.searchQuery, state.sortBy, state.stockFilter);
        var outCount = st.items.filter(function (i) { return core().getStockStatus(i) === 'out'; }).length;
        var lowCount = st.items.filter(function (i) { var s = core().getStockStatus(i); return s === 'out' || s === 'low'; }).length;

        var html = '<div class="wa-toolbar">' +
            '<div class="wa-toolbar-row">' +
            '  <input type="text" id="wa-search-input" class="wa-input wa-search-box" placeholder="🔍 دوّر على صنف بالاسم (بحث عربي ذكي)..." value="' + esc(state.searchQuery) + '" oninput="window.BayanWarehouseAdmin.onSearch(this.value)">' +
            '  <button type="button" class="wa-btn" onclick="window.BayanWarehouseAdmin.toggleSort()"><i class="fa-solid fa-arrow-down-short-wide"></i> ' + (state.sortBy === 'alpha' ? 'أبجدي أ-ي' : 'الأقل رصيدًا') + '</button>' +
            '</div>' +
            '<div class="wa-toolbar-row">' +
            '  <button type="button" class="wa-btn ' + (state.stockFilter === 'all' ? 'active' : '') + '" onclick="window.BayanWarehouseAdmin.setFilter(\'all\')">الكل (' + st.items.length + ')</button>' +
            '  <button type="button" class="wa-btn ' + (state.stockFilter === 'low' ? 'active' : '') + '" onclick="window.BayanWarehouseAdmin.setFilter(\'low\')">⚠️ ناقص (' + lowCount + ')</button>' +
            '  <button type="button" class="wa-btn ' + (state.stockFilter === 'out' ? 'active' : '') + '" onclick="window.BayanWarehouseAdmin.setFilter(\'out\')">🔴 خلصان (' + outCount + ')</button>' +
            '</div>' +
            '<div class="wa-toolbar-row" style="flex-wrap:wrap;">' +
            '  <button type="button" class="wa-btn" onclick="window.BayanWarehouseAdmin.exportItemsCsv()">⬇️ تصدير المخزن Excel</button>' +
            '  <button type="button" class="wa-btn" onclick="window.BayanWarehouseAdmin.exportMovementsCsv()">⬇️ تصدير الحركات Excel</button>' +
            '  <button type="button" class="wa-btn" onclick="window.BayanWarehouseAdmin.printLabels()">🏷️ طباعة ملصقات</button>' +
            '  <button type="button" class="wa-btn" onclick="window.BayanWarehouseAdmin.enableLowStockAlerts()">🔔 تنبيه النواقص</button>' +
            '  <input type="number" id="wa-bulk-pct" class="wa-input" placeholder="نسبة % (مثلًا 10 أو -5)" style="width:170px;">' +
            '  <button type="button" class="wa-btn" onclick="window.BayanWarehouseAdmin.applyBulkPrices()">تعديل أسعار الكل بالنسبة</button>' +
            '</div></div>';

        html += '<div id="wa-items-grid" class="wa-items-grid">';
        if (filtered.length === 0) {
            html += '<div class="wa-card" style="grid-column:1/-1;"><div class="wa-empty">' +
                (st.items.length === 0 ? 'المخزن فاضي لسه — اضغط «+ صنف جديد» عشان تضيف أول صنف وتسمّع عند التليفون والكمبيوتر' : 'مفيش أصناف مطابقة للبحث ده') +
                '</div></div>';
        } else {
            filtered.slice(0, state.itemsLimit).forEach(function (it) {
                var status = core().getStockStatus(it);
                var badge = status === 'out'
                    ? 'خلصان (0 ' + esc(it.unit) + ')'
                    : (status === 'low' ? 'قرب يخلص: ' + fmtNum(it.quantity) + ' ' + esc(it.unit) : fmtNum(it.quantity) + ' ' + esc(it.unit));
                var thumb = it.photoData ? '<img loading="lazy" src="' + esc(it.photoData) + '" alt="">' : '<i class="fa-solid fa-box"></i>';
                var prices = '';
                if (it.wholesalePrice !== null && it.wholesalePrice !== undefined) prices += '<span>جملة: ' + fmtNum(it.wholesalePrice) + ' ج.م</span>';
                if (it.retailPrice !== null && it.retailPrice !== undefined) prices += '<span>قطاعي: ' + fmtNum(it.retailPrice) + ' ج.م</span>';
                if (it.wholesalePrice == null && it.retailPrice == null && it.sellPrice !== null && it.sellPrice !== undefined) prices += '<span>بيع: ' + fmtNum(it.sellPrice) + ' ج.م</span>';
                if (it.costPrice !== null && it.costPrice !== undefined) prices += '<span>تكلفة: ' + fmtNum(it.costPrice) + ' ج.م</span>';

                html += '<div class="wa-item-card status-' + status + '">' +
                    '<div class="wa-item-top">' +
                    '  <div class="wa-thumb" onclick="window.BayanWarehouseAdmin.openLightbox(\'' + esc(it.id) + '\')" title="تكبير الصورة">' + thumb + '</div>' +
                    '  <div style="flex:1;min-width:0;">' +
                    '    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">' +
                    '      <strong style="font-size:15px;white-space:normal;word-break:break-word;line-height:1.4;">' + esc(it.name) + '</strong>' +
                    '      <span class="wa-badge ' + status + '">' + badge + '</span>' +
                    '    </div>' +
                    '    <div style="display:flex;gap:10px;flex-wrap:wrap;font-size:12px;color:#64748b;margin-top:5px;font-weight:700;">' +
                    '      <span>الوحدة: ' + esc(it.unit) + '</span>' + prices +
                    '    </div>' +
                    (it.notes ? '    <div style="font-size:12.5px;color:#475569;margin-top:4px;font-weight:700;">📝 ' + esc(it.notes) + '</div>' : '') +
                    '  </div>' +
                    '</div>' +
                    '<div class="wa-item-actions">' +
                    '  <button type="button" class="wa-btn in" onclick="window.BayanWarehouseAdmin.openMoveModal(\'' + esc(it.id) + '\', \'in\')"><i class="fa-solid fa-arrow-down"></i> وارد</button>' +
                    '  <button type="button" class="wa-btn adjust" onclick="window.BayanWarehouseAdmin.openMoveModal(\'' + esc(it.id) + '\', \'adjust\')"><i class="fa-solid fa-scale-balanced"></i> جرد</button>' +
                    '  <button type="button" class="wa-btn" title="تعديل الصنف والأسعار" onclick="window.BayanWarehouseAdmin.openItemModal(\'' + esc(it.id) + '\')"><i class="fa-solid fa-pen"></i></button>' +
                    '  <button type="button" class="wa-btn danger" title="حذف الصنف" onclick="window.BayanWarehouseAdmin.confirmDeleteItem(\'' + esc(it.id) + '\')"><i class="fa-solid fa-trash"></i></button>' +
                    '</div></div>';
            });
            if (filtered.length > state.itemsLimit) {
                html += '<button type="button" class="wa-btn" style="grid-column:1/-1;justify-content:center;" onclick="window.BayanWarehouseAdmin.showMoreItems()">عرض المزيد (' + (filtered.length - state.itemsLimit) + ' صنف كمان)</button>';
            }
        }
        html += '</div>';
        return html;
    }

    function showMoreItems() { state.itemsLimit += 120; renderAdminShell(); }


    function checkRow(on, label, onWord, offWord, onclick) {
        return '<button type="button" class="wa-check-row ' + (on ? 'on' : 'off') + '" role="checkbox" aria-checked="' + (on ? 'true' : 'false') + '" onclick="' + onclick + '">' +
            '<span class="wa-check-box">' + (on ? '✓' : '') + '</span>' +
            '<span class="wa-check-label">' + label + '</span>' +
            '<span class="wa-state-pill ' + (on ? 'on' : 'off') + '">' + (on ? onWord : offWord) + '</span></button>';
    }
    function flash(key) {
        state.flashKey = key;
        setTimeout(function () { if (state.flashKey === key) { state.flashKey = ''; } }, 3400);
    }

    function renderStorageTab(st) {
        var usage = core().estimateStorageUsage([
            { key: 'items', label: '📦 الأصناف', docs: st.allItems || st.items || [] },
            { key: 'movements', label: '🔄 الحركات', docs: st.movements || [] },
            { key: 'devices', label: '📱 الأجهزة', docs: st.devices || [] },
            { key: 'notifications', label: '🔔 الإشعارات', docs: st.notifications || [] },
            { key: 'shortages', label: '🧾 النواقص وقراءتها', docs: (st.shortages || []).concat(st.shortageReads || []) },
            { key: 'settings', label: '⚙️ الإعدادات', docs: st.settings ? [st.settings] : [] }
        ]);
        var pct = usage.percent;
        var pctText = pct < 0.01 && usage.totalBytes > 0 ? 'أقل من ٠٫٠١٪' : pct.toFixed(2) + '٪';
        var barWidth = Math.max(pct, usage.totalBytes > 0 ? 0.5 : 0);
        var html = '<div class="wa-card"><div class="wa-card-title"><span>🗄️ مساحة السيرفر</span>' +
            '<button type="button" class="wa-btn" onclick="window.BayanWarehouseAdmin.setTab(\'storage\')">🔄 تحديث</button></div>' +
            '<div style="font-size:26px;font-weight:800;margin:6px 0;">' + esc(core().formatBytes(usage.totalBytes)) + '</div>' +
            '<div style="opacity:.85;margin-bottom:8px;">مستخدمة من ١ جيجا مجانية (' + pctText + ') — ' + fmtNum(usage.totalDocs) + ' مستند</div>' +
            '<div style="height:14px;border-radius:8px;background:rgba(127,127,127,.25);overflow:hidden;margin-bottom:14px;">' +
            '<div style="height:100%;width:' + barWidth + '%;background:#16a34a;border-radius:8px;"></div></div>';
        usage.groups.forEach(function (g) {
            html += '<div style="display:flex;justify-content:space-between;gap:10px;padding:8px 2px;border-top:1px solid rgba(127,127,127,.25);">' +
                '<span>' + esc(g.label) + ' (' + fmtNum(g.count) + ' مستند)</span>' +
                '<strong>' + esc(core().formatBytes(g.bytes)) + '</strong></div>';
        });
        html += '<div style="margin-top:12px;opacity:.85;line-height:1.7;">ده رقم تقريبي محسوب من حجم البيانات المحملة في اللوحة، والرقم الرسمي الدقيق بيظهر في لوحة Firebase نفسها.</div></div>';
        return html;
    }

    function renderDevicesTab(st) {
        var devices = st.devices || [];
        var onlineCount = devices.filter(function (d) { return core().isDeviceOnline(d); }).length;
        var pendingCount = devices.filter(function (d) { return d.status === 'pending'; }).length;
        var html = '<div class="wa-card"><div class="wa-card-title"><span>📱 الأجهزة المتصلة (' + devices.length + ')</span>' +
            '<span style="font-size:12px;">متصل دلوقتي: ' + onlineCount + ' • مستني موافقة: ' + pendingCount + '</span></div>' +
            '<div style="line-height:1.9;margin-bottom:12px;">الجهاز الجديد ما يقدرش يشوف بيانات المخزن غير لما توافق عليه من هنا. ' +
            'صلاحية «قيمة المخزن بالتكلفة» لو مقفولة من الزرار اللي فوق تبقى مخفية عن الكل، ولو مفتوحة تقدر تخفيها عن جهاز بعينه من هنا.</div>';
        if (devices.length === 0) {
            html += '<div class="wa-empty">لسه مفيش أجهزة مسجلة — أي جهاز يفتح البرنامج بعد التحديث هيظهر هنا</div>';
        }
        devices.forEach(function (d) {
            var online = core().isDeviceOnline(d);
            var typeLabel = d.appType === 'admin' ? '👑 لوحة التحكم' : (d.appType === 'desktop' ? '💻 كمبيوتر' : '📱 موبايل');
            var statusBadge = d.status === 'approved'
                ? '<span class="wa-status-badge approved">✅ مقبول</span>'
                : (d.status === 'rejected'
                    ? '<span class="wa-status-badge rejected">⛔ مرفوض / موقوف</span>'
                    : '<span class="wa-status-badge pending">⏳ مستني موافقة</span>');
            var perms = d.permissions || {};
            html += '<div class="wa-mov-row' + (state.flashKey === 'device-' + d.id ? ' wa-flash' : '') + '"><div class="wa-mov-top">' +
                '<strong>' + esc(d.name || 'جهاز بدون اسم') + '</strong>' +
                '<span class="wa-badge ' + (online ? 'ok' : 'low') + '">' + (online ? '🟢 متصل دلوقتي' : '⚪ مش متصل') + '</span></div>' +
                '<div class="wa-mov-meta"><span>' + typeLabel + '</span>' + statusBadge +
                '<span>آخر ظهور: ' + esc(fmtDateTime(d.lastSeenAt)) + '</span></div>';
            if (d.appType !== 'admin') {
                html += '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">';
                if (d.status === 'pending') {
                    html += '<button type="button" class="wa-btn approve" onclick="window.BayanWarehouseAdmin.setDeviceStatus(\'' + esc(d.id) + '\',\'approved\')">✅ موافقة على الجهاز</button>' +
                        '<button type="button" class="wa-btn reject" onclick="window.BayanWarehouseAdmin.setDeviceStatus(\'' + esc(d.id) + '\',\'rejected\')">⛔ رفض الجهاز</button>';
                } else if (d.status === 'approved') {
                    html += '<button type="button" class="wa-btn reject" onclick="window.BayanWarehouseAdmin.setDeviceStatus(\'' + esc(d.id) + '\',\'rejected\')">⛔ إيقاف الجهاز</button>';
                } else {
                    html += '<button type="button" class="wa-btn reapprove" onclick="window.BayanWarehouseAdmin.setDeviceStatus(\'' + esc(d.id) + '\',\'approved\')">🔄 إعادة قبول الجهاز</button>';
                }
                html += '</div><div class="wa-perm-list">' +
                    checkRow(perms.viewCostValue !== false, 'عرض قيمة المخزن بالتكلفة للجهاز ده', 'مفعّل', 'مش مفعّل',
                        'window.BayanWarehouseAdmin.toggleDevicePermission(\'' + esc(d.id) + '\',\'viewCostValue\')') +
                    checkRow(perms.withdraw !== false, 'السحب من المخزن من الجهاز ده', 'مفعّل', 'مش مفعّل',
                        'window.BayanWarehouseAdmin.toggleDevicePermission(\'' + esc(d.id) + '\',\'withdraw\')') +
                    '</div>' +
                    (st.settings && st.settings.showCostValue === false
                        ? '<div style="margin-top:6px;font-weight:800;">🙈 ملحوظة: الإظهار العام مقفول من فوق، فالقيمة مخفية عن الكل مهما كانت علامة الصح هنا.</div>' : '') +
                    '<div style="margin-top:12px;border-top:1px solid rgba(127,127,127,.25);padding-top:10px;">' +
                    '<div style="font-weight:900;line-height:1.8;">✏️ تغيير اسم الجهاز: غيّر ' +
                    (d.nameChangeCount || 0) + ' مرة من ' +
                    (d.nameChangeLimit === undefined ? 2 : d.nameChangeLimit) + ' مسموحة</div>' +
                    '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:6px;">' +
                    '<label style="font-weight:800;">العدد المسموح الكلي</label>' +
                    '<input type="number" min="0" max="99" step="1" id="wa-rename-limit-' + esc(d.id) +
                    '" class="wa-input" style="width:90px;" value="' +
                    (d.nameChangeLimit === undefined ? 2 : d.nameChangeLimit) + '">' +
                    '<button type="button" class="wa-btn" onclick="window.BayanWarehouseAdmin.saveDeviceNameLimit(\'' +
                    esc(d.id) + '\')">💾 حفظ السماح</button></div>' +
                    '<div style="opacity:.85;line-height:1.8;">الجهاز يقدر يغير اسمه مرتين بس، وبعد كده تزود العدد من هنا عشان تسمح له تاني.</div></div>';
            }
            html += '</div>';
        });
        return html + '</div>';
    }

    function renderNotificationsTab(st) {
        var approvedCount = (st.devices || []).filter(function (d) {
            return d.status === 'approved' && d.appType !== 'admin';
        }).length;
        var html = '<div class="wa-card"><div class="wa-card-title"><span>🔔 إرسال إشعار لكل الأجهزة المقبولة</span>' +
            '<span style="font-size:12px;">أجهزة مقبولة غير اللوحة: ' + approvedCount + '</span></div>' +
            '<div style="background:#fffbeb;border:1px solid #fde68a;color:#92400e;border-radius:12px;padding:10px 12px;line-height:1.9;font-weight:700;margin-bottom:12px;">' +
            'الإشعار هيوصل لحظياً للأجهزة المقبولة وهي فاتحة البرنامج أو سايباه في الخلفية، وهيظهر في الجرس جوه البرنامج وإشعار متصفح باللوجو لو الإذن مفعّل. ' +
            'الجهاز المستني أو الموقوف مش هيستقبل، وجهاز اللوحة اللي بعت مش هيستقبل إشعاره هو. ' +
            'الإشعار والتطبيق مقفول خالص والإشعار اليومي المجدول لسه محتاجين سيرفر إشعارات خارجي ما اتنشرش.</div>' +
            '<div class="wa-field"><label>نوع الإشعار</label>' +
            '<select id="wa-notif-type" class="wa-select" onchange="window.BayanWarehouseAdmin.onNotificationInput(\'type\', this.value)">' +
            '<option value="owner_message"' + (state.notificationType === 'owner_message' ? ' selected' : '') + '>👑 رسالة من صاحب المحل</option>' +
            '<option value="alert"' + (state.notificationType === 'alert' ? ' selected' : '') + '>⚠️ تنبيه</option>' +
            '</select></div>' +
            '<div class="wa-field"><label>عنوان الإشعار *</label>' +
            '<input type="text" id="wa-notif-title" class="wa-input" maxlength="160" placeholder="مثال: وصلت بضاعة جديدة" value="' +
            esc(state.notificationTitle) + '" oninput="window.BayanWarehouseAdmin.onNotificationInput(\'title\', this.value)"></div>' +
            '<div class="wa-field"><label>نص الإشعار *</label>' +
            '<textarea id="wa-notif-body" class="wa-input" rows="4" maxlength="1000" placeholder="اكتب الرسالة اللي عايزها توصل لكل الأجهزة المقبولة" ' +
            'oninput="window.BayanWarehouseAdmin.onNotificationInput(\'body\', this.value)">' + esc(state.notificationBody) + '</textarea></div>' +
            '<button type="button" class="wa-btn primary wa-btn-full" ' + (state.notificationSending ? 'disabled' : '') +
            ' onclick="window.BayanWarehouseAdmin.submitNotification()">' +
            (state.notificationSending ? '⏳ جاري الإرسال...' : '🔔 إرسال الإشعار دلوقتي') + '</button>' +
            '<div style="line-height:1.9;margin-top:12px;font-weight:700;">كمان لما تضيف منتج جديد من اللوحة، هيتبعت تلقائياً إشعار «منتج جديد في المخزن: اسم الصنف».</div>' +
            '</div>';
        var list = st.notifications || [];
        html += '<div class="wa-card"><div class="wa-card-title"><span>إشعارات وصلت للوحة دي</span>' +
            '<span style="font-size:12px;">غير مقروء: ' + (st.unreadNotificationCount || 0) + '</span></div>';
        if (!list.length) {
            html += '<div class="wa-empty">مفيش إشعارات وصلت للوحة دي لسه — الإشعارات اللي تبعتها من هنا مش هتظهر عندك، هتوصل لباقي الأجهزة المقبولة</div>';
        } else {
            html += '<div class="wa-mov-list">' + list.map(function (n) {
                return '<div class="wa-mov-row"><div class="wa-mov-top"><strong>' + esc(n.title) + '</strong>' +
                    '<span class="wa-badge ' + (n.read ? 'ok' : 'low') + '">' + (n.read ? '✓ مقروء' : '● جديد') + '</span></div>' +
                    '<div style="line-height:1.8;">' + esc(n.body) + '</div>' +
                    '<div class="wa-mov-meta"><span>' + esc(core().notificationTypeLabel(n.type)) + '</span><span>' +
                    esc(fmtDateTime(n.createdAt)) + '</span><span>من ' + esc(n.createdBy) + '</span></div></div>';
            }).join('') + '</div>';
        }
        return html + '</div>';
    }

    function onNotificationInput(field, value) {
        if (field === 'title') state.notificationTitle = value;
        if (field === 'body') state.notificationBody = value;
        if (field === 'type') state.notificationType = value === 'alert' ? 'alert' : 'owner_message';
    }

    async function submitNotification() {
        if (state.notificationSending) return;
        state.notificationSending = true;
        renderAdminShell();
        var res = await initAdminSyncClient().sendNotification({
            title: state.notificationTitle,
            body: state.notificationBody,
            type: state.notificationType,
            actor: 'صاحب المحل'
        });
        state.notificationSending = false;
        if (res.ok) {
            state.notificationTitle = '';
            state.notificationBody = '';
            showToast('✅ اتبعت الإشعار للأجهزة المقبولة المفتوحة أو اللي في الخلفية', 'success');
        } else {
            showToast('⚠️ ' + (res.message || 'تعذر إرسال الإشعار'), 'error');
        }
        renderAdminShell();
    }

    async function toggleCostValue() {
        var show = !(state.syncState.settings && state.syncState.settings.showCostValue === false);
        var res = await initAdminSyncClient().setShowCostValue(!show);
        showToast(res.ok
            ? (show ? '🙈 اتخفت قيمة المخزن بالتكلفة عن كل الأجهزة' : '👁️ بقت قيمة المخزن بالتكلفة ظاهرة على كل الأجهزة')
            : ('⚠️ ' + (res.message || 'تعذر حفظ الإعداد')), res.ok ? 'success' : 'error');
        if (res.ok) flash('global-cost');
        renderAdminShell();
    }

    async function setDeviceStatus(deviceId, status) {
        var res = await initAdminSyncClient().setDeviceStatus(deviceId, status);
        showToast(res.ok
            ? (status === 'approved' ? '✅ اتوافق على الجهاز وهيقدر يشوف المخزن' : '⛔ اتوقف الجهاز ومش هيشوف بيانات المخزن')
            : ('⚠️ ' + (res.message || 'تعذر الحفظ')), res.ok ? 'success' : 'error');
        if (res.ok) flash('device-' + deviceId);
        renderAdminShell();
    }

    async function toggleDevicePermission(deviceId, field) {
        var device = (state.syncState.devices || []).find(function (d) { return d.id === deviceId; });
        if (!device) return;
        var patch = {};
        patch[field] = !(device.permissions && device.permissions[field] !== false);
        var res = await initAdminSyncClient().setDevicePermissions(deviceId, patch);
        showToast(res.ok ? (patch[field] ? '✅ اتفعّلت الصلاحية وبقى جنبها علامة صح' : '⛔ اتلغت الصلاحية واتشالت علامة الصح') : ('⚠️ ' + (res.message || 'تعذر الحفظ')),
            res.ok ? 'success' : 'error');
        if (res.ok) flash('device-' + deviceId);
        renderAdminShell();
    }

    async function saveDeviceNameLimit(deviceId) {
        var input = document.getElementById('wa-rename-limit-' + deviceId);
        var limit = input ? Number(input.value) : 2;
        var res = await initAdminSyncClient().setDeviceNameLimit(deviceId, limit);
        showToast(res.ok
            ? '✅ اتحفظ السماح: الجهاز يقدر يغير اسمه ' + res.nameChangeLimit + ' مرة إجمالاً'
            : ('⚠️ ' + (res.message || 'تعذر الحفظ')), res.ok ? 'success' : 'error');
        if (res.ok) flash('device-' + deviceId);
        renderAdminShell();
    }

    function renderLiveTab(st) {
        var alertItems = core().searchItems(st.items, '', 'low_stock', 'low');
        var recent = st.movements.slice(0, 50);
        var html = '';

        if (alertItems.length > 0) {
            html += '<div class="wa-card"><div class="wa-card-title"><span>🚨 أصناف خلصت أو قربت تخلص (' + alertItems.length + ')</span></div>' +
                '<div class="wa-mov-list">' +
                alertItems.slice(0, 12).map(function (it) {
                    var s = core().getStockStatus(it);
                    return '<div class="wa-mov-row"><div class="wa-mov-top">' +
                        '<strong>' + esc(it.name) + '</strong>' +
                        '<div style="display:flex;gap:8px;align-items:center;">' +
                        '<span class="wa-badge ' + s + '">' + (s === 'out' ? 'خلصان (0)' : fmtNum(it.quantity) + ' ' + esc(it.unit)) + '</span>' +
                        '<button type="button" class="wa-btn in" style="padding:5px 10px;font-size:12px;" onclick="window.BayanWarehouseAdmin.openMoveModal(\'' + esc(it.id) + '\', \'in\')">+ وارد</button>' +
                        '</div></div></div>';
                }).join('') +
                '</div></div>';
        }

        html += '<div class="wa-card"><div class="wa-card-title"><span>⚡ متابعة كل الحركات لحظة بلحظة</span><span style="font-size:12px;color:#64748b;">آخر ' + recent.length + ' حركة</span></div>';
        if (recent.length === 0) {
            html += '<div class="wa-empty">لسه مفيش حركات دخول أو خروج متسجلة</div>';
        } else {
            html += '<div class="wa-mov-list">' + recent.map(renderMovementRow).join('') + '</div>';
        }
        html += '</div>';
        return html;
    }

    function renderReportsTab(st, rep) {
        var filteredMovs = core().filterMovements(st.movements, {
            itemId: state.logItemId,
            type: state.logType,
            startDate: state.reportStart,
            endDate: state.reportEnd,
            query: state.logQuery
        });

        var html = '<div class="wa-kpi-grid">' +
            '<div class="wa-kpi red"><div class="wa-kpi-label">اتسحب النهاردة</div><div class="wa-kpi-val">' + fmtNum(rep.todayOut) + '</div><div class="wa-kpi-sub">وارد النهاردة: ' + fmtNum(rep.todayIn) + '</div></div>' +
            '<div class="wa-kpi amber"><div class="wa-kpi-label">اتسحب الأسبوع ده</div><div class="wa-kpi-val">' + fmtNum(rep.weekOut) + '</div><div class="wa-kpi-sub">وارد الأسبوع: ' + fmtNum(rep.weekIn) + '</div></div>' +
            '<div class="wa-kpi green"><div class="wa-kpi-label">دخل في الفترة المختارة</div><div class="wa-kpi-val">+' + fmtNum(rep.periodIn) + '</div><div class="wa-kpi-sub">' + esc(rep.startDate) + ' ⬅ ' + esc(rep.endDate) + '</div></div>' +
            '<div class="wa-kpi red"><div class="wa-kpi-label">خرج في الفترة المختارة</div><div class="wa-kpi-val">-' + fmtNum(rep.periodOut) + '</div><div class="wa-kpi-sub">إجمالي حركات الفترة: ' + fmtNum(rep.periodMovementCount) + '</div></div>' +
            '</div>';

        html += '<div class="wa-card"><div class="wa-card-title"><span>📅 اختيار الفترة الزمنية</span>' +
            '<label style="font-weight:800;">الفترة الزمنية ' +
            '<select class="wa-select" style="width:auto;display:inline-block;" onchange="window.BayanWarehouseAdmin.setPreset(this.value)">' +
            core().PERIOD_PRESETS.map(function (pr) {
                return '<option value="' + pr.key + '" ' + ((state.reportPreset || 'today') === pr.key ? 'selected' : '') + '>' + pr.label + '</option>';
            }).join('') +
            '</select></label></div>' +
            '<div class="wa-grid-2">' +
            '<div class="wa-field"><label>من تاريخ</label><input type="date" class="wa-input" value="' + esc(state.reportStart) + '" onchange="window.BayanWarehouseAdmin.setRange(this.value, null)"></div>' +
            '<div class="wa-field"><label>إلى تاريخ</label><input type="date" class="wa-input" value="' + esc(state.reportEnd) + '" onchange="window.BayanWarehouseAdmin.setRange(null, this.value)"></div>' +
            '</div>' +
            '<div class="wa-table-wrap"><table class="wa-table"><thead><tr><th>الصنف</th><th>دخل في الفترة</th><th>خرج في الفترة</th><th>الرصيد الحالي</th></tr></thead><tbody>' +
            (rep.perItem.length === 0
                ? '<tr><td colspan="4" class="wa-empty">مفيش بيانات بعد</td></tr>'
                : rep.perItem.map(function (r) {
                    return '<tr><td>' + esc(r.name) + '</td><td style="color:#059669;font-weight:800;">+' + fmtNum(r.inQty) + '</td><td style="color:#dc2626;font-weight:800;">-' + fmtNum(r.outQty) + '</td><td>' + fmtNum(r.currentQty) + ' ' + esc(r.unit) + '</td></tr>';
                }).join('')) +
            '</tbody></table></div></div>';

        html += '<div class="wa-card"><div class="wa-card-title"><span>📜 سجل الحركة القابل للفلترة (' + filteredMovs.length + ')</span></div>' +
            '<div class="wa-grid-2">' +
            '<div class="wa-field"><label>الصنف</label><select class="wa-select" onchange="window.BayanWarehouseAdmin.setLogFilter(\'item\', this.value)">' +
            '<option value="">كل الأصناف</option>' +
            st.allItems.map(function (it) {
                return '<option value="' + esc(it.id) + '" ' + (state.logItemId === it.id ? 'selected' : '') + '>' + esc(it.name) + (it.deleted ? ' (محذوف)' : '') + '</option>';
            }).join('') +
            '</select></div>' +
            '<div class="wa-field"><label>نوع الحركة</label><select class="wa-select" onchange="window.BayanWarehouseAdmin.setLogFilter(\'type\', this.value)">' +
            '<option value="all" ' + (state.logType === 'all' ? 'selected' : '') + '>الكل</option>' +
            '<option value="in" ' + (state.logType === 'in' ? 'selected' : '') + '>وارد فقط</option>' +
            '<option value="out" ' + (state.logType === 'out' ? 'selected' : '') + '>صادر / سحب فقط</option>' +
            '<option value="adjust" ' + (state.logType === 'adjust' ? 'selected' : '') + '>تسوية جرد</option>' +
            '</select></div></div>' +
            (filteredMovs.length === 0
                ? '<div class="wa-empty">مفيش حركات مطابقة للفلتر ده</div>'
                : '<div class="wa-mov-list">' + filteredMovs.slice(0, 150).map(renderMovementRow).join('') + '</div>') +
            '</div>';

        return html;
    }

    function renderMovementRow(m) {
        var cls = m.type === 'in' ? 'ok' : (m.type === 'out' ? 'out' : 'low');
        var lbl = m.type === 'in'
            ? ('+' + fmtNum(m.quantity) + ' وارد')
            : (m.type === 'out'
                ? ('-' + fmtNum(m.quantity) + ' سحب')
                : ('تسوية (' + (m.delta >= 0 ? '+' : '') + fmtNum(m.delta) + ')'));

        return '<div class="wa-mov-row">' +
            '<div class="wa-mov-top"><strong>' + esc(m.itemName) + '</strong><span class="wa-badge ' + cls + '">' + lbl + '</span></div>' +
            '<div class="wa-mov-meta">' +
            '  <span>👤 ' + esc(m.actor || 'غير محدد') + '</span>' +
            '  <span>📊 ' + fmtNum(m.beforeQty) + ' ⬅ ' + fmtNum(m.afterQty) + ' ' + esc(m.unit || '') + '</span>' +
            '  <span>🕒 ' + esc(fmtDateTime(m.timestamp)) + '</span>' +
            '  <span>' + deviceLabel(m.device) + '</span>' +
            '</div>' +
            (m.note ? '<div style="font-size:12.5px;color:#334155;">📝 ' + esc(m.note) + '</div>' : '') +
            '</div>';
    }

    // ------------------------------------------------------------
    // Admin Modals (Created ONLY when unlocked)
    // ------------------------------------------------------------
    function ensureModals() {
        if (!state.unlocked || document.getElementById('wa-item-modal')) return;
        var html = '' +
            // Add / Edit Item Modal
            '<div id="wa-item-modal" class="wa-modal-backdrop" onclick="if(event.target===this) window.BayanWarehouseAdmin.closeItemModal()">' +
            '  <div class="wa-modal">' +
            '    <div class="wa-card-title"><span id="wa-item-modal-title">➕ إضافة صنف جديد</span><button type="button" class="wa-btn" onclick="window.BayanWarehouseAdmin.closeItemModal()">✕</button></div>' +
            '    <div class="wa-field"><label>اسم الصنف *</label><input type="text" id="wa-f-name" class="wa-input" placeholder="مثال: مكرونة حوا 400 جم"></div>' +
            '    <div class="wa-field"><label>صورة الصنف (بتتضغط تلقائيًا لحجم صغير)</label>' +
            '      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">' +
            '        <div id="wa-f-photo-preview" class="wa-thumb"><i class="fa-solid fa-image"></i></div>' +
            '        <label class="wa-btn"><i class="fa-solid fa-camera"></i> كاميرا<input type="file" accept="image/*" capture="environment" style="display:none" onchange="window.BayanWarehouseAdmin.onPhotoSelected(event)"></label>' +
            '        <label class="wa-btn"><i class="fa-solid fa-images"></i> المعرض<input type="file" accept="image/*" style="display:none" onchange="window.BayanWarehouseAdmin.onPhotoSelected(event)"></label>' +
            '        <button type="button" id="wa-f-photo-clear" class="wa-btn danger" style="display:none;" onclick="window.BayanWarehouseAdmin.clearDraftPhoto()">مسح</button>' +
            '      </div></div>' +
            '    <div class="wa-grid-2">' +
            '      <div class="wa-field"><label id="wa-f-qty-label">الرصيد الحالي *</label><input type="number" id="wa-f-qty" class="wa-input" inputmode="decimal" min="0" step="any" placeholder="0"></div>' +
            '      <div class="wa-field"><label>الوحدة</label><select id="wa-f-unit" class="wa-select">' + UNITS.map(function (u) { return '<option value="' + u + '">' + u + '</option>'; }).join('') + '</select></div>' +
            '    </div>' +
            '    <div id="wa-f-adj-wrap" class="wa-field" style="display:none;"><label>سبب تعديل الرصيد (يتسجل تلقائيًا كحركة تسوية جرد)</label><input type="text" id="wa-f-adj-note" class="wa-input" placeholder="مثال: جرد فعلي"></div>' +
            '    <div class="wa-grid-2">' +
            '      <div class="wa-field"><label>سعر البيع (اختياري)</label><input type="number" id="wa-f-sell" class="wa-input" inputmode="decimal" min="0" step="any" placeholder="اختياري"></div>' +
            '      <div class="wa-field"><label>سعر التكلفة (اختياري)</label><input type="number" id="wa-f-cost" class="wa-input" inputmode="decimal" min="0" step="any" placeholder="اختياري"></div>' +
            '    </div>' +
            '    <div class="wa-field"><label>حد التنبيه لقرب النفاذ</label><input type="number" id="wa-f-min" class="wa-input" inputmode="numeric" min="0" value="5"></div>' +
            '    <div class="wa-field"><label>ملاحظات الصنف (اختياري — زي الأطعمة: مانجا، تفاح، كوكتيل)</label><input type="text" id="wa-f-notes" class="wa-input" placeholder="مثال: مانجا، تفاح، كوكتيل"></div>' +
            '    <button type="button" class="wa-btn primary wa-btn-full" onclick="window.BayanWarehouseAdmin.submitItemForm()">💾 حفظ الصنف</button>' +
            '  </div></div>' +

            // Movement Modal (IN or Stocktake ADJUST)
            '<div id="wa-move-modal" class="wa-modal-backdrop" onclick="if(event.target===this) window.BayanWarehouseAdmin.closeMoveModal()">' +
            '  <div class="wa-modal">' +
            '    <div class="wa-card-title"><span id="wa-move-title">تسجيل وارد</span><button type="button" class="wa-btn" onclick="window.BayanWarehouseAdmin.closeMoveModal()">✕</button></div>' +
            '    <div id="wa-move-summary" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:10px 12px;display:flex;justify-content:space-between;align-items:center;"></div>' +
            '    <div class="wa-field"><label id="wa-m-qty-label">الكمية *</label><input type="number" id="wa-m-qty" class="wa-input" inputmode="decimal" min="0" step="any" style="font-size:18px;text-align:center;"></div>' +
            '    <div class="wa-field"><label>مين سجّل الحركة؟ *</label><input type="text" id="wa-m-actor" class="wa-input" value="صاحب المحل"></div>' +
            '    <div class="wa-field"><label>ملاحظة (اختياري)</label><input type="text" id="wa-m-note" class="wa-input" placeholder="مثال: توريد شركة / جرد آخر الأسبوع"></div>' +
            '    <button type="button" id="wa-m-submit" class="wa-btn primary wa-btn-full" onclick="window.BayanWarehouseAdmin.submitMoveForm()">تأكيد</button>' +
            '  </div></div>' +

            // Change PIN Modal
            '<div id="wa-pin-modal" class="wa-modal-backdrop" onclick="if(event.target===this) window.BayanWarehouseAdmin.closeChangePinModal()">' +
            '  <div class="wa-modal" style="max-width:380px;">' +
            '    <div class="wa-card-title"><span>🔑 تغيير رمز PIN صاحب المحل</span><button type="button" class="wa-btn" onclick="window.BayanWarehouseAdmin.closeChangePinModal()">✕</button></div>' +
            '    <div class="wa-field"><label>رمز PIN الجديد (4 إلى 6 أرقام)</label><input type="password" id="wa-new-pin" class="wa-input wa-pin-input" maxlength="6" inputmode="numeric" placeholder="••••"></div>' +
            '    <div class="wa-field"><label>تأكيد رمز PIN الجديد</label><input type="password" id="wa-new-pin-confirm" class="wa-input wa-pin-input" maxlength="6" inputmode="numeric" placeholder="••••"></div>' +
            '    <button type="button" class="wa-btn primary wa-btn-full" onclick="window.BayanWarehouseAdmin.submitChangePin()">حفظ الرمز الجديد</button>' +
            '  </div></div>' +

            // Photo Lightbox
            '<div id="wa-lightbox" class="wa-modal-backdrop" onclick="this.classList.remove(\'active\')">' +
            '  <div style="display:flex;flex-direction:column;align-items:center;gap:12px;">' +
            '    <img id="wa-lb-img" src="" alt="" style="max-width:90vw;max-height:76vh;border-radius:16px;">' +
            '    <div id="wa-lb-cap" style="color:#fff;font-size:16px;font-weight:800;"></div>' +
            '  </div></div>';

        document.getElementById('wa-app-shell').insertAdjacentHTML('beforeend', html);
    }

    // ------------------------------------------------------------
    // Admin Actions
    // ------------------------------------------------------------
    function setTab(t) { state.activeTab = t; if (t === 'notes' && global.BayanSharedNotes) global.BayanSharedNotes.openNotes('admin'); renderAdminShell(); }
    function setFilter(f) { state.stockFilter = f; renderAdminShell(); }
    function toggleSort() { state.sortBy = state.sortBy === 'alpha' ? 'low_stock' : 'alpha'; renderAdminShell(); }
    function jumpToAlerts() { state.activeTab = 'items'; state.stockFilter = 'low'; renderAdminShell(); }

    function onSearch(val) {
        state.searchQuery = val || '';
        var grid = document.getElementById('wa-items-grid');
        if (!grid) return renderAdminShell();
        var tmp = document.createElement('div');
        tmp.innerHTML = renderItemsTab(state.syncState);
        var nextGrid = tmp.querySelector('#wa-items-grid');
        if (nextGrid) grid.replaceWith(nextGrid);
    }

    function setPreset(p) {
        state.reportPreset = p;
        var range = core().presetRange(p);
        if (range) { state.reportStart = range.start; state.reportEnd = range.end; }
        renderAdminShell();
    }

    function setRange(s, e) {
        if (s) state.reportStart = s;
        if (e) state.reportEnd = e;
        renderAdminShell();
    }

    function setLogFilter(k, v) {
        if (k === 'item') state.logItemId = v || '';
        if (k === 'type') state.logType = v || 'all';
        renderAdminShell();
    }

    function openItemModal(itemId) {
        if (!state.unlocked) return;
        ensureModals();
        state.editingItemId = itemId || null;
        var it = itemId ? state.syncState.itemsMap[String(itemId)] : null;
        state.draftPhotoData = (it && it.photoData) || '';

        document.getElementById('wa-item-modal-title').textContent = it ? ('✏️ تعديل: ' + it.name) : '➕ إضافة صنف جديد';
        document.getElementById('wa-f-name').value = it ? it.name : '';
        document.getElementById('wa-f-qty').value = it ? it.quantity : '';
        document.getElementById('wa-f-qty-label').textContent = it ? 'الرصيد الحالي (تعديله يتسجل كحركة تسوية جرد)' : 'الرصيد الحالي *';
        document.getElementById('wa-f-adj-wrap').style.display = it ? 'flex' : 'none';
        document.getElementById('wa-f-adj-note').value = '';
        document.getElementById('wa-f-unit').value = (it && UNITS.indexOf(it.unit) !== -1) ? it.unit : 'قطعة';
        document.getElementById('wa-f-sell').value = (it && it.sellPrice !== null && it.sellPrice !== undefined) ? it.sellPrice : '';
        document.getElementById('wa-f-cost').value = (it && it.costPrice !== null && it.costPrice !== undefined) ? it.costPrice : '';
        document.getElementById('wa-f-min').value = it ? it.minStock : 5;
        document.getElementById('wa-f-notes').value = it ? (it.notes || '') : '';
        renderPhotoPreview();
        document.getElementById('wa-item-modal').classList.add('active');
    }

    function closeItemModal() {
        var el = document.getElementById('wa-item-modal');
        if (el) el.classList.remove('active');
    }

    function renderPhotoPreview() {
        var box = document.getElementById('wa-f-photo-preview');
        var clr = document.getElementById('wa-f-photo-clear');
        if (!box) return;
        if (state.draftPhotoData) {
            box.innerHTML = '<img src="' + esc(state.draftPhotoData) + '" alt="">';
            if (clr) clr.style.display = 'inline-flex';
        } else {
            box.innerHTML = '<i class="fa-solid fa-image"></i>';
            if (clr) clr.style.display = 'none';
        }
    }

    async function onPhotoSelected(event) {
        var file = event && event.target && event.target.files && event.target.files[0];
        if (!file) return;
        try {
            state.draftPhotoData = await global.BayanWarehouseSync.compressImageFile(file);
            renderPhotoPreview();
            showToast('✅ تم ضغط الصورة بنجاح', 'success');
        } catch (err) {
            showToast('❌ تعذر تجهيز الصورة', 'error');
        }
        event.target.value = '';
    }

    function clearDraftPhoto() { state.draftPhotoData = ''; renderPhotoPreview(); }

    async function submitItemForm() {
        if (!state.unlocked) return;
        var name = document.getElementById('wa-f-name').value.trim();
        var qty = document.getElementById('wa-f-qty').value;
        var unit = document.getElementById('wa-f-unit').value;
        var sell = document.getElementById('wa-f-sell').value;
        var cost = document.getElementById('wa-f-cost').value;
        var min = document.getElementById('wa-f-min').value;
        var adjNote = document.getElementById('wa-f-adj-note').value.trim();
        var notes = document.getElementById('wa-f-notes').value.trim();

        if (!name) { showToast('⚠️ اكتب اسم الصنف الأول', 'error'); return; }

        var res = state.editingItemId
            ? await syncClient.updateItem(state.editingItemId, {
                name: name, quantity: qty === '' ? 0 : qty, unit: unit,
                sellPrice: sell === '' ? null : sell, costPrice: cost === '' ? null : cost,
                minStock: min === '' ? 5 : min, photoData: state.draftPhotoData, notes: notes
            }, 'صاحب المحل', adjNote || 'تسوية جرد من لوحة التحكم')
            : await syncClient.createItem({
                name: name, quantity: qty === '' ? 0 : qty, unit: unit,
                sellPrice: sell === '' ? null : sell, costPrice: cost === '' ? null : cost,
                minStock: min === '' ? 5 : min, photoData: state.draftPhotoData, notes: notes, actor: 'صاحب المحل'
            });

        if (!res.ok) { showToast('❌ ' + (res.message || 'حصل خطأ'), 'error'); return; }
        closeItemModal();
        showToast(res.synced ? '✅ تم الحفظ والمزامنة لحظيًا مع التليفون والكمبيوتر' : '📦 اتحفظ محليًا وهيتزامن أول ما النت يرجع', 'success');
    }

    async function confirmDeleteItem(itemId) {
        if (!state.unlocked) return;
        var it = state.syncState.itemsMap[String(itemId)];
        if (!it) return;
        if (!window.confirm('متأكد إنك عايز تحذف «' + it.name + '» من المخزن؟ سجل حركاته السابقة هيفضل محفوظ.')) return;
        var res = await syncClient.deleteItem(itemId, 'صاحب المحل');
        if (res.ok) showToast(res.synced ? '🗑️ تم حذف الصنف من كل الأجهزة' : '🗑️ اتحفظ الحذف وهيتزامن أول ما النت يرجع', 'success');
    }

    function openMoveModal(itemId, type) {
        if (!state.unlocked) return;
        ensureModals();
        var it = state.syncState.itemsMap[String(itemId)];
        if (!it || it.deleted) return;
        state.moveItemId = String(itemId);
        state.moveType = type === 'adjust' ? 'adjust' : 'in';

        var isAdjust = state.moveType === 'adjust';
        document.getElementById('wa-move-title').textContent = isAdjust ? '⚖️ تسوية جرد (تعديل الرصيد الفعلي)' : '⬇️ تسجيل وارد (دخول بضاعة)';
        document.getElementById('wa-move-summary').innerHTML =
            '<strong>' + esc(it.name) + '</strong><span class="wa-badge ' + core().getStockStatus(it) + '">الرصيد الحالي: ' + fmtNum(it.quantity) + ' ' + esc(it.unit) + '</span>';
        document.getElementById('wa-m-qty-label').textContent = isAdjust ? 'الرصيد الفعلي الجديد بعد الجرد *' : 'الكمية اللي دخلت المخزن *';
        document.getElementById('wa-m-qty').value = isAdjust ? String(it.quantity) : '';
        document.getElementById('wa-m-actor').value = 'صاحب المحل';
        document.getElementById('wa-m-note').value = '';
        var btn = document.getElementById('wa-m-submit');
        btn.className = 'wa-btn ' + (isAdjust ? 'adjust' : 'primary') + ' wa-btn-full';
        btn.textContent = isAdjust ? '✅ تأكيد تسوية الجرد' : '✅ تأكيد إضافة الوارد';
        document.getElementById('wa-move-modal').classList.add('active');
        setTimeout(function () { document.getElementById('wa-m-qty').focus(); }, 60);
    }

    function closeMoveModal() {
        var el = document.getElementById('wa-move-modal');
        if (el) el.classList.remove('active');
    }

    async function submitMoveForm() {
        if (!state.unlocked) return;
        var qty = document.getElementById('wa-m-qty').value;
        var actor = document.getElementById('wa-m-actor').value.trim() || 'صاحب المحل';
        var note = document.getElementById('wa-m-note').value.trim();

        var req = state.moveType === 'adjust'
            ? { itemId: state.moveItemId, type: 'adjust', targetQuantity: qty, actor: actor, note: note || 'تسوية جرد فعلي' }
            : { itemId: state.moveItemId, type: 'in', quantity: qty, actor: actor, note: note };

        var res = await syncClient.recordMovement(req);
        if (!res.ok) { showToast('❌ ' + (res.message || 'تعذر التسجيل'), 'error'); return; }
        closeMoveModal();
        showToast(res.synced ? '✅ تم التحديث ومزامنته مع كل الأجهزة لحظيًا' : '📦 اتحفظ محليًا وهيتزامن عند رجوع النت', 'success');
    }

    function openChangePinModal() {
        if (!state.unlocked) return;
        ensureModals();
        document.getElementById('wa-new-pin').value = '';
        document.getElementById('wa-new-pin-confirm').value = '';
        document.getElementById('wa-pin-modal').classList.add('active');
    }

    function closeChangePinModal() {
        var el = document.getElementById('wa-pin-modal');
        if (el) el.classList.remove('active');
    }

    async function submitChangePin() {
        if (!state.unlocked) return;
        var p1 = (document.getElementById('wa-new-pin').value || '').trim();
        var p2 = (document.getElementById('wa-new-pin-confirm').value || '').trim();
        if (!/^\d{4,6}$/.test(p1)) { showToast('⚠️ رمز PIN لازم يكون من 4 إلى 6 أرقام', 'error'); return; }
        if (p1 !== p2) { showToast('⚠️ رمز التأكيد مش مطابق', 'error'); return; }
        var h = await hashPin(p1);
        await persistPinHash(state.serial, h);
        closeChangePinModal();
        showToast('✅ تم تغيير رمز PIN بنجاح', 'success');
    }

    function openLightbox(itemId) {
        if (!state.unlocked) return;
        ensureModals();
        var it = state.syncState.itemsMap[String(itemId)];
        if (!it || !it.photoData) return;
        document.getElementById('wa-lb-img').src = it.photoData;
        document.getElementById('wa-lb-cap').textContent = it.name + ' — الرصيد: ' + fmtNum(it.quantity) + ' ' + it.unit;
        document.getElementById('wa-lightbox').classList.add('active');
    }


    // ------------------------------------------------------------
    // Quick Add («إضافة سريعة»): many items at once, owner admin only.
    // Required per row: name + quantity (>= 0) + cost price.
    // Optional: photo, wholesale price, retail price.
    // ------------------------------------------------------------
    function emptyQuickRow() {
        return { name: '', quantity: '', costPrice: '', wholesalePrice: '', retailPrice: '', barcode: '', photoData: '' };
    }

    function renderQuickTab() {
        var rows = state.quickRows;
        var html = '<div class="wa-card" style="padding:16px;">' +
            '<div style="font-weight:900;font-size:16px;margin-bottom:6px;"><i class="fa-solid fa-bolt"></i> إضافة سريعة للأصناف</div>' +
            '<div style="font-size:13px;opacity:.8;margin-bottom:12px;">اكتب عدد الأصناف ودوس «اعمل السطور»، وبعدين املأ كل سطر: الاسم والكمية وسعر التكلفة إجباري، والصورة وسعر الجملة وسعر القطاعي اختياري. الكمية ممكن تبقى صفر، بس مش بالسالب. تقدر تملي بالميكروفون وانت واقف على أي خانة.</div>' +
            '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:14px;">' +
            '  <input type="number" id="wa-quick-count" class="wa-input" min="1" max="200" placeholder="عدد الأصناف (مثلًا 50)" style="width:190px;">' +
            '  <button type="button" class="wa-btn primary" onclick="window.BayanWarehouseAdmin.makeQuickRows()">اعمل السطور</button>' +
            '  <button type="button" class="wa-btn" onclick="window.BayanWarehouseAdmin.addQuickRow()">+ سطر زيادة</button>' +
            '  <button type="button" class="wa-btn" id="wa-quick-mic" onclick="window.BayanWarehouseAdmin.dictateQuick()">🎤 إملاء صوتي</button>' +
            '  <label class="wa-btn" style="cursor:pointer;">⬆️ استيراد من Excel' +
            '<input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" style="display:none;" onchange="window.BayanWarehouseAdmin.onQuickCsv(this)"></label>' +
            '  <button type="button" class="wa-btn" onclick="window.BayanWarehouseAdmin.downloadQuickTemplate()">نموذج Excel جاهز</button>' +
            '</div>';

        if (rows.length === 0) {
            html += '<div class="wa-empty">لسه مفيش سطور — اكتب العدد اللي عايز تضيفه ودوس «اعمل السطور»</div>';
        } else {
            html += '<div style="overflow-x:auto;"><table class="wa-table wa-quick-table"><thead><tr>' +
                '<th>#</th><th>صورة</th><th>اسم الصنف *</th><th>الكمية *</th><th>سعر التكلفة *</th><th>سعر الجملة</th><th>سعر القطاعي</th><th>الباركود</th><th></th>' +
                '</tr></thead><tbody>';
            rows.forEach(function (row, i) {
                html += '<tr>' +
                    '<td>' + (i + 1) + '</td>' +
                    '<td><label class="wa-quick-photo" title="صورة اختيارية">' +
                    (row.photoData ? '<img src="' + esc(row.photoData) + '" alt="">' : '<i class="fa-solid fa-image"></i>') +
                    '<input type="file" accept="image/*" style="display:none;" onchange="window.BayanWarehouseAdmin.onQuickPhoto(' + i + ', this)">' +
                    '</label></td>' +
                    '<td><input type="text" class="wa-input" placeholder="اسم الصنف" value="' + esc(row.name) + '" ' +
                    'oninput="window.BayanWarehouseAdmin.onQuickInput(' + i + ', \'name\', this.value)" ' +
                    'onfocus="window.BayanWarehouseAdmin.onQuickFocus(' + i + ', \'name\')"></td>' +
                    '<td><input type="number" class="wa-input" min="0" step="any" placeholder="0" value="' + esc(row.quantity) + '" ' +
                    'oninput="window.BayanWarehouseAdmin.onQuickInput(' + i + ', \'quantity\', this.value)" ' +
                    'onfocus="window.BayanWarehouseAdmin.onQuickFocus(' + i + ', \'quantity\')"></td>' +
                    '<td><input type="number" class="wa-input" min="0" step="any" placeholder="التكلفة" value="' + esc(row.costPrice) + '" ' +
                    'oninput="window.BayanWarehouseAdmin.onQuickInput(' + i + ', \'costPrice\', this.value)" ' +
                    'onfocus="window.BayanWarehouseAdmin.onQuickFocus(' + i + ', \'costPrice\')"></td>' +
                    '<td><input type="number" class="wa-input" min="0" step="any" placeholder="اختياري" value="' + esc(row.wholesalePrice) + '" ' +
                    'oninput="window.BayanWarehouseAdmin.onQuickInput(' + i + ', \'wholesalePrice\', this.value)" ' +
                    'onfocus="window.BayanWarehouseAdmin.onQuickFocus(' + i + ', \'wholesalePrice\')"></td>' +
                    '<td><input type="number" class="wa-input" min="0" step="any" placeholder="اختياري" value="' + esc(row.retailPrice) + '" ' +
                    'oninput="window.BayanWarehouseAdmin.onQuickInput(' + i + ', \'retailPrice\', this.value)" ' +
                    'onfocus="window.BayanWarehouseAdmin.onQuickFocus(' + i + ', \'retailPrice\')"></td>' +
                    '<td><input type="text" class="wa-input" placeholder="اختياري" value="' + esc(row.barcode || '') + '" ' +
                    'oninput="window.BayanWarehouseAdmin.onQuickInput(' + i + ', \'barcode\', this.value)"></td>' +
                    '<td><button type="button" class="wa-btn danger" title="شيل السطر" onclick="window.BayanWarehouseAdmin.removeQuickRow(' + i + ')">✕</button></td>' +
                    '</tr>';
            });
            html += '</tbody></table></div>' +
                '<button type="button" class="wa-btn primary wa-btn-full" style="margin-top:14px;padding:13px;" ' +
                (state.quickSaving ? 'disabled' : '') +
                ' onclick="window.BayanWarehouseAdmin.saveQuickRows()">' +
                (state.quickSaving ? 'جاري الحفظ...' : '✅ احفظ الكل مرة واحدة') + '</button>';
        }
        html += '</div>';
        return html;
    }

    function makeQuickRows() {
        var inp = document.getElementById('wa-quick-count');
        var count = Math.floor(Number(inp && inp.value));
        if (!Number.isFinite(count) || count < 1) {
            showToast('⚠️ اكتب عدد الأصناف الأول (من 1 لـ200)', 'error');
            return;
        }
        if (count > 200) count = 200;
        state.quickRows = [];
        for (var i = 0; i < count; i++) state.quickRows.push(emptyQuickRow());
        renderAdminShell();
        var first = document.querySelector('.wa-quick-table tbody tr td:nth-child(3) input');
        if (first) first.focus();
    }

    function addQuickRow() {
        state.quickRows.push(emptyQuickRow());
        renderAdminShell();
    }

    function removeQuickRow(i) {
        state.quickRows.splice(i, 1);
        renderAdminShell();
    }

    function onQuickInput(i, field, value) {
        if (state.quickRows[i]) state.quickRows[i][field] = value;
    }

    function onQuickFocus(i, field) {
        state.quickFocus = { index: i, field: field };
    }

    async function onQuickPhoto(i, input) {
        var file = input && input.files && input.files[0];
        if (!file || !state.quickRows[i]) return;
        try {
            state.quickRows[i].photoData = await global.BayanWarehouseSync.compressImageFile(file);
            renderAdminShell();
        } catch (err) {
            showToast('❌ تعذر تجهيز الصورة', 'error');
        }
    }

    function dictateQuick() {
        var SR = global.SpeechRecognition || global.webkitSpeechRecognition;
        if (!SR) {
            showToast('⚠️ الميكروفون مش متاح في المتصفح ده — جرّب كروم', 'error');
            return;
        }
        if (!state.quickFocus || !state.quickRows[state.quickFocus.index]) {
            showToast('⚠️ دوس على الخانة اللي عايز تمليها الأول، وبعدين دوس الميكروفون', 'error');
            return;
        }
        var target = state.quickFocus;
        var rec = new SR();
        rec.lang = 'ar-EG';
        rec.interimResults = false;
        rec.maxAlternatives = 1;
        var micBtn = document.getElementById('wa-quick-mic');
        if (micBtn) micBtn.textContent = '🔴 بسمعك... اتكلم';
        rec.onresult = function (ev) {
            var text = '';
            try { text = ev.results[0][0].transcript || ''; } catch (e) {}
            text = String(text).trim();
            if (!text) return;
            var row = state.quickRows[target.index];
            if (!row) return;
            if (target.field === 'name') {
                row.name = text;
            } else {
                var digits = text.replace(/[٠-٩]/g, function (d) { return '٠١٢٣٤٥٦٧٨٩'.indexOf(d); })
                    .replace(/[^0-9.]/g, '');
                if (digits) row[target.field] = digits;
            }
            renderAdminShell();
        };
        rec.onerror = function () {
            if (micBtn) micBtn.textContent = '🎤 إملاء صوتي';
            showToast('⚠️ ما سمعتش حاجة — جرّب تاني', 'error');
        };
        rec.onend = function () {
            if (micBtn) micBtn.textContent = '🎤 إملاء صوتي';
        };
        try { rec.start(); } catch (e) { showToast('⚠️ تعذر تشغيل الميكروفون', 'error'); }
    }

    async function saveQuickRows() {
        if (state.quickSaving) return;
        var ready = [];
        var problems = [];
        state.quickRows.forEach(function (row, i) {
            var hasAny = row.name.trim() || row.quantity !== '' || row.costPrice !== '' ||
                row.wholesalePrice !== '' || row.retailPrice !== '' || row.photoData;
            if (!hasAny) return; // empty row: skip silently
            var qty = Number(row.quantity);
            var cost = Number(row.costPrice);
            if (!row.name.trim()) { problems.push('سطر ' + (i + 1) + ': الاسم فاضي'); return; }
            if (row.quantity === '' || !Number.isFinite(qty)) { problems.push('سطر ' + (i + 1) + ' (' + row.name.trim() + '): الكمية إجبارية'); return; }
            if (qty < 0) { problems.push('سطر ' + (i + 1) + ' (' + row.name.trim() + '): الكمية مش ممكن تبقى بالسالب'); return; }
            if (row.costPrice === '' || !Number.isFinite(cost) || cost < 0) { problems.push('سطر ' + (i + 1) + ' (' + row.name.trim() + '): سعر التكلفة إجباري'); return; }
            var wholesale = row.wholesalePrice === '' ? null : Number(row.wholesalePrice);
            var retail = row.retailPrice === '' ? null : Number(row.retailPrice);
            if ((wholesale !== null && (!Number.isFinite(wholesale) || wholesale < 0)) ||
                (retail !== null && (!Number.isFinite(retail) || retail < 0))) {
                problems.push('سطر ' + (i + 1) + ' (' + row.name.trim() + '): في سعر غلط');
                return;
            }
            ready.push({
                rowIndex: i,
                input: {
                    name: row.name.trim(), quantity: qty, costPrice: cost,
                    wholesalePrice: wholesale, retailPrice: retail,
                    photoData: row.photoData || '', barcode: (row.barcode || '').trim(), unit: 'قطعة'
                }
            });
        });
        if (problems.length > 0) {
            showToast('⚠️ ' + problems[0] + (problems.length > 1 ? ' (وفي ' + (problems.length - 1) + ' مشاكل تانية)' : ''), 'error');
            return;
        }
        if (ready.length === 0) {
            showToast('⚠️ املأ سطر واحد على الأقل الأول', 'error');
            return;
        }
        state.quickSaving = true;
        renderAdminShell();
        var res = await initAdminSyncClient().createItemsBatch(
            ready.map(function (r) { return r.input; }), 'صاحب المحل');
        state.quickSaving = false;
        if (!res.ok) {
            showToast('❌ ' + (res.message || 'تعذر الحفظ'), 'error');
            renderAdminShell();
            return;
        }
        var skippedIdx = {};
        (res.skipped || []).forEach(function (sk) {
            var entry = ready[sk.index];
            if (entry) skippedIdx[entry.rowIndex] = sk.reason;
        });
        state.quickRows = state.quickRows.filter(function (row, i) {
            return Boolean(skippedIdx[i]);
        });
        var skippedCount = Object.keys(skippedIdx).length;
        showToast('✅ اتضاف ' + res.added + ' صنف' +
            (res.synced ? ' وسمّع في الموبايل والكمبيوتر' : ' وهيتزامن أول ما النت يرجع') +
            (skippedCount ? ' — واتساب ' + skippedCount + ' سطر مكرر مكانه' : ''), 'success');
        renderAdminShell();
    }


    function downloadTextFile(filename, text) {
        var blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    }

    function exportItemsCsv() {
        downloadTextFile('مخزني-الأصناف.csv', core().itemsToCsv(state.syncState.items));
        showToast('✅ نزل ملف المخزن — افتحه في Excel', 'success');
    }

    function exportMovementsCsv() {
        downloadTextFile('مخزني-الحركات.csv', core().movementsToCsv(state.syncState.movements));
        showToast('✅ نزل ملف الحركات — افتحه في Excel', 'success');
    }

    function downloadQuickTemplate() {
        downloadTextFile('نموذج-إضافة-سريعة.csv',
            '﻿اسم الصنف,الكمية,سعر التكلفة,سعر الجملة,سعر القطاعي,الباركود\nمكرونة حوا,79,18,21,25,\n');
    }


    // Minimal .xlsx reader (no external library): unzip via DecompressionStream,
    // read shared strings + first sheet, convert to CSV text for parseQuickCsv.
    async function xlsxToCsvText(arrayBuffer) {
        var bytes = new Uint8Array(arrayBuffer);
        var view = new DataView(arrayBuffer);
        // Find End Of Central Directory
        var eocd = -1;
        for (var i = bytes.length - 22; i >= 0; i--) {
            if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
        }
        if (eocd === -1) throw new Error('bad xlsx');
        var count = view.getUint16(eocd + 10, true);
        var cdOffset = view.getUint32(eocd + 16, true);
        var entries = {};
        var pos = cdOffset;
        for (var n = 0; n < count; n++) {
            var nameLen = view.getUint16(pos + 28, true);
            var extraLen = view.getUint16(pos + 30, true);
            var commentLen = view.getUint16(pos + 32, true);
            var method = view.getUint16(pos + 10, true);
            var compSize = view.getUint32(pos + 20, true);
            var localOffset = view.getUint32(pos + 42, true);
            var name = new TextDecoder().decode(bytes.slice(pos + 46, pos + 46 + nameLen));
            entries[name] = { method: method, compSize: compSize, localOffset: localOffset };
            pos += 46 + nameLen + extraLen + commentLen;
        }
        async function readEntry(name) {
            var e = entries[name];
            if (!e) return null;
            var lNameLen = view.getUint16(e.localOffset + 26, true);
            var lExtraLen = view.getUint16(e.localOffset + 28, true);
            var dataStart = e.localOffset + 30 + lNameLen + lExtraLen;
            var comp = bytes.slice(dataStart, dataStart + e.compSize);
            if (e.method === 0) return new TextDecoder().decode(comp);
            var stream = new Blob([comp]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
            return await new Response(stream).text();
        }
        var shared = [];
        var sharedXml = await readEntry('xl/sharedStrings.xml');
        if (sharedXml) {
            var sdoc = new DOMParser().parseFromString(sharedXml, 'text/xml');
            sdoc.querySelectorAll('si').forEach(function (si) {
                var text = '';
                si.querySelectorAll('t').forEach(function (t) { text += t.textContent; });
                shared.push(text);
            });
        }
        var sheetName = Object.keys(entries).filter(function (k) {
            return /^xl\/worksheets\/sheet\d+\.xml$/.test(k);
        }).sort()[0];
        var sheetXml = await readEntry(sheetName);
        if (!sheetXml) throw new Error('no sheet');
        var doc = new DOMParser().parseFromString(sheetXml, 'text/xml');
        var lines = [];
        doc.querySelectorAll('row').forEach(function (row) {
            var cells = [];
            row.querySelectorAll('c').forEach(function (c) {
                var ref = c.getAttribute('r') || '';
                var colLetters = ref.replace(/[0-9]/g, '');
                var col = 0;
                for (var k = 0; k < colLetters.length; k++) {
                    col = col * 26 + (colLetters.charCodeAt(k) - 64);
                }
                col -= 1;
                var type = c.getAttribute('t');
                var vEl = c.querySelector('v');
                var isEl = c.querySelector('is t');
                var val = '';
                if (type === 's' && vEl) val = shared[Number(vEl.textContent)] || '';
                else if (isEl) val = isEl.textContent;
                else if (vEl) val = vEl.textContent;
                while (cells.length < col) cells.push('');
                cells[col] = '"' + String(val).replace(/"/g, '""') + '"';
            });
            lines.push(cells.join(','));
        });
        return lines.join('\n');
    }

    function onQuickCsv(input) {
        var file = input && input.files && input.files[0];
        if (!file) return;
        var isXlsx = /\.xlsx$/i.test(file.name || '');
        var reader = new FileReader();
        reader.onload = async function (ev) {
            var text = '';
            try {
                text = isXlsx ? await xlsxToCsvText(ev.target.result) : String(ev.target.result || '');
            } catch (err) {
                showToast('⚠️ تعذر قراءة ملف Excel — جرّب تحفظه CSV', 'error');
                return;
            }
            var rows = core().parseQuickCsv(text);
            if (rows.length === 0) {
                showToast('⚠️ الملف فاضي أو صيغته مش مفهومة — جرّب النموذج الجاهز', 'error');
                return;
            }
            state.quickRows = rows;
            renderAdminShell();
            showToast('✅ اتقرأ ' + rows.length + ' صنف من الملف — راجعهم ودوس «احفظ الكل»', 'success');
        };
        if (isXlsx) reader.readAsArrayBuffer(file); else reader.readAsText(file, 'utf-8');
        input.value = '';
    }

    async function applyBulkPrices() {
        var inp = document.getElementById('wa-bulk-pct');
        var pct = Number(inp && inp.value);
        if (!Number.isFinite(pct) || pct === 0) {
            showToast('⚠️ اكتب النسبة الأول (مثلًا 10 للزيادة أو -5 للتخفيض)', 'error');
            return;
        }
        if (typeof global.confirm === 'function' &&
            !global.confirm('متأكد؟ أسعار كل الأصناف (تكلفة وجملة وقطاعي) هتتعدل بنسبة ' + pct + '%')) return;
        var res = await initAdminSyncClient().bulkAdjustPrices(pct);
        showToast(res.ok
            ? '✅ اتعدلت أسعار ' + res.updated + ' صنف بنسبة ' + pct + '% وسمّعت في الكل'
            : '❌ ' + (res.message || 'تعذر التعديل'), res.ok ? 'success' : 'error');
    }

    function barcodeBarsHtml(code) {
        var bars = '';
        var str = String(code || '');
        for (var i = 0; i < str.length; i++) {
            var n = str.charCodeAt(i);
            bars += '<span style="display:inline-block;background:#000;width:' + (1 + (n % 3)) + 'px;height:38px;margin-right:' + (1 + (n % 2)) + 'px;"></span>';
        }
        return bars;
    }

    function printLabels() {
        var items = state.syncState.items;
        if (items.length === 0) { showToast('⚠️ المخزن فاضي — مفيش ملصقات', 'error'); return; }
        var labels = items.map(function (it) {
            var price = it.retailPrice != null ? it.retailPrice : (it.sellPrice != null ? it.sellPrice : it.wholesalePrice);
            return '<div style="border:1.5px solid #000;border-radius:8px;padding:10px;text-align:center;page-break-inside:avoid;">' +
                '<div style="font-weight:900;font-size:15px;">' + esc(it.name) + '</div>' +
                (price != null ? '<div style="font-weight:900;font-size:19px;margin:4px 0;">' + fmtNum(price) + ' ج.م</div>' : '') +
                (it.barcode ? '<div style="direction:ltr;">' + barcodeBarsHtml(it.barcode) + '</div>' +
                    '<div style="font-size:12px;letter-spacing:2px;">' + esc(it.barcode) + '</div>' : '') +
                '</div>';
        }).join('');
        var win = global.open('', '_blank');
        if (!win) { showToast('⚠️ المتصفح منع فتح نافذة الطباعة', 'error'); return; }
        win.document.write('<html dir="rtl" lang="ar"><head><title>ملصقات مخزني</title></head>' +
            '<body style="font-family:sans-serif;"><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;">' +
            labels + '</div><script>window.onload=function(){window.print();}<\/script></body></html>');
        win.document.close();
    }

    var knownLowIds = null;
    function enableLowStockAlerts() {
        if (!('Notification' in global)) {
            showToast('⚠️ الإشعارات مش متاحة في المتصفح ده', 'error');
            return;
        }
        Notification.requestPermission().then(function (perm) {
            if (perm === 'granted') {
                knownLowIds = {};
                state.syncState.items.forEach(function (it) {
                    var st = core().getStockStatus(it);
                    if (st === 'low' || st === 'out') knownLowIds[it.id] = true;
                });
                showToast('🔔 تنبيه النواقص اشتغل — هيوصلك إشعار أول ما صنف يقرب يخلص وانت فاتح اللوحة', 'success');
            } else {
                showToast('⚠️ لازم تسمح بالإشعارات من المتصفح', 'error');
            }
        });
    }

    function checkLowStockAlerts(st) {
        if (!knownLowIds || !('Notification' in global) || Notification.permission !== 'granted') return;
        st.items.forEach(function (it) {
            var status = core().getStockStatus(it);
            var isLow = status === 'low' || status === 'out';
            if (isLow && !knownLowIds[it.id]) {
                knownLowIds[it.id] = true;
                try {
                    new Notification('⚠️ مخزني: صنف قرب يخلص', {
                        body: it.name + ' — الباقي ' + it.quantity + ' ' + it.unit
                    });
                } catch (e) {}
            }
            if (!isLow) delete knownLowIds[it.id];
        });
    }

    function initPage() {
        var savedSerial = localStorage.getItem(LS_SERIAL_KEY) || localStorage.getItem('app_auth_serial') || '';
        var serialInput = document.getElementById('wa-login-serial');
        if (serialInput && savedSerial) serialInput.value = savedSerial;

        if ('serviceWorker' in navigator && (location.protocol === 'http:' || location.protocol === 'https:')) {
            navigator.serviceWorker.register('./warehouse-admin-sw.js').catch(function () {});
        }
    }

    if (typeof document !== 'undefined') {
        document.addEventListener('DOMContentLoaded', initPage);
    }

    global.BayanWarehouseAdmin = {
        VERSION: ADMIN_VERSION,
        isUnlocked: function () { return state.unlocked; },
        hashPin: hashPin,
        submitAuth: submitAuth,
        lockAdmin: lockAdmin,
        setTab: setTab,
        showMoreItems: showMoreItems,
        setFilter: setFilter,
        toggleSort: toggleSort,
        jumpToAlerts: jumpToAlerts,
        onSearch: onSearch,
        setPreset: setPreset,
        setRange: setRange,
        setLogFilter: setLogFilter,
        openItemModal: openItemModal,
        closeItemModal: closeItemModal,
        onPhotoSelected: onPhotoSelected,
        clearDraftPhoto: clearDraftPhoto,
        submitItemForm: submitItemForm,
        confirmDeleteItem: confirmDeleteItem,
        openMoveModal: openMoveModal,
        closeMoveModal: closeMoveModal,
        submitMoveForm: submitMoveForm,
        openChangePinModal: openChangePinModal,
        closeChangePinModal: closeChangePinModal,
        submitChangePin: submitChangePin,
        openLightbox: openLightbox,
        makeQuickRows: makeQuickRows,
        addQuickRow: addQuickRow,
        removeQuickRow: removeQuickRow,
        onQuickInput: onQuickInput,
        onQuickFocus: onQuickFocus,
        onQuickPhoto: onQuickPhoto,
        dictateQuick: dictateQuick,
        saveQuickRows: saveQuickRows,
        exportItemsCsv: exportItemsCsv,
        exportMovementsCsv: exportMovementsCsv,
        downloadQuickTemplate: downloadQuickTemplate,
        onQuickCsv: onQuickCsv,
        applyBulkPrices: applyBulkPrices,
        printLabels: printLabels,
        enableLowStockAlerts: enableLowStockAlerts,
        toggleCostValue: toggleCostValue,
        setDeviceStatus: setDeviceStatus,
        toggleDevicePermission: toggleDevicePermission,
        saveDeviceNameLimit: saveDeviceNameLimit,
        onNotificationInput: onNotificationInput,
        submitNotification: submitNotification
    };
})(typeof window !== 'undefined' ? window : globalThis);
