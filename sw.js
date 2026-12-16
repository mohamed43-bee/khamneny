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
    event.waitUntil(
        self.registration.showNotification(data.title || 'خمنني', {
            body: data.body || '',
            icon: 'icon-192.png',
            badge: 'icon-192.png',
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
