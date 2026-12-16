// Pass-through service worker: it exists so the browser treats the game as
// installable. It never caches, so a new build is always fetched.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
    if (event.request.method !== 'GET') return;
    event.respondWith(fetch(event.request));
});

// Daily reminder: show it, and open the game when it is tapped.
self.addEventListener('push', (event) => {
    let data = {};
    try {
        data = event.data ? event.data.json() : {};
    } catch {
        data = { body: event.data ? event.data.text() : '' };
    }
    // Absolute URLs built from the worker's own scope: the icon and the badge
    // must load even when the notification is shown from a cold worker.
    const scope = self.registration.scope;
    const iconUrl = new URL('icon-192.png', scope).href;
    const badgeUrl = new URL('badge-96.png', scope).href;
    event.waitUntil(
        self.registration.showNotification(data.title || 'خمنني', {
            body: data.body || '',
            icon: iconUrl,
            // Monochrome white-on-transparent: Android tints this one, so a
            // full-colour image here shows up as an empty white circle.
            badge: badgeUrl,
            dir: 'rtl',
            lang: 'ar',
            tag: 'kelma-daily',
            data: { url: data.url || './' },
        }),
    );
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const target = (event.notification.data && event.notification.data.url) || './';
    event.waitUntil(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
            for (const client of list) {
                if ('focus' in client) return client.focus();
            }
            return self.clients.openWindow(target);
        }),
    );
});
