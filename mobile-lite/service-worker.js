// ============================================================
//  Bayan Mobile Lite - Ultra-Fast Service Worker (v1.0.21)
//  Auto-Update & Resilient Cloud Sync Engine + «مخزني» 🚀
// ============================================================

const CACHE_NAME = 'bayan-mobile-lite-v120';
const ASSETS_TO_CACHE = [
    './',
    './index.html',
    './manifest.json',
    './css/mobile-style.css',
    './css/warehouse.css',
    './js/sync-core.js',
    './js/mobile-app.js',
    './js/warehouse-core.js',
    './js/warehouse-sync.js',
    './js/push-config.js',
    './js/push-subscription.js',
    './js/warehouse-notifications.js',
    './js/shared-notes.js',
    './js/warehouse-photos.js',
    './js/warehouse-reports.js',
    './js/warehouse-ui.js',
    './js/device-gate.js',
    './js/jsqr.min.js',
    './icons/icon-192x192.png',
    './icons/icon-512x512.png',
    './js/vendor/firebase-app-compat.js',
    './js/vendor/firebase-firestore-compat.js',
    'https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;800;900&display=swap',
    'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css'
];

// ------------------------------------------------------------
// Install: Cache critical assets and skip waiting immediately
// ------------------------------------------------------------
self.addEventListener('install', (event) => {
    self.skipWaiting(); // Force active immediately
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => {
            // Cache each asset independently: one failed external CDN file
            // must not prevent the app's own files from being cached.
            return Promise.allSettled(ASSETS_TO_CACHE.map((asset) => cache.add(asset)));
        })
    );
});

// ------------------------------------------------------------
// Activate: Purge any old version caches and claim clients
// ------------------------------------------------------------
self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) => {
            return Promise.all(
                keys.map((k) => {
                    if (k !== CACHE_NAME) {
                        console.log('[SW-Mobile] 🗑️ Deleting outdated cache:', k);
                        return caches.delete(k);
                    }
                })
            );
        }).then(() => self.clients.claim())
    );
});

// ------------------------------------------------------------
// Fetch Strategy:
// 1. Never cache Firebase Live Firestore streams or version.txt
// 2. Navigation (HTML): Network-First with Cache Fallback
//    -> Always gets latest GitHub update when online, falls back to cache offline
// 3. Static Assets: Stale-While-Revalidate (instant response + background refresh)
// ------------------------------------------------------------
self.addEventListener('fetch', (event) => {
    const { request } = event;
    const url = new URL(request.url);

    // Bypass non-http requests
    if (!request.url.startsWith('http')) return;

    // 1. Bypass Firebase Cloud Firestore live sync completely
    if (url.hostname.includes('firestore.googleapis.com') ||
        url.hostname.includes('firebaseinstallations') ||
        url.hostname.includes('firebaseio.com')) {
        return;
    }

    // 2. Always fetch version.txt directly from network (Never cache).
    // push-config.js too: filling in the push server must reach
    // devices immediately, not after a cache rotation.
    if (url.pathname.endsWith('version.txt') || url.pathname.endsWith('push-config.js') ||
        url.search.includes('update=') || url.search.includes('t=')) {
        event.respondWith(
            fetch(request, { cache: 'no-store' }).catch(() => caches.match(request))
        );
        return;
    }

    // 3. Navigation / HTML Requests (Network-First)
    // Ensures when you push an update to GitHub, users immediately get the fresh HTML!
    if (request.mode === 'navigate' || request.destination === 'document') {
        event.respondWith(
            fetch(request)
                .then((networkResponse) => {
                    if (networkResponse && networkResponse.status === 200) {
                        const copy = networkResponse.clone();
                        caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
                    }
                    return networkResponse;
                })
                .catch(() => {
                    // Fallback to offline cached HTML
                    return caches.match('./index.html') || caches.match(request);
                })
        );
        return;
    }

    // 4. Static Assets (CSS, JS, Fonts): Stale-While-Revalidate
    event.respondWith(
        caches.match(request).then((cachedResponse) => {
            const fetchPromise = fetch(request).then((networkResponse) => {
                if (networkResponse && networkResponse.status === 200) {
                    const copy = networkResponse.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
                }
                return networkResponse;
            }).catch(() => null);

            // Return cached response instantly if available, or wait for network
            return cachedResponse || fetchPromise;
        })
    );
});

// ------------------------------------------------------------
// Message Listener: Support instant SKIP_WAITING from client
// ------------------------------------------------------------
self.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'SKIP_WAITING') {
        self.skipWaiting();
    }
});

// Warehouse notification click: focus the app and open the bell.
self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const data = event.notification.data || {};
    const targetUrl = data.url || './';
    event.waitUntil((async () => {
        const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of all) {
            if ('focus' in client) {
                await client.focus();
                client.postMessage({ type: 'OPEN_WAREHOUSE_NOTIFICATIONS', appKey: data.appKey });
                return;
            }
        }
        if (clients.openWindow) await clients.openWindow(targetUrl);
    })());
});

// ------------------------------------------------------------
// Web Push (closed-app notifications). Dormant until
// js/push-config.js is filled and a push server sends payloads:
// JSON { title, body, url?, appKey?, notificationId?, tag? }
// or plain text. Minimal options only (body/icon/tag/data) —
// the same set Android Chrome accepts for showNotification.
// ------------------------------------------------------------
self.addEventListener('push', (event) => {
    let payload = {};
    try {
        payload = event.data ? event.data.json() : {};
    } catch (e) {
        payload = { body: event.data ? event.data.text() : '' };
    }
    const title = payload.title || 'إشعار من بيان 🔔';
    const options = {
        body: payload.body || '',
        icon: new URL('./icons/icon-192x192.png', self.registration.scope).href,
        tag: payload.tag || ('bayan-warehouse-' + (payload.notificationId || 'push')),
        data: {
            appKey: payload.appKey || 'mobile',
            notificationId: payload.notificationId || '',
            url: payload.url || './'
        }
    };
    event.waitUntil(self.registration.showNotification(title, options));
});

// Subscription rotated by the browser: re-subscribe with the same
// options and tell open pages to re-register with the push server.
self.addEventListener('pushsubscriptionchange', (event) => {
    event.waitUntil((async () => {
        try {
            if (event.oldSubscription && event.oldSubscription.options) {
                await self.registration.pushManager.subscribe(event.oldSubscription.options);
            }
        } catch (e) { /* next app open re-subscribes via push-subscription.js */ }
        const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
        all.forEach((client) => client.postMessage({ type: 'PUSH_SUBSCRIPTION_CHANGED' }));
    })());
});
