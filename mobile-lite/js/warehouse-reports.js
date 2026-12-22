// Bayan Warehouse («مخزني») - Shared read-only live + reports UI.
// Used by Mobile Lite and Desktop Bayan so they show everything the owner
// admin shows (live activity, reports, log, stock value) without any
// add/upload controls. Withdrawals stay in each app's items tab.
(function (global) {
    'use strict';

    var handlers = {}; // key -> { state, rerender }

    function esc(str) {
        return String(str === null || str === undefined ? '' : str)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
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
        } catch (e) { return iso; }
    }

    function deviceLabel(tag) {
        if (tag === 'desktop') return '💻 كمبيوتر';
        if (tag === 'warehouse-admin') return '👑 لوحة التحكم';
        if (tag === 'muse') return '🤖 Muse';
        return '📱 موبايل';
    }

    function core() { return global.BayanWarehouseCore; }

    function attach(key, state, rerender) {
        if (!state.reportState) {
            state.reportState = { start: '', end: '', logItemId: '', logType: 'all', logQuery: '' };
        }
        handlers[key] = { state: state, rerender: rerender };
    }

    function movementRow(m) {
        var cls = m.type === 'in' ? 'in' : (m.type === 'out' ? 'out' : 'adjust');
        var lbl = m.type === 'in' ? ('+' + fmtNum(m.quantity) + ' وارد')
            : (m.type === 'out' ? ('-' + fmtNum(m.quantity) + ' سحب')
                : ('تسوية (' + (m.delta >= 0 ? '+' : '') + fmtNum(m.delta) + ')'));
        return '<div class="whr-mov-row">' +
            '<div class="whr-mov-top"><strong>' + esc(m.itemName) + '</strong>' +
            '<span class="whr-pill ' + cls + '">' + lbl + '</span></div>' +
            '<div class="whr-mov-meta"><span>👤 ' + esc(m.actor || 'غير محدد') + '</span>' +
            '<span>📊 ' + fmtNum(m.beforeQty) + ' ⬅ ' + fmtNum(m.afterQty) + ' ' + esc(m.unit || '') + '</span>' +
            '<span>🕒 ' + esc(fmtDateTime(m.timestamp)) + '</span>' +
            '<span>' + deviceLabel(m.device) + '</span></div>' +
            (m.note ? '<div class="whr-mov-note">📝 ' + esc(m.note) + '</div>' : '') +
            '</div>';
    }

    function renderLive(key, st) {
        var alerts = core().searchItems(st.items, '', 'low_stock', 'low');
        var recent = st.movements.slice(0, 50);
        var html = '';
        if (alerts.length > 0) {
            html += '<div class="whr-card"><div class="whr-card-title">🚨 أصناف خلصت أو قربت تخلص (' + alerts.length + ')</div>' +
                alerts.slice(0, 12).map(function (it) {
                    var s = core().getStockStatus(it);
                    return '<div class="whr-mov-row"><div class="whr-mov-top"><strong>' + esc(it.name) + '</strong>' +
                        '<span class="whr-pill ' + (s === 'out' ? 'out' : 'adjust') + '">' +
                        (s === 'out' ? 'خلصان (0)' : fmtNum(it.quantity) + ' ' + esc(it.unit)) + '</span></div></div>';
                }).join('') + '</div>';
        }
        html += '<div class="whr-card"><div class="whr-card-title">⚡ المتابعة اللحظية — آخر الحركات</div>' +
            (recent.length === 0
                ? '<div class="whr-empty">لسه مفيش حركات دخول أو خروج متسجلة</div>'
                : recent.map(movementRow).join('')) +
            '</div>';
        return html;
    }

    function renderReports(key, st) {
        var h = handlers[key];
        var rs = h ? h.state.reportState : { start: '', end: '', logItemId: '', logType: 'all', logQuery: '' };
        var today = core().localDateStr(new Date());
        var rep = core().buildPeriodReport(st.items, st.movements, rs.start || today, rs.end || today, today);
        var filteredMovs = core().filterMovements(st.movements, {
            itemId: rs.logItemId, type: rs.logType,
            startDate: rs.start, endDate: rs.end, query: rs.logQuery
        });

        var html = '<div class="whr-kpi-grid">' +
            '<div class="whr-kpi"><div class="whr-kpi-label">اتسحب النهاردة</div><div class="whr-kpi-val">' + fmtNum(rep.todayOut) + '</div><div class="whr-kpi-sub">وارد النهاردة: ' + fmtNum(rep.todayIn) + '</div></div>' +
            '<div class="whr-kpi"><div class="whr-kpi-label">اتسحب الأسبوع ده</div><div class="whr-kpi-val">' + fmtNum(rep.weekOut) + '</div><div class="whr-kpi-sub">وارد الأسبوع: ' + fmtNum(rep.weekIn) + '</div></div>' +
            '<div class="whr-kpi"><div class="whr-kpi-label">دخل في الفترة</div><div class="whr-kpi-val">+' + fmtNum(rep.periodIn) + '</div><div class="whr-kpi-sub">' + esc(rep.startDate) + ' ⬅ ' + esc(rep.endDate) + '</div></div>' +
            '<div class="whr-kpi"><div class="whr-kpi-label">خرج في الفترة</div><div class="whr-kpi-val">-' + fmtNum(rep.periodOut) + '</div><div class="whr-kpi-sub">حركات الفترة: ' + fmtNum(rep.periodMovementCount) + '</div></div>' +
            '<div class="whr-kpi"><div class="whr-kpi-label">قيمة المخزن بالتكلفة</div><div class="whr-kpi-val">' + fmtNum(rep.totalCostValue) + ' ج.م</div><div class="whr-kpi-sub">بسعر البيع: ' + fmtNum(rep.totalSellValue) + ' ج.م</div></div>' +
            '<div class="whr-kpi"><div class="whr-kpi-label">إجمالي الأصناف والقطع</div><div class="whr-kpi-val">' + fmtNum(rep.totalItems) + '</div><div class="whr-kpi-sub">إجمالي القطع: ' + fmtNum(rep.totalPieces) + '</div></div>' +
            '</div>';

        html += '<div class="whr-card"><div class="whr-card-title">📅 اختيار الفترة الزمنية</div>' +
            '<div class="whr-row">' +
            '<button type="button" class="whr-btn" onclick="window.BayanWarehouseReports.setPreset(\'' + key + '\',\'today\')">النهاردة</button>' +
            '<button type="button" class="whr-btn" onclick="window.BayanWarehouseReports.setPreset(\'' + key + '\',\'week\')">آخر 7 أيام</button>' +
            '<button type="button" class="whr-btn" onclick="window.BayanWarehouseReports.setPreset(\'' + key + '\',\'month\')">آخر 30 يوم</button>' +
            '</div><div class="whr-row">' +
            '<label>من <input type="date" class="whr-input" value="' + esc(rs.start) + '" onchange="window.BayanWarehouseReports.setRange(\'' + key + '\',this.value,null)"></label>' +
            '<label>إلى <input type="date" class="whr-input" value="' + esc(rs.end) + '" onchange="window.BayanWarehouseReports.setRange(\'' + key + '\',null,this.value)"></label>' +
            '</div>' +
            '<div class="whr-table-wrap"><table class="whr-table"><thead><tr><th>الصنف</th><th>دخل في الفترة</th><th>خرج في الفترة</th><th>الرصيد الحالي</th></tr></thead><tbody>' +
            (rep.perItem.length === 0
                ? '<tr><td colspan="4" class="whr-empty">مفيش بيانات بعد</td></tr>'
                : rep.perItem.map(function (r) {
                    return '<tr><td>' + esc(r.name) + '</td><td class="whr-in">+' + fmtNum(r.inQty) + '</td>' +
                        '<td class="whr-out">-' + fmtNum(r.outQty) + '</td><td>' + fmtNum(r.currentQty) + ' ' + esc(r.unit) + '</td></tr>';
                }).join('')) +
            '</tbody></table></div></div>';

        html += '<div class="whr-card"><div class="whr-card-title">📜 سجل الحركة (' + filteredMovs.length + ')</div>' +
            '<div class="whr-row">' +
            '<select class="whr-input" onchange="window.BayanWarehouseReports.setLogFilter(\'' + key + '\',\'item\',this.value)">' +
            '<option value="">كل الأصناف</option>' +
            (st.allItems || st.items).map(function (it) {
                return '<option value="' + esc(it.id) + '" ' + (rs.logItemId === it.id ? 'selected' : '') + '>' +
                    esc(it.name) + (it.deleted ? ' (محذوف)' : '') + '</option>';
            }).join('') + '</select>' +
            '<select class="whr-input" onchange="window.BayanWarehouseReports.setLogFilter(\'' + key + '\',\'type\',this.value)">' +
            '<option value="all" ' + (rs.logType === 'all' ? 'selected' : '') + '>كل الحركات</option>' +
            '<option value="in" ' + (rs.logType === 'in' ? 'selected' : '') + '>وارد فقط</option>' +
            '<option value="out" ' + (rs.logType === 'out' ? 'selected' : '') + '>سحب فقط</option>' +
            '<option value="adjust" ' + (rs.logType === 'adjust' ? 'selected' : '') + '>تسوية جرد</option>' +
            '</select></div>' +
            (filteredMovs.length === 0
                ? '<div class="whr-empty">مفيش حركات مطابقة للفلتر ده</div>'
                : filteredMovs.slice(0, 150).map(movementRow).join('')) +
            '</div>';
        return html;
    }

    function setPreset(key, p) {
        var h = handlers[key];
        if (!h) return;
        var today = core().localDateStr(new Date());
        if (p === 'today') { h.state.reportState.start = today; h.state.reportState.end = today; }
        else if (p === 'week') { h.state.reportState.start = core().shiftDateStr(today, -6); h.state.reportState.end = today; }
        else if (p === 'month') { h.state.reportState.start = core().shiftDateStr(today, -29); h.state.reportState.end = today; }
        h.rerender();
    }

    function setRange(key, start, end) {
        var h = handlers[key];
        if (!h) return;
        if (start) h.state.reportState.start = start;
        if (end) h.state.reportState.end = end;
        h.rerender();
    }

    function setLogFilter(key, kind, value) {
        var h = handlers[key];
        if (!h) return;
        if (kind === 'item') h.state.reportState.logItemId = value || '';
        if (kind === 'type') h.state.reportState.logType = value || 'all';
        h.rerender();
    }

    global.BayanWarehouseReports = {
        attach: attach,
        renderLive: renderLive,
        renderReports: renderReports,
        setPreset: setPreset,
        setRange: setRange,
        setLogFilter: setLogFilter
    };
})(typeof window !== 'undefined' ? window : globalThis);
