// Rawsam — order management program
(() => {
'use strict';
const API = '/api';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const fmt = n => n == null ? '—' : Number(n).toLocaleString('en-US') + ' د.ع';
const get = k => { try { return localStorage.getItem(k); } catch { return null; } };
const set = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} };
const ST = { new: 'جديد', accepted: 'مقبول', out: 'خرج للتوصيل', delivered: 'تم التسليم', rejected: 'مرفوض' };
const BR = { k: 'الكرادة', m: 'المنصور', all: 'كل الفروع' };
const QUICK = ['سيصل الطلب خلال ساعتين', 'سيصل الطلب اليوم', 'سيصل الطلب غداً', 'طلبك جاهز للاستلام من الفرع'];
const WA_MSG = { accepted: 'تم قبول طلبك', out: 'طلبك خرج للتوصيل', delivered: 'تم تسليم طلبك، شكراً لك', rejected: 'نعتذر، تعذّر تنفيذ طلبك' };

let token = get('rs-admin-token'), me = null, vapid = null;
let view = 'orders', filter = 'new', orders = [], current = null, products = [], cats = [], lastMaxId = +(get('rs-admin-lastid') || 0), newCount = 0, poll = null;

function toast(t) { const e = $('#toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove('on'), 2200); }
async function api(method, path, body, raw) {
  const h = {}; if (token) h.authorization = 'Bearer ' + token;
  let b; if (raw) { b = raw; h['content-type'] = 'image/jpeg'; } else if (body !== undefined) { b = JSON.stringify(body); h['content-type'] = 'application/json'; }
  const r = await fetch(API + path, { method, headers: h, body: b });
  let d = {}; try { d = await r.json(); } catch {}
  if (r.status === 401 && path !== '/admin/login' && path !== '/admin/password') { logout(true); throw new Error(d.message || 'انتهت الجلسة'); }
  if (!r.ok) throw new Error(d.message || 'حدث خطأ');
  return d;
}
const ago = t => { const s = Math.floor(Date.now() / 1000) - t; if (s < 60) return 'الآن'; if (s < 3600) return `قبل ${Math.floor(s / 60)} د`; if (s < 86400) return `قبل ${Math.floor(s / 3600)} س`; return new Date(t * 1000).toLocaleDateString('ar-IQ'); };
const dt = t => new Date(t * 1000).toLocaleString('ar-IQ', { dateStyle: 'medium', timeStyle: 'short' });
const intlPhone = p => '964' + String(p).replace(/^0/, '');

// ---------- sound ----------
let actx;
function beep() {
  if (get('rs-admin-sound') === 'off') return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    [0, .25, .5].forEach((d, i) => { const o = actx.createOscillator(), g = actx.createGain(); o.type = 'sine'; o.frequency.value = i === 2 ? 1175 : 880;
      g.gain.setValueAtTime(.0001, actx.currentTime + d); g.gain.exponentialRampToValueAtTime(.4, actx.currentTime + d + .02); g.gain.exponentialRampToValueAtTime(.0001, actx.currentTime + d + .22);
      o.connect(g).connect(actx.destination); o.start(actx.currentTime + d); o.stop(actx.currentTime + d + .25); });
  } catch {}
}
document.addEventListener('click', () => { try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); actx.resume(); } catch {} }, { once: true });

// ---------- auth ----------
function logout(silent) { if (token) fetch(API + '/auth/logout', { method: 'POST', headers: { authorization: 'Bearer ' + token } }).catch(() => {}); token = null; me = null; set('rs-admin-token', null); clearInterval(poll); if (!silent) toast('تم تسجيل الخروج'); renderLogin(); }
function renderLogin(msg) {
  $('#app').innerHTML = `<div class="login"><form id="lf" autocomplete="on">
    <img src="/img/logo-sm.png" alt=""><h1>روسم — إدارة الطلبات</h1>
    <label>اسم المستخدم<input name="username" autocomplete="username" required dir="ltr"></label>
    <label>كلمة السر<input name="password" type="password" autocomplete="current-password" required dir="ltr"></label>
    <div class="err" id="le">${esc(msg || '')}</div><button class="btn pri" type="submit">دخول</button></form></div>`;
  $('#lf').addEventListener('submit', async e => {
    e.preventDefault(); const f = new FormData(e.target); $('#le').textContent = '';
    try { const d = await api('POST', '/admin/login', { username: f.get('username'), password: f.get('password') });
      token = d.token; set('rs-admin-token', token); await boot(); } catch (x) { $('#le').textContent = x.message; }
  });
}
function renderChangePass(forced) {
  const html = `<form id="pf" class="form"><h3 style="margin:0">${forced ? 'غيّر كلمة السر قبل البدء' : 'تغيير كلمة السر'}</h3>
    ${forced ? '<p style="margin:0;color:var(--mut)">هذه أول مرة تدخل فيها، اختر كلمة سر خاصة بك (8 أحرف على الأقل).</p>' : ''}
    <label>كلمة السر الحالية<input name="old" type="password" autocomplete="current-password" required dir="ltr"></label>
    <label>كلمة السر الجديدة<input name="password" type="password" autocomplete="new-password" minlength="8" required dir="ltr"></label>
    <label>أعد كتابة كلمة السر الجديدة<input name="again" type="password" autocomplete="new-password" minlength="8" required dir="ltr"></label>
    <div class="err" id="pe"></div><div class="row" style="display:flex;gap:8px"><button class="btn pri" type="submit">حفظ</button>${forced ? '' : '<button class="btn" type="button" data-close>إلغاء</button>'}</div></form>`;
  if (forced) $('#app').innerHTML = `<div class="login"><div class="panel" style="width:min(420px,100%)">${html}</div></div>`; else modal(html);
  $('#pf').addEventListener('submit', async e => {
    e.preventDefault(); const f = new FormData(e.target);
    if (f.get('password') !== f.get('again')) { $('#pe').textContent = 'كلمتا السر غير متطابقتين'; return; }
    try { const d = await api('POST', '/admin/password', { old: f.get('old'), password: f.get('password') }); token = d.token; set('rs-admin-token', token); toast('تم تغيير كلمة السر'); closeModal(); if (forced) boot(); }
    catch (x) { $('#pe').textContent = x.message; }
  });
}

