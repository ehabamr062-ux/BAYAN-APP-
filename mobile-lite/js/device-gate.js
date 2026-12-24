// ============================================================
//  Bayan whole-program device approval gate
//  Mobile Lite + Desktop only. The standalone warehouse admin
//  is auto-approved and deliberately does not load this file.
// ============================================================
(function (global) {
    'use strict';

    var PRIME_CLASS = 'bayan-device-gate-pending';
    var OPEN_CLASS = 'bayan-device-gate-open';
    var GATE_ID = 'bayan-app-device-gate';

    function storage() {
        try { return global.localStorage || null; } catch (e) { return null; }
    }

    function cachedDevice(appType, serial) {
        var ls = storage();
        if (!ls || !serial) return null;
        try {
            var raw = ls.getItem('bayan_warehouse_v1_' + serial + '_device');
            var device = raw ? JSON.parse(raw) : null;
            if (!device || typeof device !== 'object') return null;
            var localId = ls.getItem('bayan_warehouse_v1_device_' + appType + '_id') || '';
            if (localId && device.id && String(device.id) !== String(localId)) return null;
            return device;
        } catch (e) {
            return null;
        }
    }

    function savedDeviceName(appType) {
        var ls = storage();
        if (!ls) return '';
        try {
            return String(ls.getItem('bayan_warehouse_v1_device_' + appType + '_name') || '').trim();
        } catch (e) {
            return '';
        }
    }

    function isApprovedCached(appType, serial) {
        var device = cachedDevice(appType, serial);
        return Boolean(device && device.status === 'approved' &&
            (savedDeviceName(appType) || String(device.name || '').trim()));
    }

    // Called synchronously from <head>, before the app body is painted.
    // A saved serial with no locally proven approval fails closed; the
    // controller below replaces the blank hold with the Arabic gate and
    // removes it as soon as Firestore/cache proves the device approved.
    function prime(appType) {
        var ls = storage();
        var doc = global.document;
        if (!ls || !doc || !doc.documentElement) return false;
        var serial = '';
        try { serial = String(ls.getItem('app_auth_serial') || '').trim(); } catch (e) {}
        if (!serial || isApprovedCached(appType, serial)) return false;

        var root = doc.documentElement;
        if (root.classList) root.classList.add(PRIME_CLASS);
        if (root.dataset) root.dataset.bayanDeviceGateApp = appType;
        if (!doc.getElementById('bayan-device-gate-prime-style') && doc.createElement && doc.head) {
            var style = doc.createElement('style');
            style.id = 'bayan-device-gate-prime-style';
            style.textContent =
                'html.' + PRIME_CLASS + ' body{visibility:hidden!important;}' +
                'html.' + PRIME_CLASS + ' #' + GATE_ID + '{visibility:visible!important;}';
            doc.head.appendChild(style);
        }
        return true;
    }

    function create(config) {
        config = config || {};
        var appType = config.appType === 'desktop' ? 'desktop' : 'mobile';
        var appName = config.appName || (appType === 'desktop' ? 'برنامج بيان على الكمبيوتر' : 'بيان موبايل لايت');
        var doc = config.document || global.document;
        var win = config.window || global;
        var nav = config.navigator || global.navigator || {};
        var saveName = typeof config.saveName === 'function' ? config.saveName : function () {
            return Promise.resolve({ ok: false, message: 'تعذر حفظ اسم الجهاز' });
        };

        var overlay = null;
        var nameInput = null;
        var saveButton = null;
        var backButton = null;
        var confirmingBack = false;
        var signature = '';
        var open = false;
        var inerted = [];

        function el(tag, className, text) {
            var node = doc.createElement(tag);
            if (className) node.className = className;
            if (text !== undefined) node.textContent = text;
            return node;
        }

        function setAttr(node, name, value) {
            if (node && node.setAttribute) node.setAttribute(name, value);
        }

        function removePrimeHold() {
            if (doc && doc.documentElement && doc.documentElement.classList) {
                doc.documentElement.classList.remove(PRIME_CLASS);
            }
        }

        function applyInert() {
            inerted = [];
            if (!doc || !doc.body || !doc.body.children) return;
            Array.prototype.forEach.call(doc.body.children, function (child) {
                if (!child || child === overlay || child.id === GATE_ID) return;
                var tag = String(child.tagName || '').toUpperCase();
                if (tag === 'SCRIPT' || tag === 'STYLE') return;
                inerted.push({
                    node: child,
                    inert: Boolean(child.inert),
                    ariaHidden: child.getAttribute ? child.getAttribute('aria-hidden') : null
                });
                try { child.inert = true; } catch (e) {}
                setAttr(child, 'aria-hidden', 'true');
            });
        }

        function restoreInert() {
            inerted.forEach(function (entry) {
                try { entry.node.inert = entry.inert; } catch (e) {}
                if (entry.node.setAttribute) {
                    if (entry.ariaHidden === null || entry.ariaHidden === undefined) {
                        if (entry.node.removeAttribute) entry.node.removeAttribute('aria-hidden');
                    } else {
                        entry.node.setAttribute('aria-hidden', entry.ariaHidden);
                    }
                }
            });
            inerted = [];
        }

        function focusables() {
            var list = [];
            if (nameInput) list.push(nameInput);
            if (saveButton) list.push(saveButton);
            if (backButton) list.push(backButton);
            return list;
        }

        function onKeyDown(event) {
            if (!open || !overlay) return;
            var inside = event.target && overlay.contains
                ? overlay.contains(event.target)
                : event.target === nameInput || event.target === saveButton;
            if (!inside) {
                if (event.preventDefault) event.preventDefault();
                if (event.stopImmediatePropagation) event.stopImmediatePropagation();
                else if (event.stopPropagation) event.stopPropagation();
                var first = focusables()[0];
                if (first && first.focus) first.focus();
                return;
            }
            if (event.key === 'Tab') {
                var items = focusables();
                if (!items.length) {
                    if (event.preventDefault) event.preventDefault();
                    return;
                }
                var index = items.indexOf(event.target);
                var next = event.shiftKey
                    ? items[(index <= 0 ? items.length : index) - 1]
                    : items[(index + 1) % items.length];
                if (event.preventDefault) event.preventDefault();
                if (next && next.focus) next.focus();
            }
            if (event.stopPropagation) event.stopPropagation();
        }

        function bindKeyboard() {
            if (doc && doc.addEventListener) doc.addEventListener('keydown', onKeyDown, true);
        }

        function unbindKeyboard() {
            if (doc && doc.removeEventListener) doc.removeEventListener('keydown', onKeyDown, true);
        }

        function hide() {
            if (overlay) {
                if (overlay.remove) overlay.remove();
                else if (overlay.parentNode && overlay.parentNode.removeChild) {
                    overlay.parentNode.removeChild(overlay);
                }
            }
            overlay = null;
            nameInput = null;
            saveButton = null;
            backButton = null;
            confirmingBack = false;
            signature = '';
            open = false;
            restoreInert();
            unbindKeyboard();
            if (doc && doc.body && doc.body.classList) doc.body.classList.remove(OPEN_CLASS);
            removePrimeHold();
        }

        function statusInfo(state) {
            var status = state && state.deviceStatus ? String(state.deviceStatus) : 'unknown';
            if (status === 'rejected') {
                return { status: status, icon: '⛔', pill: '⛔ الجهاز موقوف', title: 'الجهاز ده موقوف من لوحة التحكم' };
            }
            if (status === 'pending') {
                return { status: status, icon: '⏳', pill: '⏳ مستني الموافقة', title: 'الجهاز ده مستني موافقة صاحب المحل' };
            }
            if (status === 'approved' && state && state.deviceNeedsName) {
                return { status: 'needs-name', icon: '📱', pill: '📱 تسجيل اسم الجهاز', title: 'سجّل اسم الجهاز ده الأول' };
            }
            return { status: 'unknown', icon: '🔐', pill: '🔐 جاري التحقق من الجهاز', title: 'جاري التحقق من موافقة الجهاز' };
        }

        function shouldShow(state) {
            if (!state || !String(state.serial || '').trim()) return false;
            return state.deviceStatus !== 'approved' || Boolean(state.deviceNeedsName);
        }

        function render(state) {
            if (!doc || !doc.body || !doc.createElement) return;
            var info = statusInfo(state);
            var device = (state && state.currentDevice) || {};
            var deviceName = String(device.name || savedDeviceName(appType) || '').trim();
            var needsName = info.status !== 'rejected';
            var online = nav.onLine !== false;
            var nextSignature = [
                String(state.serial || ''), info.status, deviceName,
                state.deviceNeedsName ? 'needs-name' : 'named', online ? 'online' : 'offline'
            ].join('|');
            if (open && overlay && signature === nextSignature) return;

            var typedName = nameInput ? String(nameInput.value || '') : '';
            var hadFocus = Boolean(nameInput && doc.activeElement === nameInput);
            signature = nextSignature;

            if (!overlay) {
                overlay = el('div', 'wh-app-device-gate');
                overlay.id = GATE_ID;
                setAttr(overlay, 'role', 'dialog');
                setAttr(overlay, 'aria-modal', 'true');
                setAttr(overlay, 'aria-labelledby', 'bayan-device-gate-title');
                setAttr(overlay, 'dir', 'rtl');
                doc.body.appendChild(overlay);
            }
            overlay.className = 'wh-app-device-gate status-' + info.status;
            if (overlay.dataset) overlay.dataset.deviceStatus = info.status;
            overlay.innerHTML = '';
            nameInput = null;
            saveButton = null;
            backButton = null;

            var card = el('div', 'wh-app-device-gate-card');
            card.appendChild(el('div', 'wh-app-device-gate-brand', 'بيان'));
            card.appendChild(el('div', 'wh-app-device-gate-icon', info.icon));
            card.appendChild(el('div', 'wh-app-device-gate-pill', info.pill));
            var title = el('h1', 'wh-app-device-gate-title', info.title);
            title.id = 'bayan-device-gate-title';
            card.appendChild(title);
            card.appendChild(el('p', 'wh-app-device-gate-text',
                info.status === 'rejected'
                    ? 'البرنامج كله مقفول على الجهاز ده، ومش هتقدر توصل لأي قسم أو بيانات. كلّم صاحب المحل لو الإيقاف ده بالغلط.'
                    : 'البرنامج كله مقفول على الجهاز ده لحد ما صاحب المحل يوافق عليه من لوحة تحكم مخزني، قسم «الأجهزة المتصلة». أول ما يوافق، الشاشة دي هتتشال والبرنامج هيفتح على طول.'));

            var details = el('div', 'wh-app-device-gate-details');
            var nameRow = el('div', 'wh-app-device-gate-detail');
            nameRow.appendChild(el('span', '', 'اسم الجهاز'));
            nameRow.appendChild(el('strong', '', deviceName || 'لسه ما اتسجلش'));
            details.appendChild(nameRow);
            var appRow = el('div', 'wh-app-device-gate-detail');
            appRow.appendChild(el('span', '', 'البرنامج'));
            appRow.appendChild(el('strong', '', appName));
            details.appendChild(appRow);
            var stateRow = el('div', 'wh-app-device-gate-detail');
            stateRow.appendChild(el('span', '', 'الحالة'));
            stateRow.appendChild(el('strong', '', info.pill));
            details.appendChild(stateRow);
            card.appendChild(details);

            if (!online && info.status !== 'rejected') {
                card.appendChild(el('div', 'wh-app-device-gate-offline',
                    'الجهاز أوفلاين دلوقتي. الجهاز الجديد ما يقدرش يدخل قبل ما النت يرجع والموافقة توصل من لوحة التحكم.'));
            }

            if (needsName) {
                var form = el('div', 'wh-app-device-gate-form');
                var label = el('label', 'wh-app-device-gate-label', 'اسم الجهاز ده');
                label.htmlFor = 'bayan-device-gate-name';
                form.appendChild(label);
                nameInput = el('input', 'wh-app-device-gate-input');
                nameInput.id = 'bayan-device-gate-name';
                nameInput.type = 'text';
                nameInput.value = typedName || deviceName;
                nameInput.placeholder = appType === 'desktop'
                    ? 'مثال: كمبيوتر المحل'
                    : 'مثال: موبايل عمرو / موبايل أبويا';
                nameInput.autocomplete = 'off';
                setAttr(nameInput, 'aria-label', 'اسم الجهاز ده');
                form.appendChild(nameInput);

                saveButton = el('button', 'wh-app-device-gate-button', 'حفظ اسم الجهاز');
                saveButton.type = 'button';
                var submit = function () {
                    var value = nameInput ? String(nameInput.value || '').trim() : '';
                    if (!value) {
                        if (nameInput && nameInput.focus) nameInput.focus();
                        return;
                    }
                    saveButton.disabled = true;
                    Promise.resolve(saveName(value)).then(function (res) {
                        if (!res || !res.ok) saveButton.disabled = false;
                    }).catch(function () {
                        saveButton.disabled = false;
                    });
                };
                if (saveButton.addEventListener) saveButton.addEventListener('click', submit);
                if (nameInput.addEventListener) {
                    nameInput.addEventListener('keydown', function (event) {
                        if (event.key === 'Enter') {
                            if (event.preventDefault) event.preventDefault();
                            submit();
                        }
                    });
                }
                form.appendChild(saveButton);
                card.appendChild(form);
            }

            // Wrong-serial escape: without this the gate is a dead end.
            // Two-step inline confirm (no browser dialog), then clear the
            // saved serial and reload back to the serial entry screen.
            var backBox = el('div', 'wh-app-device-gate-back-box');
            if (!confirmingBack) {
                backButton = el('button', 'wh-app-device-gate-back', '↩️ رجوع — دخلت سيريال غلط؟ غيّره من هنا');
                backButton.type = 'button';
                if (backButton.addEventListener) backButton.addEventListener('click', function () {
                    confirmingBack = true;
                    signature = '';
                    render(state);
                });
                backBox.appendChild(backButton);
            } else {
                backBox.appendChild(el('div', 'wh-app-device-gate-back-text',
                    'متأكد؟ هيتمسح السيريال الحالي من الجهاز ده وترجع لشاشة إدخال السيريال عشان تدخل الصح.'));
                var row = el('div', 'wh-app-device-gate-back-row');
                var yes = el('button', 'wh-app-device-gate-back-yes', 'أيوه، رجوع وتغيير السيريال');
                yes.type = 'button';
                backButton = yes;
                if (yes.addEventListener) yes.addEventListener('click', function () {
                    yes.disabled = true;
                    if (typeof config.onBack === 'function') { config.onBack(); return; }
                    var ls = storage();
                    try { if (ls) ls.removeItem('app_auth_serial'); } catch (e) {}
                    if (win.location && win.location.reload) win.location.reload();
                });
                var no = el('button', 'wh-app-device-gate-back-no', 'لأ، خليك هنا');
                no.type = 'button';
                if (no.addEventListener) no.addEventListener('click', function () {
                    confirmingBack = false;
                    signature = '';
                    render(state);
                });
                row.appendChild(yes);
                row.appendChild(no);
                backBox.appendChild(row);
            }
            card.appendChild(backBox);

            overlay.appendChild(card);
            var wasOpen = open;
            open = true;
            if (doc.body.classList) doc.body.classList.add(OPEN_CLASS);
            if (!wasOpen) {
                applyInert();
                bindKeyboard();
            }
            if (hadFocus && nameInput && nameInput.focus) nameInput.focus();
            else if (!wasOpen) {
                var first = focusables()[0];
                if (first && first.focus) first.focus();
            }
        }

        function update(state) {
            if (!shouldShow(state)) {
                hide();
                return false;
            }
            render(state);
            return true;
        }

        function showChecking(serial, device) {
            var cached = cachedDevice(appType, serial);
            var current = device || cached || {
                name: savedDeviceName(appType),
                appType: appType,
                status: 'unknown'
            };
            return update({
                serial: serial,
                currentDevice: current,
                deviceStatus: current.status || 'unknown',
                deviceNeedsName: !savedDeviceName(appType) && !String(current.name || '').trim()
            });
        }

        if (win && win.addEventListener) {
            win.addEventListener('online', function () { signature = ''; });
            win.addEventListener('offline', function () { signature = ''; });
        }

        return {
            update: update,
            showChecking: showChecking,
            hide: hide,
            isOpen: function () { return open; },
            getOverlay: function () { return overlay; }
        };
    }

    global.BayanDeviceGate = {
        prime: prime,
        create: create,
        cachedDevice: cachedDevice,
        isApprovedCached: isApprovedCached
    };
})(typeof window !== 'undefined' ? window : globalThis);
