// Rawsam admin service worker: shows "new order" alerts even when the program is closed
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', event => {
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    wins.forEach(w => w.postMessage({ type: 'refresh' }));
    await self.registration.showNotification('طلب جديد — روسم', {
      body: 'وصل طلب جديد، اضغط لفتح الطلبات',
      icon: '/admin/icon-192.png', badge: '/admin/icon-192.png',
      tag: 'rawsam-new-order', renotify: true, requireInteraction: true, lang: 'ar', dir: 'rtl'
    });
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins.find(c => new URL(c.url).pathname.startsWith('/admin'));
    if (w) { w.postMessage({ type: 'refresh' }); return w.focus(); }
    return self.clients.openWindow('/admin/');
  })());
});
