// ============================================================
//  Bayan Warehouse Admin («لوحة تحكم مخزني») — Standalone Owner App v1.0.0
//  Gated strictly by Serial + Owner PIN (SHA-256 hash).
//  The ONLY app with role:'admin' (add/edit/delete/in/adjust/prices).
// ============================================================
(function (global) {
    'use strict';

    var ADMIN_VERSION = '1.0.0';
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
        activeTab: 'items', // 'items' | 'live' | 'reports'
        searchQuery: '',
        sortBy: 'alpha',
        stockFilter: 'all',
        reportStart: '',
        reportEnd: '',
        logItemId: '',
        logType: 'all',
        logQuery: '',
        editingItemId: null,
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
                if (state.unlocked) renderAdminShell();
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
            '  <div class="wa-kpi"><div class="wa-kpi-label"><i class="fa-solid fa-coins"></i> قيمة المخزن</div><div class="wa-kpi-val" style="font-size:16px;">' + (rep.costPricedCount > 0 ? ('تكلفة: ' + fmtNum(rep.totalCostValue) + ' ج.م') : 'بدون أسعار بعد') + '</div><div class="wa-kpi-sub">' + (rep.sellPricedCount > 0 ? ('سعر البيع: ' + fmtNum(rep.totalSellValue) + ' ج.م') : 'ضيف الأسعار في الأصناف') + '</div></div>' +
            '</div>' +

            // Tabs
            '<div class="wa-tabs">' +
            '  <button type="button" class="wa-tab-btn ' + (state.activeTab === 'items' ? 'active' : '') + '" onclick="window.BayanWarehouseAdmin.setTab(\'items\')"><i class="fa-solid fa-boxes-stacked"></i><span>إدارة الأصناف</span></button>' +
            '  <button type="button" class="wa-tab-btn ' + (state.activeTab === 'live' ? 'active' : '') + '" onclick="window.BayanWarehouseAdmin.setTab(\'live\')"><i class="fa-solid fa-bolt"></i><span>المتابعة اللحظية</span></button>' +
            '  <button type="button" class="wa-tab-btn ' + (state.activeTab === 'reports' ? 'active' : '') + '" onclick="window.BayanWarehouseAdmin.setTab(\'reports\')"><i class="fa-solid fa-chart-column"></i><span>التقارير والسجل</span></button>' +
            '</div>';

        if (state.activeTab === 'items') {
            html += renderItemsTab(st);
        } else if (state.activeTab === 'live') {
            html += renderLiveTab(st);
        } else {
            html += renderReportsTab(st, rep);
        }

        html += '</div>';
        shell.innerHTML = html;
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
            '</div></div>';

        html += '<div id="wa-items-grid" class="wa-items-grid">';
        if (filtered.length === 0) {
            html += '<div class="wa-card" style="grid-column:1/-1;"><div class="wa-empty">' +
                (st.items.length === 0 ? 'المخزن فاضي لسه — اضغط «+ صنف جديد» عشان تضيف أول صنف وتسمّع عند التليفون والكمبيوتر' : 'مفيش أصناف مطابقة للبحث ده') +
                '</div></div>';
        } else {
            filtered.forEach(function (it) {
                var status = core().getStockStatus(it);
                var badge = status === 'out'
                    ? 'خلصان (0 ' + esc(it.unit) + ')'
                    : (status === 'low' ? 'قرب يخلص: ' + fmtNum(it.quantity) + ' ' + esc(it.unit) : fmtNum(it.quantity) + ' ' + esc(it.unit));
                var thumb = it.photoData ? '<img src="' + esc(it.photoData) + '" alt="">' : '<i class="fa-solid fa-box"></i>';
                var prices = '';
                if (it.sellPrice !== null && it.sellPrice !== undefined) prices += '<span>بيع: ' + fmtNum(it.sellPrice) + ' ج.م</span>';
                if (it.costPrice !== null && it.costPrice !== undefined) prices += '<span>تكلفة: ' + fmtNum(it.costPrice) + ' ج.م</span>';

                html += '<div class="wa-item-card status-' + status + '">' +
                    '<div class="wa-item-top">' +
                    '  <div class="wa-thumb" onclick="window.BayanWarehouseAdmin.openLightbox(\'' + esc(it.id) + '\')" title="تكبير الصورة">' + thumb + '</div>' +
                    '  <div style="flex:1;min-width:0;">' +
                    '    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">' +
                    '      <strong style="font-size:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(it.name) + '</strong>' +
                    '      <span class="wa-badge ' + status + '">' + badge + '</span>' +
                    '    </div>' +
                    '    <div style="display:flex;gap:10px;flex-wrap:wrap;font-size:12px;color:#64748b;margin-top:5px;font-weight:700;">' +
                    '      <span>الوحدة: ' + esc(it.unit) + '</span>' + prices +
                    '    </div>' +
                    '  </div>' +
                    '</div>' +
                    '<div class="wa-item-actions">' +
                    '  <button type="button" class="wa-btn in" onclick="window.BayanWarehouseAdmin.openMoveModal(\'' + esc(it.id) + '\', \'in\')"><i class="fa-solid fa-arrow-down"></i> وارد</button>' +
                    '  <button type="button" class="wa-btn adjust" onclick="window.BayanWarehouseAdmin.openMoveModal(\'' + esc(it.id) + '\', \'adjust\')"><i class="fa-solid fa-scale-balanced"></i> جرد</button>' +
                    '  <button type="button" class="wa-btn" title="تعديل الصنف والأسعار" onclick="window.BayanWarehouseAdmin.openItemModal(\'' + esc(it.id) + '\')"><i class="fa-solid fa-pen"></i></button>' +
                    '  <button type="button" class="wa-btn danger" title="حذف الصنف" onclick="window.BayanWarehouseAdmin.confirmDeleteItem(\'' + esc(it.id) + '\')"><i class="fa-solid fa-trash"></i></button>' +
                    '</div></div>';
            });
        }
        html += '</div>';
        return html;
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
            '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
            '<button type="button" class="wa-btn" onclick="window.BayanWarehouseAdmin.setPreset(\'today\')">النهاردة</button>' +
            '<button type="button" class="wa-btn" onclick="window.BayanWarehouseAdmin.setPreset(\'week\')">آخر 7 أيام</button>' +
            '<button type="button" class="wa-btn" onclick="window.BayanWarehouseAdmin.setPreset(\'month\')">آخر 30 يوم</button>' +
            '</div></div>' +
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
    function setTab(t) { state.activeTab = t; renderAdminShell(); }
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
        var today = core().localDateStr(new Date());
        if (p === 'today') { state.reportStart = today; state.reportEnd = today; }
        else if (p === 'week') { state.reportStart = core().shiftDateStr(today, -6); state.reportEnd = today; }
        else if (p === 'month') { state.reportStart = core().shiftDateStr(today, -29); state.reportEnd = today; }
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

        if (!name) { showToast('⚠️ اكتب اسم الصنف الأول', 'error'); return; }

        var res = state.editingItemId
            ? await syncClient.updateItem(state.editingItemId, {
                name: name, quantity: qty === '' ? 0 : qty, unit: unit,
                sellPrice: sell === '' ? null : sell, costPrice: cost === '' ? null : cost,
                minStock: min === '' ? 5 : min, photoData: state.draftPhotoData
            }, 'صاحب المحل', adjNote || 'تسوية جرد من لوحة التحكم')
            : await syncClient.createItem({
                name: name, quantity: qty === '' ? 0 : qty, unit: unit,
                sellPrice: sell === '' ? null : sell, costPrice: cost === '' ? null : cost,
                minStock: min === '' ? 5 : min, photoData: state.draftPhotoData, actor: 'صاحب المحل'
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
        openLightbox: openLightbox
    };
})(typeof window !== 'undefined' ? window : globalThis);
