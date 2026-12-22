// ============================================================
//  Bayan POS Desktop - «مخزني» Warehouse Tab, Reports & Live Dashboard
//  Phase 5: Shares exact same core, Firestore collections & serial with Mobile Lite
// ============================================================
(function (global) {
    'use strict';

    var UNITS = ['قطعة', 'كرتونة', 'كيس', 'علبة', 'زجاجة', 'كيلو', 'لتر', 'دستة', 'باكو', 'شوال'];
    var DESKTOP_PIN_HASH_KEY = 'mobile_cashier_pin_hash';
    var DESKTOP_CASHIER_MODE_KEY = 'mobile_cashier_mode';

    var state = {
        isOpen: false,
        activeTab: 'items', // 'items' | 'dashboard' | 'reports'
        searchQuery: '',
        sortBy: 'alpha',
        stockFilter: 'all',
        reportStart: '',
        reportEnd: '',
        logItemId: '',
        logType: 'all',
        editingItemId: null,
        draftPhotoData: '',
        moveItemId: null,
        moveType: 'out',
        pinMode: 'set',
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

    function core() {
        return global.BayanWarehouseCore;
    }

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
        if (tag === 'muse') return '🤖 Muse';
        return '📱 موبايل';
    }

    function notify(msg, type) {
        if (typeof global.showToast === 'function') {
            global.showToast(msg, type || 'info');
        }
    }

    function isLocked() {
        return localStorage.getItem(DESKTOP_CASHIER_MODE_KEY) === '1';
    }

    async function hashPin(pin) {
        if (global.crypto && global.crypto.subtle) {
            var data = new TextEncoder().encode('bayan-lite-cashier:' + pin);
            var digest = await global.crypto.subtle.digest('SHA-256', data);
            return Array.from(new Uint8Array(digest)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
        }
        return 'fb_' + pin;
    }

    function ensureDates() {
        if (!core()) return;
        var today = core().localDateStr(new Date());
        if (!state.reportStart) state.reportStart = today;
        if (!state.reportEnd) state.reportEnd = today;
    }

    function initClient() {
        if (syncClient) return syncClient;
        if (!global.BayanWarehouseSync || !global.BayanWarehouseCore) return null;
        syncClient = global.BayanWarehouseSync.createClient({
            getDb: function () { return global.db || null; },
            getSerial: function () { return localStorage.getItem('app_auth_serial') || ''; },
            deviceTag: 'desktop',
            onStateChange: function (st) {
                state.syncState = st;
                if (state.isOpen) render();
                updateHeaderButtonBadge();
            },
            onSyncStatus: function (syncStatus) {
                state.syncState.syncStatus = syncStatus;
                var pill = document.getElementById('dwh-sync-pill');
                if (pill) {
                    pill.className = 'dwh-pill state-' + syncStatus.state;
                    var txt = pill.querySelector('.dwh-sync-txt');
                    if (txt) txt.textContent = syncStatus.label;
                }
            },
            onConflict: function (conflict) {
                notify('⚠️ تنبيه مزامنة المخزن: ' + (conflict.message || 'تعارض مع جهاز تاني'), 'error');
            }
        });
        return syncClient;
    }

    function updateHeaderButtonBadge() {
        var btn = document.getElementById('openWarehouseBtn');
        if (!btn || !core()) return;
        var alerts = state.syncState.items.filter(function (i) {
            var s = core().getStockStatus(i);
            return s === 'out' || s === 'low';
        }).length;
        var existing = btn.querySelector('.dwh-btn-badge');
        if (alerts > 0) {
            if (!existing) {
                existing = document.createElement('span');
                existing.className = 'dwh-btn-badge';
                existing.style.cssText = 'background:#ef4444;color:#fff;font-size:11px;font-weight:900;padding:1px 6px;border-radius:999px;margin-right:6px;';
                btn.appendChild(existing);
            }
            existing.textContent = String(alerts);
        } else if (existing) {
            existing.remove();
        }
    }

    function ensureOverlayDom() {
        if (document.getElementById('desktop-warehouse-workspace')) return;
        var html = '' +
            '<div id="desktop-warehouse-workspace" class="dwh-overlay">' +
            '  <div class="dwh-header">' +
            '    <div class="dwh-header-right">' +
            '      <button type="button" class="dwh-back-btn" onclick="window.BayanDesktopWarehouse.close()">➡️ عودة لليومية</button>' +
            '      <div class="dwh-title">🏭 مخزني — إدارة البضاعة</div>' +
            '      <span id="dwh-serial-pill" class="dwh-pill">🔑 السيريال: -</span>' +
            '    </div>' +
            '    <div class="dwh-header-left">' +
            '      <span id="dwh-sync-pill" class="dwh-pill state-synced"><span class="dwh-dot"></span><span class="dwh-sync-txt">متزامن لحظيًا ⚡</span></span>' +
            '      <button type="button" id="dwh-pin-btn" class="dwh-pin-btn" onclick="window.BayanDesktopWarehouse.togglePermissionMode()"></button>' +
            '      <button type="button" class="dwh-btn" onclick="window.BayanDesktopWarehouse.openPinModal(\'set\')" title="تعيين أو تغيير رمز PIN">🔑 رمز PIN</button>' +
            '    </div>' +
            '  </div>' +
            '  <div class="dwh-nav">' +
            '    <button type="button" id="dwh-tab-items" class="dwh-tab-btn active" onclick="window.BayanDesktopWarehouse.setTab(\'items\')">📦 الأصناف</button>' +
            '    <button type="button" id="dwh-tab-dashboard" class="dwh-tab-btn" onclick="window.BayanDesktopWarehouse.setTab(\'dashboard\')">📊 لوحة تحكم البضاعة</button>' +
            '    <button type="button" id="dwh-tab-reports" class="dwh-tab-btn" onclick="window.BayanDesktopWarehouse.setTab(\'reports\')">📈 التقارير وسجل الحركة</button>' +
            '  </div>' +
            '  <div id="dwh-body" class="dwh-body"></div>' +
            '</div>' +

            // Add / Edit Item Modal
            '<div id="dwh-item-modal" class="dwh-modal-backdrop" onclick="if(event.target===this) window.BayanDesktopWarehouse.closeItemModal()">' +
            '  <div class="dwh-modal">' +
            '    <div class="dwh-card-title"><span id="dwh-item-modal-title">➕ صنف جديد</span><button type="button" class="dwh-btn" onclick="window.BayanDesktopWarehouse.closeItemModal()">✕</button></div>' +
            '    <div class="dwh-field"><label>اسم الصنف *</label><input type="text" id="dwh-f-name" class="dwh-input" placeholder="مثال: مكرونة حوا"></div>' +
            '    <div class="dwh-field"><label>صورة الصنف (بتتضغط تلقائيًا)</label>' +
            '      <div style="display:flex;align-items:center;gap:12px;">' +
            '        <div id="dwh-f-photo-preview" class="dwh-thumb"><i class="fa-solid fa-image"></i></div>' +
            '        <label class="dwh-btn"><i class="fa-solid fa-upload"></i> اختيار صورة<input type="file" accept="image/*" style="display:none" onchange="window.BayanDesktopWarehouse.onPhotoSelected(event)"></label>' +
            '        <button type="button" id="dwh-f-photo-clear" class="dwh-btn danger" style="display:none;" onclick="window.BayanDesktopWarehouse.clearDraftPhoto()">مسح الصورة</button>' +
            '      </div>' +
            '    </div>' +
            '    <div class="dwh-grid-2">' +
            '      <div class="dwh-field"><label id="dwh-f-qty-label">الرصيد الحالي *</label><input type="number" id="dwh-f-qty" class="dwh-input" min="0" step="any" placeholder="0"></div>' +
            '      <div class="dwh-field"><label>الوحدة</label><select id="dwh-f-unit" class="dwh-select">' + UNITS.map(function (u) { return '<option value="' + u + '">' + u + '</option>'; }).join('') + '</select></div>' +
            '    </div>' +
            '    <div id="dwh-f-adjust-wrap" class="dwh-field" style="display:none;"><label>سبب تعديل الرصيد (يتسجل كحركة تسوية جرد)</label><input type="text" id="dwh-f-adjust-note" class="dwh-input" placeholder="مثال: جرد فعلي"></div>' +
            '    <div class="dwh-grid-2">' +
            '      <div class="dwh-field"><label>سعر البيع (اختياري)</label><input type="number" id="dwh-f-sell" class="dwh-input" min="0" step="any" placeholder="اختياري"></div>' +
            '      <div class="dwh-field"><label>سعر التكلفة (اختياري)</label><input type="number" id="dwh-f-cost" class="dwh-input" min="0" step="any" placeholder="اختياري"></div>' +
            '    </div>' +
            '    <div class="dwh-field"><label>حد التنبيه لقرب النفاذ</label><input type="number" id="dwh-f-min" class="dwh-input" min="0" value="5"></div>' +
            '    <button type="button" class="dwh-btn primary" style="justify-content:center;padding:12px;" onclick="window.BayanDesktopWarehouse.submitItemForm()">💾 حفظ الصنف</button>' +
            '  </div>' +
            '</div>' +

            // Movement Modal (IN / OUT)
            '<div id="dwh-move-modal" class="dwh-modal-backdrop" onclick="if(event.target===this) window.BayanDesktopWarehouse.closeMoveModal()">' +
            '  <div class="dwh-modal">' +
            '    <div class="dwh-card-title"><span id="dwh-move-title">تسجيل حركة</span><button type="button" class="dwh-btn" onclick="window.BayanDesktopWarehouse.closeMoveModal()">✕</button></div>' +
            '    <div id="dwh-move-summary" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:10px 12px;display:flex;justify-content:space-between;align-items:center;"></div>' +
            '    <div class="dwh-field"><label id="dwh-m-qty-label">الكمية *</label><input type="number" id="dwh-m-qty" class="dwh-input" min="0" step="any" placeholder="اكتب الكمية" style="font-size:18px;text-align:center;"></div>' +
            '    <div class="dwh-field"><label id="dwh-m-actor-label">مين اللي سحب / سجّل؟ *</label><input type="text" id="dwh-m-actor" class="dwh-input" placeholder="مثال: أحمد / صاحب المحل"></div>' +
            '    <div class="dwh-field"><label>ملاحظة (اختياري)</label><input type="text" id="dwh-m-note" class="dwh-input" placeholder="ملاحظة اختيارية"></div>' +
            '    <button type="button" id="dwh-m-submit" class="dwh-btn primary" style="justify-content:center;padding:12px;" onclick="window.BayanDesktopWarehouse.submitMoveForm()">تأكيد</button>' +
            '  </div>' +
            '</div>' +

            // PIN Modal
            '<div id="dwh-pin-modal" class="dwh-modal-backdrop" onclick="if(event.target===this) window.BayanDesktopWarehouse.closePinModal()">' +
            '  <div class="dwh-modal" style="max-width:380px;">' +
            '    <div class="dwh-card-title"><span id="dwh-pin-title">رمز PIN</span><button type="button" class="dwh-btn" onclick="window.BayanDesktopWarehouse.closePinModal()">✕</button></div>' +
            '    <div id="dwh-pin-desc" style="font-size:13px;color:#475569;">أدخل رمز PIN من 4 إلى 6 أرقام</div>' +
            '    <input type="password" id="dwh-pin-input" class="dwh-input" maxlength="6" inputmode="numeric" placeholder="••••" style="text-align:center;font-size:20px;letter-spacing:6px;">' +
            '    <button type="button" class="dwh-btn blue" style="justify-content:center;padding:11px;" onclick="window.BayanDesktopWarehouse.submitPin()">تأكيد</button>' +
            '  </div>' +
            '</div>' +

            // Lightbox
            '<div id="dwh-lightbox" class="dwh-modal-backdrop" onclick="this.classList.remove(\'active\')">' +
            '  <div style="display:flex;flex-direction:column;align-items:center;gap:12px;">' +
            '    <img id="dwh-lb-img" src="" alt="" style="max-width:85vw;max-height:78vh;border-radius:16px;box-shadow:0 20px 50px rgba(0,0,0,0.5);">' +
            '    <div id="dwh-lb-cap" style="color:#fff;font-size:16px;font-weight:800;"></div>' +
            '  </div>' +
            '</div>';

        document.body.insertAdjacentHTML('beforeend', html);
    }

    function open() {
        var serial = localStorage.getItem('app_auth_serial') || '';
        if (!serial) {
            notify('⚠️ سجّل الدخول بالسيريال الأول عشان تفتح مخزني', 'error');
            return;
        }
        ensureOverlayDom();
        ensureDates();
        var client = initClient();
        if (client) client.start(serial);
        state.isOpen = true;
        document.getElementById('desktop-warehouse-workspace').classList.add('active');
        render();
    }

    function close() {
        state.isOpen = false;
        var el = document.getElementById('desktop-warehouse-workspace');
        if (el) el.classList.remove('active');
    }

    function setTab(tab) {
        state.activeTab = tab;
        render();
    }

    function render() {
        if (!state.isOpen || !core()) return;
        var serial = localStorage.getItem('app_auth_serial') || '-';
        var serialPill = document.getElementById('dwh-serial-pill');
        if (serialPill) serialPill.textContent = '🔑 السيريال: ' + serial;

        var syncStatus = state.syncState.syncStatus || { state: 'synced', label: 'متزامن لحظيًا ⚡' };
        var syncPill = document.getElementById('dwh-sync-pill');
        if (syncPill) {
            syncPill.className = 'dwh-pill state-' + syncStatus.state;
            var txt = syncPill.querySelector('.dwh-sync-txt');
            if (txt) txt.textContent = syncStatus.label;
        }

        var locked = isLocked();
        var pinBtn = document.getElementById('dwh-pin-btn');
        if (pinBtn) {
            pinBtn.className = 'dwh-pin-btn ' + (locked ? 'locked' : '');
            pinBtn.textContent = locked ? '🔒 وضع الكاشير/المخزن (فك بـ PIN)' : '🛡️ وضع صاحب المحل (قفل للكاشير)';
        }

        ['items', 'dashboard', 'reports'].forEach(function (t) {
            var btn = document.getElementById('dwh-tab-' + t);
            if (btn) btn.classList.toggle('active', state.activeTab === t);
        });

        var body = document.getElementById('dwh-body');
        if (!body) return;

        if (state.activeTab === 'items') {
            body.innerHTML = renderItemsTab(state.syncState, locked);
        } else if (state.activeTab === 'dashboard') {
            body.innerHTML = renderDashboardTab(state.syncState);
        } else {
            body.innerHTML = renderReportsTab(state.syncState);
        }
    }

    function renderItemsTab(st, locked) {
        var filtered = core().searchItems(st.items, state.searchQuery, state.sortBy, state.stockFilter);
        var outCount = st.items.filter(function (i) { return core().getStockStatus(i) === 'out'; }).length;
        var lowCount = st.items.filter(function (i) { var s = core().getStockStatus(i); return s === 'out' || s === 'low'; }).length;

        var html = '';
        if (locked) {
            html += '<div class="dwh-alert-banner">🔒 وضع الكاشير/المخزن شغّال: متاح تسجيل <strong>وارد</strong> و<strong>سحب</strong> بس. التعديل والحذف والأسعار لصاحب المحل برمز PIN.</div>';
        }

        html += '<div class="dwh-toolbar">' +
            '<input type="text" id="dwh-search-input" class="dwh-search-input" placeholder="🔍 دوّر على صنف بالاسم (بحث عربي ذكي)..." value="' + esc(state.searchQuery) + '" oninput="window.BayanDesktopWarehouse.onSearch(this.value)">' +
            '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">' +
            '<button type="button" class="dwh-btn ' + (state.stockFilter === 'all' ? 'active' : '') + '" onclick="window.BayanDesktopWarehouse.setFilter(\'all\')">الكل (' + st.items.length + ')</button>' +
            '<button type="button" class="dwh-btn ' + (state.stockFilter === 'low' ? 'active' : '') + '" onclick="window.BayanDesktopWarehouse.setFilter(\'low\')">⚠️ ناقص (' + lowCount + ')</button>' +
            '<button type="button" class="dwh-btn ' + (state.stockFilter === 'out' ? 'active' : '') + '" onclick="window.BayanDesktopWarehouse.setFilter(\'out\')">🔴 خلصان (' + outCount + ')</button>' +
            '<button type="button" class="dwh-btn" onclick="window.BayanDesktopWarehouse.toggleSort()">↕️ ' + (state.sortBy === 'alpha' ? 'أبجدي أ-ي' : 'الأقل رصيدًا') + '</button>' +
            (!locked ? '<button type="button" class="dwh-btn primary" onclick="window.BayanDesktopWarehouse.openItemModal(null)">➕ إضافة صنف جديد</button>' : '') +
            '</div></div>';

        html += '<div id="dwh-items-grid" class="dwh-items-grid">';
        if (filtered.length === 0) {
            html += '<div class="dwh-card" style="grid-column:1/-1;text-align:center;color:#64748b;padding:32px;font-weight:700;">' +
                (st.items.length === 0
                    ? (locked ? 'المخزن فاضي لسه — إضافة الأصناف الجديدة متاحة لصاحب المحل برمز PIN' : 'المخزن فاضي لسه — اضغط «إضافة صنف جديد» عشان تبدأ')
                    : 'مفيش أصناف مطابقة للبحث ده') +
                '</div>';
        } else {
            filtered.forEach(function (item) {
                var status = core().getStockStatus(item);
                var badgeText = status === 'out'
                    ? 'خلصان (0 ' + esc(item.unit) + ')'
                    : (status === 'low' ? 'قرب يخلص: ' + fmtNum(item.quantity) + ' ' + esc(item.unit) : fmtNum(item.quantity) + ' ' + esc(item.unit));
                var thumb = item.photoData ? '<img src="' + esc(item.photoData) + '" alt="">' : '<i class="fa-solid fa-box"></i>';

                var prices = '';
                if (!locked) {
                    if (item.sellPrice !== null && item.sellPrice !== undefined) prices += '<span>بيع: ' + fmtNum(item.sellPrice) + ' ج.م</span>';
                    if (item.costPrice !== null && item.costPrice !== undefined) prices += '<span>تكلفة: ' + fmtNum(item.costPrice) + ' ج.م</span>';
                }

                html += '<div class="dwh-item-card status-' + status + '">' +
                    '<div class="dwh-item-head">' +
                    '  <div class="dwh-thumb" onclick="window.BayanDesktopWarehouse.openLightbox(\'' + esc(item.id) + '\')" title="تكبير الصورة">' + thumb + '</div>' +
                    '  <div style="flex:1;min-width:0;">' +
                    '    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">' +
                    '      <strong style="font-size:15.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(item.name) + '</strong>' +
                    '      <span class="dwh-badge ' + status + '">' + badgeText + '</span>' +
                    '    </div>' +
                    '    <div style="font-size:12.5px;color:#64748b;margin-top:5px;display:flex;gap:10px;flex-wrap:wrap;">' +
                    '      <span>الوحدة: ' + esc(item.unit) + '</span>' + prices +
                    '    </div>' +
                    '  </div>' +
                    '</div>' +
                    '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
                    '  <button type="button" class="dwh-btn in" style="flex:1;justify-content:center;" onclick="window.BayanDesktopWarehouse.openMoveModal(\'' + esc(item.id) + '\', \'in\')">⬇️ وارد</button>' +
                    '  <button type="button" class="dwh-btn out" style="flex:1;justify-content:center;" onclick="window.BayanDesktopWarehouse.openMoveModal(\'' + esc(item.id) + '\', \'out\')">⬆️ سحب</button>' +
                    (!locked ? (
                        '  <button type="button" class="dwh-btn" onclick="window.BayanDesktopWarehouse.openItemModal(\'' + esc(item.id) + '\')" title="تعديل">✏️</button>' +
                        '  <button type="button" class="dwh-btn danger" onclick="window.BayanDesktopWarehouse.confirmDeleteItem(\'' + esc(item.id) + '\')" title="حذف">🗑️</button>'
                    ) : '') +
                    '</div>' +
                    '</div>';
            });
        }
        html += '</div>';
        return html;
    }

    function renderDashboardTab(st) {
        var today = core().localDateStr(new Date());
        var rep = core().buildPeriodReport(st.items, st.movements, today, today, today);
        var alertItems = core().searchItems(st.items, '', 'low_stock', 'low');
        var recent = st.movements.slice(0, 40);

        var html = '<div class="dwh-kpi-grid">' +
            '<div class="dwh-kpi blue"><div class="dwh-kpi-label">إجمالي الأصناف</div><div class="dwh-kpi-val">' + fmtNum(rep.totalItems) + '</div><div class="dwh-kpi-sub">إجمالي القطع: ' + fmtNum(rep.totalPieces) + '</div></div>' +
            '<div class="dwh-kpi amber" style="cursor:pointer;" onclick="window.BayanDesktopWarehouse.jumpLowStock()"><div class="dwh-kpi-label">خلص أو قرب يخلص</div><div class="dwh-kpi-val">' + fmtNum(rep.alertCount) + '</div><div class="dwh-kpi-sub">خلصان: ' + fmtNum(rep.outOfStockCount) + ' • قليل: ' + fmtNum(rep.lowStockCount) + '</div></div>' +
            '<div class="dwh-kpi green"><div class="dwh-kpi-label">دخل النهاردة</div><div class="dwh-kpi-val">+' + fmtNum(rep.todayIn) + '</div><div class="dwh-kpi-sub">إجمالي الوارد اليوم</div></div>' +
            '<div class="dwh-kpi red"><div class="dwh-kpi-label">خرج النهاردة</div><div class="dwh-kpi-val">-' + fmtNum(rep.todayOut) + '</div><div class="dwh-kpi-sub">إجمالي المسحوب اليوم</div></div>' +
            '</div>';

        if (alertItems.length > 0) {
            html += '<div class="dwh-card"><div class="dwh-card-title">🚨 تنبيهات النواقص (' + alertItems.length + ')</div>' +
                '<div class="dwh-table-wrap"><table class="dwh-table"><thead><tr><th>الصنف</th><th>الرصيد</th><th>الحالة</th><th>إجراء سريع</th></tr></thead><tbody>' +
                alertItems.map(function (it) {
                    var s = core().getStockStatus(it);
                    return '<tr><td>' + esc(it.name) + '</td><td>' + fmtNum(it.quantity) + ' ' + esc(it.unit) + '</td>' +
                        '<td><span class="dwh-badge ' + s + '">' + (s === 'out' ? 'خلصان' : 'قرب يخلص') + '</span></td>' +
                        '<td><button type="button" class="dwh-btn in" onclick="window.BayanDesktopWarehouse.openMoveModal(\'' + esc(it.id) + '\', \'in\')">+ وارد</button></td></tr>';
                }).join('') +
                '</tbody></table></div></div>';
        }

        html += '<div class="dwh-card"><div class="dwh-card-title">⚡ متابعة الحركات لحظة بلحظة (' + recent.length + ')</div>';
        if (recent.length === 0) {
            html += '<div style="text-align:center;color:#64748b;padding:24px;font-weight:700;">لسه مفيش حركات متسجلة</div>';
        } else {
            html += '<div class="dwh-table-wrap"><table class="dwh-table"><thead><tr><th>الوقت</th><th>الصنف</th><th>الحركة</th><th>قبل ⬅ بعد</th><th>مين عملها</th><th>الملاحظة</th><th>الجهاز</th></tr></thead><tbody>' +
                recent.map(function (m) {
                    var cls = m.type === 'in' ? 'ok' : (m.type === 'out' ? 'out' : 'low');
                    var lbl = m.type === 'in' ? ('+' + fmtNum(m.quantity) + ' وارد') : (m.type === 'out' ? ('-' + fmtNum(m.quantity) + ' سحب') : ('تسوية ' + (m.delta >= 0 ? '+' : '') + fmtNum(m.delta)));
                    return '<tr><td>' + esc(fmtDateTime(m.timestamp)) + '</td><td>' + esc(m.itemName) + '</td>' +
                        '<td><span class="dwh-badge ' + cls + '">' + lbl + '</span></td>' +
                        '<td>' + fmtNum(m.beforeQty) + ' ⬅ ' + fmtNum(m.afterQty) + '</td>' +
                        '<td>' + esc(m.actor || '-') + '</td><td>' + esc(m.note || '-') + '</td><td>' + deviceLabel(m.device) + '</td></tr>';
                }).join('') +
                '</tbody></table></div>';
        }
        html += '</div>';
        return html;
    }

    function renderReportsTab(st) {
        ensureDates();
        var today = core().localDateStr(new Date());
        var rep = core().buildPeriodReport(st.items, st.movements, state.reportStart, state.reportEnd, today);
        var filteredMovs = core().filterMovements(st.movements, {
            itemId: state.logItemId,
            type: state.logType,
            startDate: state.reportStart,
            endDate: state.reportEnd
        });

        var html = '<div class="dwh-kpi-grid">' +
            '<div class="dwh-kpi red"><div class="dwh-kpi-label">المسحوب النهاردة</div><div class="dwh-kpi-val">' + fmtNum(rep.todayOut) + '</div><div class="dwh-kpi-sub">وارد النهاردة: ' + fmtNum(rep.todayIn) + '</div></div>' +
            '<div class="dwh-kpi amber"><div class="dwh-kpi-label">المسحوب الأسبوع ده</div><div class="dwh-kpi-val">' + fmtNum(rep.weekOut) + '</div><div class="dwh-kpi-sub">وارد الأسبوع: ' + fmtNum(rep.weekIn) + '</div></div>' +
            '<div class="dwh-kpi blue"><div class="dwh-kpi-label">الأصناف / إجمالي القطع</div><div class="dwh-kpi-val">' + fmtNum(rep.totalItems) + ' صنف</div><div class="dwh-kpi-sub">إجمالي القطع: ' + fmtNum(rep.totalPieces) + '</div></div>' +
            '<div class="dwh-kpi green"><div class="dwh-kpi-label">قيمة المخزن</div><div class="dwh-kpi-val" style="font-size:18px;">' +
            (rep.costPricedCount > 0 ? ('تكلفة: ' + fmtNum(rep.totalCostValue) + ' ج.م') : 'لم تُدخل أسعار') +
            '</div><div class="dwh-kpi-sub">' + (rep.sellPricedCount > 0 ? ('سعر البيع: ' + fmtNum(rep.totalSellValue) + ' ج.م') : 'أدخل الأسعار لحساب القيمة') + '</div></div>' +
            '</div>';

        html += '<div class="dwh-card">' +
            '<div class="dwh-card-title"><span>📅 تقرير فترة محددة</span>' +
            '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
            '<button type="button" class="dwh-btn" onclick="window.BayanDesktopWarehouse.setPreset(\'today\')">النهاردة</button>' +
            '<button type="button" class="dwh-btn" onclick="window.BayanDesktopWarehouse.setPreset(\'week\')">آخر 7 أيام</button>' +
            '<button type="button" class="dwh-btn" onclick="window.BayanDesktopWarehouse.setPreset(\'month\')">آخر 30 يوم</button>' +
            '</div></div>' +
            '<div class="dwh-grid-2" style="margin-bottom:14px;">' +
            '<div class="dwh-field"><label>من تاريخ</label><input type="date" class="dwh-input" value="' + esc(state.reportStart) + '" onchange="window.BayanDesktopWarehouse.setRange(this.value, null)"></div>' +
            '<div class="dwh-field"><label>إلى تاريخ</label><input type="date" class="dwh-input" value="' + esc(state.reportEnd) + '" onchange="window.BayanDesktopWarehouse.setRange(null, this.value)"></div>' +
            '</div>' +
            '<div class="dwh-kpi-grid" style="margin-bottom:14px;">' +
            '<div class="dwh-kpi green"><div class="dwh-kpi-label">إجمالي الداخل في الفترة</div><div class="dwh-kpi-val">+' + fmtNum(rep.periodIn) + '</div></div>' +
            '<div class="dwh-kpi red"><div class="dwh-kpi-label">إجمالي الخارج في الفترة</div><div class="dwh-kpi-val">-' + fmtNum(rep.periodOut) + '</div></div>' +
            '</div>' +
            '<div class="dwh-table-wrap"><table class="dwh-table"><thead><tr><th>الصنف</th><th>دخل في الفترة</th><th>خرج في الفترة</th><th>الرصيد الحالي</th></tr></thead><tbody>' +
            rep.perItem.map(function (r) {
                return '<tr><td>' + esc(r.name) + '</td><td style="color:#059669;font-weight:800;">+' + fmtNum(r.inQty) + '</td><td style="color:#dc2626;font-weight:800;">-' + fmtNum(r.outQty) + '</td><td>' + fmtNum(r.currentQty) + ' ' + esc(r.unit) + '</td></tr>';
            }).join('') +
            '</tbody></table></div></div>';

        html += '<div class="dwh-card">' +
            '<div class="dwh-card-title"><span>📜 سجل الحركة القابل للفلترة (' + filteredMovs.length + ')</span></div>' +
            '<div class="dwh-grid-2" style="margin-bottom:12px;">' +
            '<div class="dwh-field"><label>الصنف</label><select class="dwh-select" onchange="window.BayanDesktopWarehouse.setLogFilter(\'item\', this.value)">' +
            '<option value="">كل الأصناف</option>' +
            st.allItems.map(function (it) {
                return '<option value="' + esc(it.id) + '" ' + (state.logItemId === it.id ? 'selected' : '') + '>' + esc(it.name) + (it.deleted ? ' (محذوف)' : '') + '</option>';
            }).join('') +
            '</select></div>' +
            '<div class="dwh-field"><label>نوع الحركة</label><select class="dwh-select" onchange="window.BayanDesktopWarehouse.setLogFilter(\'type\', this.value)">' +
            '<option value="all" ' + (state.logType === 'all' ? 'selected' : '') + '>الكل</option>' +
            '<option value="in" ' + (state.logType === 'in' ? 'selected' : '') + '>وارد فقط</option>' +
            '<option value="out" ' + (state.logType === 'out' ? 'selected' : '') + '>صادر / سحب فقط</option>' +
            '<option value="adjust" ' + (state.logType === 'adjust' ? 'selected' : '') + '>تسوية جرد</option>' +
            '</select></div></div>' +
            '<div class="dwh-table-wrap"><table class="dwh-table"><thead><tr><th>الوقت</th><th>الصنف</th><th>النوع</th><th>الرصيد قبل ⬅ بعد</th><th>مين عملها</th><th>الملاحظة</th><th>الجهاز</th></tr></thead><tbody>' +
            (filteredMovs.length === 0
                ? '<tr><td colspan="7" style="text-align:center;color:#64748b;padding:20px;">مفيش حركات في الفلتر ده</td></tr>'
                : filteredMovs.slice(0, 150).map(function (m) {
                    var cls = m.type === 'in' ? 'ok' : (m.type === 'out' ? 'out' : 'low');
                    var lbl = m.type === 'in' ? ('+' + fmtNum(m.quantity) + ' وارد') : (m.type === 'out' ? ('-' + fmtNum(m.quantity) + ' سحب') : ('تسوية ' + (m.delta >= 0 ? '+' : '') + fmtNum(m.delta)));
                    return '<tr><td>' + esc(fmtDateTime(m.timestamp)) + '</td><td>' + esc(m.itemName) + '</td><td><span class="dwh-badge ' + cls + '">' + lbl + '</span></td><td>' + fmtNum(m.beforeQty) + ' ⬅ ' + fmtNum(m.afterQty) + '</td><td>' + esc(m.actor || '-') + '</td><td>' + esc(m.note || '-') + '</td><td>' + deviceLabel(m.device) + '</td></tr>';
                }).join('')) +
            '</tbody></table></div></div>';

        return html;
    }

    // ---------------- Actions ----------------
    function onSearch(val) {
        state.searchQuery = val || '';
        var grid = document.getElementById('dwh-items-grid');
        if (!grid) return render();
        var tmp = document.createElement('div');
        tmp.innerHTML = renderItemsTab(state.syncState, isLocked());
        var nextGrid = tmp.querySelector('#dwh-items-grid');
        if (nextGrid) grid.replaceWith(nextGrid);
    }

    function setFilter(f) { state.stockFilter = f; render(); }
    function toggleSort() { state.sortBy = state.sortBy === 'alpha' ? 'low_stock' : 'alpha'; render(); }
    function jumpLowStock() { state.activeTab = 'items'; state.stockFilter = 'low'; render(); }

    function setPreset(p) {
        var today = core().localDateStr(new Date());
        if (p === 'today') { state.reportStart = today; state.reportEnd = today; }
        else if (p === 'week') { state.reportStart = core().shiftDateStr(today, -6); state.reportEnd = today; }
        else if (p === 'month') { state.reportStart = core().shiftDateStr(today, -29); state.reportEnd = today; }
        render();
    }

    function setRange(s, e) {
        if (s) state.reportStart = s;
        if (e) state.reportEnd = e;
        render();
    }

    function setLogFilter(k, v) {
        if (k === 'item') state.logItemId = v || '';
        if (k === 'type') state.logType = v || 'all';
        render();
    }

    function openItemModal(itemId) {
        if (isLocked()) {
            notify('🔒 الإضافة والتعديل لصاحب المحل بس — فك وضع الكاشير برمز PIN', 'error');
            openPinModal('exit');
            return;
        }
        state.editingItemId = itemId || null;
        var item = itemId ? state.syncState.itemsMap[String(itemId)] : null;
        state.draftPhotoData = (item && item.photoData) || '';

        document.getElementById('dwh-item-modal-title').textContent = item ? ('✏️ تعديل: ' + item.name) : '➕ إضافة صنف جديد';
        document.getElementById('dwh-f-name').value = item ? item.name : '';
        document.getElementById('dwh-f-qty').value = item ? item.quantity : '';
        document.getElementById('dwh-f-qty-label').textContent = item ? 'الرصيد الحالي (تعديله يسجل حركة تسوية جرد)' : 'الرصيد الحالي *';
        document.getElementById('dwh-f-adjust-wrap').style.display = item ? 'flex' : 'none';
        document.getElementById('dwh-f-adjust-note').value = '';
        document.getElementById('dwh-f-unit').value = (item && UNITS.indexOf(item.unit) !== -1) ? item.unit : 'قطعة';
        document.getElementById('dwh-f-sell').value = (item && item.sellPrice !== null && item.sellPrice !== undefined) ? item.sellPrice : '';
        document.getElementById('dwh-f-cost').value = (item && item.costPrice !== null && item.costPrice !== undefined) ? item.costPrice : '';
        document.getElementById('dwh-f-min').value = item ? item.minStock : 5;
        renderPhotoPreview();
        document.getElementById('dwh-item-modal').classList.add('active');
    }

    function closeItemModal() {
        document.getElementById('dwh-item-modal').classList.remove('active');
    }

    function renderPhotoPreview() {
        var box = document.getElementById('dwh-f-photo-preview');
        var clr = document.getElementById('dwh-f-photo-clear');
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
            notify('✅ تم ضغط الصورة بنجاح', 'success');
        } catch (err) {
            notify('❌ تعذر قراءة الصورة', 'error');
        }
        event.target.value = '';
    }

    function clearDraftPhoto() {
        state.draftPhotoData = '';
        renderPhotoPreview();
    }

    async function submitItemForm() {
        if (isLocked()) return;
        var name = document.getElementById('dwh-f-name').value.trim();
        var qty = document.getElementById('dwh-f-qty').value;
        var unit = document.getElementById('dwh-f-unit').value;
        var sell = document.getElementById('dwh-f-sell').value;
        var cost = document.getElementById('dwh-f-cost').value;
        var min = document.getElementById('dwh-f-min').value;
        var adjNote = document.getElementById('dwh-f-adjust-note').value.trim();
        if (!name) { notify('⚠️ اكتب اسم الصنف الأول', 'error'); return; }

        var client = initClient();
        var actor = localStorage.getItem('acc_user_name') || 'صاحب المحل';
        var res = state.editingItemId
            ? await client.updateItem(state.editingItemId, {
                name: name, quantity: qty === '' ? 0 : qty, unit: unit,
                sellPrice: sell === '' ? null : sell, costPrice: cost === '' ? null : cost,
                minStock: min === '' ? 5 : min, photoData: state.draftPhotoData
            }, actor, adjNote || 'تسوية جرد من الكمبيوتر')
            : await client.createItem({
                name: name, quantity: qty === '' ? 0 : qty, unit: unit,
                sellPrice: sell === '' ? null : sell, costPrice: cost === '' ? null : cost,
                minStock: min === '' ? 5 : min, photoData: state.draftPhotoData, actor: actor
            });

        if (!res.ok) { notify('❌ ' + (res.message || 'حصل خطأ'), 'error'); return; }
        closeItemModal();
        notify(res.synced ? '✅ تم الحفظ والمزامنة مع التليفون لحظيًا' : '📦 اتحفظ محليًا وهيتزامن عند رجوع النت', 'success');
    }

    async function confirmDeleteItem(itemId) {
        if (isLocked()) {
            notify('🔒 الحذف لصاحب المحل بس برمز PIN', 'error');
            openPinModal('exit');
            return;
        }
        var item = state.syncState.itemsMap[String(itemId)];
        if (!item) return;
        if (!window.confirm('متأكد من حذف «' + item.name + '» من المخزن؟ (سجل الحركات هيفضل محفوظ في التقارير)')) return;
        var res = await initClient().deleteItem(itemId, localStorage.getItem('acc_user_name') || 'صاحب المحل');
        if (res.ok) notify('🗑️ تم حذف الصنف من كل الأجهزة', 'success');
    }

    function openMoveModal(itemId, type) {
        var item = state.syncState.itemsMap[String(itemId)];
        if (!item || item.deleted) return;
        state.moveItemId = String(itemId);
        state.moveType = type === 'in' ? 'in' : 'out';
        var isIn = state.moveType === 'in';
        document.getElementById('dwh-move-title').textContent = isIn ? '⬇️ تسجيل وارد (دخول بضاعة)' : '⬆️ تسجيل سحب / صادر';
        document.getElementById('dwh-move-summary').innerHTML =
            '<strong>' + esc(item.name) + '</strong><span class="dwh-badge ' + core().getStockStatus(item) + '">الرصيد: ' + fmtNum(item.quantity) + ' ' + esc(item.unit) + '</span>';
        document.getElementById('dwh-m-qty-label').textContent = isIn ? 'الكمية اللي دخلت *' : 'الكمية اللي هتتسحب *';
        document.getElementById('dwh-m-actor-label').textContent = isIn ? 'مين اللي استلم / سجّل؟ *' : 'مين اللي سحب البضاعة؟ *';
        document.getElementById('dwh-m-qty').value = '';
        document.getElementById('dwh-m-actor').value = initClient().getLastActor() || localStorage.getItem('acc_user_name') || '';
        document.getElementById('dwh-m-note').value = '';
        var btn = document.getElementById('dwh-m-submit');
        btn.className = 'dwh-btn ' + (isIn ? 'primary' : 'danger');
        btn.textContent = isIn ? '✅ تأكيد الوارد' : '✅ تأكيد السحب';
        document.getElementById('dwh-move-modal').classList.add('active');
        setTimeout(function () { document.getElementById('dwh-m-qty').focus(); }, 60);
    }

    function closeMoveModal() {
        document.getElementById('dwh-move-modal').classList.remove('active');
    }

    async function submitMoveForm() {
        var qty = document.getElementById('dwh-m-qty').value;
        var actor = document.getElementById('dwh-m-actor').value.trim();
        var note = document.getElementById('dwh-m-note').value.trim();
        if (!actor) { notify('⚠️ اكتب اسم اللي سحب أو سجّل الحركة', 'error'); return; }

        var res = await initClient().recordMovement({
            itemId: state.moveItemId,
            type: state.moveType,
            quantity: qty,
            actor: actor,
            note: note
        });
        if (!res.ok) { notify('❌ ' + (res.message || 'تعذر تسجيل الحركة'), 'error'); return; }
        closeMoveModal();
        notify(res.synced ? '✅ تم تسجيل الحركة ومزامنتها مع التليفون لحظيًا' : '📦 اتسجلت محليًا وهتتزامن عند رجوع النت', 'success');
    }

    function openLightbox(itemId) {
        var item = state.syncState.itemsMap[String(itemId)];
        if (!item || !item.photoData) return;
        document.getElementById('dwh-lb-img').src = item.photoData;
        document.getElementById('dwh-lb-cap').textContent = item.name + ' — الرصيد: ' + fmtNum(item.quantity) + ' ' + item.unit;
        document.getElementById('dwh-lightbox').classList.add('active');
    }

    // ---------------- Cashier / Owner PIN Permissions ----------------
    function togglePermissionMode() {
        if (isLocked()) {
            openPinModal('exit');
        } else {
            if (!localStorage.getItem(DESKTOP_PIN_HASH_KEY)) {
                notify('⚠️ عيّن رمز PIN الأول وبعدين فعّل وضع الكاشير/المخزن', 'info');
                openPinModal('set');
                return;
            }
            localStorage.setItem(DESKTOP_CASHIER_MODE_KEY, '1');
            render();
            notify('🔒 تم تفعيل وضع الكاشير/المخزن (وارد وسحب فقط)', 'info');
        }
    }

    function openPinModal(mode) {
        state.pinMode = mode === 'exit' ? 'exit' : 'set';
        document.getElementById('dwh-pin-title').textContent = state.pinMode === 'exit' ? 'فك وضع الكاشير/المخزن' : 'تعيين رمز PIN لصاحب المحل';
        document.getElementById('dwh-pin-desc').textContent = state.pinMode === 'exit'
            ? 'أدخل رمز PIN للرجوع لوضع صاحب المحل (التعديل والحذف والأسعار)'
            : 'أدخل رمز PIN جديد من 4 إلى 6 أرقام';
        document.getElementById('dwh-pin-input').value = '';
        document.getElementById('dwh-pin-modal').classList.add('active');
        setTimeout(function () { document.getElementById('dwh-pin-input').focus(); }, 60);
    }

    function closePinModal() {
        document.getElementById('dwh-pin-modal').classList.remove('active');
    }

    async function submitPin() {
        var pin = (document.getElementById('dwh-pin-input').value || '').trim();
        if (!/^\d{4,6}$/.test(pin)) {
            notify('⚠️ رمز PIN لازم يكون من 4 إلى 6 أرقام', 'error');
            return;
        }
        var h = await hashPin(pin);
        if (state.pinMode === 'set') {
            localStorage.setItem(DESKTOP_PIN_HASH_KEY, h);
            closePinModal();
            notify('✅ تم حفظ رمز PIN لصاحب المحل', 'success');
            return;
        }
        if (h === localStorage.getItem(DESKTOP_PIN_HASH_KEY)) {
            localStorage.removeItem(DESKTOP_CASHIER_MODE_KEY);
            closePinModal();
            render();
            notify('✅ تم فك وضع الكاشير — وضع صاحب المحل نشط', 'success');
        } else {
            notify('❌ رمز PIN غير صحيح', 'error');
            document.getElementById('dwh-pin-input').value = '';
        }
    }

    function startSyncIfLoggedIn(serialOverride) {
        var serial = serialOverride || localStorage.getItem('app_auth_serial') || '';
        if (serial) {
            ensureDates();
            var c = initClient();
            if (c) c.start(serial);
        }
    }

    window.addEventListener('load', function () {
        setTimeout(function () { startSyncIfLoggedIn(); }, 600);
    });

    global.BayanDesktopWarehouse = {
        open: open,
        close: close,
        setTab: setTab,
        onSearch: onSearch,
        setFilter: setFilter,
        toggleSort: toggleSort,
        jumpLowStock: jumpLowStock,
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
        openLightbox: openLightbox,
        togglePermissionMode: togglePermissionMode,
        openPinModal: openPinModal,
        closePinModal: closePinModal,
        submitPin: submitPin,
        startSyncIfLoggedIn: startSyncIfLoggedIn
    };
})(typeof window !== 'undefined' ? window : globalThis);
