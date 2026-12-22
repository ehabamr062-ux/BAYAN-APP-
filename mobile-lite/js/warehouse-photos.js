// Bayan Warehouse («مخزني») - Shared «الصور» gallery UI.
// Used identically by Mobile Lite, Desktop Bayan and the standalone
// owner admin app. Photos are a general shared gallery under the same
// serial, unrelated to warehouse items. Upload/delete from every app.
(function (global) {
    'use strict';

    var handlers = {}; // key -> { client, notify, rerender }

    function esc(str) {
        return String(str === null || str === undefined ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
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
        return '📱 موبايل';
    }

    // Register an app's sync client + toast + rerender under a short key
    // ('mobile' | 'desktop' | 'admin') used by the inline onclick handlers.
    function attach(key, client, notify, rerender) {
        handlers[key] = { client: client, notify: notify, rerender: rerender };
    }

    function render(key, photos, opts) {
        var readOnly = Boolean(opts && opts.readOnly);
        var list = Array.isArray(photos) ? photos : [];
        var html = '<div class="wh-photos-wrap">' +
            '<div class="wh-photos-head">' +
            '<div class="wh-photos-title"><i class="fa-solid fa-images"></i> الصور (' + list.length + ')</div>' +
            (readOnly ? '' :
            '<label class="wh-photos-upload-btn">' +
            '<i class="fa-solid fa-cloud-arrow-up"></i> ارفع صورة' +
            '<input type="file" accept="image/*" multiple style="display:none;" ' +
            'onchange="window.BayanWarehousePhotos.onFilesSelected(\'' + key + '\', this)">' +
            '</label>') +
            '</div>';

        if (list.length === 0) {
            html += '<div class="wh-empty"><i class="fa-solid fa-image"></i>' +
                (readOnly
                    ? 'لسه مفيش صور — الصور بتترفع من لوحة تحكم صاحب المحل وتظهر هنا'
                    : 'لسه مفيش صور — دوس «ارفع صورة» وضيف أول صورة، وهتظهر في الموبايل والكمبيوتر ولوحة التحكم') + '</div>';
        } else {
            html += '<div class="wh-photos-grid">';
            list.forEach(function (ph) {
                html += '<div class="wh-photo-card">' +
                    (ph.photoData
                        ? '<img src="' + esc(ph.photoData) + '" alt="صورة" loading="lazy" ' +
                          'onclick="window.BayanWarehousePhotos.openLightbox(\'' + key + '\', \'' + esc(ph.id) + '\')">'
                        : '<div class="wh-photo-missing"><i class="fa-solid fa-image"></i></div>') +
                    '<div class="wh-photo-meta">' +
                    '<span>' + deviceLabel(ph.device) + ' • ' + esc(fmtDateTime(ph.createdAt)) + '</span>' +
                    (readOnly ? '' :
                    '<button type="button" class="wh-photo-del" title="حذف الصورة" ' +
                    'onclick="window.BayanWarehousePhotos.deletePhoto(\'' + key + '\', \'' + esc(ph.id) + '\')">' +
                    '<i class="fa-solid fa-trash"></i></button>') +
                    '</div>' +
                    (ph.caption ? '<div class="wh-photo-caption">' + esc(ph.caption) + '</div>' : '') +
                    '</div>';
            });
            html += '</div>';
        }
        html += '</div>';
        return html;
    }

    async function onFilesSelected(key, input) {
        var h = handlers[key];
        if (!h || !input || !input.files || input.files.length === 0) return;
        var files = Array.prototype.slice.call(input.files);
        input.value = '';
        var added = 0;
        var lastSynced = true;
        for (var i = 0; i < files.length; i++) {
            try {
                var dataUrl = await global.BayanWarehouseSync.compressImageFile(files[i], { maxDim: 900, quality: 0.72 });
                var res = await h.client.addPhoto({ photoData: dataUrl });
                if (res && res.ok) {
                    added++;
                    lastSynced = res.synced !== false;
                } else if (h.notify) {
                    h.notify('❌ ' + ((res && res.message) || 'تعذر رفع الصورة'), 'error');
                }
            } catch (err) {
                if (h.notify) h.notify('❌ تعذر تجهيز الصورة', 'error');
            }
        }
        if (added > 0 && h.notify) {
            h.notify(lastSynced
                ? '✅ اترفعت ' + added + ' صورة وظهرت في كل الأجهزة'
                : '📦 اتحفظت الصور محليًا وهتتزامن أول ما النت يرجع', 'success');
        }
        if (h.rerender) h.rerender();
    }

    async function deletePhoto(key, photoId) {
        var h = handlers[key];
        if (!h) return;
        if (typeof global.confirm === 'function' && !global.confirm('متأكد إنك عايز تحذف الصورة دي من كل الأجهزة؟')) return;
        var res = await h.client.deletePhoto(photoId);
        if (h.notify) {
            h.notify(res && res.ok
                ? (res.synced ? '🗑️ اتحذفت الصورة من كل الأجهزة' : '🗑️ اتحفظ الحذف وهيتزامن أول ما النت يرجع')
                : '❌ ' + ((res && res.message) || 'تعذر حذف الصورة'),
                res && res.ok ? 'success' : 'error');
        }
        if (h.rerender) h.rerender();
    }

    function openLightbox(key, photoId) {
        var h = handlers[key];
        if (!h || !h.client) return;
        var state = h.client.getState();
        var photo = state && state.photosMap ? state.photosMap[String(photoId)] : null;
        if (!photo || !photo.photoData) return;
        var overlay = document.getElementById('wh-photos-lightbox');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'wh-photos-lightbox';
            overlay.className = 'wh-photos-lightbox';
            overlay.onclick = function () { overlay.classList.remove('active'); };
            overlay.innerHTML = '<img alt="صورة"><div class="wh-photos-lightbox-caption"></div>';
            document.body.appendChild(overlay);
        }
        overlay.querySelector('img').src = photo.photoData;
        overlay.querySelector('.wh-photos-lightbox-caption').textContent =
            deviceLabel(photo.device) + ' • ' + fmtDateTime(photo.createdAt);
        overlay.classList.add('active');
    }

    global.BayanWarehousePhotos = {
        attach: attach,
        render: render,
        onFilesSelected: onFilesSelected,
        deletePhoto: deletePhoto,
        openLightbox: openLightbox
    };
})(typeof window !== 'undefined' ? window : globalThis);
