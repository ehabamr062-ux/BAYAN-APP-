// ============================================================
//  Bayan Mobile Lite - «مخزني» Warehouse UI (View & Withdraw ONLY)
//  All management (add/edit/delete/in/adjust/prices) lives ONLY in
//  the standalone owner app: warehouse-admin.html
// ============================================================
(function (global) {
    'use strict';

    var uiState = {
        activeMainTab: 'home', // 'home' | 'warehouse' | 'shortages'
        activeSubTab: 'items', // 'items' | 'live' | 'reports' | 'photos'
        searchQuery: '',
        sortBy: 'alpha',       // 'alpha' | 'low_stock'
        stockFilter: 'all',    // 'all' | 'low' | 'out'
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
            appType: 'mobile',
            appName: 'بيان موبايل لايت',
            saveName: function (name) { return saveDeviceName(name); }
        });
        return appDeviceGate;
    }

    function updateAppDeviceGate(state) {
        var gate = getAppDeviceGate();
        if (gate) gate.update(state);
    }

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
        if (typeof global.showToast === 'function') {
            global.showToast(msg, type || 'info');
        }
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
            role: 'withdraw_only',
            onStateChange: function (state) {
                var costFlipped = !uiState.syncState ||
                    uiState.syncState.canViewCostValue !== state.canViewCostValue;
                uiState.syncState = state;
                updateAppDeviceGate(state);
                if (global.BayanWarehouseNotificationsUI) {
                    global.BayanWarehouseNotificationsUI.update('mobile', state);
                }
                if (global.BayanSharedNotes) global.BayanSharedNotes.update('mobile', state);
                if (uiState.activeMainTab === 'warehouse' || costFlipped) {
                    renderWarehouseView();
                }
                renderDeviceNameSettings();
                updateWarehouseNavBadge();
                updateShortagesNavBadge();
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
            },
            onNotification: function (notification, state) {
                if (global.BayanWarehouseNotificationsUI) {
                    global.BayanWarehouseNotificationsUI.handleIncoming('mobile', notification, state);
                }
            }
        });
        if (global.BayanWarehousePhotos) {
            global.BayanWarehousePhotos.attach('mobile', syncClient, notify, renderWarehouseView);
        }
        if (global.BayanWarehouseReports) {
            global.BayanWarehouseReports.attach('mobile', uiState, renderWarehouseView);
        }
        if (global.BayanSharedNotes) {
            global.BayanSharedNotes.attach('mobile', syncClient, {
                toast: notify, state: uiState.syncState, containerId: 'mobile-notes-container',
                containerIds: ['mobile-notes-container', 'mobile-shortages-container']
            });
            global.BayanSharedNotes.renderInto('mobile', 'mobile-notes-container');
        }
        if (global.BayanWarehouseNotificationsUI) {
            global.BayanWarehouseNotificationsUI.attach('mobile', syncClient, {
                iconUrl: 'icons/icon-192x192.png',
                toast: notify,
                state: uiState.syncState
            });
        }
        return syncClient;
    }

    function updateWarehouseNavBadge() {
        var navBtn = document.getElementById('nav-item-warehouse');
        if (!navBtn || !core()) return;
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

    function switchMainTab(tab) {
        uiState.activeMainTab = (tab === 'warehouse' || tab === 'shortages') ? tab : 'home';
        var homeEl = document.getElementById('mobile-home-view');
        var whEl = document.getElementById('mobile-warehouse-view');
        var shEl = document.getElementById('mobile-shortages-view');
        var navHome = document.getElementById('nav-item-home');
        var navWh = document.getElementById('nav-item-warehouse');
        var navSh = document.getElementById('nav-item-shortages');

        if (homeEl) homeEl.style.display = uiState.activeMainTab === 'home' ? '' : 'none';
        if (whEl) whEl.style.display = uiState.activeMainTab === 'warehouse' ? 'flex' : 'none';
        if (shEl) shEl.style.display = uiState.activeMainTab === 'shortages' ? 'block' : 'none';
        if (navHome) navHome.classList.toggle('active', uiState.activeMainTab === 'home');
        if (navWh) navWh.classList.toggle('active', uiState.activeMainTab === 'warehouse');
        if (navSh) navSh.classList.toggle('active', uiState.activeMainTab === 'shortages');

        if (uiState.activeMainTab === 'warehouse') {
            initClient().start();
            renderWarehouseView();
        } else if (uiState.activeMainTab === 'shortages') {
            initClient().start();
            if (global.BayanSharedNotes) {
                global.BayanSharedNotes.openNotes('mobile');
                global.BayanSharedNotes.renderInto('mobile', 'mobile-shortages-container');
            }
        }
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    function updateShortagesNavBadge() {
        var navBtn = document.getElementById('nav-item-shortages');
        if (!navBtn) return;
        var pending = (uiState.syncState.shortages || []).filter(function (i) {
            return !i.done;
        }).length;
        var badge = navBtn.querySelector('.wh-nav-dot');
        if (pending > 0) {
            if (!badge) {
                badge = document.createElement('span');
                badge.className = 'wh-nav-dot';
                badge.style.cssText = 'position:absolute;top:4px;left:18%;background:#f59e0b;color:#fff;font-size:10px;font-weight:800;min-width:16px;height:16px;border-radius:999px;display:flex;align-items:center;justify-content:center;padding:0 4px;';
                navBtn.style.position = 'relative';
                navBtn.appendChild(badge);
            }
            badge.textContent = pending > 99 ? '99+' : String(pending);
        } else if (badge) {
            badge.remove();
        }
    }

    var deviceNameRenderKey = '';
    function renderDeviceNameSettings() {
        var el = document.getElementById('mobile-device-name-container');
        if (!el || !core()) return;
        var device = uiState.syncState.currentDevice || {};
        var count = device.nameChangeCount || 0;
        var limit = device.nameChangeLimit === undefined ? 2 : device.nameChangeLimit;
        var remaining = core().deviceRenameRemaining(device);
        var key = [device.name || '', count, limit].join('|');
        if (key === deviceNameRenderKey && el.innerHTML) return;
        deviceNameRenderKey = key;
        el.innerHTML =
            '<div style="font-size:13px;line-height:1.9;margin-bottom:10px;">اسم الجهاز الحالي: <strong>' +
            esc(device.name || 'لسه ما اتسجلش') + '</strong><br>غيّرت الاسم ' + count +
            ' مرة من ' + limit + ' مسموحة، وفاضل لك ' + remaining + ' مرة.' +
            (remaining > 0 ? '' : '<br>خلصت مرات التغيير، وصاحب المحل يقدر يسمح لك تاني من لوحة التحكم.') +
            '</div>' +
            '<input type="text" id="mobile-device-rename-input" class="wh-search-input" ' +
            'style="width:100%;box-sizing:border-box;" maxlength="60" ' +
            'placeholder="اكتب اسم الجهاز الجديد" value="' + esc(device.name || '') + '"' +
            (remaining > 0 ? '' : ' disabled') + '>' +
            '<button type="button" class="wh-act-btn" style="width:100%;margin-top:10px;min-height:48px;" ' +
            'onclick="window.BayanWarehouseUI.saveDeviceName(document.getElementById(\'mobile-device-rename-input\').value)"' +
            (remaining > 0 ? '' : ' disabled') + '>💾 حفظ اسم الجهاز</button>';
    }

    function setSubTab(sub) {
        uiState.activeSubTab = (sub === 'live' || sub === 'reports' || sub === 'photos') ? sub : 'items';
        renderWarehouseView();
    }

    function renderWarehouseView() {
        var container = document.getElementById('mobile-warehouse-view');
        if (!container || !core()) return;

        var st = uiState.syncState;
        if (st.deviceStatus && st.deviceStatus !== 'approved') {
            container.innerHTML = renderDeviceGate(st);
            return;
        }
        var syncStatus = st.syncStatus || { state: 'synced', label: 'متزامن لحظيًا ⚡' };
        var today = core().localDateStr(new Date());
        var rep = core().buildPeriodReport(st.items, st.movements, today, today, today);

        var html = '';
        // Honest sync bar + clear read/withdraw indicator
        html += '<div class="wh-topbar">' +
            '<div id="wh-sync-pill" class="wh-sync-pill state-' + esc(syncStatus.state) + '">' +
            '<span class="wh-sync-dot"></span>' +
            '<span class="wh-sync-text">' + esc(syncStatus.label) + '</span>' +
            '</div>' +
            (global.BayanWarehouseNotificationsUI
                ? global.BayanWarehouseNotificationsUI.renderBell('mobile', st) : '') +
            '<span class="wh-mode-chip" style="cursor:default;"><i class="fa-solid fa-dolly"></i> عرض وسحب</span>' +
            '</div>';

        // Compact 3-stat summary (no admin controls)
        html += '<div class="wh-kpi-grid" style="grid-template-columns:repeat(2,1fr);gap:8px;">' +
            '<div class="wh-kpi-card blue" style="padding:10px;"><div class="wh-kpi-label" style="font-size:11px;">الأصناف</div><div class="wh-kpi-val" style="font-size:17px;">' + fmtNum(rep.totalItems) + '</div></div>' +
            '<div class="wh-kpi-card amber" style="padding:10px;cursor:pointer;" onclick="window.BayanWarehouseUI.setStockFilter(\'low\')"><div class="wh-kpi-label" style="font-size:11px;">نواقص</div><div class="wh-kpi-val" style="font-size:17px;">' + fmtNum(rep.alertCount) + '</div></div>' +
            '<div class="wh-kpi-card red" style="padding:10px;"><div class="wh-kpi-label" style="font-size:11px;">مسحوب اليوم</div><div class="wh-kpi-val" style="font-size:17px;">' + fmtNum(rep.todayOut) + '</div></div>' +
            '<div class="wh-kpi-card green" style="padding:10px;"><div class="wh-kpi-label" style="font-size:11px;">قيمة المخزن بالتكلفة</div><div class="wh-kpi-val" style="font-size:17px;">' + (st.canViewCostValue === false ? '🔒 مخفية' : fmtNum(rep.totalCostValue) + ' ج.م') + '</div></div>' +
            '</div>';

        // Same tabs as owner admin, view-only (withdrawal stays in items)
        html += '<div class="wh-subtabs" style="grid-template-columns:1fr 1fr 1fr 1fr;">' +
            '<button type="button" class="wh-subtab-btn ' + (uiState.activeSubTab === 'items' ? 'active' : '') + '" onclick="window.BayanWarehouseUI.setSubTab(\'items\')">' +
            '<i class="fa-solid fa-boxes-stacked"></i><span>الأصناف والسحب</span></button>' +
            '<button type="button" class="wh-subtab-btn ' + (uiState.activeSubTab === 'live' ? 'active' : '') + '" onclick="window.BayanWarehouseUI.setSubTab(\'live\')">' +
            '<i class="fa-solid fa-bolt"></i><span>المتابعة اللحظية</span></button>' +
            '<button type="button" class="wh-subtab-btn ' + (uiState.activeSubTab === 'reports' ? 'active' : '') + '" onclick="window.BayanWarehouseUI.setSubTab(\'reports\')">' +
            '<i class="fa-solid fa-chart-column"></i><span>التقارير والسجل</span></button>' +
            '<button type="button" class="wh-subtab-btn ' + (uiState.activeSubTab === 'photos' ? 'active' : '') + '" onclick="window.BayanWarehouseUI.setSubTab(\'photos\')">' +
            '<i class="fa-solid fa-images"></i><span>الصور</span></button>' +
            '</div>';

        if (uiState.activeSubTab === 'items') {
            html += renderItemsTab(st);
        } else if (uiState.activeSubTab === 'live') {
            initClient();
            html += global.BayanWarehouseReports
                ? global.BayanWarehouseReports.renderLive('mobile', st)
                : renderWithdrawalsTab(st);
        } else if (uiState.activeSubTab === 'reports') {
            initClient();
            html += global.BayanWarehouseReports
                ? global.BayanWarehouseReports.renderReports('mobile', st)
                : renderWithdrawalsTab(st);
        } else if (uiState.activeSubTab === 'photos') {
            initClient().ensurePhotos();
            html += global.BayanWarehousePhotos
                ? global.BayanWarehousePhotos.render('mobile', st.photos, { readOnly: true })
                : '<div class="wh-empty">الصور غير متاحة دلوقتي</div>';
        }

        container.innerHTML = html;
    }


    function renderDeviceGate(st) {
        var rejected = st.deviceStatus === 'rejected';
        var device = st.currentDevice || {};
        var html = '<div class="wh-empty" style="padding:28px 18px;text-align:center;">' +
            '<div style="font-size:40px;">' + (rejected ? '⛔' : '⏳') + '</div>' +
            '<div style="font-size:18px;font-weight:900;margin:10px 0;">' +
            (rejected ? 'الجهاز ده موقوف من لوحة التحكم' : 'الجهاز ده مستني موافقة صاحب المحل') + '</div>' +
            '<div style="line-height:1.9;">' +
            (rejected
                ? 'مش هتقدر تشوف بيانات المخزن من الجهاز ده. كلّم صاحب المحل لو ده بالغلط.'
                : 'افتح لوحة تحكم مخزني ووافق على الجهاز ده من قسم «الأجهزة المتصلة»، وبعدها البيانات هتظهر هنا على طول.') +
            '</div>';
        if (!rejected) {
            html += '<div style="margin-top:16px;text-align:right;">' +
                '<label style="font-weight:800;">اسم الجهاز ده</label>' +
                '<input type="text" id="wh-device-name" class="wh-search-input" style="width:100%;margin-top:6px;" ' +
                'placeholder="مثال: موبايل عمرو / موبايل أبويا" value="' + esc(device.name || '') + '">' +
                '<button type="button" class="wh-act-btn" style="width:100%;margin-top:8px;" ' +
                'onclick="window.BayanWarehouseUI.saveDeviceName()">حفظ اسم الجهاز</button></div>';
        }
        return html + '</div>';
    }

    async function saveDeviceName(nameOverride) {
        var input = document.getElementById('bayan-device-gate-name') ||
            document.getElementById('wh-device-name');
        var name = typeof nameOverride === 'string' ? nameOverride : (input ? input.value : '');
        var res = await initClient().setDeviceName(name);
        notify(res.ok
            ? ('✅ اتحفظ اسم الجهاز' + (res.unchanged ? '' :
                '، وفاضل لك ' + (res.remaining === undefined ? '' : res.remaining) + ' مرة تغيير'))
            : ('⚠️ ' + (res.message || 'اكتب اسم الجهاز')), res.ok ? 'success' : 'error');
        deviceNameRenderKey = '';
        renderDeviceNameSettings();
        updateAppDeviceGate(initClient().getState());
        if (uiState.activeMainTab === 'warehouse') renderWarehouseView();
        return res;
    }

    function renderItemsTab(st) {
        var filtered = core().searchItems(st.items, uiState.searchQuery, uiState.sortBy, uiState.stockFilter);
        var outCount = st.items.filter(function (i) { return core().getStockStatus(i) === 'out'; }).length;
        var lowCount = st.items.filter(function (i) { var s = core().getStockStatus(i); return s === 'out' || s === 'low'; }).length;

        var html = '<div class="wh-controls">' +
            '<div class="wh-search-row">' +
            '  <div class="wh-search-wrap">' +
            '    <i class="fa-solid fa-magnifying-glass"></i>' +
            '    <input type="text" id="wh-search-input" class="wh-search-input" placeholder="دوّر على صنف بالاسم..." value="' + esc(uiState.searchQuery) + '" oninput="window.BayanWarehouseUI.onSearchInput(this.value)">' +
            (uiState.searchQuery ? '<button type="button" class="wh-search-clear" onclick="window.BayanWarehouseUI.clearSearch()">×</button>' : '') +
            '  </div>' +
            '<button type="button" class="wh-sort-btn" title="امسح باركود بالكاميرا" onclick="window.BayanWarehouseUI.scanBarcode()"><i class="fa-solid fa-barcode"></i><span>باركود</span></button>' +
            '</div>' +
            '<div class="wh-filter-bar">' +
            '  <div class="wh-chip-group">' +
            '    <button type="button" class="wh-chip ' + (uiState.stockFilter === 'all' ? 'active' : '') + '" onclick="window.BayanWarehouseUI.setStockFilter(\'all\')">الكل (' + st.items.length + ')</button>' +
            '    <button type="button" class="wh-chip ' + (uiState.stockFilter === 'low' ? 'active' : '') + '" onclick="window.BayanWarehouseUI.setStockFilter(\'low\')">⚠️ ناقص (' + lowCount + ')</button>' +
            '    <button type="button" class="wh-chip ' + (uiState.stockFilter === 'out' ? 'active' : '') + '" onclick="window.BayanWarehouseUI.setStockFilter(\'out\')">🔴 خلصان (' + outCount + ')</button>' +
            '  </div>' +
            '  <button type="button" class="wh-sort-btn" onclick="window.BayanWarehouseUI.toggleSort()">' +
            '    <i class="fa-solid fa-arrow-down-short-wide"></i>' +
            '    <span>' + (uiState.sortBy === 'alpha' ? 'أبجدي أ-ي' : 'الأقل رصيدًا') + '</span>' +
            '  </button>' +
            '</div></div>';

        html += '<div class="wh-items-list">';
        if (filtered.length === 0) {
            html += '<div class="wh-empty">' +
                '<i class="fa-solid fa-box-open"></i>' +
                (st.items.length === 0
                    ? 'المخزن فاضي لسه — إضافة البضاعة بتكون من لوحة تحكم صاحب المحل'
                    : 'مفيش أصناف مطابقة للبحث ده') +
                '</div>';
        } else {
            filtered.slice(0, uiState.itemsLimit).forEach(function (item) {
                var status = core().getStockStatus(item);
                var badgeText = status === 'out'
                    ? 'خلصان (0 ' + esc(item.unit) + ')'
                    : (status === 'low'
                        ? 'قرب يخلص: ' + fmtNum(item.quantity) + ' ' + esc(item.unit)
                        : fmtNum(item.quantity) + ' ' + esc(item.unit));

                var thumbHtml = item.photoData
                    ? '<img loading="lazy" src="' + esc(item.photoData) + '" alt="' + esc(item.name) + '">'
                    : '<i class="fa-solid fa-box"></i>';

                var sellTag = '';
                if (item.wholesalePrice !== null && item.wholesalePrice !== undefined) {
                    sellTag += '<span class="wh-price-tag">جملة: ' + fmtNum(item.wholesalePrice) + ' ج.م</span>';
                }
                if (item.retailPrice !== null && item.retailPrice !== undefined) {
                    sellTag += '<span class="wh-price-tag">قطاعي: ' + fmtNum(item.retailPrice) + ' ج.م</span>';
                }
                if (!sellTag && item.sellPrice !== null && item.sellPrice !== undefined) {
                    sellTag = '<span class="wh-price-tag">السعر: ' + fmtNum(item.sellPrice) + ' ج.م</span>';
                }

                var isZero = Number(item.quantity || 0) <= 0;
                var withdrawBlocked = st.canWithdraw === false;
                html += '<div class="wh-item-card status-' + status + '">' +
                    '<div class="wh-item-main">' +
                    '  <div class="wh-item-thumb" onclick="window.BayanWarehouseUI.openPhotoLightbox(\'' + esc(item.id) + '\')" title="تكبير الصورة">' + thumbHtml + '</div>' +
                    '  <div class="wh-item-info">' +
                    '    <div class="wh-item-name-row">' +
                    '      <div class="wh-item-name">' + esc(item.name) + '</div>' +
                    '      <span class="wh-stock-badge ' + status + '">' + badgeText + '</span>' +
                    '    </div>' +
                    '    <div class="wh-item-meta"><span>الوحدة: ' + esc(item.unit) + '</span>' + sellTag + '</div>' +
                    (item.notes ? '    <div class="wh-item-meta"><span>📝 ' + esc(item.notes) + '</span></div>' : '') +
                    '  </div>' +
                    '</div>' +
                    '<button type="button" class="wh-act-btn wh-act-out" style="width:100%;" ' +
                    ((isZero || withdrawBlocked) ? 'disabled style="width:100%;opacity:0.55;cursor:not-allowed;"' : '') +
                    ' onclick="window.BayanWarehouseUI.openWithdrawModal(\'' + esc(item.id) + '\')">' +
                    '<i class="fa-solid fa-arrow-up"></i> ' + (withdrawBlocked ? '🔒 صلاحية السحب مقفولة على الجهاز ده' : (isZero ? 'الرصيد صفر — غير متاح للسحب' : 'تسجيل سحب من المخزن')) +
                    '</button>' +
                    '</div>';
            });
            if (filtered.length > uiState.itemsLimit) {
                html += '<button type="button" class="wh-act-btn" style="width:100%;" onclick="window.BayanWarehouseUI.showMoreItems()">عرض المزيد (' + (filtered.length - uiState.itemsLimit) + ' صنف كمان)</button>';
            }
        }
        html += '</div>';
        return html;
    }

    function showMoreItems() { uiState.itemsLimit += 120; renderWarehouseView(); }

    function renderWithdrawalsTab(st) {
        var outs = st.movements.filter(function (m) { return m && m.type === 'out'; }).slice(0, 40);
        var html = '<div class="wh-section-card">' +
            '<div class="wh-section-title"><span>📋 آخر عمليات السحب</span><span style="font-size:11.5px;color:var(--text-muted);">' + outs.length + ' سحبة</span></div>';
        if (outs.length === 0) {
            html += '<div class="wh-empty">مفيش عمليات سحب متسجلة لسه</div>';
        } else {
            html += '<div class="wh-mov-list">';
            outs.forEach(function (m) {
                html += '<div class="wh-mov-row">' +
                    '<div class="wh-mov-top">' +
                    '  <span class="wh-mov-item">' + esc(m.itemName) + '</span>' +
                    '  <span class="wh-mov-pill out">- ' + fmtNum(m.quantity) + ' ' + esc(m.unit || '') + '</span>' +
                    '</div>' +
                    '<div class="wh-mov-meta">' +
                    '  <span>👤 ' + esc(m.actor || 'غير محدد') + '</span>' +
                    '  <span>📊 الباقي: ' + fmtNum(m.afterQty) + '</span>' +
                    '  <span>🕒 ' + esc(fmtDateTime(m.timestamp)) + '</span>' +
                    '  <span>' + deviceLabel(m.device) + '</span>' +
                    '</div>' +
                    (m.note ? '<div style="font-size:12px;color:var(--text-secondary);">📝 ' + esc(m.note) + '</div>' : '') +
                    '</div>';
            });
            html += '</div>';
        }
        html += '</div>';
        return html;
    }

    // ------------------------------------------------------------
    // Withdraw-Only Bottom Sheet & Photo Lightbox
    // ------------------------------------------------------------
    function ensureModalsExist() {
        if (document.getElementById('wh-move-modal')) return;
        var modalHtml = '' +
            '<div id="wh-move-modal" class="bottom-sheet-overlay" onclick="if(event.target===this) window.BayanWarehouseUI.closeWithdrawModal()">' +
            '<div class="bottom-sheet-card">' +
            '<div class="sheet-handle"></div>' +
            '<div class="sheet-header">' +
            '<div class="sheet-title">⬆️ تسجيل سحب من المخزن</div>' +
            '<button type="button" class="sheet-close-btn" onclick="window.BayanWarehouseUI.closeWithdrawModal()">×</button>' +
            '</div>' +
            '<div class="wh-sheet-body">' +
            '<div id="wh-move-item-summary" style="background:var(--bg-surface);border:1px solid var(--border-glass);border-radius:12px;padding:10px 12px;display:flex;justify-content:space-between;align-items:center;"></div>' +
            '<div class="wh-field"><label>الكمية اللي هتتسحب *</label>' +
            '<input type="number" id="wh-m-qty" class="wh-input" inputmode="decimal" min="0" step="any" placeholder="اكتب الكمية" style="font-size:18px;text-align:center;">' +
            '<div class="wh-quick-qty-row">' +
            '<button type="button" class="wh-quick-qty" onclick="window.BayanWarehouseUI.bumpMoveQty(1)">+1</button>' +
            '<button type="button" class="wh-quick-qty" onclick="window.BayanWarehouseUI.bumpMoveQty(5)">+5</button>' +
            '<button type="button" class="wh-quick-qty" onclick="window.BayanWarehouseUI.bumpMoveQty(10)">+10</button>' +
            '<button type="button" class="wh-quick-qty" onclick="window.BayanWarehouseUI.bumpMoveQty(24)">+24</button>' +
            '</div></div>' +
            '<div class="wh-field"><label>مين اللي سحب البضاعة؟ *</label><input type="text" id="wh-m-actor" class="wh-input" placeholder="مثال: أحمد / محمد"></div>' +
            '<div class="wh-field"><label>ملاحظة (اختياري)</label><input type="text" id="wh-m-note" class="wh-input" placeholder="مثال: رف المحل / طلب زبون..."></div>' +
            '<button type="button" class="wh-save-btn out" onclick="window.BayanWarehouseUI.submitWithdrawForm()">✅ تأكيد السحب وخصم الرصيد</button>' +
            '</div></div></div>' +

            '<div id="wh-photo-lightbox" class="wh-lightbox" onclick="this.classList.remove(\'active\')">' +
            '<img id="wh-lightbox-img" src="" alt="">' +
            '<div id="wh-lightbox-caption" class="wh-lightbox-caption"></div>' +
            '<button type="button" class="wh-photo-btn" style="background:#fff;color:#0f172a;">إغلاق ✕</button>' +
            '</div>';

        document.body.insertAdjacentHTML('beforeend', modalHtml);
    }

    function openWithdrawModal(itemId) {
        if (uiState.syncState.canWithdraw === false) {
            notify('🔒 صلاحية السحب مقفولة على الجهاز ده من لوحة التحكم', 'error');
            return;
        }
        ensureModalsExist();
        var item = uiState.syncState.itemsMap[String(itemId)];
        if (!item || item.deleted) {
            notify('⚠️ الصنف مش موجود', 'error');
            return;
        }
        if (Number(item.quantity || 0) <= 0) {
            notify('❌ الرصيد المتاح صفر — ما ينفعش تسحب منه', 'error');
            return;
        }

        uiState.moveItemId = String(itemId);
        document.getElementById('wh-move-item-summary').innerHTML =
            '<div><strong style="font-size:14px;">' + esc(item.name) + '</strong><div style="font-size:12px;color:var(--text-muted);">الوحدة: ' + esc(item.unit) + '</div></div>' +
            '<span class="wh-stock-badge ' + core().getStockStatus(item) + '">الرصيد: ' + fmtNum(item.quantity) + '</span>';

        document.getElementById('wh-m-qty').value = '';
        document.getElementById('wh-m-actor').value = initClient().getLastActor() || '';
        document.getElementById('wh-m-note').value = '';
        document.getElementById('wh-move-modal').classList.add('active');
        setTimeout(function () {
            var q = document.getElementById('wh-m-qty');
            if (q) q.focus();
        }, 80);
    }

    function closeWithdrawModal() {
        var el = document.getElementById('wh-move-modal');
        if (el) el.classList.remove('active');
    }

    function bumpMoveQty(delta) {
        var inp = document.getElementById('wh-m-qty');
        if (!inp) return;
        var cur = Number(inp.value || 0);
        inp.value = String((Number.isFinite(cur) ? cur : 0) + delta);
    }

    async function submitWithdrawForm() {
        var qty = document.getElementById('wh-m-qty').value;
        var actor = document.getElementById('wh-m-actor').value.trim();
        var note = document.getElementById('wh-m-note').value.trim();

        if (!actor) {
            notify('⚠️ اكتب اسم اللي سحب البضاعة', 'error');
            document.getElementById('wh-m-actor').focus();
            return;
        }

        var res = await initClient().recordMovement({
            itemId: uiState.moveItemId,
            type: 'out',
            quantity: qty,
            actor: actor,
            note: note
        });

        if (!res.ok) {
            notify('❌ ' + (res.message || 'تعذر تسجيل السحب'), 'error');
            return;
        }

        closeWithdrawModal();
        if (res.synced) {
            notify('✅ اتسجل السحب واتخصم الرصيد عند الكل لحظيًا', 'success');
        } else {
            notify('📦 اتسجل السحب محليًا وهيتزامن أول ما النت يرجع', 'info');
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

    var searchTimer = null;

    async function scanBarcode() {
        if (!('BarcodeDetector' in global) || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            notify('⚠️ مسح الباركود مش متاح على الجهاز/المتصفح ده — اكتب الباركود في البحث', 'error');
            return;
        }
        var overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;background:#000;z-index:99999;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;';
        overlay.innerHTML = '<video autoplay playsinline style="max-width:94vw;max-height:72vh;border-radius:14px;"></video>' +
            '<div style="color:#fff;font-weight:800;">وجّه الكاميرا على الباركود</div>' +
            '<button type="button" style="padding:10px 26px;border-radius:12px;border:none;font-weight:900;">إلغاء</button>';
        document.body.appendChild(overlay);
        var stream = null;
        var stopped = false;
        function stop() {
            stopped = true;
            if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
            overlay.remove();
        }
        overlay.querySelector('button').onclick = stop;
        try {
            stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
            var video = overlay.querySelector('video');
            video.srcObject = stream;
            var detector = new global.BarcodeDetector();
            var tick = async function () {
                if (stopped) return;
                try {
                    var codes = await detector.detect(video);
                    if (codes && codes.length && codes[0].rawValue) {
                        var code = String(codes[0].rawValue).trim();
                        stop();
                        var item = uiState.syncState.items.find(function (it) {
                            return String(it.barcode || '') === code;
                        });
                        if (item) {
                            notify('✅ لقيت الصنف: ' + item.name, 'success');
                            openWithdrawModal(item.id);
                        } else {
                            uiState.searchQuery = code;
                            renderWarehouseView();
                            notify('⚠️ الباركود ده مش مربوط بصنف في المخزن', 'error');
                        }
                        return;
                    }
                } catch (e) {}
                setTimeout(tick, 350);
            };
            tick();
        } catch (err) {
            stop();
            notify('⚠️ تعذر فتح الكاميرا — اسمح للمتصفح باستخدامها', 'error');
        }
    }

    function onSearchInput(val) {
        uiState.searchQuery = val || '';
        uiState.itemsLimit = 120;
        if (searchTimer) clearTimeout(searchTimer);
        searchTimer = setTimeout(function () { applySearchInput(); }, 160);
    }

    function applySearchInput() {
        var listWrap = document.querySelector('#mobile-warehouse-view .wh-items-list');
        if (!listWrap) {
            renderWarehouseView();
            return;
        }
        var temp = document.createElement('div');
        temp.innerHTML = renderItemsTab(uiState.syncState);
        var newList = temp.querySelector('.wh-items-list');
        if (newList) listWrap.replaceWith(newList);
    }

    function clearSearch() { uiState.searchQuery = ''; renderWarehouseView(); }
    function setStockFilter(f) { uiState.stockFilter = f; uiState.activeSubTab = 'items'; renderWarehouseView(); }
    function toggleSort() { uiState.sortBy = uiState.sortBy === 'alpha' ? 'low_stock' : 'alpha'; renderWarehouseView(); }

    function onSerialChanged(serial) {
        var gate = getAppDeviceGate();
        if (gate && serial) gate.showChecking(serial);
        initClient().start(serial);
    }
    function onLogout() {
        if (global.BayanWarehouseNotificationsUI) global.BayanWarehouseNotificationsUI.close('mobile');
        if (syncClient) syncClient.clearForLogout();
        var gate = getAppDeviceGate();
        if (gate) gate.hide();
        switchMainTab('home');
    }
    function onCashierModeChanged() { if (uiState.activeMainTab === 'warehouse') renderWarehouseView(); }

    function startAppDeviceGateIfLoggedIn() {
        var serial = localStorage.getItem('app_auth_serial');
        if (serial) onSerialChanged(serial);
    }

    document.addEventListener('DOMContentLoaded', startAppDeviceGateIfLoggedIn);
    // This script is loaded at the end of <body>: start now so a pending
    // device is gated over the whole program, not only over «مخزني».
    startAppDeviceGateIfLoggedIn();

    global.BayanWarehouseUI = {
        switchMainTab: switchMainTab,
        renderDeviceNameSettings: renderDeviceNameSettings,
        setSubTab: setSubTab,
        showMoreItems: showMoreItems,
        scanBarcode: scanBarcode,
        onSearchInput: onSearchInput,
        clearSearch: clearSearch,
        setStockFilter: setStockFilter,
        toggleSort: toggleSort,
        openWithdrawModal: openWithdrawModal,
        closeWithdrawModal: closeWithdrawModal,
        bumpMoveQty: bumpMoveQty,
        submitWithdrawForm: submitWithdrawForm,
        openPhotoLightbox: openPhotoLightbox,
        onSerialChanged: onSerialChanged,
        onLogout: onLogout,
        onCashierModeChanged: onCashierModeChanged,
        getClient: function () { return initClient(); },
        getAppDeviceGate: getAppDeviceGate,
        saveDeviceName: saveDeviceName
    };
})(typeof window !== 'undefined' ? window : globalThis);
