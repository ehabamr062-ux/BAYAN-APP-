// Bayan shared notes — «اللي لي عند الناس» (local, daily/continuous)
// + «النواقص» (shared Firestore list) for desktop, mobile lite & admin.
(function (global) {
    'use strict';
    var instances = {};
    function esc(s) {
        return String(s === null || s === undefined ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function fmt(iso) {
        if (!iso) return '';
        try {
            var d = new Date(iso);
            return d.toLocaleDateString('ar-EG', { month: 'short', day: 'numeric' }) + ' • ' +
                d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
        } catch (e) { return iso; }
    }
    function todayStr() {
        var d = new Date();
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
            String(d.getDate()).padStart(2, '0');
    }
    function owedMode() {
        try { return localStorage.getItem('acc_notes_mode') || 'continuous'; } catch (e) { return 'continuous'; }
    }
    function owedKey(mode, date) {
        return mode === 'daily' ? 'acc_app_notes_' + (date || todayStr()) : 'acc_app_notes_global';
    }
    function owedText(mode, date) {
        try {
            var v = localStorage.getItem(owedKey(mode, date));
            if (v === null && mode !== 'daily') v = localStorage.getItem('acc_app_notes') || '';
            return v || '';
        } catch (e) { return ''; }
    }
    function ensureStyles() {
        if (typeof document === 'undefined' || document.getElementById('bayan-notes-styles')) return;
        var st = document.createElement('style');
        st.id = 'bayan-notes-styles';
        st.textContent = [
            '.bn-wrap{direction:rtl;font-family:inherit;color:#0f172a;width:100%;max-width:100%;box-sizing:border-box}',
            '.bn-tabs{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}',
            '.bn-tab{flex:1;min-width:140px;min-height:48px;border:1px solid #cbd5e1;background:#f8fafc;color:#0f172a;border-radius:12px;font-family:inherit;font-size:15px;font-weight:900;cursor:pointer;padding:10px;line-height:1.6}',
            '.bn-tab.active{background:#0f766e;border-color:#0f766e;color:#fff}',
            '.bn-card{border:1px solid #e2e8f0;background:#fff;border-radius:16px;padding:14px;margin-bottom:12px}',
            '.bn-title{font-size:17px;font-weight:900;line-height:1.7;margin-bottom:6px}',
            '.bn-sub{font-size:13px;font-weight:700;color:#475569;line-height:1.85;margin-bottom:10px;white-space:pre-wrap}',
            '.bn-input{width:100%;box-sizing:border-box;border:1.5px solid #cbd5e1;background:#fff;color:#0f172a;border-radius:12px;padding:12px;font-family:inherit;font-size:16px;line-height:1.8;resize:vertical}',
            '.bn-select{width:100%;box-sizing:border-box;border:1.5px solid #cbd5e1;background:#fff;color:#0f172a;border-radius:12px;padding:11px;font-family:inherit;font-size:15px;font-weight:800;min-height:48px;margin-bottom:10px}',
            '.bn-btn{border:1px solid #0f766e;background:#0f766e;color:#fff;border-radius:12px;padding:11px 16px;min-height:48px;font-family:inherit;font-size:15px;font-weight:900;cursor:pointer;line-height:1.6;white-space:normal}',
            '.bn-btn.secondary{background:#fff;color:#0f766e}.bn-btn.danger{background:#dc2626;border-color:#dc2626}.bn-btn.small{min-height:44px;padding:8px 11px;font-size:13px}',
            '.bn-row{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}.bn-row .bn-btn{flex:1}',
            '.bn-list{display:flex;flex-direction:column;gap:9px;width:100%;box-sizing:border-box}',
            '.bn-item{display:grid;grid-template-columns:auto auto minmax(0,1fr);gap:10px;align-items:center;width:100%;box-sizing:border-box;border:1px solid #e2e8f0;background:#f8fafc;border-radius:14px;padding:12px}',
            '.bn-item.done{background:#ecfdf5;border-color:#6ee7b7}',
            '.bn-num{flex:none;width:34px;height:34px;border-radius:50%;background:#0f766e;color:#fff;font-weight:900;display:flex;align-items:center;justify-content:center;font-size:15px}',
            '.bn-check{flex:none;width:44px;height:44px;border-radius:12px;border:2px solid #94a3b8;background:#fff;color:#fff;font-size:24px;font-weight:900;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0}',
            '.bn-check.on{background:#059669;border-color:#059669}',
            '.bn-main{grid-column:1/-1;min-width:0;width:100%;box-sizing:border-box}.bn-text{display:block;font-size:16px;font-weight:900;line-height:1.8;white-space:normal;word-break:normal;overflow-wrap:break-word}',
            '.bn-item.done .bn-text{text-decoration:line-through;color:#065f46}',
            '.bn-meta{display:block;font-size:12.5px;font-weight:700;color:#475569;line-height:1.8;word-break:normal;overflow-wrap:break-word}',
            '.bn-state{justify-self:end;font-size:11px;white-space:nowrap;font-weight:900;border-radius:999px;padding:4px 9px;background:#fef3c7;color:#92400e}',
            '.bn-state.done{background:#059669;color:#fff}',
            '.bn-reader{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;border:1px solid #e2e8f0;background:#f8fafc;border-radius:12px;padding:10px 12px;font-weight:800;line-height:1.8}',
            '.bn-empty{text-align:center;padding:24px 12px;color:#64748b;font-weight:800;line-height:1.9}',
            'body.dark .bn-wrap,html.dark .bn-wrap{color:#f8fafc}',
            'body.dark .bn-card,html.dark .bn-card{background:#111827;border-color:#334155}',
            'body.dark .bn-tab,html.dark .bn-tab{background:#1e293b;color:#f8fafc;border-color:#475569}',
            'body.dark .bn-tab.active,html.dark .bn-tab.active{background:#0f766e;color:#fff}',
            'body.dark .bn-sub,html.dark .bn-sub,body.dark .bn-meta,html.dark .bn-meta{color:#cbd5e1}',
            'body.dark .bn-input,html.dark .bn-input,body.dark .bn-select,html.dark .bn-select{background:#0f172a;color:#f8fafc;border-color:#475569}',
            'body.dark .bn-item,html.dark .bn-item,body.dark .bn-reader,html.dark .bn-reader{background:#1e293b;border-color:#334155}',
            'body.dark .bn-item.done,html.dark .bn-item.done{background:#052e2b;border-color:#0f766e}',
            'body.dark .bn-item.done .bn-text,html.dark .bn-item.done .bn-text{color:#a7f3d0}',
            'body.dark .bn-check,html.dark .bn-check{background:#0f172a;border-color:#64748b}',
            'body.dark .bn-check.on,html.dark .bn-check.on{background:#059669}',
            'body.dark .bn-btn.secondary,html.dark .bn-btn.secondary{background:#1e293b;color:#5eead4}',
            'body.dark .bn-empty,html.dark .bn-empty{color:#cbd5e1}',
            '@media (prefers-color-scheme:dark){.bn-wrap{color:#f8fafc}.bn-card{background:#111827;border-color:#334155}.bn-tab{background:#1e293b;color:#f8fafc;border-color:#475569}.bn-sub,.bn-meta{color:#cbd5e1}.bn-input,.bn-select{background:#0f172a;color:#f8fafc;border-color:#475569}.bn-item,.bn-reader{background:#1e293b;border-color:#334155}.bn-item.done{background:#052e2b}.bn-check{background:#0f172a}}',
            'body.light-mode .bn-wrap{color:#0f172a}body.light-mode .bn-card{background:#fff;border-color:#e2e8f0}body.light-mode .bn-tab{background:#f8fafc;color:#0f172a;border-color:#cbd5e1}body.light-mode .bn-tab.active{background:#0f766e;color:#fff}body.light-mode .bn-sub,body.light-mode .bn-meta{color:#475569}body.light-mode .bn-input,body.light-mode .bn-select{background:#fff;color:#0f172a;border-color:#cbd5e1}body.light-mode .bn-item,body.light-mode .bn-reader{background:#f8fafc;border-color:#e2e8f0}body.light-mode .bn-item.done{background:#ecfdf5}body.light-mode .bn-check{background:#fff}body.light-mode .bn-empty{color:#64748b}',
            '@media (max-width:560px){.bn-card{padding:12px}.bn-item{padding:10px;gap:8px}.bn-tab{min-width:120px}.bn-text{font-size:15.5px}}'
        ].join('\n');
        document.head.appendChild(st);
    }
    function attach(appKey, client, options) {
        ensureStyles();
        var opts = options || {};
        instances[appKey] = {
            appKey: appKey, client: client, admin: Boolean(opts.admin),
            toast: typeof opts.toast === 'function' ? opts.toast : function () {},
            state: opts.state || {}, tab: 'shortages', containerId: opts.containerId || '',
            containers: opts.containerIds || (opts.containerId ? [opts.containerId] : []), drafts: {},
            lastReadMarkAt: 0
        };
        return instances[appKey];
    }
    function update(appKey, state) {
        var inst = instances[appKey];
        if (!inst) return;
        inst.state = state || inst.state;
        if (inst.containerId && document.getElementById(inst.containerId)) {
            renderInto(appKey, inst.containerId);
        }
    }
    function renderInto(appKey, containerId) {
        var inst = instances[appKey];
        if (!inst || typeof document === 'undefined') return;
        inst.containerId = containerId;
        if (inst.containers.indexOf(containerId) === -1) inst.containers.push(containerId);
        inst.containers.forEach(function (id) {
            if (id !== containerId) {
                var other = document.getElementById(id);
                if (other) other.innerHTML = '';
            }
        });
        var el = document.getElementById(containerId);
        if (!el) return;
        // Preserve unsaved typing across live re-renders.
        var keep = {};
        el.querySelectorAll('textarea[data-bn-keep]').forEach(function (t) { keep[t.id] = t.value; inst.drafts[t.id] = t.value; });
        var focused = document.activeElement && el.contains(document.activeElement)
            ? document.activeElement.id : '';
        el.innerHTML = renderSection(appKey);
        Object.keys(inst.drafts).forEach(function (id) { keep[id] = inst.drafts[id]; });
        Object.keys(keep).forEach(function (id) {
            var t = document.getElementById(id);
            if (t && keep[id]) t.value = keep[id];
        });
        if (focused) { var f = document.getElementById(focused); if (f) f.focus(); }
    }
    function setTab(appKey, tab) {
        var inst = instances[appKey];
        if (!inst) return;
        inst.tab = tab === 'owed' ? 'owed' : 'shortages';
        if (inst.tab === 'shortages') markRead(appKey);
        if (inst.containerId) renderInto(appKey, inst.containerId);
    }
    function markRead(appKey) {
        var inst = instances[appKey];
        if (!inst || !inst.client) return;
        var now = Date.now();
        if (now - inst.lastReadMarkAt < 30000) return;
        inst.lastReadMarkAt = now;
        inst.client.markShortagesRead();
    }
    function openNotes(appKey) { markRead(appKey); }
    function renderSection(appKey) {
        ensureStyles();
        var inst = instances[appKey] || { state: {}, tab: 'shortages' };
        var st = inst.state || {};
        var tab = inst.tab || 'shortages';
        var html = '<div class="bn-wrap">' +
            '<div class="bn-tabs">' +
            '<button type="button" class="bn-tab' + (tab === 'shortages' ? ' active' : '') +
            '" onclick="window.BayanSharedNotes.setTab(\'' + esc(appKey) + '\',\'shortages\')">🧾 النواقص</button>' +
            '<button type="button" class="bn-tab' + (tab === 'owed' ? ' active' : '') +
            '" onclick="window.BayanSharedNotes.setTab(\'' + esc(appKey) + '\',\'owed\')">💰 اللي لي عند الناس</button>' +
            '</div>';
        html += tab === 'owed' ? renderOwed(appKey) : renderShortages(appKey, st, inst);
        return html + '</div>';
    }
    function renderOwed(appKey) {
        var mode = owedMode();
        return '<div class="bn-card"><div class="bn-title">💰 اللي لي عند الناس</div>' +
            '<div class="bn-sub">اكتب اللي ليك عند الناس زي ما انت متعود. اختار الحفظ يوم بيومه أو مستمر ودائم في كل الأيام.</div>' +
            '<label class="bn-sub" for="bn-owed-mode-' + esc(appKey) + '">نظام حفظ الملاحظات</label>' +
            '<select id="bn-owed-mode-' + esc(appKey) + '" class="bn-select" onchange="window.BayanSharedNotes.changeOwedMode(\'' + esc(appKey) + '\',this.value)">' +
            '<option value="continuous"' + (mode === 'continuous' ? ' selected' : '') + '>🔄 مستمر ودائم (تظهر في كل الأيام)</option>' +
            '<option value="daily"' + (mode === 'daily' ? ' selected' : '') + '>📅 يوم بيومه (كل يوم لوحده)</option></select>' +
            '<textarea id="bn-owed-text-' + esc(appKey) + '" data-bn-keep="1" class="bn-input" rows="10" ' +
            'placeholder="اكتب اللي ليك عند الناس هنا..." oninput="window.BayanSharedNotes.draft(\'' + esc(appKey) + '\',this)">' + esc(owedText(mode)) + '</textarea>' +
            '<div class="bn-row"><button type="button" class="bn-btn secondary" onclick="window.BayanSharedNotes.insertStamp(\'' + esc(appKey) + '\')">➕ إدراج ترقيم ووقت وتاريخ</button>' +
            '<button type="button" class="bn-btn" onclick="window.BayanSharedNotes.saveOwed(\'' + esc(appKey) + '\')">💾 حفظ اللي لي عند الناس</button></div></div>';
    }
    function renderShortages(appKey, st, inst) {
        var list = Array.isArray(st.shortages) ? st.shortages : [];
        var reads = Array.isArray(st.shortageReads) ? st.shortageReads : [];
        var pending = list.filter(function (i) { return !i.done; }).length;
        var done = list.length - pending;
        var html = '<div class="bn-card"><div class="bn-title">🧾 النواقص (' + list.length + ')</div>' +
            '<div class="bn-sub">قائمة مشتركة بين الكمبيوتر والموبايل ولوحة التحكم. الكل يقدر يكتب، واللي يجيب صنف يعلّم عليه بعلامة صح. لسه ناقص ' +
            pending + ' • اتجاب ' + done + ' • قرأها ' + reads.length + ' جهاز.</div>' +
            '<textarea id="bn-shortage-text-' + esc(appKey) + '" data-bn-keep="1" class="bn-input" rows="4" ' +
            'placeholder="اكتب النواقص، كل صنف في سطر لوحده..." oninput="window.BayanSharedNotes.draft(\'' + esc(appKey) + '\',this)"></textarea>' +
            '<div class="bn-row"><button type="button" class="bn-btn" onclick="window.BayanSharedNotes.addShortages(\'' +
            esc(appKey) + '\')">➕ إضافة النواقص وإرسال إشعار</button>';
        if (inst.admin && done) {
            html += '<button type="button" class="bn-btn danger" onclick="window.BayanSharedNotes.clearDone(\'' +
                esc(appKey) + '\')">🧹 مسح اللي اتجاب (' + done + ')</button>';
        }
        html += '</div></div><div class="bn-card"><div class="bn-title">📋 قائمة النواقص بالترتيب</div>';
        if (!list.length) {
            html += '<div class="bn-empty">مفيش نواقص مكتوبة لسه<br>اكتب الأصناف الناقصة فوق واضغط إضافة.</div>';
        } else {
            html += '<div class="bn-list">' + list.map(function (item, idx) {
                var h = '<div class="bn-item' + (item.done ? ' done' : '') + '">' +
                    '<span class="bn-num">' + (idx + 1) + '</span>' +
                    '<button type="button" class="bn-check' + (item.done ? ' on' : '') +
                    '" aria-label="' + (item.done ? 'اتجاب، اضغط للإلغاء' : 'علّم إنه اتجاب') +
                    '" title="' + (item.done ? '✓ اتجاب' : 'علّم بعلامة صح لما تجيبه') +
                    '" onclick="window.BayanSharedNotes.toggleShortage(\'' + esc(appKey) + '\',\'' +
                    esc(item.id) + '\',' + (item.done ? 'false' : 'true') + ')">' +
                    (item.done ? '✓' : '') + '</button>' +
                    '<span class="bn-main"><span class="bn-text">' + esc(item.text) + '</span>' +
                    '<span class="bn-meta">' +
                    (item.createdByName ? 'كتبها ' + esc(item.createdByName) + ' • ' : '') + esc(fmt(item.createdAt)) +
                    (item.done ? '<br>✓ جابها ' + esc(item.doneByName || 'جهاز') + ' • ' + esc(fmt(item.doneAt)) : '') +
                    '</span></span>' +
                    '<span class="bn-state' + (item.done ? ' done' : '') + '">' +
                    (item.done ? '✓ اتجاب' : 'لسه ناقص') + '</span>';
                if (inst.admin) {
                    h += '<span class="bn-row" style="margin:0;grid-column:1/-1;width:100%">' +
                        '<button type="button" class="bn-btn secondary small" title="طلّع فوق" onclick="window.BayanSharedNotes.moveShortage(\'' + esc(appKey) + '\',\'' + esc(item.id) + '\',\'up\')">⬆️</button>' +
                        '<button type="button" class="bn-btn secondary small" title="نزّل تحت" onclick="window.BayanSharedNotes.moveShortage(\'' + esc(appKey) + '\',\'' + esc(item.id) + '\',\'down\')">⬇️</button>' +
                        '<button type="button" class="bn-btn danger small" onclick="window.BayanSharedNotes.deleteShortage(\'' + esc(appKey) + '\',\'' + esc(item.id) + '\')">🗑️ حذف</button></span>';
                }
                return h + '</div>';
            }).join('') + '</div>';
        }
        html += '</div><div class="bn-card"><div class="bn-title">👀 مين قرأ النواقص؟ (' + reads.length + ' جهاز)</div>';
        if (!reads.length) {
            html += '<div class="bn-empty">لسه مفيش جهاز سجّل إنه قرأ القائمة.</div>';
        } else {
            html += '<div class="bn-list">' + reads.map(function (r) {
                var icon = r.appType === 'admin' ? '👑' : (r.appType === 'desktop' ? '💻' : '📱');
                return '<div class="bn-reader"><span>' + icon + ' ' + esc(r.deviceName) + '</span>' +
                    '<span>آخر قراءة: ' + esc(fmt(r.lastReadAt)) + '</span></div>';
            }).join('') + '</div>';
        }
        return html + '</div>';
    }
    function draft(appKey, el) { var inst = instances[appKey]; if (inst && el) inst.drafts[el.id] = el.value; }
    async function addShortages(appKey) {
        var inst = instances[appKey];
        var el = document.getElementById('bn-shortage-text-' + appKey);
        if (!inst || !el) return;
        var textId = el.id;
        var res = await inst.client.addShortages(el.value);
        if (!res.ok) { inst.toast('⚠️ ' + res.message, 'error'); return; }
        // Live re-renders during the await replace the textarea node, so
        // clearing the captured (detached) element left the text visible.
        // Clear the current element and pin the draft empty so the next
        // render cannot resurrect the submitted text.
        inst.drafts[textId] = '';
        var current = document.getElementById(textId);
        if (current) current.value = '';
        el.value = '';
        inst.toast(res.synced
            ? '✅ اتضافت ' + res.added + ' نواقص واتبعت إشعار للأجهزة'
            : '📦 اتحفظت النواقص محلياً وهتتزامن ويوصل الإشعار عند رجوع النت', 'success');
        if (inst.containerId) renderInto(appKey, inst.containerId);
    }
    async function toggleShortage(appKey, id, done) {
        var inst = instances[appKey];
        if (!inst) return;
        var res = await inst.client.toggleShortage(id, done);
        inst.toast(res.ok
            ? (done ? '✓ اتعلّم إنه اتجاب باسم جهازك' : 'رجع الصنف لسه ناقص')
            : '⚠️ ' + res.message, res.ok ? 'success' : 'error');
    }
    async function deleteShortage(appKey, id) {
        var inst = instances[appKey];
        if (!inst) return;
        var res = await inst.client.deleteShortage(id);
        inst.toast(res.ok ? '🗑️ اتحذف الصنف من النواقص' : '⚠️ ' + res.message,
            res.ok ? 'success' : 'error');
    }
    async function clearDone(appKey) {
        var inst = instances[appKey];
        if (!inst) return;
        var res = await inst.client.clearDoneShortages();
        inst.toast(res.ok ? '🧹 اتمسح ' + res.cleared + ' صنف اتجاب' : '⚠️ ' + res.message,
            res.ok ? 'success' : 'error');
    }
    async function moveShortage(appKey, id, dir) {
        var inst = instances[appKey];
        if (!inst) return;
        var res = await inst.client.moveShortage(id, dir);
        if (!res.ok) inst.toast('⚠️ ' + res.message, 'error');
    }
    function saveOwed(appKey) {
        var inst = instances[appKey];
        var el = document.getElementById('bn-owed-text-' + appKey);
        if (!el) return;
        try { localStorage.setItem(owedKey(owedMode()), el.value); } catch (e) {}
        if (inst) inst.toast('💾 اتحفظت ملاحظات اللي لي عند الناس', 'success');
    }
    function changeOwedMode(appKey, mode) {
        saveOwed(appKey);
        try { localStorage.setItem('acc_notes_mode', mode === 'daily' ? 'daily' : 'continuous'); } catch (e) {}
        var inst = instances[appKey];
        if (inst && inst.containerId) renderInto(appKey, inst.containerId);
    }
    function insertStamp(appKey) {
        var el = document.getElementById('bn-owed-text-' + appKey);
        if (!el) return;
        var lines = el.value.split('\n').filter(function (l) { return l.trim(); }).length;
        var stamp = (lines + 1) + '. [' + fmt(new Date().toISOString()) + '] ';
        el.value = el.value ? el.value.replace(/\n*$/, '\n') + stamp : stamp;
        el.focus();
    }
    global.BayanSharedNotes = {
        attach: attach, update: update, renderInto: renderInto,
        renderSection: renderSection, setTab: setTab, openNotes: openNotes,
        markRead: markRead, addShortages: addShortages,
        toggleShortage: toggleShortage, deleteShortage: deleteShortage,
        clearDone: clearDone, moveShortage: moveShortage,
        draft: draft, saveOwed: saveOwed, changeOwedMode: changeOwedMode, insertStamp: insertStamp
    };
})(typeof window !== 'undefined' ? window : globalThis);
