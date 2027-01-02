// Rawsam admin service worker: shows "new order" alerts even when the program is closed,
// and keeps a copy of the program so the cashier still opens when the shop's internet is down.
const CACHE = 'rs-admin-v2';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('rs-admin-') && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));
// network first (always the newest version); the saved copy only when offline. API calls are never cached.
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  if (!(u.pathname.startsWith('/admin/') || u.pathname === '/admin' || u.pathname === '/img/logo-sm.png')) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    try {
      const r = await fetch(e.request);
      if (r.ok) c.put(e.request.mode === 'navigate' ? '/admin/' : e.request, r.clone());
      return r;
    } catch {
      return (await c.match(e.request.mode === 'navigate' ? '/admin/' : e.request)) || (await c.match(e.request, { ignoreSearch: true })) || Response.error();
    }
  })());
});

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