// ---------- modal ----------
function modal(html) { closeModal(); const m = document.createElement('div'); m.className = 'modal'; m.id = 'modal'; m.innerHTML = `<div class="panel">${html}</div>`; document.body.appendChild(m);
  m.addEventListener('click', e => { if (e.target === m || e.target.closest('[data-close]')) closeModal(); }); }
function closeModal() { $('#modal')?.remove(); }

// ---------- shell ----------
async function boot() {
  if (!token) return renderLogin();
  try { const d = await api('GET', '/admin/me'); me = d.staff; vapid = d.vapid; } catch { return; }
  if (me.must_change) return renderChangePass(true);
  shell(); go(view);
  clearInterval(poll); poll = setInterval(checkNew, 15000); checkNew();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/admin/sw.js', { scope: '/admin/' }).catch(() => {});
}
function shell() {
  const owner = me.role === 'owner';
  const tabs = [['orders', 'الطلبات'], ['products', 'المنتجات'], ...(owner ? [['wholesale', 'الجملة'], ['notify', 'إشعار للزبائن'], ['staff', 'الحسابات']] : []), ['summary', 'الملخص'], ['settings', 'الإعدادات']];
  $('#app').innerHTML = `<header class="top"><div class="brand"><img src="/admin/icon-192.png" alt="">روسم</div>
    <nav class="tabs">${tabs.map(([k, t]) => `<button class="tab" data-go="${k}">${t}${k === 'orders' ? '<span class="cnt hide" id="ncnt"></span>' : ''}</button>`).join('')}</nav>
    <div class="who">${esc(me.name)} · ${BR[me.branch]}</div></header><main id="main"></main>`;
  $('#app').addEventListener('click', e => { const t = e.target.closest('[data-go]'); if (t) go(t.dataset.go); });
  pushBanner();
}
function go(v) { view = v; document.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t.dataset.go === v)); current = null;
  ({ orders: viewOrders, products: viewProducts, wholesale: viewWholesale, notify: viewNotify, staff: viewStaff, summary: viewSummary, settings: viewSettings })[v](); }
function setBadge(n) { newCount = n; const c = $('#ncnt'); if (c) { c.textContent = n; c.classList.toggle('hide', !n); } document.title = (n ? `(${n}) ` : '') + 'روسم — إدارة الطلبات'; if (navigator.setAppBadge) n ? navigator.setAppBadge(n).catch(() => {}) : navigator.clearAppBadge?.().catch(() => {}); }

async function checkNew() {
  try {
    const d = await api('GET', '/admin/orders?status=new');
    setBadge(d.new_count);
    const max = d.orders.reduce((m, o) => Math.max(m, o.id), 0);
    if (max > lastMaxId) {
      if (lastMaxId) { beep(); if (document.hidden && window.Notification?.permission === 'granted' && !(await hasPush())) new Notification('طلب جديد — روسم', { body: `طلب رقم #${max}`, icon: '/admin/icon-192.png', tag: 'rawsam-new-order' }); toast(`طلب جديد #${max}`); }
      lastMaxId = max; set('rs-admin-lastid', String(max));
      if (view === 'orders' && !current) loadOrders();
    }
  } catch {}
}
navigator.serviceWorker?.addEventListener('message', e => { if (e.data?.type === 'refresh') checkNew(); });

