// ============================================================
//  Bayan POS Desktop - «مخزني» Warehouse Tab (View & Withdraw ONLY)
//  All management (add/edit/delete/in/adjust/prices) lives ONLY in
//  the standalone owner app: warehouse-admin.html
// ============================================================
(function (global) {
    'use strict';

    var state = {
        isOpen: false,
        activeTab: 'items', // 'items' | 'live' | 'reports' | 'photos'
        searchQuery: '',
        sortBy: 'alpha',
        stockFilter: 'all',
        itemsLimit: 120,
        moveItemId: null,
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
    var appDeviceGate = null;

    function getAppDeviceGate() {
        if (appDeviceGate) return appDeviceGate;
        if (!global.BayanDeviceGate) return null;
        appDeviceGate = global.BayanDeviceGate.create({
            appType: 'desktop',
            appName: 'برنامج بيان على الكمبيوتر',
            saveName: function (name) { return saveDeviceName(name); }
        });
        return appDeviceGate;
    }

    function updateAppDeviceGate(st) {
        var gate = getAppDeviceGate();
        if (gate) gate.update(st);
    }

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

    function notify(msg, type) {
        if (typeof global.showToast === 'function') global.showToast(msg, type || 'info');
    }

    function initClient() {
        if (syncClient) return syncClient;
        if (!global.BayanWarehouseSync || !global.BayanWarehouseCore) return null;
        syncClient = global.BayanWarehouseSync.createClient({
            getDb: function () { return global.db || null; },
            getSerial: function () { return localStorage.getItem('app_auth_serial') || ''; },
            deviceTag: 'desktop',
            role: 'withdraw_only',
            onStateChange: function (st) {
                var costFlipped = !state.syncState ||
                    state.syncState.canViewCostValue !== st.canViewCostValue;
                state.syncState = st;
                updateAppDeviceGate(st);
                if (global.BayanWarehouseNotificationsUI) {
                    global.BayanWarehouseNotificationsUI.update('desktop', st);
                }
                if (global.BayanSharedNotes) global.BayanSharedNotes.update('desktop', st);
                if (state.isOpen || costFlipped) render(true);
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
            },
            onNotification: function (notification, st) {
                if (global.BayanWarehouseNotificationsUI) {
                    global.BayanWarehouseNotificationsUI.handleIncoming('desktop', notification, st);
                }
            }
        });
        if (global.BayanSharedNotes) {
            global.BayanSharedNotes.attach('desktop', syncClient, { toast: notify, state: state.syncState });
        }
        if (global.BayanWarehouseNotificationsUI) {
            global.BayanWarehouseNotificationsUI.attach('desktop', syncClient, {
                iconUrl: 'icons/icon-192x192.png',
                toast: notify,
                state: state.syncState
            });
        }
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
            '      <div class="dwh-title">🏭 مخزني — عرض وسحب البضاعة</div>' +
            '      <span id="dwh-serial-pill" class="dwh-pill">🔑 السيريال: -</span>' +
            '    </div>' +
            '    <div class="dwh-header-left">' +
            '      <span id="dwh-sync-pill" class="dwh-pill state-synced"><span class="dwh-dot"></span><span class="dwh-sync-txt">متزامن لحظيًا ⚡</span></span>' +
            '      <span id="dwh-notif-bell"></span>' +
            '      <span class="dwh-pill">📦 عرض وسحب فقط</span>' +
            '    </div>' +
            '  </div>' +
            '  <div class="dwh-nav">' +
            '    <button type="button" id="dwh-tab-items" class="dwh-tab-btn active" onclick="window.BayanDesktopWarehouse.setTab(\'items\')">📦 الأصناف والسحب</button>' +
            '    <button type="button" id="dwh-tab-live" class="dwh-tab-btn" onclick="window.BayanDesktopWarehouse.setTab(\'live\')">⚡ المتابعة اللحظية</button>' +
            '    <button type="button" id="dwh-tab-reports" class="dwh-tab-btn" onclick="window.BayanDesktopWarehouse.setTab(\'reports\')">📊 التقارير والسجل</button>' +
            '    <button type="button" id="dwh-tab-photos" class="dwh-tab-btn" onclick="window.BayanDesktopWarehouse.setTab(\'photos\')">🖼️ الصور</button>' +
            '  </div>' +
            '  <div id="dwh-body" class="dwh-body"></div>' +
            '</div>' +

            // Withdraw-Only Modal
            '<div id="dwh-move-modal" class="dwh-modal-backdrop" onclick="if(event.target===this) window.BayanDesktopWarehouse.closeWithdrawModal()">' +
            '  <div class="dwh-modal">' +
            '    <div class="dwh-card-title"><span>⬆️ تسجيل سحب من المخزن</span><button type="button" class="dwh-btn" onclick="window.BayanDesktopWarehouse.closeWithdrawModal()">✕</button></div>' +
            '    <div id="dwh-move-summary" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:10px 12px;display:flex;justify-content:space-between;align-items:center;"></div>' +
            '    <div class="dwh-field"><label>الكمية اللي هتتسحب *</label><input type="number" id="dwh-m-qty" class="dwh-input" min="0" step="any" placeholder="اكتب الكمية" style="font-size:18px;text-align:center;"></div>' +
            '    <div class="dwh-field"><label>مين اللي سحب البضاعة؟ *</label><input type="text" id="dwh-m-actor" class="dwh-input" placeholder="مثال: أحمد / محمد"></div>' +
            '    <div class="dwh-field"><label>ملاحظة (اختياري)</label><input type="text" id="dwh-m-note" class="dwh-input" placeholder="ملاحظة اختيارية"></div>' +
            '    <button type="button" class="dwh-btn danger" style="justify-content:center;padding:12px;" onclick="window.BayanDesktopWarehouse.submitWithdrawForm()">✅ تأكيد السحب وخصم الرصيد</button>' +
            '  </div>' +
            '</div>' +

            // Photo Lightbox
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
        var client = initClient();
        if (global.BayanWarehousePhotos && client) {
            global.BayanWarehousePhotos.attach('desktop', client, notify, render);
        }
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
        state.activeTab = (tab === 'live' || tab === 'reports' || tab === 'photos') ? tab : 'items';
        render();
    }

    function render(force) {
        if ((!state.isOpen && !force) || !core()) return;
        if (!document.getElementById('dwh-body')) return;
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

        var bell = document.getElementById('dwh-notif-bell');
        if (bell && global.BayanWarehouseNotificationsUI) {
            bell.innerHTML = global.BayanWarehouseNotificationsUI.renderBell('desktop', state.syncState);
        }
        ['items', 'live', 'reports', 'photos'].forEach(function (t) {
            var btn = document.getElementById('dwh-tab-' + t);
            if (btn) btn.classList.toggle('active', state.activeTab === t);
        });

        var body = document.getElementById('dwh-body');
        if (!body) return;
        if (state.syncState.deviceStatus && state.syncState.deviceStatus !== 'approved') {
            body.innerHTML = renderDeviceGate(state.syncState);
            return;
        }

        var today = core().localDateStr(new Date());
        var rep = core().buildPeriodReport(state.syncState.items, state.syncState.movements, today, today, today);

        var summaryHtml = '<div class="dwh-kpi-grid">' +
            '<div class="dwh-kpi blue"><div class="dwh-kpi-label">إجمالي الأصناف</div><div class="dwh-kpi-val">' + fmtNum(rep.totalItems) + '</div><div class="dwh-kpi-sub">إجمالي القطع: ' + fmtNum(rep.totalPieces) + '</div></div>' +
            '<div class="dwh-kpi amber" style="cursor:pointer;" onclick="window.BayanDesktopWarehouse.setFilter(\'low\')"><div class="dwh-kpi-label">خلص أو قرب يخلص</div><div class="dwh-kpi-val">' + fmtNum(rep.alertCount) + '</div><div class="dwh-kpi-sub">خلصان: ' + fmtNum(rep.outOfStockCount) + ' • قليل: ' + fmtNum(rep.lowStockCount) + '</div></div>' +
            '<div class="dwh-kpi red"><div class="dwh-kpi-label">اتسحب النهاردة</div><div class="dwh-kpi-val">' + fmtNum(rep.todayOut) + '</div><div class="dwh-kpi-sub">إجمالي السحب اليوم</div></div>' +
            '<div class="dwh-kpi green"><div class="dwh-kpi-label">قيمة المخزن بالتكلفة</div><div class="dwh-kpi-val">' + (state.syncState.canViewCostValue === false ? '🔒 مخفية' : fmtNum(rep.totalCostValue) + ' ج.م') + '</div><div class="dwh-kpi-sub">بسعر البيع: ' + fmtNum(rep.totalSellValue) + ' ج.م</div></div>' +
            '</div>';

        if (global.BayanWarehouseReports) {
            global.BayanWarehouseReports.attach('desktop', state, render);
        }
        body.innerHTML = summaryHtml + (state.activeTab === 'items'
            ? renderItemsTab(state.syncState)
            : (state.activeTab === 'live'
                ? (global.BayanWarehouseReports
                    ? global.BayanWarehouseReports.renderLive('desktop', state.syncState)
                    : renderWithdrawalsTab(state.syncState))
                : (state.activeTab === 'reports'
                    ? (global.BayanWarehouseReports
                        ? global.BayanWarehouseReports.renderReports('desktop', state.syncState)
                        : renderWithdrawalsTab(state.syncState))
                    : (global.BayanWarehousePhotos
                        ? (initClient().ensurePhotos(), global.BayanWarehousePhotos.render('desktop', state.syncState.photos, { readOnly: true }))
                        : '<div class="dwh-card">الصور غير متاحة دلوقتي</div>'))));
    }


    function renderDeviceGate(st) {
        var rejected = st.deviceStatus === 'rejected';
        var device = st.currentDevice || {};
        var html = '<div class="dwh-card" style="text-align:center;padding:36px 22px;">' +
            '<div style="font-size:44px;">' + (rejected ? '⛔' : '⏳') + '</div>' +
            '<div style="font-size:20px;font-weight:900;margin:12px 0;">' +
            (rejected ? 'الجهاز ده موقوف من لوحة التحكم' : 'الجهاز ده مستني موافقة صاحب المحل') + '</div>' +
            '<div style="line-height:1.9;">' +
            (rejected
                ? 'مش هتقدر تشوف بيانات المخزن من الجهاز ده. كلّم صاحب المحل لو ده بالغلط.'
                : 'افتح لوحة تحكم مخزني ووافق على الجهاز ده من قسم «الأجهزة المتصلة»، وبعدها البيانات هتظهر هنا على طول.') +
            '</div>';
        if (!rejected) {
            html += '<div style="max-width:420px;margin:18px auto 0;text-align:right;">' +
                '<label style="font-weight:800;">اسم الجهاز ده</label>' +
                '<input type="text" id="dwh-device-name" class="dwh-input" style="width:100%;margin-top:6px;" ' +
                'placeholder="مثال: كمبيوتر المحل" value="' + esc(device.name || '') + '">' +
                '<button type="button" class="dwh-btn" style="width:100%;justify-content:center;margin-top:8px;" ' +
                'onclick="window.BayanDesktopWarehouse.saveDeviceName()">حفظ اسم الجهاز</button></div>';
        }
        return html + '</div>';
    }

    async function saveDeviceName(nameOverride) {
        var input = document.getElementById('bayan-device-gate-name') ||
            document.getElementById('dwh-device-name');
        var name = typeof nameOverride === 'string' ? nameOverride : (input ? input.value : '');
        var res = await initClient().setDeviceName(name);
        notify(res.ok ? ('✅ اتحفظ اسم الجهاز' + (res.unchanged ? '' :
            '، وفاضل لك ' + (res.remaining === undefined ? '' : res.remaining) + ' مرة تغيير'))
            : ('⚠️ ' + (res.message || 'اكتب اسم الجهاز')), res.ok ? 'success' : 'error');
        updateAppDeviceGate(initClient().getState());
        if (state.isOpen) render();
        return res;
    }

    function renderItemsTab(st) {
        var filtered = core().searchItems(st.items, state.searchQuery, state.sortBy, state.stockFilter);
        var outCount = st.items.filter(function (i) { return core().getStockStatus(i) === 'out'; }).length;
        var lowCount = st.items.filter(function (i) { var s = core().getStockStatus(i); return s === 'out' || s === 'low'; }).length;

        var html = '<div class="dwh-toolbar">' +
            '<input type="text" id="dwh-search-input" class="dwh-search-input" placeholder="🔍 دوّر على صنف بالاسم (بحث عربي ذكي)..." value="' + esc(state.searchQuery) + '" oninput="window.BayanDesktopWarehouse.onSearch(this.value)">' +
            '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">' +
            '<button type="button" class="dwh-btn ' + (state.stockFilter === 'all' ? 'active' : '') + '" onclick="window.BayanDesktopWarehouse.setFilter(\'all\')">الكل (' + st.items.length + ')</button>' +
            '<button type="button" class="dwh-btn ' + (state.stockFilter === 'low' ? 'active' : '') + '" onclick="window.BayanDesktopWarehouse.setFilter(\'low\')">⚠️ ناقص (' + lowCount + ')</button>' +
            '<button type="button" class="dwh-btn ' + (state.stockFilter === 'out' ? 'active' : '') + '" onclick="window.BayanDesktopWarehouse.setFilter(\'out\')">🔴 خلصان (' + outCount + ')</button>' +
            '<button type="button" class="dwh-btn" onclick="window.BayanDesktopWarehouse.toggleSort()">↕️ ' + (state.sortBy === 'alpha' ? 'أبجدي أ-ي' : 'الأقل رصيدًا') + '</button>' +
            '</div></div>';

        html += '<div id="dwh-items-grid" class="dwh-items-grid">';
        if (filtered.length === 0) {
            html += '<div class="dwh-card" style="grid-column:1/-1;text-align:center;color:#64748b;padding:32px;font-weight:700;">' +
                (st.items.length === 0 ? 'المخزن فاضي لسه — إضافة الأصناف بتكون من لوحة تحكم البضاعة المستقلة لصاحب المحل' : 'مفيش أصناف مطابقة للبحث ده') +
                '</div>';
        } else {
            filtered.slice(0, state.itemsLimit).forEach(function (item) {
                var status = core().getStockStatus(item);
                var badgeText = status === 'out'
                    ? 'خلصان (0 ' + esc(item.unit) + ')'
                    : (status === 'low' ? 'قرب يخلص: ' + fmtNum(item.quantity) + ' ' + esc(item.unit) : fmtNum(item.quantity) + ' ' + esc(item.unit));
                var thumb = item.photoData ? '<img src="' + esc(item.photoData) + '" alt="">' : '<i class="fa-solid fa-box"></i>';
                var sellPrice = '';
                if (item.wholesalePrice !== null && item.wholesalePrice !== undefined) {
                    sellPrice += '<span>جملة: ' + fmtNum(item.wholesalePrice) + ' ج.م</span>';
                }
                if (item.retailPrice !== null && item.retailPrice !== undefined) {
                    sellPrice += '<span>قطاعي: ' + fmtNum(item.retailPrice) + ' ج.م</span>';
                }
                if (!sellPrice && item.sellPrice !== null && item.sellPrice !== undefined) {
                    sellPrice = '<span>السعر: ' + fmtNum(item.sellPrice) + ' ج.م</span>';
                }
                var isZero = Number(item.quantity || 0) <= 0;
                var withdrawBlocked = st.canWithdraw === false;

                html += '<div class="dwh-item-card status-' + status + '">' +
                    '<div class="dwh-item-head">' +
                    '  <div class="dwh-thumb" onclick="window.BayanDesktopWarehouse.openLightbox(\'' + esc(item.id) + '\')" title="تكبير الصورة">' + thumb + '</div>' +
                    '  <div style="flex:1;min-width:0;">' +
                    '    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">' +
                    '      <strong style="font-size:15.5px;white-space:normal;word-break:break-word;line-height:1.4;">' + esc(item.name) + '</strong>' +
                    '      <span class="dwh-badge ' + status + '">' + badgeText + '</span>' +
                    '    </div>' +
                    '    <div style="font-size:12.5px;color:#64748b;margin-top:5px;display:flex;gap:10px;flex-wrap:wrap;">' +
                    '      <span>الوحدة: ' + esc(item.unit) + '</span>' + sellPrice +
                    '    </div>' +
                    (item.notes ? '    <div style="font-size:12.5px;color:#475569;margin-top:4px;">📝 ' + esc(item.notes) + '</div>' : '') +
                    '  </div>' +
                    '</div>' +
                    '<button type="button" class="dwh-btn out" style="width:100%;justify-content:center;" ' +
                    ((isZero || withdrawBlocked) ? 'disabled style="width:100%;justify-content:center;opacity:0.55;cursor:not-allowed;"' : '') +
                    ' onclick="window.BayanDesktopWarehouse.openWithdrawModal(\'' + esc(item.id) + '\')">' +
                    (withdrawBlocked ? '🔒 صلاحية السحب مقفولة على الجهاز ده' : (isZero ? 'الرصيد صفر — غير متاح للسحب' : '⬆️ تسجيل سحب من المخزن')) +
                    '</button>' +
                    '</div>';
            });
            if (filtered.length > state.itemsLimit) {
                html += '<button type="button" class="dwh-btn" style="grid-column:1/-1;justify-content:center;" onclick="window.BayanDesktopWarehouse.showMoreItems()">عرض المزيد (' + (filtered.length - state.itemsLimit) + ' صنف كمان)</button>';
            }
        }
        html += '</div>';
        return html;
    }

    function showMoreItems() { state.itemsLimit += 120; render(); }

    function renderWithdrawalsTab(st) {
        var outs = st.movements.filter(function (m) { return m && m.type === 'out'; }).slice(0, 60);
        var html = '<div class="dwh-card"><div class="dwh-card-title">📋 آخر عمليات السحب (' + outs.length + ')</div>';
        if (outs.length === 0) {
            html += '<div style="text-align:center;color:#64748b;padding:24px;font-weight:700;">مفيش عمليات سحب متسجلة لسه</div>';
        } else {
            html += '<div class="dwh-table-wrap"><table class="dwh-table"><thead><tr><th>الوقت</th><th>الصنف</th><th>الكمية المسحوبة</th><th>الرصيد بعد السحب</th><th>مين سحب</th><th>الملاحظة</th><th>الجهاز</th></tr></thead><tbody>' +
                outs.map(function (m) {
                    return '<tr><td>' + esc(fmtDateTime(m.timestamp)) + '</td><td>' + esc(m.itemName) + '</td>' +
                        '<td><span class="dwh-badge out">-' + fmtNum(m.quantity) + ' ' + esc(m.unit || '') + '</span></td>' +
                        '<td>' + fmtNum(m.afterQty) + '</td><td>' + esc(m.actor || '-') + '</td><td>' + esc(m.note || '-') + '</td><td>' + deviceLabel(m.device) + '</td></tr>';
                }).join('') +
                '</tbody></table></div>';
        }
        html += '</div>';
        return html;
    }

    function onSearch(val) {
        state.searchQuery = val || '';
        var grid = document.getElementById('dwh-items-grid');
        if (!grid) return render();
        var tmp = document.createElement('div');
        tmp.innerHTML = renderItemsTab(state.syncState);
        var nextGrid = tmp.querySelector('#dwh-items-grid');
        if (nextGrid) grid.replaceWith(nextGrid);
    }

    function setFilter(f) { state.stockFilter = f; state.activeTab = 'items'; render(); }
    function toggleSort() { state.sortBy = state.sortBy === 'alpha' ? 'low_stock' : 'alpha'; render(); }

    function openWithdrawModal(itemId) {
        if (state.syncState.canWithdraw === false) {
            notify('🔒 صلاحية السحب مقفولة على الجهاز ده من لوحة التحكم', 'error');
            return;
        }
        var item = state.syncState.itemsMap[String(itemId)];
        if (!item || item.deleted) return;
        if (Number(item.quantity || 0) <= 0) {
            notify('❌ الرصيد صفر — ما ينفعش تسحب منه', 'error');
            return;
        }
        state.moveItemId = String(itemId);
        document.getElementById('dwh-move-summary').innerHTML =
            '<strong>' + esc(item.name) + '</strong><span class="dwh-badge ' + core().getStockStatus(item) + '">الرصيد: ' + fmtNum(item.quantity) + ' ' + esc(item.unit) + '</span>';
        document.getElementById('dwh-m-qty').value = '';
        document.getElementById('dwh-m-actor').value = initClient().getLastActor() || localStorage.getItem('acc_user_name') || '';
        document.getElementById('dwh-m-note').value = '';
        document.getElementById('dwh-move-modal').classList.add('active');
        setTimeout(function () { document.getElementById('dwh-m-qty').focus(); }, 60);
    }

    function closeWithdrawModal() {
        var el = document.getElementById('dwh-move-modal');
        if (el) el.classList.remove('active');
    }

    async function submitWithdrawForm() {
        var qty = document.getElementById('dwh-m-qty').value;
        var actor = document.getElementById('dwh-m-actor').value.trim();
        var note = document.getElementById('dwh-m-note').value.trim();
        if (!actor) { notify('⚠️ اكتب اسم اللي سحب البضاعة', 'error'); return; }

        var res = await initClient().recordMovement({
            itemId: state.moveItemId,
            type: 'out',
            quantity: qty,
            actor: actor,
            note: note
        });
        if (!res.ok) { notify('❌ ' + (res.message || 'تعذر تسجيل السحب'), 'error'); return; }
        closeWithdrawModal();
        notify(res.synced ? '✅ تم تسجيل السحب ومزامنته لحظيًا مع كل الأجهزة' : '📦 اتسجل السحب محليًا وهيتزامن عند رجوع النت', 'success');
    }

    function openLightbox(itemId) {
        var item = state.syncState.itemsMap[String(itemId)];
        if (!item || !item.photoData) return;
        document.getElementById('dwh-lb-img').src = item.photoData;
        document.getElementById('dwh-lb-cap').textContent = item.name + ' — الرصيد: ' + fmtNum(item.quantity) + ' ' + item.unit;
        document.getElementById('dwh-lightbox').classList.add('active');
    }

    function startSyncIfLoggedIn(serialOverride) {
        var serial = serialOverride || localStorage.getItem('app_auth_serial') || '';
        if (!serial) {
            var gate = getAppDeviceGate();
            if (gate) gate.hide();
            return;
        }
        var appGate = getAppDeviceGate();
        if (appGate) appGate.showChecking(serial);
        var c = initClient();
        if (c) c.start(serial);
    }

    // Start immediately (this script loads after cloud-sync): approval is
    // for the whole desktop program, not only when «مخزني» is opened.
    startSyncIfLoggedIn();
    window.addEventListener('load', function () { startSyncIfLoggedIn(); });

    global.BayanDesktopWarehouse = {
        open: open,
        close: close,
        setTab: setTab,
        showMoreItems: showMoreItems,
        onSearch: onSearch,
        setFilter: setFilter,
        toggleSort: toggleSort,
        openWithdrawModal: openWithdrawModal,
        closeWithdrawModal: closeWithdrawModal,
        submitWithdrawForm: submitWithdrawForm,
        openLightbox: openLightbox,
        saveDeviceName: saveDeviceName,
        startSyncIfLoggedIn: startSyncIfLoggedIn,
        getAppDeviceGate: getAppDeviceGate,
        getClient: function () { return initClient(); }
    };
})(typeof window !== 'undefined' ? window : globalThis);
