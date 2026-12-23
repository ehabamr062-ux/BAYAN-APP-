// Bayan Warehouse notifications UI — shared by admin, mobile lite & desktop.
// Delivery today: in-app bell/list + browser Notification while the app is
// open/backgrounded. Closed-app Web Push is wired through
// push-config.js + push-subscription.js and stays dormant (no-op)
// until a push server URL + VAPID key are filled in there; the UI
// text below follows that config so it never promises closed-app
// delivery before the server exists.
(function (global) {
    'use strict';

    var instances = {};

    function esc(s) {
        return String(s === null || s === undefined ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function fmtDateTime(iso) {
        if (!iso) return '';
        try {
            var d = new Date(iso);
            return d.toLocaleDateString('ar-EG', { month: 'short', day: 'numeric' }) + ' • ' +
                d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
        } catch (e) { return iso; }
    }

    function typeLabel(type) {
        if (global.BayanWarehouseCore && global.BayanWarehouseCore.notificationTypeLabel) {
            return global.BayanWarehouseCore.notificationTypeLabel(type);
        }
        if (type === 'new_product') return 'منتج جديد';
        if (type === 'owner_message') return 'رسالة من صاحب المحل';
        return 'تنبيه';
    }

    function typeIcon(type) {
        if (type === 'new_product') return '📦';
        if (type === 'owner_message') return '👑';
        if (type === 'shortage') return '🧾';
        return '⚠️';
    }

    function ensureStyles() {
        if (typeof document === 'undefined' || document.getElementById('wh-notif-styles')) return;
        var style = document.createElement('style');
        style.id = 'wh-notif-styles';
        style.textContent = [
            '.wh-notif-bell{position:relative;display:inline-flex;align-items:center;gap:6px;border:1px solid #cbd5e1;background:#fff;color:#0f172a;font-family:inherit;font-size:13px;font-weight:900;padding:8px 11px;border-radius:999px;cursor:pointer;white-space:nowrap}',
            '.wh-notif-bell:hover{border-color:#0f766e;color:#0f766e}',
            '.wh-notif-badge{position:absolute;top:-7px;inset-inline-start:-7px;min-width:20px;height:20px;padding:0 5px;border-radius:999px;background:#dc2626;color:#fff;font-size:11px;font-weight:900;display:flex;align-items:center;justify-content:center;border:2px solid #fff}',
            '.wh-notif-backdrop{position:fixed;inset:0;z-index:100001;background:rgba(15,23,42,.55);display:none;align-items:flex-start;justify-content:center;padding:14px 10px;direction:rtl;box-sizing:border-box}',
            '.wh-notif-backdrop.open{display:flex}',
            '.wh-notif-panel{width:min(560px,100%);max-height:calc(100dvh - 28px);overflow-y:auto;overflow-x:hidden;background:#fff;color:#0f172a;border:1px solid #e2e8f0;border-radius:18px;box-shadow:0 24px 60px rgba(15,23,42,.28);padding:16px;font-family:inherit;box-sizing:border-box;overflow-wrap:anywhere}',
            '.wh-notif-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px}',
            '.wh-notif-title{font-size:19px;font-weight:900}',
            '.wh-notif-close{border:1px solid #cbd5e1;background:#f8fafc;color:#0f172a;border-radius:10px;padding:9px 13px;min-height:44px;font-family:inherit;font-weight:900;cursor:pointer;flex:none}',
            '.wh-notif-limit{background:#fffbeb;border:1px solid #fde68a;color:#92400e;border-radius:12px;padding:10px 12px;line-height:1.8;font-size:13px;font-weight:700;margin-bottom:10px}',
            '.wh-notif-perm{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;background:#f0fdfa;border:1px solid #99f6e4;color:#134e4a;border-radius:12px;padding:10px 12px;margin-bottom:10px;font-weight:800;line-height:1.7}',
            '.wh-notif-perm.denied{background:#fef2f2;border-color:#fecaca;color:#991b1b}',
            '.wh-notif-btn{border:1px solid #0f766e;background:#0f766e;color:#fff;border-radius:10px;padding:10px 14px;min-height:44px;font-family:inherit;font-weight:900;cursor:pointer;line-height:1.6;white-space:normal}',
            '.wh-notif-btn.secondary{background:#fff;color:#0f766e}',
            '.wh-notif-list{display:flex;flex-direction:column;gap:9px}',
            '.wh-notif-item{display:block;border:1px solid #e2e8f0;background:#f8fafc;border-radius:14px;padding:13px;text-align:right;width:100%;font-family:inherit;color:#0f172a;cursor:pointer;box-sizing:border-box;overflow-wrap:anywhere}',
            '.wh-notif-item.unread{background:#ecfdf5;border-color:#6ee7b7;box-shadow:inset 4px 0 0 #059669}',
            '.wh-notif-item-top{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:5px}',
            '.wh-notif-kind{font-size:11px;font-weight:900;background:#ccfbf1;color:#115e59;border-radius:999px;padding:3px 8px}',
            '.wh-notif-state{font-size:11px;font-weight:900;border-radius:999px;padding:3px 8px;background:#e2e8f0;color:#475569}',
            '.wh-notif-state.unread{background:#059669;color:#fff}',
            '.wh-notif-item-title{display:block;font-size:16px;font-weight:900;line-height:1.75;white-space:pre-wrap;overflow-wrap:anywhere}',
            '.wh-notif-item-body{display:block;margin-top:4px;font-size:14.5px;line-height:1.85;color:#1e293b;white-space:pre-wrap;overflow-wrap:anywhere}',
            '.wh-notif-meta{display:block;font-size:12.5px;font-weight:700;color:#475569;margin-top:7px;line-height:1.7;overflow-wrap:anywhere}',
            '.wh-notif-test{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;background:#eff6ff;border:1px solid #bfdbfe;color:#1e3a8a;border-radius:12px;padding:10px 12px;margin-bottom:10px;font-weight:800;line-height:1.7}',
            '.wh-notif-test-result{width:100%;font-size:13px}',
            '.wh-notif-empty{text-align:center;padding:28px 14px;color:#64748b;font-weight:800;line-height:1.9}',
            'body.dark .wh-notif-bell,html.dark .wh-notif-bell{background:#1e293b;color:#f8fafc;border-color:#475569}',
            'body.dark .wh-notif-panel,html.dark .wh-notif-panel{background:#111827;color:#f8fafc;border-color:#334155}',
            'body.dark .wh-notif-close,html.dark .wh-notif-close{background:#1e293b;color:#f8fafc;border-color:#475569}',
            'body.dark .wh-notif-item,html.dark .wh-notif-item{background:#1e293b;color:#f8fafc;border-color:#334155}',
            'body.dark .wh-notif-item.unread,html.dark .wh-notif-item.unread{background:#052e2b;border-color:#0f766e}',
            'body.dark .wh-notif-item-body,html.dark .wh-notif-item-body{color:#e2e8f0}',
            'body.dark .wh-notif-meta,html.dark .wh-notif-meta{color:#cbd5e1}',
            'body.dark .wh-notif-limit,html.dark .wh-notif-limit{background:#451a03;border-color:#92400e;color:#fde68a}',
            'body.dark .wh-notif-perm,html.dark .wh-notif-perm{background:#042f2e;border-color:#115e59;color:#99f6e4}',
            'body.dark .wh-notif-perm.denied,html.dark .wh-notif-perm.denied{background:#450a0a;border-color:#991b1b;color:#fecaca}',
            'body.dark .wh-notif-test,html.dark .wh-notif-test{background:#172554;border-color:#1d4ed8;color:#bfdbfe}',
            'body.dark .wh-notif-kind,html.dark .wh-notif-kind{background:#134e4a;color:#5eead4}',
            'body.dark .wh-notif-state,html.dark .wh-notif-state{background:#334155;color:#e2e8f0}',
            'body.dark .wh-notif-btn.secondary,html.dark .wh-notif-btn.secondary{background:#1e293b;color:#5eead4}',
            'body.dark .wh-notif-empty,html.dark .wh-notif-empty{color:#cbd5e1}',
            '@media (max-width:560px){.wh-notif-backdrop{padding:8px}.wh-notif-panel{padding:13px;border-radius:16px;max-height:calc(100dvh - 16px)}.wh-notif-title{font-size:18px}.wh-notif-head{align-items:flex-start}.wh-notif-perm,.wh-notif-test{flex-direction:column;align-items:stretch}.wh-notif-perm .wh-notif-btn,.wh-notif-test .wh-notif-btn{width:100%}.wh-notif-item{padding:12px}}',
            '@media (prefers-color-scheme:dark){.wh-notif-panel{background:#111827;color:#f8fafc;border-color:#334155}.wh-notif-item{background:#1e293b;color:#f8fafc;border-color:#334155}.wh-notif-item.unread{background:#052e2b;border-color:#0f766e}.wh-notif-item-body{color:#e2e8f0}.wh-notif-meta{color:#cbd5e1}.wh-notif-close{background:#1e293b;color:#f8fafc;border-color:#475569}}'
        ].join('\n');
        document.head.appendChild(style);
    }

    function permissionState() {
        if (typeof global.Notification === 'undefined') return 'unsupported';
        return global.Notification.permission || 'default';
    }

    function attach(appKey, client, options) {
        ensureStyles();
        var opts = options || {};
        instances[appKey] = {
            appKey: appKey,
            client: client,
            iconUrl: opts.iconUrl || 'icons/icon-192x192.png',
            toast: typeof opts.toast === 'function' ? opts.toast : function () {},
            state: opts.state || { notifications: [], unreadNotificationCount: 0, deviceStatus: 'approved' },
            pushInFlight: false,
            pushLastKey: '',
            pushLastAt: 0,
            pushResult: null
        };
        maybeSyncPush(appKey);
        return instances[appKey];
    }

    function update(appKey, state) {
        var inst = instances[appKey];
        if (!inst) return;
        inst.state = state || inst.state;
        maybeSyncPush(appKey);
        renderPanel(appKey);
    }

    // ---- Closed-app Web Push (dormant until push-config.js is filled) ----
    function pushApi() {
        return (global.BayanPushSubscription &&
            typeof global.BayanPushSubscription.syncDevice === 'function')
            ? global.BayanPushSubscription : null;
    }

    function pushConfigured() {
        var api = pushApi();
        return Boolean(api && api.isConfigured());
    }

    function pushContext(appKey) {
        var inst = instances[appKey];
        var st = (inst && inst.state) || {};
        return {
            appKey: appKey,
            appType: appKey,
            serial: st.serial || '',
            deviceId: (st.currentDevice && st.currentDevice.id) || '',
            approved: st.deviceStatus === 'approved'
        };
    }

    // Register/unregister this device with the push server as its
    // approval/permission state changes. No-op when the push config
    // is empty or the module is absent; never prompts for permission
    // (only the explicit button does); throttled so frequent state
    // emits do not hammer the server.
    function maybeSyncPush(appKey, force) {
        var api = pushApi();
        var inst = instances[appKey];
        if (!api || !inst || !api.isConfigured()) return null;
        var ctx = pushContext(appKey);
        if (!ctx.serial || !ctx.deviceId) return null;
        var key = [ctx.serial, ctx.deviceId, ctx.approved ? 'approved' : 'not-approved',
            permissionState(), api.isOptedOut(appKey) ? 'opted-out' : 'opted-in'].join('|');
        var now = Date.now();
        if (inst.pushInFlight) return null;
        if (!force && key === inst.pushLastKey && now - inst.pushLastAt < 60000) return null;
        inst.pushInFlight = true;
        inst.pushLastKey = key;
        inst.pushLastAt = now;
        return api.syncDevice(ctx).then(function (result) {
            inst.pushResult = result;
            renderPanel(appKey);
            return result;
        }).catch(function () { return null; }).then(function (result) {
            inst.pushInFlight = false;
            return result;
        });
    }

    async function enablePush(appKey) {
        var inst = instances[appKey];
        var api = pushApi();
        if (!inst || !api || !api.isConfigured()) return null;
        if (permissionState() !== 'granted') {
            var perm = await requestPermission(appKey);
            if (perm !== 'granted') return null;
        }
        inst.pushLastKey = '';
        var result = await api.enableDevice(pushContext(appKey));
        inst.pushResult = result;
        inst.toast(result && result.ok
            ? '✅ اتفعّلت إشعارات التطبيق وهو مقفول على الجهاز ده'
            : 'تعذر تفعيل إشعارات التطبيق المقفول — الجرس جوه البرنامج شغال',
            result && result.ok ? 'success' : 'error');
        renderPanel(appKey);
        return result;
    }

    async function disablePush(appKey) {
        var inst = instances[appKey];
        var api = pushApi();
        if (!inst || !api || !api.isConfigured()) return null;
        var result = await api.disableDevice(pushContext(appKey));
        inst.pushResult = result;
        inst.pushLastKey = '';
        inst.toast('🔕 اتوقفت إشعارات التطبيق وهو مقفول على الجهاز ده، والجرس جوه البرنامج شغال', 'info');
        renderPanel(appKey);
        return result;
    }

    function renderBell(appKey, state) {
        ensureStyles();
        var inst = instances[appKey];
        if (inst && state) inst.state = state;
        var st = state || (inst && inst.state) || {};
        if (st.deviceStatus && st.deviceStatus !== 'approved') return '';
        var unread = Number(st.unreadNotificationCount || 0);
        return '<button type="button" class="wh-notif-bell" ' +
            'onclick="window.BayanWarehouseNotificationsUI.toggle(\'' + esc(appKey) + '\')" ' +
            'title="إشعارات المخزن" aria-label="إشعارات المخزن">' +
            '<span aria-hidden="true">🔔</span><span>الإشعارات</span>' +
            (unread > 0 ? '<span class="wh-notif-badge">' + (unread > 99 ? '99+' : unread) + '</span>' : '') +
            '</button>';
    }

    function ensurePanel(appKey) {
        ensureStyles();
        var id = 'wh-notif-panel-' + appKey;
        var el = document.getElementById(id);
        if (el) return el;
        el = document.createElement('div');
        el.id = id;
        el.className = 'wh-notif-backdrop';
        el.setAttribute('dir', 'rtl');
        el.onclick = function (ev) { if (ev.target === el) close(appKey); };
        document.body.appendChild(el);
        return el;
    }

    function permissionHtml(appKey) {
        var perm = permissionState();
        if (perm === 'granted') {
            var html = '<div class="wh-notif-perm"><span>✅ إشعارات المتصفح مفعّلة على الجهاز ده</span>' +
                '<span class="wh-notif-state unread">✓ مفعّلة</span>';
            if (pushConfigured()) {
                var api = pushApi();
                if (api.isOptedOut(appKey)) {
                    html += '<span>🔕 إشعارات التطبيق وهو مقفول متوقفة على الجهاز ده</span>' +
                        '<button type="button" class="wh-notif-btn" onclick="window.BayanWarehouseNotificationsUI.enablePush(\'' +
                        esc(appKey) + '\')">🔔 تفعيل إشعارات التطبيق المقفول</button>';
                } else {
                    html += '<span>📲 إشعارات التطبيق وهو مقفول مفعّلة على الجهاز ده</span>' +
                        '<button type="button" class="wh-notif-btn secondary" onclick="window.BayanWarehouseNotificationsUI.disablePush(\'' +
                        esc(appKey) + '\')">🔕 إيقاف إشعارات التطبيق المقفول</button>';
                }
            }
            return html + '</div>';
        }
        if (perm === 'denied') {
            return '<div class="wh-notif-perm denied"><span>⛔ إشعارات المتصفح مقفولة من إعدادات المتصفح، لكن الجرس جوه البرنامج شغال</span>' +
                '<span class="wh-notif-state">مش مفعّلة</span></div>';
        }
        if (perm === 'unsupported') {
            return '<div class="wh-notif-perm denied"><span>المتصفح ده مش بيدعم إشعارات المتصفح، لكن الجرس جوه البرنامج شغال</span></div>';
        }
        return '<div class="wh-notif-perm"><span>' + (pushConfigured()
            ? 'فعّل إشعارات المتصفح عشان توصلك حتى والتطبيق مقفول خالص'
            : 'فعّل إشعارات المتصفح عشان توصلك وانت فاتح البرنامج أو سايبه في الخلفية') + '</span>' +
            '<button type="button" class="wh-notif-btn" onclick="window.BayanWarehouseNotificationsUI.requestPermission(\'' +
            esc(appKey) + '\')">🔔 تفعيل إشعارات المتصفح</button></div>';
    }

    function renderPanel(appKey) {
        if (typeof document === 'undefined') return;
        var inst = instances[appKey];
        if (!inst) return;
        var el = document.getElementById('wh-notif-panel-' + appKey);
        if (!el || !el.classList.contains('open')) return;
        var st = inst.state || {};
        var list = Array.isArray(st.notifications) ? st.notifications : [];
        var unread = Number(st.unreadNotificationCount || 0);
        var html = '<div class="wh-notif-panel" role="dialog" aria-label="إشعارات المخزن">' +
            '<div class="wh-notif-head"><div class="wh-notif-title">🔔 إشعارات المخزن' +
            (unread ? ' (' + unread + ' جديد)' : '') + '</div>' +
            '<button type="button" class="wh-notif-close" onclick="window.BayanWarehouseNotificationsUI.close(\'' +
            esc(appKey) + '\')">✕ إغلاق</button></div>' +
            '<div class="wh-notif-limit">' + (pushConfigured()
                ? 'الإشعارات دي بتوصل لحظياً والبرنامج مفتوح أو في الخلفية أو مقفول خالص (لو إشعارات المتصفح مفعّلة على الجهاز)، وبتفضل محفوظة هنا في الجرس.'
                : 'الإشعارات دي بتوصل لحظياً والبرنامج مفتوح أو في الخلفية، وبتفضل محفوظة هنا في الجرس. ' +
                  'الإشعار والتطبيق مقفول خالص والإشعار اليومي المجدول لسه محتاجين سيرفر إشعارات خارجي ما اتنشرش.') +
            '</div>' +
            permissionHtml(appKey) +
            '<div class="wh-notif-test"><span>جرّب إشعار النظام على الجهاز ده دلوقتي</span>' +
            '<button type="button" class="wh-notif-btn" onclick="window.BayanWarehouseNotificationsUI.testNotification(\'' +
            esc(appKey) + '\')">🔔 تجربة إشعار</button>' +
            (inst.lastTestResult ? '<div class="wh-notif-test-result">' + esc(inst.lastTestResult) + '</div>' : '') +
            '</div>';
        if (unread > 0) {
            html += '<div style="margin-bottom:10px;text-align:left">' +
                '<button type="button" class="wh-notif-btn secondary" ' +
                'onclick="window.BayanWarehouseNotificationsUI.markAllRead(\'' + esc(appKey) + '\')">' +
                '✓ تعليم الكل كمقروء</button></div>';
        }
        if (!list.length) {
            html += '<div class="wh-notif-empty">مفيش إشعارات لسه<br>لما يضاف منتج جديد أو صاحب المحل يبعت رسالة هتظهر هنا.</div>';
        } else {
            html += '<div class="wh-notif-list">' + list.map(function (n) {
                return '<button type="button" class="wh-notif-item' + (n.read ? '' : ' unread') + '" ' +
                    'onclick="window.BayanWarehouseNotificationsUI.markRead(\'' + esc(appKey) + '\',\'' + esc(n.id) + '\')">' +
                    '<span class="wh-notif-item-top"><span class="wh-notif-kind">' + typeIcon(n.type) + ' ' +
                    esc(typeLabel(n.type)) + '</span><span class="wh-notif-state' + (n.read ? '' : ' unread') + '">' +
                    (n.read ? '✓ مقروء' : '● جديد') + '</span></span>' +
                    '<span class="wh-notif-item-title">' + esc(n.title) + '</span>' +
                    (n.body ? '<span class="wh-notif-item-body">' + esc(n.body) + '</span>' : '') +
                    '<span class="wh-notif-meta">' + esc(fmtDateTime(n.createdAt)) +
                    (n.createdBy ? ' • من ' + esc(n.createdBy) : '') + '</span></button>';
            }).join('') + '</div>';
        }
        el.innerHTML = html + '</div>';
    }

    function toggle(appKey) {
        var el = ensurePanel(appKey);
        if (el.classList.contains('open')) close(appKey);
        else open(appKey);
    }

    function open(appKey) {
        var el = ensurePanel(appKey);
        el.classList.add('open');
        renderPanel(appKey);
    }

    function close(appKey) {
        var el = document.getElementById('wh-notif-panel-' + appKey);
        if (el) el.classList.remove('open');
    }

    async function requestPermission(appKey) {
        var inst = instances[appKey];
        if (typeof global.Notification === 'undefined') {
            if (inst) inst.toast('المتصفح ده مش بيدعم إشعارات المتصفح', 'error');
            return 'unsupported';
        }
        try {
            var perm = await global.Notification.requestPermission();
            if (perm === 'granted') {
                var api = pushApi();
                if (api && api.isConfigured() && inst) {
                    inst.pushLastKey = '';
                    inst.pushResult = await api.enableDevice(pushContext(appKey));
                }
            }
            renderPanel(appKey);
            if (inst) {
                inst.toast(perm === 'granted'
                    ? '✅ اتفعّلت إشعارات المتصفح على الجهاز ده'
                    : 'إشعارات المتصفح ما اتفعّلتش، والجرس جوه البرنامج شغال',
                    perm === 'granted' ? 'success' : 'info');
            }
            return perm;
        } catch (e) {
            renderPanel(appKey);
            return permissionState();
        }
    }

    function markRead(appKey, notificationId) {
        var inst = instances[appKey];
        if (inst && inst.client) inst.client.markNotificationRead(notificationId);
    }

    function markAllRead(appKey) {
        var inst = instances[appKey];
        if (inst && inst.client) inst.client.markAllNotificationsRead();
    }

    // Android Chrome throws / silently drops `new Notification(...)`;
    // registration.showNotification() is the supported path there.
    // Options are kept to the minimum Android accepts (body/icon/tag/
    // data): badge/vibrate/dir/lang were dropped because a rejected
    // option makes the whole call fail silently. The icon is resolved
    // to an absolute URL against the page. Errors are never swallowed:
    // they are logged and returned so the test button can show them.
    function absoluteIconUrl(inst) {
        try {
            var base = (global.location && global.location.href) || '';
            return new URL(inst.iconUrl, base).href;
        } catch (e) { return inst.iconUrl; }
    }

    async function showBrowserNotification(appKey, notification) {
        var inst = instances[appKey];
        if (!inst || !notification) return { ok: false, via: 'none', error: 'مفيش جهاز أو إشعار' };
        if (typeof global.Notification === 'undefined') {
            return { ok: false, via: 'none', error: 'المتصفح مش بيدعم الإشعارات' };
        }
        if (global.Notification.permission !== 'granted') {
            return { ok: false, via: 'none', error: 'إذن الإشعارات مش مفعّل (' + global.Notification.permission + ')' };
        }
        var options = {
            body: notification.body || '',
            icon: absoluteIconUrl(inst),
            tag: 'bayan-warehouse-' + notification.id,
            data: { appKey: appKey, notificationId: notification.id,
                url: (global.location && global.location.href) || './' }
        };
        var errors = [];
        try {
            var nav = global.navigator;
            if (nav && nav.serviceWorker) {
                var reg = null;
                if (global._mobileSWReg && global._mobileSWReg.showNotification) {
                    reg = global._mobileSWReg;
                } else if (nav.serviceWorker.getRegistration) {
                    reg = await nav.serviceWorker.getRegistration();
                }
                if (!reg && nav.serviceWorker.ready) reg = await nav.serviceWorker.ready;
                if (reg && reg.showNotification) {
                    await reg.showNotification(notification.title, options);
                    return { ok: true, via: 'service-worker' };
                }
                errors.push('خدمة الخلفية مش جاهزة على الجهاز ده');
            } else {
                errors.push('المتصفح مش بيدعم خدمة الخلفية');
            }
        } catch (e) {
            errors.push('خدمة الخلفية رفضت الإشعار: ' + (e && e.message ? e.message : e));
            if (typeof console !== 'undefined') console.error('[WarehouseNotifications] showNotification failed:', e);
        }
        try {
            var browserNotification = new global.Notification(notification.title, options);
            browserNotification.onclick = function () {
                try { global.focus(); } catch (e) {}
                open(appKey);
                browserNotification.close();
            };
            return { ok: true, via: 'constructor' };
        } catch (e) {
            errors.push('الطريقة البديلة رفضت الإشعار: ' + (e && e.message ? e.message : e));
            if (typeof console !== 'undefined') console.error('[WarehouseNotifications] Notification constructor failed:', e);
            return { ok: false, via: 'failed', error: errors.join(' — ') };
        }
    }

    // Test button: shows a system notification on THIS device right now
    // and reports plainly whether it worked, so a display problem is
    // told apart from a delivery problem.
    async function testNotification(appKey) {
        var inst = instances[appKey];
        if (!inst) return null;
        inst.lastTestResult = '⏳ بنجرّب دلوقتي...';
        renderPanel(appKey);
        var result = await showBrowserNotification(appKey, {
            id: 'test-' + Date.now(),
            title: 'تجربة إشعار بيان 🔔',
            body: 'لو شفت الإشعار ده على شاشة الجهاز يبقى عرض الإشعارات شغال'
        });
        inst.lastTestResult = result.ok
            ? '✅ نجحت التجربة: الإشعار اتبعت لشاشة الجهاز. لو ما شفتوش، بص في ستارة الإشعارات فوق.'
            : '❌ فشلت التجربة: ' + result.error;
        inst.toast(inst.lastTestResult, result.ok ? 'success' : 'error');
        renderPanel(appKey);
        return result;
    }

    function handleIncoming(appKey, notification, state) {
        var inst = instances[appKey];
        if (!inst || !notification) return;
        if (state) inst.state = state;
        inst.toast('🔔 ' + notification.title + (notification.body ? '\n' + notification.body : ''), 'info');
        renderPanel(appKey);
        // Show the system notification even in the foreground (same
        // behaviour as before): Amr expects to see it pop up; the bell
        // keeps it either way. Closed-app delivery still needs a push
        // server, which is not deployed yet.
        showBrowserNotification(appKey, notification);
    }

    // Notification click (via service worker) focuses the app and asks
    // us to open the bell panel.
    if (typeof global.navigator !== 'undefined' && global.navigator.serviceWorker &&
        global.navigator.serviceWorker.addEventListener) {
        global.navigator.serviceWorker.addEventListener('message', function (ev) {
            var d = ev && ev.data;
            if (d && d.type === 'OPEN_WAREHOUSE_NOTIFICATIONS' && instances[d.appKey]) {
                open(d.appKey);
            }
            if (d && d.type === 'PUSH_SUBSCRIPTION_CHANGED') {
                Object.keys(instances).forEach(function (key) {
                    instances[key].pushLastKey = '';
                    maybeSyncPush(key, true);
                });
            }
        });
    }

    global.BayanWarehouseNotificationsUI = {
        attach: attach,
        update: update,
        renderBell: renderBell,
        toggle: toggle,
        open: open,
        close: close,
        requestPermission: requestPermission,
        markRead: markRead,
        markAllRead: markAllRead,
        handleIncoming: handleIncoming,
        showBrowserNotification: showBrowserNotification,
        testNotification: testNotification,
        permissionState: permissionState,
        enablePush: enablePush,
        disablePush: disablePush,
        pushConfigured: pushConfigured
    };
})(typeof window !== 'undefined' ? window : globalThis);