// ---------- push (notifications when the program is closed) ----------
async function hasPush() { try { const r = await navigator.serviceWorker.getRegistration('/admin/'); return !!(r && await r.pushManager.getSubscription()); } catch { return false; } }
async function pushBanner() {
  if (!('PushManager' in window) || !('Notification' in window)) return;
  if (Notification.permission === 'granted' && await hasPush()) return;
  const m = $('#main'); if (!m) return;
  const b = document.createElement('div'); b.className = 'alert'; b.id = 'pushAlert';
  b.innerHTML = `<b>فعّل الإشعارات</b><span>حتى يوصلك تنبيه بكل طلب جديد حتى لو البرنامج مسدود.</span><button class="btn pri sm" id="enPush">تفعيل</button>`;
  m.before(b); $('#enPush').onclick = enablePush;
}
async function enablePush() {
  try {
    const perm = await Notification.requestPermission(); if (perm !== 'granted') return toast('لم يتم السماح بالإشعارات من المتصفح');
    const reg = await navigator.serviceWorker.register('/admin/sw.js', { scope: '/admin/' }); await navigator.serviceWorker.ready;
    const key = Uint8Array.from(atob(vapid.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await api('POST', '/admin/push', { endpoint: sub.endpoint });
    $('#pushAlert')?.remove(); toast('تم تفعيل الإشعارات ✓');
  } catch (e) { toast('تعذّر تفعيل الإشعارات: ' + e.message); }
}

// ---------- orders ----------
function viewOrders() {
  $('#main').innerHTML = `<div class="bar">${[['new', 'جديدة'], ['open', 'قيد التنفيذ'], ['delivered', 'تم التسليم'], ['rejected', 'مرفوضة'], ['', 'الكل']]
    .map(([k, t]) => `<button class="chip${filter === k ? ' on' : ''}" data-f="${k}">${t}</button>`).join('')}<button class="btn sm" id="rf">تحديث</button></div>
    <div class="olayout" id="ol"><div class="olist" id="olist"><div class="empty">جاري التحميل…</div></div><div id="odet"><div class="panel empty">اختر طلباً من القائمة</div></div></div>`;
  $('#main').querySelectorAll('[data-f]').forEach(b => b.onclick = () => { filter = b.dataset.f; viewOrders(); });
  $('#rf').onclick = loadOrders; loadOrders();
}
async function loadOrders() {
  try { const d = await api('GET', '/admin/orders' + (filter ? `?status=${filter}` : '')); orders = d.orders; setBadge(d.new_count); renderList(); }
  catch (e) { $('#olist').innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
}
function renderList() {
  const l = $('#olist'); if (!l) return;
  if (!orders.length) { l.innerHTML = `<div class="empty">لا توجد طلبات هنا</div>`; return; }
  l.innerHTML = orders.map(o => `<button class="ocard${o.status === 'new' ? ' new' : ''}${current && current.id === o.id ? ' on' : ''}" data-o="${o.id}">
    <div class="r1"><span>#${o.id} · ${esc(o.name)}</span><span>${fmt(o.total)}</span></div>
    <div class="r2"><span>${BR[o.branch]} · ${o.pick ? 'استلام' : esc(o.city)}${o.wholesale ? ' · جملة' : ''}</span><span><span class="st st-${o.status}">${ST[o.status]}</span> ${ago(o.created_at)}</span></div></button>`).join('');
  l.querySelectorAll('[data-o]').forEach(b => b.onclick = () => openOrder(+b.dataset.o));
}
async function openOrder(id) {
  try { const d = await api('GET', '/admin/orders/' + id); current = d.order; current._c = d.customer; renderList(); renderOrder(); $('#ol').classList.add('detail'); }
  catch (e) { toast(e.message); }
}
function invoiceHTML(o, withActions) {
  const items = o.items.map(i => `<tr><td>${i.img ? `<img src="${esc(i.img.replace(/^img\//, '/img/t/').replace('/api/img/u/', '/api/img/t/'))}" alt="">` : ''}${esc(i.name)}${i.note ? ` <b>${esc(i.note)}</b>` : ''}</td>
    <td class="n">${i.qty}${i.unit ? ' ' + esc(i.unit) : ''}</td><td class="p">${fmt(i.price)}</td><td class="p">${fmt(i.line)}</td></tr>`).join('');
  const c = o._c;
  return `<div class="panel" id="inv">
    <div class="inv-head"><div><button class="btn sm back" data-back>→ رجوع</button><h2>فاتورة طلب #${o.id}</h2><div style="color:var(--mut)">${dt(o.created_at)} · <span class="st st-${o.status}">${ST[o.status]}</span>${o.wholesale ? ' · <b>حساب جملة</b>' : ''}${o.source === 'web' ? ' · من الموقع' : ' · من التطبيق'}</div></div>
      <div style="text-align:center"><img src="/img/logo-sm.png" alt=""><div style="font-weight:700">روسم تاتو</div></div></div>
    <div class="inv-meta">
      <div><span>الزبون</span><b>${esc(o.name)}</b>${c ? ` <small style="color:var(--mut)">(${c.orders} طلب${c.shop_name ? ' · ' + esc(c.shop_name) : ''})</small>` : ''}</div>
      <div><span>رقم الهاتف</span><b dir="ltr">${esc(o.phone)}</b></div>
      <div><span>الفرع</span><b>${BR[o.branch]}</b></div>
      <div><span>المحافظة</span><b>${esc(o.city)}</b></div>
      <div style="grid-column:1/-1"><span>${o.pick ? 'الاستلام' : 'العنوان'}</span><b>${o.pick ? 'استلام من فرع ' + BR[o.branch] : esc(o.addr)}</b></div>
    </div>
    <table class="items"><thead><tr><th>المادة</th><th style="text-align:center">العدد</th><th style="text-align:end">السعر</th><th style="text-align:end">المجموع</th></tr></thead><tbody>${items}</tbody></table>
    <div class="totals"><div><span>مجموع المواد</span><b>${fmt(o.sub)}</b></div>${o.disc ? `<div class="disc"><span>خصم 3%</span><b>− ${fmt(o.disc)}</b></div>` : ''}
      <div><span>التوصيل</span><b>${o.pick ? 'استلام من الفرع' : fmt(o.fee)}</b></div><div class="tot"><span>المجموع النهائي</span><span>${fmt(o.total)}</span></div>
      ${o.partial ? '<small style="color:var(--amber)">بعض المواد سعرها غير محدد، يُضاف عند التأكيد</small>' : ''}</div>
    ${o.note ? `<div class="cnote"><b>ملاحظة الزبون:</b> ${esc(o.note)}</div>` : ''}
    ${o.staff_note ? `<div class="snote"><b>ملاحظتنا للزبون:</b> ${esc(o.staff_note)}</div>` : ''}
    ${withActions ? actionsHTML(o) : ''}
    ${withActions && o.history ? `<div class="hist">${o.history.map(h => `<div>${ST[h.s]} — ${dt(h.t)}${h.by ? ' · ' + esc(h.by) : ''}${h.note ? ' · ' + esc(h.note) : ''}</div>`).join('')}</div>` : ''}
  </div>`;
}
function actionsHTML(o) {
  const waBtn = `<a class="btn wa sm" target="_blank" rel="noopener" href="https://wa.me/${intlPhone(o.phone)}?text=${encodeURIComponent(`${WA_MSG[o.status] || 'بخصوص طلبك'} — طلب رقم #${o.id} من روسم تاتو${o.staff_note ? '\n' + o.staff_note : ''}`)}">واتساب الزبون</a>`;
  const print = `<button class="btn sm" data-print="a4">طباعة A4</button><button class="btn sm" data-print="rcpt">طباعة إيصال</button>`;
  let main = '';
  if (o.status === 'new') main = `<label>ملاحظة للزبون مع القبول <small>(اختياري)</small><textarea id="snote" maxlength="300" placeholder="مثلاً: سيصل الطلب خلال ساعتين"></textarea></label>
    <div class="quick">${QUICK.map(q => `<button type="button" data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>
    <div class="row"><button class="btn ok" data-s="accepted">✓ قبول الطلب</button><button class="btn no" data-s="rejected">رفض</button></div>`;
  else if (o.status === 'accepted') main = `<div class="row"><button class="btn pri" data-s="out">${o.pick ? 'جاهز للاستلام' : 'خرج للتوصيل'}</button><button class="btn ok" data-s="delivered">تم التسليم</button><button class="btn no sm" data-s="rejected">إلغاء الطلب</button></div>`;
  else if (o.status === 'out') main = `<div class="row"><button class="btn ok" data-s="delivered">تم التسليم</button></div>`;
  return `<div class="acts">${main}<div class="row">${waBtn}${print}</div></div>`;
}
function renderOrder() {
  const o = current; const box = $('#odet'); if (!box) return;
  box.innerHTML = invoiceHTML(o, true);
  box.querySelector('[data-back]').onclick = () => { current = null; $('#ol').classList.remove('detail'); renderList(); box.innerHTML = '<div class="panel empty">اختر طلباً من القائمة</div>'; };
  box.querySelectorAll('[data-q]').forEach(b => b.onclick = () => { $('#snote').value = b.dataset.q; });
  box.querySelectorAll('[data-print]').forEach(b => b.onclick = () => printInvoice(b.dataset.print));
  box.querySelectorAll('[data-s]').forEach(b => b.onclick = async () => {
    const s = b.dataset.s; let note = $('#snote')?.value.trim() || '';
    if (s === 'rejected') { note = prompt('سبب الرفض (يصل للزبون):', note) ?? null; if (note === null) return; }
    b.disabled = true;
    try { const d = await api('POST', `/admin/orders/${o.id}/status`, { status: s, note }); current = { ...d.order, _c: o._c }; toast(`تم: ${ST[s]}`);
      const i = orders.findIndex(x => x.id === o.id); if (i >= 0) orders[i] = current; renderList(); renderOrder(); checkNew(); }
    catch (e) { toast(e.message); b.disabled = false; }
  });
}
function printInvoice(kind) {
  const p = $('#invoice-print'); p.innerHTML = invoiceHTML(current, false);
  document.body.classList.toggle('rcpt', kind === 'rcpt');
  let st = $('#pagesz'); if (!st) { st = document.createElement('style'); st.id = 'pagesz'; document.head.appendChild(st); }
  st.textContent = kind === 'rcpt' ? '@page{size:80mm auto;margin:3mm}' : '@page{size:A4;margin:12mm}';
  setTimeout(() => window.print(), 50);
}

// ---------- products ----------
let pq = '', pcat = '';
async function viewProducts() {
  $('#main').innerHTML = `<div class="bar"><input id="pq" placeholder="ابحث عن منتج…" style="max-width:280px" value="${esc(pq)}"><select id="pc" style="max-width:220px"><option value="">كل الأقسام</option></select>
    ${me.role === 'owner' ? '<button class="btn pri" id="padd">+ منتج جديد</button>' : ''}</div><div class="plist" id="pl"><div class="empty">جاري التحميل…</div></div>`;
  try { const d = await api('GET', '/admin/products'); products = d.products; cats = d.categories; } catch (e) { $('#pl').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  $('#pc').innerHTML += cats.map(c => `<option value="${esc(c.id)}"${pcat === c.id ? ' selected' : ''}>${esc(c.ar)}</option>`).join('');
  $('#pq').oninput = e => { pq = e.target.value; renderProducts(); }; $('#pc').onchange = e => { pcat = e.target.value; renderProducts(); };
  if ($('#padd')) $('#padd').onclick = () => editProduct(null);
  renderProducts();
}
const minP = p => { const ps = (p.variants ? p.variants.groups.flatMap(g => g.items) : []).map(i => typeof i === 'object' && i.price).filter(Boolean); return ps.length ? Math.min(...ps) : null; };
function renderProducts() {
  const q = pq.trim().toLowerCase();
  const list = products.filter(p => (!pcat || p.cat === pcat) && (!q || (p.ar + ' ' + p.en + ' ' + p.id).toLowerCase().includes(q)));
  $('#pl').innerHTML = list.length ? list.map(p => `<div class="prow${p.in_stock ? '' : ' off'}">
    <img src="${esc((p.img[0] || '').replace(/^img\//, '/img/t/').replace('/api/img/u/', '/api/img/t/'))}" alt="" loading="lazy">
    <div><div class="nm">${esc(p.ar)}${p.hidden ? ' <span class="st st-delivered">مخفي</span>' : ''}${p.badge === 'offer' ? ' <span class="st st-new">عرض</span>' : ''}</div>
      <div class="sub">${p.price ? fmt(p.price) : minP(p) ? 'من ' + fmt(minP(p)) : 'السعر عند الطلب'}${p.wholesale && (p.wholesale.price || p.wholesale.prices) ? ' · جملة: ' + (p.wholesale.price ? fmt(p.wholesale.price) : 'حسب الخيار') : ''}${p.wholesale && p.wholesale.min ? ` (أقل ${p.wholesale.min})` : ''}</div></div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:flex-end">
      <label class="switch"><input type="checkbox" data-stock="${esc(p.id)}"${p.in_stock ? ' checked' : ''}>${p.in_stock ? 'متوفر' : 'نفذ'}</label>
      ${me.role === 'owner' ? `<button class="btn sm" data-edit="${esc(p.id)}">تعديل</button>` : ''}</div></div>`).join('') : '<div class="empty">لا توجد منتجات</div>';
  $('#pl').querySelectorAll('[data-stock]').forEach(c => c.onchange = async () => {
    try { await api('POST', `/admin/products/${encodeURIComponent(c.dataset.stock)}/stock`, { in_stock: c.checked }); products.find(p => p.id === c.dataset.stock).in_stock = c.checked; renderProducts(); toast(c.checked ? 'المنتج متوفر' : 'تم تعليم المنتج: نفذ'); }
    catch (e) { toast(e.message); c.checked = !c.checked; }
  });
  $('#pl').querySelectorAll('[data-edit]').forEach(b => b.onclick = () => editProduct(products.find(p => p.id === b.dataset.edit)));
}

// image: resize in the browser, upload full (1100px) and thumbnail (600px)
function resize(file, max) {
  return new Promise((res, rej) => { const img = new Image(); const u = URL.createObjectURL(file);
    img.onload = () => { const s = Math.min(1, max / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(u);
      c.toBlob(b => b ? res(b) : rej(new Error('تعذّر تجهيز الصورة')), 'image/jpeg', max > 700 ? .82 : .78); };
    img.onerror = () => rej(new Error('ملف الصورة غير صالح')); img.src = u; });
}
async function uploadImage(file) {
  const name = Array.from(crypto.getRandomValues(new Uint8Array(9)), b => b.toString(16).padStart(2, '0')).join('');
  const full = await resize(file, 1100), thumb = await resize(file, 600);
  await api('POST', `/admin/images?kind=t&name=${name}`, undefined, thumb);
  const d = await api('POST', `/admin/images?kind=u&name=${name}`, undefined, full);
  return d.path;
}
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function editProduct(p) {
  const isNew = !p;
  const d = p ? JSON.parse(JSON.stringify(p)) : { id: '', cat: cats[0]?.id, ar: '', en: '', dar: '', den: '', img: [], price: null, in_stock: true, hidden: false, wholesale: {} };
  const w = d.wholesale || {};
  let imgs = [...(d.img || [])];
  let variants = d.variants ? JSON.parse(JSON.stringify(d.variants)) : null;
  const wprices = { ...(w.prices || {}) };
  const thumb = s => s.replace(/^img\//, '/img/t/').replace('/api/img/u/', '/api/img/t/');
  modal(`<form id="ef" class="form"><h3 style="margin:0">${isNew ? 'منتج جديد' : 'تعديل: ' + esc(d.ar)}</h3>
    <div class="grid2"><label>الاسم بالعربي<input name="ar" required value="${esc(d.ar)}"></label><label>الاسم بالإنگليزي<input name="en" dir="ltr" value="${esc(d.en)}"></label></div>
    <div class="grid3"><label>القسم<select name="cat">${cats.map(c => `<option value="${esc(c.id)}"${c.id === d.cat ? ' selected' : ''}>${esc(c.ar)}</option>`).join('')}</select></label>
      <label>السعر (مفرد) <small>اتركه فارغاً إذا السعر حسب الخيار</small><input name="price" type="number" min="0" step="250" value="${d.price ?? ''}"></label>
      <label>${isNew ? 'المعرّف بالإنگليزي <small>(للرابط)</small>' : 'المعرّف'}<input name="id" dir="ltr" value="${esc(d.id)}" ${isNew ? '' : 'readonly'} placeholder="dynamic-black"></label></div>
    <label>الوصف بالعربي<textarea name="dar" rows="4">${esc(d.dar)}</textarea></label>
    <label>الوصف بالإنگليزي <small>(اختياري)</small><textarea name="den" dir="ltr" rows="3">${esc(d.den)}</textarea></label>
    <div class="box"><h4>الصور <small style="font-weight:400;color:var(--mut)">الأولى هي صورة البطاقة</small></h4><div class="imgs" id="imgs"></div>
      <label class="btn sm" style="width:max-content">+ إضافة صور<input type="file" id="imgf" accept="image/*" multiple class="hide"></label></div>
    <div class="box"><h4>الخيارات (لون، حجم، نوع…)</h4><div id="vbox"></div></div>
    <div class="box"><h4>الجملة <small style="font-weight:400;color:var(--mut)">تظهر فقط لحسابات الجملة الموافق عليها</small></h4>
      <div class="grid3"><label>سعر الجملة<input name="w_price" type="number" min="0" step="250" value="${w.price ?? ''}"></label>
      <label>أقل كمية للجملة<input name="w_min" type="number" min="1" value="${w.min ?? ''}"></label>
      <label>الكمية المتوفرة للجملة<input name="w_stock" type="number" min="0" value="${w.stock ?? ''}"></label></div></div>
    <div class="row" style="display:flex;gap:16px;flex-wrap:wrap">
      <label class="switch"><input type="checkbox" name="in_stock"${d.in_stock ? ' checked' : ''}> متوفر</label>
      <label class="switch"><input type="checkbox" name="offer"${d.badge === 'offer' ? ' checked' : ''}> عليه عرض</label>
      <label class="switch"><input type="checkbox" name="hidden"${d.hidden ? ' checked' : ''}> مخفي عن الزبائن</label></div>
    <div class="err" id="ee"></div>
    <div class="row" style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn pri" type="submit">حفظ</button><button class="btn" type="button" data-close>إلغاء</button>
      ${isNew ? '' : '<button class="btn no" type="button" id="pdel" style="margin-inline-start:auto">حذف المنتج</button>'}</div></form>`);
  const f = $('#ef');
  const drawImgs = () => { $('#imgs').innerHTML = imgs.map((s, i) => `<div class="im"><img src="${esc(thumb(s))}" alt=""><button type="button" data-ri="${i}" aria-label="حذف">×</button>${i === 0 ? '<span class="first">الرئيسية</span>' : `<span class="first" style="background:#0008;cursor:pointer" data-mf="${i}">اجعلها الأولى</span>`}</div>`).join('');
    $('#imgs').querySelectorAll('[data-ri]').forEach(b => b.onclick = () => { imgs.splice(+b.dataset.ri, 1); drawImgs(); drawV(); });
    $('#imgs').querySelectorAll('[data-mf]').forEach(b => b.onclick = () => { const [x] = imgs.splice(+b.dataset.mf, 1); imgs.unshift(x); drawImgs(); }); };
  $('#imgf').onchange = async e => { const files = [...e.target.files]; e.target.value = ''; for (const fl of files) { try { toast('جاري رفع الصورة…'); imgs.push(await uploadImage(fl)); drawImgs(); drawV(); } catch (x) { toast(x.message); } } };
  // variants editor
  const vi = x => typeof x === 'string' ? { n: x } : x;
  function drawV() {
    const box = $('#vbox');
    if (!variants) { box.innerHTML = `<button class="btn sm" type="button" id="vadd">+ إضافة خيارات للمنتج</button>`; $('#vadd').onclick = () => { variants = { label: { ar: 'النوع', en: 'Type' }, groups: [{ ar: 'الخيارات', en: 'Options', items: [{ n: '' }] }] }; drawV(); }; return; }
    box.innerHTML = `<div class="grid2"><label>اسم الخيار <small>(يظهر للزبون: اختر …)</small><input data-vl value="${esc(variants.label.ar)}" placeholder="اللون / الحجم / النوع"></label>
      <div style="display:flex;align-items:end"><button class="btn no sm" type="button" id="vrm">حذف كل الخيارات</button></div></div>
      ${variants.groups.map((g, gi) => `<div class="vgroup"><div class="grid2"><label>اسم المجموعة <small>(اختياري)</small><input data-gn="${gi}" value="${esc(g.ar)}"></label>
        <div style="display:flex;align-items:end;gap:6px">${variants.groups.length > 1 ? `<button class="btn sm no" type="button" data-gr="${gi}">حذف المجموعة</button>` : ''}</div></div>
        ${g.items.map(vi).map((it, ii) => `<div class="vitem"><input data-in="${gi}.${ii}" placeholder="اسم الخيار، مثلاً: أسود أو 8 أوز (240 مل)" value="${esc(it.n)}">
          <input data-ip="${gi}.${ii}" type="number" min="0" step="250" placeholder="السعر" value="${it.price ?? ''}">
          <input data-iw="${gi}.${ii}" type="number" min="0" step="250" placeholder="سعر الجملة" value="${wprices[it.n] ?? ''}">
          <button class="x" type="button" data-ir="${gi}.${ii}" aria-label="حذف">×</button>
          ${imgs.length > 1 ? `<select data-ii="${gi}.${ii}"><option value="">صورة الخيار (اختياري)</option>${imgs.map((s, k) => `<option value="${esc(s)}"${it.img === s ? ' selected' : ''}>صورة ${k + 1}</option>`).join('')}</select>` : ''}
          <textarea data-id="${gi}.${ii}" placeholder="شرح هذا الخيار (اختياري) — يظهر عندما يختاره الزبون">${esc(it.d?.ar || '')}</textarea></div>`).join('')}
        <button class="btn sm" type="button" data-ia="${gi}">+ خيار</button></div>`).join('')}
      <button class="btn sm" type="button" id="gadd">+ مجموعة خيارات</button>`;
    const at = s => { const [g, i] = s.split('.').map(Number); return [g, i]; };
    const item = (s) => { const [g, i] = at(s); variants.groups[g].items[i] = vi(variants.groups[g].items[i]); return variants.groups[g].items[i]; };
    box.querySelector('[data-vl]').oninput = e => { variants.label.ar = e.target.value; };
    $('#vrm').onclick = () => { if (confirm('حذف كل الخيارات؟')) { variants = null; drawV(); } };
    $('#gadd').onclick = () => { variants.groups.push({ ar: '', en: '', items: [{ n: '' }] }); drawV(); };
    box.querySelectorAll('[data-gn]').forEach(i => i.oninput = () => { variants.groups[+i.dataset.gn].ar = i.value; });
    box.querySelectorAll('[data-gr]').forEach(b => b.onclick = () => { variants.groups.splice(+b.dataset.gr, 1); drawV(); });
    box.querySelectorAll('[data-ia]').forEach(b => b.onclick = () => { variants.groups[+b.dataset.ia].items.push({ n: '' }); drawV(); });
    box.querySelectorAll('[data-ir]').forEach(b => b.onclick = () => { const [g, i] = at(b.dataset.ir); variants.groups[g].items.splice(i, 1); drawV(); });
    box.querySelectorAll('[data-in]').forEach(i => i.oninput = () => { const it = item(i.dataset.in); const old = it.n; it.n = i.value; if (old in wprices) { wprices[it.n] = wprices[old]; delete wprices[old]; } });
    box.querySelectorAll('[data-ip]').forEach(i => i.oninput = () => { const it = item(i.dataset.ip); i.value ? it.price = +i.value : delete it.price; });
    box.querySelectorAll('[data-iw]').forEach(i => i.oninput = () => { const it = item(i.dataset.iw); i.value ? wprices[it.n] = +i.value : delete wprices[it.n]; });
    box.querySelectorAll('[data-ii]').forEach(i => i.onchange = () => { const it = item(i.dataset.ii); i.value ? it.img = i.value : delete it.img; });
    box.querySelectorAll('[data-id]').forEach(i => i.oninput = () => { const it = item(i.dataset.id); i.value.trim() ? it.d = { ar: i.value, en: it.d?.en || '' } : delete it.d; });
  }
  drawImgs(); drawV();
  if (isNew) f.ar.addEventListener('input', () => { if (!f.id.dataset.touched) f.id.value = slug(f.en.value || ''); });
  if (isNew) { f.en.addEventListener('input', () => { if (!f.id.dataset.touched) f.id.value = slug(f.en.value); }); f.id.addEventListener('input', () => { f.id.dataset.touched = 1; }); }
  if (!isNew) $('#pdel').onclick = async () => { if (!confirm(`حذف «${d.ar}» نهائياً؟`)) return; try { await api('DELETE', '/admin/products/' + encodeURIComponent(d.id)); closeModal(); toast('تم حذف المنتج'); viewProducts(); } catch (e) { toast(e.message); } };
  f.onsubmit = async e => {
    e.preventDefault(); $('#ee').textContent = '';
    const id = isNew ? slug(f.id.value || f.en.value) : d.id;
    if (!id) return $('#ee').textContent = 'اكتب المعرّف أو الاسم بالإنگليزي';
    if (isNew && products.some(p => p.id === id)) return $('#ee').textContent = 'هذا المعرّف مستخدم لمنتج آخر';
    if (!imgs.length) return $('#ee').textContent = 'أضف صورة واحدة على الأقل';
    let v = null;
    if (variants) {
      const groups = variants.groups.map(g => ({ ar: g.ar || 'الخيارات', en: g.en || 'Options', items: g.items.map(vi).filter(i => i.n.trim()).map(i => { const o = { n: i.n.trim() }; if (i.price) o.price = i.price; if (i.img) o.img = i.img; if (i.d) o.d = i.d; return o; }) })).filter(g => g.items.length);
      if (groups.length) v = { label: { ar: variants.label.ar || 'النوع', en: variants.label.en || 'Option' }, groups };
    }
    const body = { cat: f.cat.value, ar: f.ar.value, en: f.en.value, dar: f.dar.value, den: f.den.value, img: imgs, price: f.price.value ? +f.price.value : null,
      variants: v, unit: d.unit, msg: d.msg, intro: d.intro, badge: f.offer.checked ? 'offer' : null, in_stock: f.in_stock.checked, hidden: f.hidden.checked,
      w_price: f.w_price.value || null, w_min: f.w_min.value || null, w_stock: f.w_stock.value, w_prices: wprices, sort: isNew ? newSort(f.cat.value) : d.sort };
    if (!v) delete body.variants;
    try { await api('PUT', '/admin/products/' + encodeURIComponent(id), body); closeModal(); toast(isNew ? 'تمت إضافة المنتج ✓' : 'تم حفظ التعديلات ✓'); viewProducts(); }
    catch (x) { $('#ee').textContent = x.message; }
  };
}
function newSort(cat) { const inCat = products.filter(p => p.cat === cat); return inCat.length ? Math.max(...inCat.map(p => p.sort || 0)) + 1 : 9999; }

// ---------- wholesale ----------
async function viewWholesale() {
  $('#main').innerHTML = `<div class="bar"><b>حسابات الجملة</b></div><div id="wl" class="empty">جاري التحميل…</div>`;
  try {
    const d = await api('GET', '/admin/customers');
    const list = d.customers.filter(c => c.w_status);
    $('#wl').outerHTML = list.length ? `<table class="tbl"><thead><tr><th>الاسم</th><th>المحل</th><th>الرقم</th><th>الطلبات</th><th>الحالة</th><th></th></tr></thead><tbody>${list.map(c => `<tr>
      <td>${esc(c.name)}</td><td>${esc(c.shop_name || '—')}</td><td dir="ltr">${esc(c.phone)}</td><td>${c.orders}</td>
      <td><span class="st st-${c.w_status === 'approved' ? 'accepted' : c.w_status === 'pending' ? 'new' : 'rejected'}">${{ approved: 'موافق عليه', pending: 'بانتظار الموافقة', rejected: 'مرفوض' }[c.w_status]}</span></td>
      <td style="white-space:nowrap">${c.w_status !== 'approved' ? `<button class="btn ok sm" data-w="${c.id}" data-s="approved">موافقة</button>` : ''} ${c.w_status !== 'rejected' ? `<button class="btn no sm" data-w="${c.id}" data-s="rejected">${c.w_status === 'approved' ? 'إلغاء الجملة' : 'رفض'}</button>` : ''}</td></tr>`).join('')}</tbody></table>`
      : '<div class="empty">لا توجد طلبات حساب جملة بعد. صاحب المحل يطلبها من التطبيق.</div>';
    document.querySelectorAll('[data-w]').forEach(b => b.onclick = async () => { try { await api('POST', `/admin/customers/${b.dataset.w}/wholesale`, { status: b.dataset.s }); toast('تم'); viewWholesale(); } catch (e) { toast(e.message); } });
  } catch (e) { $('#wl').textContent = e.message; }
}

// ---------- broadcast ----------
function viewNotify() {
  $('#main').innerHTML = `<div class="panel" style="max-width:640px"><form id="nf" class="form"><h3 style="margin:0">إرسال إشعار لكل زبائن التطبيق</h3>
    <p style="margin:0;color:var(--mut)">مثلاً: «وصل للتو: أحبار داينمك» أو «عرض الجمعة». يصل لكل من نزّل التطبيق وسمح بالإشعارات.</p>
    <label>العنوان<input name="title" maxlength="80" required placeholder="وصل للتو 🔥"></label>
    <label>النص<textarea name="body" maxlength="300" placeholder="أحبار داينمك السوداء متوفرة الآن بكل الأنواع"></textarea></label>
    <label>المنتج <small>(اختياري — يفتح عند الضغط على الإشعار)</small><select name="product"><option value="">بدون</option></select></label>
    <button class="btn pri" type="submit">إرسال</button></form></div>`;
  api('GET', '/admin/products').then(d => { $('#nf').product.innerHTML += d.products.map(p => `<option value="${esc(p.id)}">${esc(p.ar)}</option>`).join(''); }).catch(() => {});
  $('#nf').onsubmit = async e => { e.preventDefault(); const f = e.target; if (!confirm('إرسال الإشعار لكل الزبائن؟')) return;
    try { const d = await api('POST', '/admin/broadcast', { title: f.title.value, body: f.body.value, product: f.product.value }); toast(`تم الإرسال إلى ${d.sent} جهاز`); f.reset(); } catch (x) { toast(x.message); } };
}

// ---------- staff accounts ----------
async function viewStaff() {
  $('#main').innerHTML = `<div class="bar"><b>حسابات البرنامج</b><button class="btn pri sm" id="sadd">+ حساب جديد</button></div><div id="sl" class="empty">جاري التحميل…</div>`;
  $('#sadd').onclick = () => staffForm();
  try {
    const d = await api('GET', '/admin/staff');
    $('#sl').outerHTML = `<table class="tbl"><thead><tr><th>الاسم</th><th>اسم المستخدم</th><th>الصلاحية</th><th>الفرع</th><th>الحالة</th><th></th></tr></thead><tbody>${d.staff.map(s => `<tr>
      <td>${esc(s.name)}</td><td dir="ltr">${esc(s.username)}</td><td>${s.role === 'owner' ? 'مدير (كل الصلاحيات)' : 'موظف (الطلبات والمخزون)'}</td><td>${BR[s.branch]}</td>
      <td>${s.active ? (s.must_change ? 'لم يغيّر كلمة السر بعد' : 'فعّال') : '<span style="color:var(--red)">موقوف</span>'}</td>
      <td><button class="btn sm" data-se="${s.id}">تعديل</button></td></tr>`).join('')}</tbody></table>`;
    document.querySelectorAll('[data-se]').forEach(b => b.onclick = () => staffForm(d.staff.find(s => s.id === +b.dataset.se)));
  } catch (e) { $('#sl').textContent = e.message; }
}
function staffForm(s) {
  const n = !s;
  modal(`<form id="sf" class="form"><h3 style="margin:0">${n ? 'حساب جديد' : 'تعديل حساب ' + esc(s.name)}</h3>
    <div class="grid2"><label>الاسم<input name="name" required value="${esc(s?.name || '')}"></label>
    <label>اسم المستخدم <small>(إنگليزي)</small><input name="username" dir="ltr" ${n ? 'required' : 'readonly'} value="${esc(s?.username || '')}" pattern="[a-z0-9_.]{3,40}"></label></div>
    <div class="grid2"><label>الصلاحية<select name="role"><option value="staff"${s?.role === 'staff' ? ' selected' : ''}>موظف — الطلبات والمخزون فقط</option><option value="owner"${s?.role === 'owner' ? ' selected' : ''}>مدير — كل الصلاحيات</option></select></label>
    <label>الفرع<select name="branch"><option value="all"${s?.branch === 'all' ? ' selected' : ''}>كل الفروع</option><option value="k"${s?.branch === 'k' ? ' selected' : ''}>الكرادة</option><option value="m"${s?.branch === 'm' ? ' selected' : ''}>المنصور</option></select></label></div>
    <label>${n ? 'كلمة سر مؤقتة' : 'كلمة سر جديدة <small>(اتركها فارغة إذا لا تريد تغييرها)</small>'}<input name="password" dir="ltr" ${n ? 'required minlength="8"' : 'minlength="8"'} autocomplete="new-password"></label>
    ${n ? '' : `<label class="switch"><input type="checkbox" name="active"${s.active ? ' checked' : ''}> الحساب فعّال</label>`}
    <div class="err" id="se"></div><div style="display:flex;gap:8px"><button class="btn pri" type="submit">حفظ</button><button class="btn" type="button" data-close>إلغاء</button></div></form>`);
  $('#sf').onsubmit = async e => { e.preventDefault(); const f = e.target;
    const b = { name: f.name.value, role: f.role.value, branch: f.branch.value }; if (f.password.value) b.password = f.password.value;
    try { if (n) await api('POST', '/admin/staff', { ...b, username: f.username.value }); else await api('PATCH', '/admin/staff/' + s.id, { ...b, active: f.active.checked });
      closeModal(); toast('تم الحفظ'); viewStaff(); } catch (x) { $('#se').textContent = x.message; } };
}

// ---------- summary ----------
async function viewSummary() {
  $('#main').innerHTML = '<div class="empty">جاري التحميل…</div>';
  try { const d = await api('GET', '/admin/summary');
    $('#main').innerHTML = `<div class="stats"><div class="stat"><span>طلبات اليوم (المقبولة)</span><b>${d.today.n}</b><span>${fmt(d.today.total)}</span></div>
      <div class="stat"><span>طلبات هذا الشهر</span><b>${d.month.n}</b><span>${fmt(d.month.total)}</span></div>
      <div class="stat"><span>طلبات جديدة تنتظر</span><b>${newCount}</b></div>${me.role === 'owner' ? `<div class="stat"><span>طلبات حساب جملة</span><b>${d.wholesale_pending}</b></div>` : ''}</div>
      <div class="panel"><h3 style="margin-top:0">الأكثر مبيعاً هذا الشهر</h3>${d.best.length ? `<table class="tbl"><tbody>${d.best.map((b, i) => `<tr><td>${i + 1}</td><td>${esc(b.name)}</td><td>${b.qty}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">لا توجد مبيعات بعد</div>'}</div>`;
  } catch (e) { $('#main').innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
}

// ---------- settings ----------
async function viewSettings() {
  const pushOn = window.Notification?.permission === 'granted' && await hasPush();
  $('#main').innerHTML = `<div class="panel" style="max-width:640px;display:grid;gap:14px">
    <div><b>إشعارات الطلبات الجديدة</b><div style="color:var(--mut);font-size:14px">${pushOn ? 'مفعّلة على هذا الجهاز ✓' : 'غير مفعّلة على هذا الجهاز'}</div>
      <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">${pushOn ? '<button class="btn sm" id="tpush">إرسال إشعار تجريبي</button>' : '<button class="btn pri sm" id="epush">تفعيل الإشعارات</button>'}</div></div>
    <label class="switch"><input type="checkbox" id="snd"${get('rs-admin-sound') === 'off' ? '' : ' checked'}> صوت تنبيه عند وصول طلب جديد (والبرنامج مفتوح)</label>
    <div><b>تثبيت البرنامج على الحاسبة</b><div style="color:var(--mut);font-size:14px">من متصفح Chrome أو Edge: اضغط أيقونة التثبيت بشريط العنوان (أو القائمة ← تثبيت روسم إدارة)، فيصير له أيقونة على سطح المكتب ويفتح مثل البرنامج.</div></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" id="cpw">تغيير كلمة السر</button><button class="btn no" id="lo">تسجيل الخروج</button></div></div>`;
  $('#epush') && ($('#epush').onclick = async () => { await enablePush(); viewSettings(); });
  $('#tpush') && ($('#tpush').onclick = async () => { try { const d = await api('POST', '/admin/push/test'); toast(d.sent ? 'تم الإرسال، انتظر الإشعار' : 'لم يتم الإرسال، أعد التفعيل'); } catch (e) { toast(e.message); } });
  $('#snd').onchange = e => { set('rs-admin-sound', e.target.checked ? null : 'off'); if (e.target.checked) beep(); };
  $('#cpw').onclick = () => renderChangePass(false); $('#lo').onclick = () => logout();
}

boot();
})();
