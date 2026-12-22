// ============================================================
//  Bayan Mobile Lite - «مخزني» Warehouse UI Controller
//  Covers Phases 1, 2, 3, and 4 (Items, Movements, Reports, Live Dashboard + Cashier PIN)
// ============================================================
(function (global) {
    'use strict';

    var UNITS = ['قطعة', 'كرتونة', 'كيس', 'علبة', 'زجاجة', 'كيلو', 'لتر', 'دستة', 'باكو', 'شوال'];

    var uiState = {
        activeMainTab: 'home', // 'home' | 'warehouse'
        activeSubTab: 'items', // 'items' | 'dashboard' | 'reports'
        searchQuery: '',
        sortBy: 'alpha',       // 'alpha' | 'low_stock'
        stockFilter: 'all',    // 'all' | 'low' | 'out'
        reportStart: '',
        reportEnd: '',
        logItemId: '',
        logType: 'all',
        logQuery: '',
        editingItemId: null,
        draftPhotoData: '',
        moveItemId: null,
        moveType: 'out',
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

    function esc(str) {
        return String(str === null || str === undefined ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function fmtNum(n) {
        var num = Number(n || 0);
        if (!Number.isFinite(num)) return '0';
        return num.toLocaleString('ar-EG', { maximumFractionDigits: 2 });
    }

    function fmtTime(iso) {
        if (!iso) return '';
        try {
            var d = new Date(iso);
            return d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
        } catch (e) {
            return '';
        }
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

    function isOwnerLocked() {
        return localStorage.getItem('mobile_cashier_mode') === '1';
    }

    function notify(msg, type) {
        if (typeof global.showToast === 'function') {
            global.showToast(msg, type || 'info');
        }
    }

    function initDateDefaults() {
        var today = core().localDateStr(new Date());
        if (!uiState.reportStart) uiState.reportStart = today;
        if (!uiState.reportEnd) uiState.reportEnd = today;
    }

    function initClient() {
        if (syncClient) return syncClient;
        syncClient = global.BayanWarehouseSync.createClient({
            getDb: function () {
                return typeof global.getMobileFirestoreDb === 'function' ? global.getMobileFirestoreDb() : null;
            },
            getSerial: function () {
                return (global.MobileState && global.MobileState.serial) || localStorage.getItem('app_auth_serial') || '';
            },
            deviceTag: 'mobile-lite',
            onStateChange: function (state) {
                uiState.syncState = state;
                if (uiState.activeMainTab === 'warehouse') {
                    renderWarehouseView();
                }
                updateWarehouseNavBadge();
            },
            onSyncStatus: function (status) {
                uiState.syncState.syncStatus = status;
                var pill = document.getElementById('wh-sync-pill');
                if (pill) {
                    pill.className = 'wh-sync-pill state-' + status.state;
                    var lbl = pill.querySelector('.wh-sync-text');
                    if (lbl) lbl.textContent = status.label;
                }
            },
            onConflict: function (conflict) {
                notify('⚠️ تنبيه مزامنة المخزن: ' + (conflict.message || 'تعارض مع جهاز تاني'), 'error');
            }
        });
        return syncClient;
    }

    function updateWarehouseNavBadge() {
        var navBtn = document.getElementById('nav-item-warehouse');
        if (!navBtn) return;
        var alertCount = uiState.syncState.items.filter(function (it) {
            var st = core().getStockStatus(it);
            return st === 'out' || st === 'low';
        }).length;
        var badge = navBtn.querySelector('.wh-nav-dot');
        if (alertCount > 0) {
            if (!badge) {
                badge = document.createElement('span');
                badge.className = 'wh-nav-dot';
                badge.style.cssText = 'position:absolute;top:4px;left:18%;background:#ef4444;color:#fff;font-size:10px;font-weight:800;min-width:16px;height:16px;border-radius:999px;display:flex;align-items:center;justify-content:center;padding:0 4px;';
                navBtn.style.position = 'relative';
                navBtn.appendChild(badge);
            }
            badge.textContent = alertCount > 99 ? '99+' : String(alertCount);
        } else if (badge) {
            badge.remove();
        }
    }

    // ------------------------------------------------------------
    // Navigation between Home (اليومية) and Warehouse (مخزني)
    // ------------------------------------------------------------
    function switchMainTab(tab) {
        uiState.activeMainTab = tab === 'warehouse' ? 'warehouse' : 'home';
        var homeEl = document.getElementById('mobile-home-view');
        var whEl = document.getElementById('mobile-warehouse-view');
        var navHome = document.getElementById('nav-item-home');
        var navWh = document.getElementById('nav-item-warehouse');

        if (homeEl) homeEl.style.display = uiState.activeMainTab === 'home' ? '' : 'none';
        if (whEl) whEl.style.display = uiState.activeMainTab === 'warehouse' ? 'flex' : 'none';
        if (navHome) navHome.classList.toggle('active', uiState.activeMainTab === 'home');
        if (navWh) navWh.classList.toggle('active', uiState.activeMainTab === 'warehouse');

        if (uiState.activeMainTab === 'warehouse') {
            initDateDefaults();
            initClient().start();
            renderWarehouseView();
        }
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    function setSubTab(sub) {
        uiState.activeSubTab = sub;
        renderWarehouseView();
    }

    // ------------------------------------------------------------
    // Main Renderer
    // ------------------------------------------------------------
    function renderWarehouseView() {
        var container = document.getElementById('mobile-warehouse-view');
        if (!container) return;

        var st = uiState.syncState;
        var syncStatus = st.syncStatus || { state: 'synced', label: 'متزامن لحظيًا ⚡' };
        var locked = isOwnerLocked();

        var html = '';
        // Top honest sync bar + cashier/owner mode pill
        html += '<div class="wh-topbar">' +
            '<div id="wh-sync-pill" class="wh-sync-pill state-' + esc(syncStatus.state) + '">' +
            '<span class="wh-sync-dot"></span>' +
            '<span class="wh-sync-text">' + esc(syncStatus.label) + '</span>' +
            '</div>' +
            '<button type="button" class="wh-mode-chip ' + (locked ? 'locked' : '') + '" onclick="window.BayanWarehouseUI.togglePermissionMode()">' +
            (locked ? '<i class="fa-solid fa-lock"></i> وضع المخزن (فك بـ PIN)' : '<i class="fa-solid fa-user-shield"></i> صاحب المحل') +
            '</button>' +
            '</div>';

        // Sub-tabs
        html += '<div class="wh-subtabs">' +
            '<button type="button" class="wh-subtab-btn ' + (uiState.activeSubTab === 'items' ? 'active' : '') + '" onclick="window.BayanWarehouseUI.setSubTab(\'items\')">' +
            '<i class="fa-solid fa-boxes-stacked"></i><span>الأصناف</span></button>' +
            '<button type="button" class="wh-subtab-btn ' + (uiState.activeSubTab === 'dashboard' ? 'active' : '') + '" onclick="window.BayanWarehouseUI.setSubTab(\'dashboard\')">' +
            '<i class="fa-solid fa-gauge-high"></i><span>لوحة التحكم</span></button>' +
            '<button type="button" class="wh-subtab-btn ' + (uiState.activeSubTab === 'reports' ? 'active' : '') + '" onclick="window.BayanWarehouseUI.setSubTab(\'reports\')">' +
            '<i class="fa-solid fa-chart-column"></i><span>التقارير</span></button>' +
            '</div>';

        if (uiState.activeSubTab === 'items') {
            html += renderItemsTab(st, locked);
        } else if (uiState.activeSubTab === 'dashboard') {
            html += renderDashboardTab(st, locked);
        } else {
            html += renderReportsTab(st);
        }

        container.innerHTML = html;
    }

    function renderItemsTab(st, locked) {
        var filtered = core().searchItems(st.items, uiState.searchQuery, uiState.sortBy, uiState.stockFilter);
        var outCount = st.items.filter(function (i) { return core().getStockStatus(i) === 'out'; }).length;
        var lowCount = st.items.filter(function (i) { var s = core().getStockStatus(i); return s === 'out' || s === 'low'; }).length;

        var html = '<div class="wh-controls">';
        if (locked) {
            html += '<div class="wh-alert-banner">🔒 وضع الكاشير/المخزن شغّال: متاح تسجيل <strong>وارد</strong> و<strong>سحب</strong> بس. التعديل والحذف وتغيير الأسعار لصاحب المحل برمز PIN.</div>';
        }

        html += '<div class="wh-search-row">' +
            '<div class="wh-search-wrap">' +
            '<i class="fa-solid fa-magnifying-glass"></i>' +
            '<input type="text" id="wh-search-input" class="wh-search-input" placeholder="دوّر على صنف بالاسم..." value="' + esc(uiState.searchQuery) + '" oninput="window.BayanWarehouseUI.onSearchInput(this.value)">' +
            (uiState.searchQuery ? '<button type="button" class="wh-search-clear" onclick="window.BayanWarehouseUI.clearSearch()">×</button>' : '') +
            '</div>' +
            (!locked ? '<button type="button" class="wh-add-btn" onclick="window.BayanWarehouseUI.openItemModal(null)"><i class="fa-solid fa-plus"></i><span>صنف جديد</span></button>' : '') +
            '</div>';

        html += '<div class="wh-filter-bar">' +
            '<div class="wh-chip-group">' +
            '<button type="button" class="wh-chip ' + (uiState.stockFilter === 'all' ? 'active' : '') + '" onclick="window.BayanWarehouseUI.setStockFilter(\'all\')">الكل (' + st.items.length + ')</button>' +
            '<button type="button" class="wh-chip ' + (uiState.stockFilter === 'low' ? 'active' : '') + '" onclick="window.BayanWarehouseUI.setStockFilter(\'low\')">⚠️ ناقص (' + lowCount + ')</button>' +
            '<button type="button" class="wh-chip ' + (uiState.stockFilter === 'out' ? 'active' : '') + '" onclick="window.BayanWarehouseUI.setStockFilter(\'out\')">🔴 خلصان (' + outCount + ')</button>' +
            '</div>' +
            '<button type="button" class="wh-sort-btn" onclick="window.BayanWarehouseUI.toggleSort()">' +
            '<i class="fa-solid fa-arrow-down-short-wide"></i>' +
            '<span>' + (uiState.sortBy === 'alpha' ? 'أبجدي أ-ي' : 'الأقل رصيدًا') + '</span>' +
            '</button>' +
            '</div></div>';

        html += '<div class="wh-items-list">';
        if (filtered.length === 0) {
            html += '<div class="wh-empty">' +
                '<i class="fa-solid fa-box-open"></i>' +
                (st.items.length === 0
                    ? (locked ? 'المخزن فاضي لسه — إضافة الأصناف الجديدة متاحة لصاحب المحل برمز PIN' : 'المخزن فاضي لسه — اضغط «صنف جديد» وضيف أول صنف')
                    : 'مفيش أصناف مطابقة للبحث ده') +
                '</div>';
        } else {
            filtered.forEach(function (item) {
                var status = core().getStockStatus(item);
                var badgeText = status === 'out'
                    ? 'خلصان (0 ' + esc(item.unit) + ')'
                    : (status === 'low'
                        ? 'قرب يخلص: ' + fmtNum(item.quantity) + ' ' + esc(item.unit)
                        : fmtNum(item.quantity) + ' ' + esc(item.unit));

                var thumbHtml = item.photoData
                    ? '<img src="' + esc(item.photoData) + '" alt="' + esc(item.name) + '">'
                    : '<i class="fa-solid fa-box"></i>';

                var priceTags = '';
                if (!locked) {
                    if (item.sellPrice !== null && item.sellPrice !== undefined) {
                        priceTags += '<span class="wh-price-tag">بيع: ' + fmtNum(item.sellPrice) + ' ج.م</span>';
                    }
                    if (item.costPrice !== null && item.costPrice !== undefined) {
                        priceTags += '<span class="wh-price-tag">تكلفة: ' + fmtNum(item.costPrice) + ' ج.م</span>';
                    }
                }

                html += '<div class="wh-item-card status-' + status + '">' +
                    '<div class="wh-item-main">' +
                    '<div class="wh-item-thumb" onclick="window.BayanWarehouseUI.openPhotoLightbox(\'' + esc(item.id) + '\')" title="تكبير الصورة">' + thumbHtml + '</div>' +
                    '<div class="wh-item-info">' +
                    '<div class="wh-item-name-row">' +
                    '<div class="wh-item-name">' + esc(item.name) + '</div>' +
                    '<span class="wh-stock-badge ' + status + '">' + badgeText + '</span>' +
                    '</div>' +
                    '<div class="wh-item-meta">' +
                    '<span>الوحدة: ' + esc(item.unit) + '</span>' +
                    priceTags +
                    '</div>' +
                    '</div>' +
                    '</div>' +
                    '<div class="wh-item-actions ' + (locked ? 'cashier-only' : '') + '">' +
                    '<button type="button" class="wh-act-btn wh-act-in" onclick="window.BayanWarehouseUI.openMoveModal(\'' + esc(item.id) + '\', \'in\')"><i class="fa-solid fa-arrow-down"></i> وارد</button>' +
                    '<button type="button" class="wh-act-btn wh-act-out" onclick="window.BayanWarehouseUI.openMoveModal(\'' + esc(item.id) + '\', \'out\')"><i class="fa-solid fa-arrow-up"></i> سحب</button>' +
                    (!locked ? (
                        '<button type="button" class="wh-act-btn wh-act-icon" title="تعديل الصنف" onclick="window.BayanWarehouseUI.openItemModal(\'' + esc(item.id) + '\')"><i class="fa-solid fa-pen"></i></button>' +
                        '<button type="button" class="wh-act-btn wh-act-icon danger" title="حذف الصنف" onclick="window.BayanWarehouseUI.confirmDeleteItem(\'' + esc(item.id) + '\')"><i class="fa-solid fa-trash"></i></button>'
                    ) : '') +
                    '</div>' +
                    '</div>';
            });
        }
        html += '</div>';
        return html;
    }

    function renderDashboardTab(st, locked) {
        var today = core().localDateStr(new Date());
        var rep = core().buildPeriodReport(st.items, st.movements, today, today, today);
        var alertItems = core().searchItems(st.items, '', 'low_stock', 'low');
        var recentMovs = st.movements.slice(0, 30);

        var html = '';
        // Top live KPIs
        html += '<div class="wh-kpi-grid">' +
            '<div class="wh-kpi-card blue">' +
            '<div class="wh-kpi-label"><i class="fa-solid fa-boxes-stacked"></i> إجمالي الأصناف</div>' +
            '<div class="wh-kpi-val">' + fmtNum(rep.totalItems) + '</div>' +
            '<div class="wh-kpi-sub">إجمالي القطع: ' + fmtNum(rep.totalPieces) + '</div>' +
            '</div>' +
            '<div class="wh-kpi-card amber" onclick="window.BayanWarehouseUI.jumpToLowStock()" style="cursor:pointer;">' +
            '<div class="wh-kpi-label"><i class="fa-solid fa-triangle-exclamation"></i> خلص أو قرب يخلص</div>' +
            '<div class="wh-kpi-val">' + fmtNum(rep.alertCount) + '</div>' +
            '<div class="wh-kpi-sub">خلصان: ' + fmtNum(rep.outOfStockCount) + ' • قليل: ' + fmtNum(rep.lowStockCount) + '</div>' +
            '</div>' +
            '<div class="wh-kpi-card green">' +
            '<div class="wh-kpi-label"><i class="fa-solid fa-arrow-down"></i> دخل النهاردة</div>' +
            '<div class="wh-kpi-val">+' + fmtNum(rep.todayIn) + '</div>' +
            '<div class="wh-kpi-sub">وارد اليوم</div>' +
            '</div>' +
            '<div class="wh-kpi-card red">' +
            '<div class="wh-kpi-label"><i class="fa-solid fa-arrow-up"></i> خرج النهاردة</div>' +
            '<div class="wh-kpi-val">-' + fmtNum(rep.todayOut) + '</div>' +
            '<div class="wh-kpi-sub">المسحوب اليوم</div>' +
            '</div>' +
            '</div>';

        // Low/out alerts box
        if (alertItems.length > 0) {
            html += '<div class="wh-section-card">' +
                '<div class="wh-section-title"><span>🚨 أصناف محتاجة توريد (' + alertItems.length + ')</span></div>' +
                '<div class="wh-mov-list">';
            alertItems.slice(0, 8).forEach(function (it) {
                var status = core().getStockStatus(it);
                html += '<div class="wh-mov-row">' +
                    '<div class="wh-mov-top">' +
                    '<span class="wh-mov-item">' + esc(it.name) + '</span>' +
                    '<span class="wh-stock-badge ' + status + '">' + (status === 'out' ? 'خلصان (0)' : fmtNum(it.quantity) + ' ' + esc(it.unit)) + '</span>' +
                    '</div>' +
                    '<div style="display:flex;justify-content:flex-end;margin-top:4px;">' +
                    '<button type="button" class="wh-act-btn wh-act-in" style="padding:5px 10px;font-size:11.5px;" onclick="window.BayanWarehouseUI.openMoveModal(\'' + esc(it.id) + '\', \'in\')">+ تسجيل وارد سريع</button>' +
                    '</div>' +
                    '</div>';
            });
            html += '</div></div>';
        }

        // Live real-time feed of all movements (owner sees everything live)
        html += '<div class="wh-section-card">' +
            '<div class="wh-section-title">' +
            '<span>⚡ متابعة الحركات لحظة بلحظة</span>' +
            '<span style="font-size:11.5px;color:var(--text-muted);">آخر ' + recentMovs.length + ' حركة</span>' +
            '</div>';

        if (recentMovs.length === 0) {
            html += '<div class="wh-empty">لسه مفيش حركات دخول أو خروج متسجلة</div>';
        } else {
            html += '<div class="wh-mov-list">';
            recentMovs.forEach(function (m) {
                html += renderMovementRow(m);
            });
            html += '</div>';
        }
        html += '</div>';
        return html;
    }

    function renderReportsTab(st) {
        initDateDefaults();
        var today = core().localDateStr(new Date());
        var rep = core().buildPeriodReport(st.items, st.movements, uiState.reportStart, uiState.reportEnd, today);
        var filteredMovs = core().filterMovements(st.movements, {
            itemId: uiState.logItemId,
            type: uiState.logType,
            startDate: uiState.reportStart,
            endDate: uiState.reportEnd,
            query: uiState.logQuery
        });

        var html = '';

        // Quick Today & Week & Stock Summary
        html += '<div class="wh-kpi-grid">' +
            '<div class="wh-kpi-card red">' +
            '<div class="wh-kpi-label">مسحوب النهاردة</div>' +
            '<div class="wh-kpi-val">' + fmtNum(rep.todayOut) + '</div>' +
            '<div class="wh-kpi-sub">وارد النهاردة: ' + fmtNum(rep.todayIn) + '</div>' +
            '</div>' +
            '<div class="wh-kpi-card amber">' +
            '<div class="wh-kpi-label">مسحوب الأسبوع ده</div>' +
            '<div class="wh-kpi-val">' + fmtNum(rep.weekOut) + '</div>' +
            '<div class="wh-kpi-sub">وارد الأسبوع: ' + fmtNum(rep.weekIn) + '</div>' +
            '</div>' +
            '<div class="wh-kpi-card blue">' +
            '<div class="wh-kpi-label">عدد الأصناف / القطع</div>' +
            '<div class="wh-kpi-val">' + fmtNum(rep.totalItems) + ' صنف</div>' +
            '<div class="wh-kpi-sub">إجمالي القطع: ' + fmtNum(rep.totalPieces) + '</div>' +
            '</div>' +
            '<div class="wh-kpi-card green">' +
            '<div class="wh-kpi-label">قيمة المخزن</div>' +
            '<div class="wh-kpi-val" style="font-size:15px;">' +
            (rep.costPricedCount > 0 ? ('تكلفة: ' + fmtNum(rep.totalCostValue) + ' ج.م') : 'لم تُدخل أسعار') +
            '</div>' +
            '<div class="wh-kpi-sub">' +
            (rep.sellPricedCount > 0 ? ('بيع: ' + fmtNum(rep.totalSellValue) + ' ج.م') : 'ضيف الأسعار في الأصناف لحساب القيمة') +
            '</div>' +
            '</div>' +
            '</div>';

        // Date Range Picker
        html += '<div class="wh-section-card">' +
            '<div class="wh-section-title"><span>📅 تقرير فترة محددة</span></div>' +
            '<div class="wh-chip-group">' +
            '<button type="button" class="wh-chip" onclick="window.BayanWarehouseUI.setReportPreset(\'today\')">النهاردة</button>' +
            '<button type="button" class="wh-chip" onclick="window.BayanWarehouseUI.setReportPreset(\'week\')">آخر 7 أيام</button>' +
            '<button type="button" class="wh-chip" onclick="window.BayanWarehouseUI.setReportPreset(\'month\')">آخر 30 يوم</button>' +
            '</div>' +
            '<div class="wh-range-grid">' +
            '<div class="wh-field"><label>من تاريخ</label><input type="date" class="wh-input" value="' + esc(uiState.reportStart) + '" onchange="window.BayanWarehouseUI.setReportRange(this.value, null)"></div>' +
            '<div class="wh-field"><label>إلى تاريخ</label><input type="date" class="wh-input" value="' + esc(uiState.reportEnd) + '" onchange="window.BayanWarehouseUI.setReportRange(null, this.value)"></div>' +
            '</div>' +
            '<div class="wh-kpi-grid">' +
            '<div class="wh-kpi-card green"><div class="wh-kpi-label">إجمالي الداخل في الفترة</div><div class="wh-kpi-val">+' + fmtNum(rep.periodIn) + '</div></div>' +
            '<div class="wh-kpi-card red"><div class="wh-kpi-label">إجمالي الخارج في الفترة</div><div class="wh-kpi-val">-' + fmtNum(rep.periodOut) + '</div></div>' +
            '</div>';

        // Per-item table for selected period
        if (rep.perItem.length > 0) {
            html += '<div class="wh-table-wrap"><table class="wh-table">' +
                '<thead><tr><th>الصنف</th><th>داخل</th><th>خارج</th><th>الرصيد</th></tr></thead><tbody>';
            rep.perItem.forEach(function (row) {
                html += '<tr>' +
                    '<td>' + esc(row.name) + '</td>' +
                    '<td style="color:#10b981;">+' + fmtNum(row.inQty) + '</td>' +
                    '<td style="color:#ef4444;">-' + fmtNum(row.outQty) + '</td>' +
                    '<td>' + fmtNum(row.currentQty) + ' ' + esc(row.unit) + '</td>' +
                    '</tr>';
            });
            html += '</tbody></table></div>';
        }
        html += '</div>';

        // Filterable Movement History
        html += '<div class="wh-section-card">' +
            '<div class="wh-section-title"><span>📜 سجل الحركة (' + filteredMovs.length + ')</span></div>' +
            '<div class="wh-range-grid">' +
            '<div class="wh-field"><label>الصنف</label><select class="wh-select" onchange="window.BayanWarehouseUI.setLogFilter(\'item\', this.value)">' +
            '<option value="">كل الأصناف</option>' +
            st.allItems.map(function (it) {
                return '<option value="' + esc(it.id) + '" ' + (uiState.logItemId === it.id ? 'selected' : '') + '>' + esc(it.name) + (it.deleted ? ' (محذوف)' : '') + '</option>';
            }).join('') +
            '</select></div>' +
            '<div class="wh-field"><label>النوع</label><select class="wh-select" onchange="window.BayanWarehouseUI.setLogFilter(\'type\', this.value)">' +
            '<option value="all" ' + (uiState.logType === 'all' ? 'selected' : '') + '>الكل</option>' +
            '<option value="in" ' + (uiState.logType === 'in' ? 'selected' : '') + '>وارد فقط</option>' +
            '<option value="out" ' + (uiState.logType === 'out' ? 'selected' : '') + '>صادر / سحب فقط</option>' +
            '<option value="adjust" ' + (uiState.logType === 'adjust' ? 'selected' : '') + '>تسوية جرد</option>' +
            '</select></div>' +
            '</div>';

        if (filteredMovs.length === 0) {
            html += '<div class="wh-empty">مفيش حركات في الفترة أو الفلتر ده</div>';
        } else {
            html += '<div class="wh-mov-list">';
            filteredMovs.slice(0, 100).forEach(function (m) {
                html += renderMovementRow(m);
            });
            html += '</div>';
        }
        html += '</div>';

        return html;
    }

    function renderMovementRow(m) {
        var label = m.type === 'in'
            ? ('+ ' + fmtNum(m.quantity) + ' وارد')
            : (m.type === 'out'
                ? ('- ' + fmtNum(m.quantity) + ' سحب')
                : ('تسوية (' + (m.delta >= 0 ? '+' : '') + fmtNum(m.delta) + ')'));

        return '<div class="wh-mov-row">' +
            '<div class="wh-mov-top">' +
            '<span class="wh-mov-item">' + esc(m.itemName) + '</span>' +
            '<span class="wh-mov-pill ' + esc(m.type) + '">' + label + '</span>' +
            '</div>' +
            '<div class="wh-mov-meta">' +
            '<span>👤 ' + esc(m.actor || 'غير محدد') + '</span>' +
            '<span>📊 ' + fmtNum(m.beforeQty) + ' ⬅ ' + fmtNum(m.afterQty) + ' ' + esc(m.unit || '') + '</span>' +
            '<span>🕒 ' + esc(fmtDateTime(m.timestamp)) + '</span>' +
            '<span>' + deviceLabel(m.device) + '</span>' +
            '</div>' +
            (m.note ? '<div style="font-size:12px;color:var(--text-secondary);margin-top:2px;">📝 ' + esc(m.note) + '</div>' : '') +
            '</div>';
    }

    // ------------------------------------------------------------
    // Modals: Add/Edit Item, Movement (IN/OUT), Photo Lightbox
    // ------------------------------------------------------------
    function ensureModalsExist() {
        if (document.getElementById('wh-item-modal')) return;

        var modalHtml = '' +
            // Add / Edit Item Bottom Sheet
            '<div id="wh-item-modal" class="bottom-sheet-overlay" onclick="if(event.target===this) window.BayanWarehouseUI.closeItemModal()">' +
            '<div class="bottom-sheet-card">' +
            '<div class="sheet-handle"></div>' +
            '<div class="sheet-header">' +
            '<div class="sheet-title" id="wh-item-modal-title">➕ صنف جديد في المخزن</div>' +
            '<button type="button" class="sheet-close-btn" onclick="window.BayanWarehouseUI.closeItemModal()">×</button>' +
            '</div>' +
            '<div class="wh-sheet-body">' +
            '<div class="wh-field"><label>اسم الصنف *</label><input type="text" id="wh-f-name" class="wh-input" placeholder="مثال: مكرونة حوا 400 جم"></div>' +
            '<div class="wh-field"><label>صورة الصنف (بتتضغط تلقائيًا)</label>' +
            '<div class="wh-photo-picker">' +
            '<div id="wh-f-photo-preview" class="wh-photo-preview"><i class="fa-solid fa-image"></i></div>' +
            '<div class="wh-photo-btns">' +
            '<label class="wh-photo-btn"><i class="fa-solid fa-camera"></i> كاميرا<input type="file" accept="image/*" capture="environment" style="display:none" onchange="window.BayanWarehouseUI.onPhotoSelected(event)"></label>' +
            '<label class="wh-photo-btn"><i class="fa-solid fa-images"></i> المعرض<input type="file" accept="image/*" style="display:none" onchange="window.BayanWarehouseUI.onPhotoSelected(event)"></label>' +
            '<button type="button" id="wh-f-photo-clear" class="wh-photo-btn" style="display:none;color:#ef4444;" onclick="window.BayanWarehouseUI.clearDraftPhoto()"><i class="fa-solid fa-xmark"></i> مسح</button>' +
            '</div></div></div>' +
            '<div class="wh-form-grid">' +
            '<div class="wh-field"><label id="wh-f-qty-label">الرصيد الحالي *</label><input type="number" id="wh-f-qty" class="wh-input" inputmode="decimal" min="0" step="any" placeholder="0"></div>' +
            '<div class="wh-field"><label>الوحدة</label><select id="wh-f-unit" class="wh-select">' +
            UNITS.map(function (u) { return '<option value="' + u + '">' + u + '</option>'; }).join('') +
            '</select></div>' +
            '</div>' +
            '<div id="wh-f-adjust-note-wrap" class="wh-field" style="display:none;"><label>سبب تعديل الرصيد (يتسجل كحركة تسوية جرد)</label><input type="text" id="wh-f-adjust-note" class="wh-input" placeholder="مثال: جرد فعلي للمخزن"></div>' +
            '<div class="wh-form-grid">' +
            '<div class="wh-field"><label>سعر البيع (اختياري)</label><input type="number" id="wh-f-sell" class="wh-input" inputmode="decimal" min="0" step="any" placeholder="اختياري"></div>' +
            '<div class="wh-field"><label>سعر التكلفة (اختياري)</label><input type="number" id="wh-f-cost" class="wh-input" inputmode="decimal" min="0" step="any" placeholder="اختياري"></div>' +
            '</div>' +
            '<div class="wh-field"><label>حد التنبيه لقرب النفاذ</label><input type="number" id="wh-f-min" class="wh-input" inputmode="numeric" min="0" value="5"></div>' +
            '<button type="button" class="wh-save-btn" onclick="window.BayanWarehouseUI.submitItemForm()">💾 حفظ الصنف</button>' +
            '</div></div></div>' +

            // Movement Bottom Sheet (IN / OUT)
            '<div id="wh-move-modal" class="bottom-sheet-overlay" onclick="if(event.target===this) window.BayanWarehouseUI.closeMoveModal()">' +
            '<div class="bottom-sheet-card">' +
            '<div class="sheet-handle"></div>' +
            '<div class="sheet-header">' +
            '<div class="sheet-title" id="wh-move-modal-title">تسجيل حركة</div>' +
            '<button type="button" class="sheet-close-btn" onclick="window.BayanWarehouseUI.closeMoveModal()">×</button>' +
            '</div>' +
            '<div class="wh-sheet-body">' +
            '<div id="wh-move-item-summary" style="background:var(--bg-surface);border:1px solid var(--border-glass);border-radius:12px;padding:10px 12px;display:flex;justify-content:space-between;align-items:center;"></div>' +
            '<div class="wh-field"><label id="wh-m-qty-label">الكمية *</label>' +
            '<input type="number" id="wh-m-qty" class="wh-input" inputmode="decimal" min="0" step="any" placeholder="اكتب الكمية" style="font-size:18px;text-align:center;">' +
            '<div class="wh-quick-qty-row">' +
            '<button type="button" class="wh-quick-qty" onclick="window.BayanWarehouseUI.bumpMoveQty(1)">+1</button>' +
            '<button type="button" class="wh-quick-qty" onclick="window.BayanWarehouseUI.bumpMoveQty(5)">+5</button>' +
            '<button type="button" class="wh-quick-qty" onclick="window.BayanWarehouseUI.bumpMoveQty(10)">+10</button>' +
            '<button type="button" class="wh-quick-qty" onclick="window.BayanWarehouseUI.bumpMoveQty(24)">+24</button>' +
            '</div></div>' +
            '<div class="wh-field"><label id="wh-m-actor-label">مين اللي سحب / سجّل؟ *</label><input type="text" id="wh-m-actor" class="wh-input" placeholder="مثال: أحمد / صاحب المحل"></div>' +
            '<div class="wh-field"><label>ملاحظة (اختياري)</label><input type="text" id="wh-m-note" class="wh-input" placeholder="مثال: للمحل / توريد شركة..."></div>' +
            '<button type="button" id="wh-m-submit-btn" class="wh-save-btn" onclick="window.BayanWarehouseUI.submitMoveForm()">تأكيد الحركة</button>' +
            '</div></div></div>' +

            // Photo Lightbox
            '<div id="wh-photo-lightbox" class="wh-lightbox" onclick="this.classList.remove(\'active\')">' +
            '<img id="wh-lightbox-img" src="" alt="">' +
            '<div id="wh-lightbox-caption" class="wh-lightbox-caption"></div>' +
            '<button type="button" class="wh-photo-btn" style="background:#fff;color:#0f172a;">إغلاق ✕</button>' +
            '</div>';

        document.body.insertAdjacentHTML('beforeend', modalHtml);
    }

    function openItemModal(itemId) {
        if (isOwnerLocked()) {
            notify('🔒 الإضافة والتعديل لصاحب المحل بس — فك وضع الكاشير برمز PIN', 'error');
            if (typeof global.openCashierPinModal === 'function') global.openCashierPinModal('exit');
            return;
        }
        ensureModalsExist();
        uiState.editingItemId = itemId || null;

        var item = itemId ? uiState.syncState.itemsMap[String(itemId)] : null;
        uiState.draftPhotoData = (item && item.photoData) || '';

        document.getElementById('wh-item-modal-title').textContent = item ? ('✏️ تعديل: ' + item.name) : '➕ صنف جديد في المخزن';
        document.getElementById('wh-f-name').value = item ? item.name : '';
        document.getElementById('wh-f-qty').value = item ? item.quantity : '';
        document.getElementById('wh-f-qty-label').textContent = item ? 'الرصيد الحالي (تعديله يسجل حركة تسوية جرد)' : 'الرصيد الحالي *';
        document.getElementById('wh-f-adjust-note-wrap').style.display = item ? 'flex' : 'none';
        document.getElementById('wh-f-adjust-note').value = '';
        document.getElementById('wh-f-unit').value = (item && UNITS.indexOf(item.unit) !== -1) ? item.unit : 'قطعة';
        document.getElementById('wh-f-sell').value = (item && item.sellPrice !== null && item.sellPrice !== undefined) ? item.sellPrice : '';
        document.getElementById('wh-f-cost').value = (item && item.costPrice !== null && item.costPrice !== undefined) ? item.costPrice : '';
        document.getElementById('wh-f-min').value = item ? item.minStock : 5;
        renderDraftPhotoPreview();

        document.getElementById('wh-item-modal').classList.add('active');
    }

    function closeItemModal() {
        var el = document.getElementById('wh-item-modal');
        if (el) el.classList.remove('active');
    }

    function renderDraftPhotoPreview() {
        var box = document.getElementById('wh-f-photo-preview');
        var clearBtn = document.getElementById('wh-f-photo-clear');
        if (!box) return;
        if (uiState.draftPhotoData) {
            box.innerHTML = '<img src="' + esc(uiState.draftPhotoData) + '" alt="صورة الصنف">';
            if (clearBtn) clearBtn.style.display = 'inline-flex';
        } else {
            box.innerHTML = '<i class="fa-solid fa-image"></i>';
            if (clearBtn) clearBtn.style.display = 'none';
        }
    }

    async function onPhotoSelected(event) {
        var file = event && event.target && event.target.files && event.target.files[0];
        if (!file) return;
        try {
            notify('⏳ جاري ضغط الصورة...', 'info');
            uiState.draftPhotoData = await global.BayanWarehouseSync.compressImageFile(file);
            renderDraftPhotoPreview();
            notify('✅ الصورة جاهزة بحجم خفيف', 'success');
        } catch (err) {
            notify('❌ تعذر تجهيز الصورة: ' + (err.message || ''), 'error');
        }
        event.target.value = '';
    }

    function clearDraftPhoto() {
        uiState.draftPhotoData = '';
        renderDraftPhotoPreview();
    }

    async function submitItemForm() {
        if (isOwnerLocked()) {
            notify('🔒 متاح لصاحب المحل بس برمز PIN', 'error');
            return;
        }
        var name = document.getElementById('wh-f-name').value.trim();
        var qtyRaw = document.getElementById('wh-f-qty').value;
        var unit = document.getElementById('wh-f-unit').value;
        var sellPrice = document.getElementById('wh-f-sell').value;
        var costPrice = document.getElementById('wh-f-cost').value;
        var minStock = document.getElementById('wh-f-min').value;
        var adjustNote = document.getElementById('wh-f-adjust-note').value.trim();

        if (!name) {
            notify('⚠️ اكتب اسم الصنف الأول', 'error');
            return;
        }

        var client = initClient();
        var actor = client.getLastActor() || 'صاحب المحل';
        var res;
        if (uiState.editingItemId) {
            res = await client.updateItem(uiState.editingItemId, {
                name: name,
                quantity: qtyRaw === '' ? 0 : qtyRaw,
                unit: unit,
                sellPrice: sellPrice === '' ? null : sellPrice,
                costPrice: costPrice === '' ? null : costPrice,
                minStock: minStock === '' ? 5 : minStock,
                photoData: uiState.draftPhotoData
            }, actor, adjustNote || 'تسوية جرد يدوي');
        } else {
            res = await client.createItem({
                name: name,
                quantity: qtyRaw === '' ? 0 : qtyRaw,
                unit: unit,
                sellPrice: sellPrice === '' ? null : sellPrice,
                costPrice: costPrice === '' ? null : costPrice,
                minStock: minStock === '' ? 5 : minStock,
                photoData: uiState.draftPhotoData,
                actor: actor
            });
        }

        if (!res.ok) {
            notify('❌ ' + (res.message || 'حصل خطأ'), 'error');
            return;
        }

        closeItemModal();
        if (res.synced) {
            notify(uiState.editingItemId
                ? (res.adjusted ? '✅ اتعدل الصنف واتسجلت حركة تسوية جرد' : '✅ تم تعديل الصنف ومزامنته')
                : '✅ تم إضافة الصنف ومزامنته لحظيًا', 'success');
        } else {
            notify('📦 اتحفظ محليًا وهيتزامن تلقائيًا أول ما النت يرجع', 'info');
        }
    }

    async function confirmDeleteItem(itemId) {
        if (isOwnerLocked()) {
            notify('🔒 الحذف لصاحب المحل بس — فك وضع الكاشير برمز PIN', 'error');
            if (typeof global.openCashierPinModal === 'function') global.openCashierPinModal('exit');
            return;
        }
        var item = uiState.syncState.itemsMap[String(itemId)];
        if (!item) return;

        var ok = typeof global.showCustomConfirm === 'function'
            ? await global.showCustomConfirm({
                title: 'حذف الصنف من المخزن؟',
                desc: 'متأكد إنك عايز تحذف «' + item.name + '»؟ سجل حركاته السابقة هيفضل محفوظ في التقارير، والصنف مش هيرجع من أي جهاز قديم.',
                iconType: 'danger',
                okText: 'أيوة، احذف',
                cancelText: 'إلغاء'
            })
            : window.confirm('حذف «' + item.name + '» من المخزن؟');

        if (!ok) return;
        var res = await initClient().deleteItem(itemId, 'صاحب المحل');
        if (res.ok) {
            notify(res.synced ? '🗑️ تم حذف الصنف من كل الأجهزة' : '🗑️ اتحفظ الحذف وهيتزامن أول ما النت يرجع', 'success');
        }
    }

    function openMoveModal(itemId, type) {
        ensureModalsExist();
        var item = uiState.syncState.itemsMap[String(itemId)];
        if (!item || item.deleted) {
            notify('⚠️ الصنف مش موجود', 'error');
            return;
        }

        uiState.moveItemId = String(itemId);
        uiState.moveType = type === 'in' ? 'in' : 'out';

        var isIn = uiState.moveType === 'in';
        document.getElementById('wh-move-modal-title').textContent = isIn ? '⬇️ تسجيل وارد (دخول بضاعة)' : '⬆️ تسجيل سحب / صادر من المخزن';
        document.getElementById('wh-move-item-summary').innerHTML =
            '<div><strong style="font-size:14px;">' + esc(item.name) + '</strong><div style="font-size:12px;color:var(--text-muted);">الوحدة: ' + esc(item.unit) + '</div></div>' +
            '<span class="wh-stock-badge ' + core().getStockStatus(item) + '">الرصيد: ' + fmtNum(item.quantity) + '</span>';

        document.getElementById('wh-m-qty-label').textContent = isIn ? 'الكمية اللي دخلت *' : 'الكمية اللي هتتسحب *';
        document.getElementById('wh-m-actor-label').textContent = isIn ? 'مين اللي استلم / سجّل؟ *' : 'مين اللي سحب البضاعة؟ *';
        document.getElementById('wh-m-qty').value = '';
        document.getElementById('wh-m-actor').value = initClient().getLastActor() || '';
        document.getElementById('wh-m-note').value = '';

        var btn = document.getElementById('wh-m-submit-btn');
        btn.className = 'wh-save-btn ' + (isIn ? 'in' : 'out');
        btn.textContent = isIn ? '✅ تأكيد إضافة الوارد' : '✅ تأكيد السحب وخصم الرصيد';

        document.getElementById('wh-move-modal').classList.add('active');
        setTimeout(function () {
            var q = document.getElementById('wh-m-qty');
            if (q) q.focus();
        }, 80);
    }

    function closeMoveModal() {
        var el = document.getElementById('wh-move-modal');
        if (el) el.classList.remove('active');
    }

    function bumpMoveQty(delta) {
        var inp = document.getElementById('wh-m-qty');
        if (!inp) return;
        var cur = Number(inp.value || 0);
        inp.value = String((Number.isFinite(cur) ? cur : 0) + delta);
    }

    async function submitMoveForm() {
        var qty = document.getElementById('wh-m-qty').value;
        var actor = document.getElementById('wh-m-actor').value.trim();
        var note = document.getElementById('wh-m-note').value.trim();

        if (!actor) {
            notify('⚠️ اكتب اسم اللي سحب أو سجّل الحركة', 'error');
            document.getElementById('wh-m-actor').focus();
            return;
        }

        var res = await initClient().recordMovement({
            itemId: uiState.moveItemId,
            type: uiState.moveType,
            quantity: qty,
            actor: actor,
            note: note
        });

        if (!res.ok) {
            notify('❌ ' + (res.message || 'تعذر تسجيل الحركة'), 'error');
            return;
        }

        closeMoveModal();
        var actionWord = uiState.moveType === 'in' ? 'الوارد' : 'السحب';
        if (res.synced) {
            notify('✅ اتسجل ' + actionWord + ' واتحدث الرصيد عند الكل لحظيًا', 'success');
        } else {
            notify('📦 اتسجل ' + actionWord + ' محليًا وهيتزامن أول ما النت يرجع', 'info');
        }
    }

    function openPhotoLightbox(itemId) {
        ensureModalsExist();
        var item = uiState.syncState.itemsMap[String(itemId)];
        if (!item || !item.photoData) return;
        document.getElementById('wh-lightbox-img').src = item.photoData;
        document.getElementById('wh-lightbox-caption').textContent = item.name + ' — الرصيد: ' + fmtNum(item.quantity) + ' ' + item.unit;
        document.getElementById('wh-photo-lightbox').classList.add('active');
    }

    // ------------------------------------------------------------
    // Filter / Sort / Report / Permission helpers
    // ------------------------------------------------------------
    function onSearchInput(val) {
        uiState.searchQuery = val || '';
        // Re-render only list to preserve input focus
        var listWrap = document.querySelector('#mobile-warehouse-view .wh-items-list');
        if (!listWrap) {
            renderWarehouseView();
            return;
        }
        var temp = document.createElement('div');
        temp.innerHTML = renderItemsTab(uiState.syncState, isOwnerLocked());
        var newList = temp.querySelector('.wh-items-list');
        if (newList) listWrap.replaceWith(newList);
    }

    function clearSearch() {
        uiState.searchQuery = '';
        renderWarehouseView();
    }

    function setStockFilter(f) {
        uiState.stockFilter = f;
        renderWarehouseView();
    }

    function toggleSort() {
        uiState.sortBy = uiState.sortBy === 'alpha' ? 'low_stock' : 'alpha';
        renderWarehouseView();
    }

    function jumpToLowStock() {
        uiState.activeSubTab = 'items';
        uiState.stockFilter = 'low';
        renderWarehouseView();
    }

    function setReportPreset(preset) {
        var today = core().localDateStr(new Date());
        if (preset === 'today') {
            uiState.reportStart = today;
            uiState.reportEnd = today;
        } else if (preset === 'week') {
            uiState.reportStart = core().shiftDateStr(today, -6);
            uiState.reportEnd = today;
        } else if (preset === 'month') {
            uiState.reportStart = core().shiftDateStr(today, -29);
            uiState.reportEnd = today;
        }
        renderWarehouseView();
    }

    function setReportRange(start, end) {
        if (start) uiState.reportStart = start;
        if (end) uiState.reportEnd = end;
        renderWarehouseView();
    }

    function setLogFilter(kind, value) {
        if (kind === 'item') uiState.logItemId = value || '';
        if (kind === 'type') uiState.logType = value || 'all';
        renderWarehouseView();
    }

    function togglePermissionMode() {
        if (isOwnerLocked()) {
            if (typeof global.openCashierPinModal === 'function') {
                global.openCashierPinModal('exit');
            }
        } else {
            if (typeof global.enableCashierMode === 'function') {
                global.enableCashierMode();
            }
        }
    }

    function onSerialChanged(serial) {
        initDateDefaults();
        initClient().start(serial);
    }

    function onLogout() {
        if (syncClient) syncClient.clearForLogout();
        switchMainTab('home');
    }

    function onCashierModeChanged() {
        if (uiState.activeMainTab === 'warehouse') {
            renderWarehouseView();
        }
    }

    document.addEventListener('DOMContentLoaded', function () {
        initDateDefaults();
        var serial = localStorage.getItem('app_auth_serial');
        if (serial) {
            initClient().start(serial);
        }
    });

    global.BayanWarehouseUI = {
        switchMainTab: switchMainTab,
        setSubTab: setSubTab,
        onSearchInput: onSearchInput,
        clearSearch: clearSearch,
        setStockFilter: setStockFilter,
        toggleSort: toggleSort,
        jumpToLowStock: jumpToLowStock,
        setReportPreset: setReportPreset,
        setReportRange: setReportRange,
        setLogFilter: setLogFilter,
        openItemModal: openItemModal,
        closeItemModal: closeItemModal,
        onPhotoSelected: onPhotoSelected,
        clearDraftPhoto: clearDraftPhoto,
        submitItemForm: submitItemForm,
        confirmDeleteItem: confirmDeleteItem,
        openMoveModal: openMoveModal,
        closeMoveModal: closeMoveModal,
        bumpMoveQty: bumpMoveQty,
        submitMoveForm: submitMoveForm,
        openPhotoLightbox: openPhotoLightbox,
        togglePermissionMode: togglePermissionMode,
        onSerialChanged: onSerialChanged,
        onLogout: onLogout,
        onCashierModeChanged: onCashierModeChanged,
        getClient: function () { return initClient(); }
    };
})(typeof window !== 'undefined' ? window : globalThis);
