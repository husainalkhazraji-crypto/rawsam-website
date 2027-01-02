// Rawsam — order management program
(() => {
'use strict';
const API = '/api';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const fmt = n => n == null ? '—' : Number(n).toLocaleString('en-US') + ' د.ع';
const get = k => { try { return localStorage.getItem(k); } catch { return null; } };
const set = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} };
const ST = { new: 'جديد', accepted: 'مقبول', out: 'خرج للتوصيل', delivered: 'تم التسليم', rejected: 'مرفوض', cancelled: 'ألغاه الزبون', edited: 'عدّل المندوب الطلب' };
const repTag = o => o.rep_page ? `مندوب ${esc(o.rep_page.rep || '')} · ${esc(o.rep_page.name)}` : '';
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
// All tones are generated in the browser (no sound files to download).
let actx;
const ctx = () => { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); return actx; };
function tone(c, out, { f, t = 0, d = .2, type = 'sine', v = .3, a = .01, f2 }) {
  const o = c.createOscillator(), g = c.createGain(), s = c.currentTime + t;
  o.type = type; o.frequency.setValueAtTime(f, s); if (f2) o.frequency.exponentialRampToValueAtTime(f2, s + d);
  g.gain.setValueAtTime(.0001, s); g.gain.exponentialRampToValueAtTime(v, s + a); g.gain.exponentialRampToValueAtTime(.0001, s + d);
  o.connect(g).connect(out); o.start(s); o.stop(s + d + .05);
}
function noise(c, out, { t = 0, d = .03, v = .3, hp = 2000 }) {
  const n = Math.floor(c.sampleRate * d), b = c.createBuffer(1, n, c.sampleRate), x = b.getChannelData(0);
  for (let i = 0; i < n; i++) x[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3);
  const src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
  src.buffer = b; f.type = 'highpass'; f.frequency.value = hp; g.gain.value = v;
  src.connect(f).connect(g).connect(out); src.start(c.currentTime + t);
}
const SOUNDS = {
  classic: { name: 'الكلاسيكي', play: (c, o) => [0, .25, .5].forEach((t, i) => tone(c, o, { f: i === 2 ? 1175 : 880, t, d: .22, v: .4 })) },
  typewriter: { name: 'آلة كاتبة', play: (c, o) => {
    [0, .11, .19, .33, .41, .5, .64, .72, .86, .95, 1.03].forEach(t => { noise(c, o, { t, d: .035, v: .55, hp: 1800 }); tone(c, o, { f: 180, t, d: .04, type: 'square', v: .06 }); });
    noise(c, o, { t: 1.2, d: .12, v: .35, hp: 600 });
    [2093, 4186].forEach((f, i) => tone(c, o, { f, t: 1.38, d: 1.1, v: i ? .08 : .28, a: .003 })); } },
  electronic: { name: 'إلكتروني', play: (c, o) => [523, 659, 784, 1047, 784, 1047, 1319].forEach((f, i) => tone(c, o, { f, t: i * .09, d: .12, type: 'square', v: .12 })) },
  news: { name: 'وميض الأخبار', play: (c, o) => {
    [[0, .16], [.2, .16], [.4, .9]].forEach(([t, d]) => [392, 494, 587, 784].forEach(f => tone(c, o, { f, t, d, type: 'sawtooth', v: .07, a: .02 })));
    [[1.5, 330], [1.7, 392], [1.9, 523]].forEach(([t, f]) => tone(c, o, { f, t, d: .5, type: 'triangle', v: .25 }));
    tone(c, o, { f: 65, t: 0, d: 1.4, type: 'sine', v: .35 }); } },
  calm: { name: 'هادئة (5 ثواني)', play: (c, o) => {
    [261.6, 329.6, 392, 523.3].forEach(f => tone(c, o, { f, t: 0, d: 5, v: .07, a: 1.2 }));
    [784, 659, 523, 659, 784, 1047].forEach((f, i) => tone(c, o, { f, t: .4 + i * .7, d: 1.6, v: .12, a: .01 })); } },
  doorbell: { name: 'جرس الباب', play: (c, o) => { [[0, 659], [.55, 523]].forEach(([t, f]) => { tone(c, o, { f, t, d: 1.3, v: .35, a: .005 }); tone(c, o, { f: f * 2.01, t, d: .8, v: .06, a: .005 }); }); } },
  cash: { name: 'صندوق النقود', play: (c, o) => {
    [0, .06, .12].forEach(t => noise(c, o, { t, d: .05, v: .4, hp: 3000 }));
    [[.25, 2637], [.25, 3136], [.33, 3951]].forEach(([t, f]) => tone(c, o, { f, t, d: .9, v: .14, a: .002 }));
    noise(c, o, { t: .25, d: .25, v: .12, hp: 6000 }); } },
  marimba: { name: 'ماريمبا', play: (c, o) => [523, 659, 784, 659, 880, 784].forEach((f, i) => { tone(c, o, { f, t: i * .15, d: .4, v: .35, a: .003 }); tone(c, o, { f: f * 4, t: i * .15, d: .08, v: .05, a: .002 }); }) },
  crystal: { name: 'رنين الكريستال', play: (c, o) => [1568, 2093, 2637, 3136].forEach((f, i) => { tone(c, o, { f, t: i * .12, d: 1.8, v: .12, a: .002 }); tone(c, o, { f: f * 1.5, t: i * .12, d: .9, v: .03, a: .002 }); }) },
};
function beep(force) {
  if (!force && get('rs-admin-sound') === 'off') return;
  try {
    const c = ctx(), g = c.createGain();
    g.gain.value = Math.max(.05, Math.min(1, +(get('rs-admin-vol') || .8)));
    g.connect(c.destination);
    (SOUNDS[force || get('rs-admin-tone')] || SOUNDS.classic).play(c, g);
  } catch {}
}
document.addEventListener('click', () => { try { ctx(); } catch {} }, { once: true });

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
  clearInterval(poll);
  if (me.role !== 'cashier') { poll = setInterval(checkNew, 5000); checkNew(); }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/admin/sw.js', { scope: '/admin/' }).catch(() => {});
}
function shell() {
  const owner = me.role === 'owner', cashier = me.role === 'cashier';
  const tabs = cashier ? [['pos', 'نقطة البيع'], ['stock', 'المخزون'], ['settings', 'الإعدادات']]
    : [['orders', 'الطلبات'], ['pos', 'نقطة البيع'], ['clients', 'الزبائن'], ['products', 'المنتجات'], ['stock', 'المخزون<span class="cnt hide" id="scnt"></span>'], ...(owner ? [['reps', 'المندوبين'], ['wholesale', 'الجملة'], ['promos', 'أكواد الخصم'], ['notify', 'إشعار للزبائن'], ['staff', 'الحسابات'], ['reports', 'التقارير'], ['audit', 'سجل العمليات']] : []), ['summary', 'الملخص'], ['settings', 'الإعدادات']];
  if (cashier && view === 'orders') view = 'pos';
  $('#app').innerHTML = `<header class="top"><div class="brand"><img src="/admin/icon-192.png" alt="">روسم</div>
    <nav class="tabs">${tabs.map(([k, t]) => `<button class="tab" data-go="${k}">${t}${k === 'orders' ? '<span class="cnt hide" id="ncnt"></span>' : ''}</button>`).join('')}</nav>
    <div class="who">${esc(me.name)} · ${BR[me.branch]}</div></header><main id="main"></main>`;
  $('#app').addEventListener('click', e => { const t = e.target.closest('[data-go]'); if (t) go(t.dataset.go); });
  if (!cashier) pushBanner();
  api('GET', '/admin/stock').then(d => { srows = d.rows; stockBadge(); }).catch(() => {});
}
function go(v) { view = v; document.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t.dataset.go === v)); current = null;
  try { document.querySelector('.tab.on')?.scrollIntoView({ inline: 'nearest', block: 'nearest' }); } catch {}
  window.scrollTo(0, 0);
  ({ orders: viewOrders, clients: viewClients, stock: viewStock, promos: viewPromos, products: viewProducts, wholesale: viewWholesale, notify: viewNotify, staff: viewStaff, summary: viewSummary, settings: viewSettings, reports: viewReports,
    pos: () => window.RSPOS.view(), reps: () => window.RSPOS.reps(), audit: () => window.RSPOS.audit() })[v](); }
function setBadge(n) { newCount = n; const c = $('#ncnt'); if (c) { c.textContent = n; c.classList.toggle('hide', !n); } document.title = (n ? `(${n}) ` : '') + baseTitle(); if (navigator.setAppBadge) n ? navigator.setAppBadge(n).catch(() => {}) : navigator.clearAppBadge?.().catch(() => {}); }

let lastSince = 0;
async function checkNew() {
  try {
    // an order that is open on screen and was just changed (by the delegate or a colleague) is reloaded
    if (current && view === 'orders') {
      const c = await api('GET', `/admin/orders?since=${current.updated_at}&q=${current.id}`);
      const u = c.orders.find(x => x.id === current.id);
      if (u && u.updated_at > current.updated_at) { toast(u.status === 'new' ? 'عدّل المندوب هذا الطلب، تحدّث أمامك' : 'تغيّرت حالة هذا الطلب'); const i = orders.findIndex(x => x.id === u.id); if (i >= 0) orders[i] = u; openOrder(current.id); }
    }
    const d = await api('GET', '/admin/orders?status=new');
    setBadge(d.new_count);
    const max = d.orders.reduce((m, o) => Math.max(m, o.id), 0);
    if (max > lastMaxId) {
      if (lastMaxId) { beep(); if (document.hidden && window.Notification?.permission === 'granted' && !(await hasPush())) new Notification('طلب جديد — روسم', { body: `طلب رقم #${max}`, icon: '/admin/icon-192.png', tag: 'rawsam-new-order' }); toast(`طلب جديد #${max}`); }
      lastMaxId = max; set('rs-admin-lastid', String(max));
      if (view === 'orders' && !current && !oq) loadOrders();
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
let oq = '';
function viewOrders() {
  $('#main').innerHTML = `<div class="bar"><input id="oq" type="search" placeholder="ابحث برقم الطلب، اسم الزبون، رقمه أو المبلغ…" value="${esc(oq)}" style="flex:1;min-width:220px;max-width:420px"></div>
    <div class="bar" id="ofl">${[['new', 'جديدة'], ['open', 'قيد التنفيذ'], ['delivered', 'تم التسليم'], ['rejected', 'مرفوضة'], ['cancelled', 'ألغاها الزبون'], ['', 'الكل']]
    .map(([k, t]) => `<button class="chip${!oq && filter === k ? ' on' : ''}" data-f="${k}">${t}</button>`).join('')}<button class="btn sm" id="rf">تحديث</button></div>
    <div class="olayout" id="ol"><div class="olist" id="olist"><div class="empty">جاري التحميل…</div></div><div id="odet"><div class="panel empty">اختر طلباً من القائمة</div></div></div>`;
  $('#main').querySelectorAll('[data-f]').forEach(b => b.onclick = () => { filter = b.dataset.f; oq = ''; viewOrders(); });
  let t; $('#oq').oninput = e => { clearTimeout(t); t = setTimeout(() => { oq = e.target.value.trim(); document.querySelectorAll('#ofl [data-f]').forEach(c => c.classList.toggle('on', !oq && c.dataset.f === filter)); loadOrders(); }, 300); };
  $('#rf').onclick = loadOrders; loadOrders();
}
async function loadOrders() {
  try { const d = await api('GET', '/admin/orders' + (oq ? `?q=${encodeURIComponent(oq)}` : filter ? `?status=${filter}` : '')); orders = d.orders; setBadge(d.new_count); renderList(); }
  catch (e) { $('#olist').innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
}
function renderList() {
  const l = $('#olist'); if (!l) return;
  if (!orders.length) { l.innerHTML = `<div class="empty">${oq ? 'لا توجد نتائج لهذا البحث' : 'لا توجد طلبات هنا'}</div>`; return; }
  l.innerHTML = orders.map(o => `<button class="ocard${o.status === 'new' ? ' new' : ''}${current && current.id === o.id ? ' on' : ''}" data-o="${o.id}">
    <div class="r1"><span>#${o.id} · ${esc(o.name)}</span><span>${fmt(o.total)}</span></div>
    <div class="r2"><span>${BR[o.branch]} · ${o.pick ? 'استلام' : esc(o.city)}${o.wholesale ? ' · جملة' : ''}${o.rep_page ? ` · <b class="reptag">${repTag(o)}</b>` : ''}</span><span><span class="st st-${o.status}">${ST[o.status]}</span> ${ago(o.created_at)}</span></div></button>`).join('');
  l.querySelectorAll('[data-o]').forEach(b => b.onclick = () => openOrder(+b.dataset.o));
}
async function openOrder(id) {
  try { const d = await api('GET', '/admin/orders/' + id); current = d.order; current._c = d.customer; document.title = baseTitle(); renderList(); renderOrder(); $('#ol').classList.add('detail'); }
  catch (e) { toast(e.message); }
}
function invoiceHTML(o, withActions) {
  const items = o.items.map(i => `<tr><td>${i.img ? `<img src="${esc(i.img.replace(/^img\//, '/img/t/').replace('/api/img/u/', '/api/img/t/'))}" alt="">` : ''}${esc(i.name)}${i.note ? ` <b>${esc(i.note)}</b>` : ''}</td>
    <td class="n">${i.qty}</td><td class="p">${fmt(i.price)}</td><td class="p">${fmt(i.line)}</td></tr>`).join('');
  const c = o._c;
  return `<div class="panel" id="inv">
    <div class="inv-head"><div><button class="btn sm back" data-back>→ رجوع</button><h2>رقم الطلب ${o.id}</h2><div style="color:var(--mut)">${dt(o.created_at)} · <span class="st st-${o.status}">${ST[o.status]}</span>${o.wholesale ? ' · <b>حساب جملة</b>' : ''}${o.source === 'rep' ? ` · <b class="reptag">${repTag(o)}</b>` : o.source === 'web' ? ' · من الموقع' : ' · من التطبيق'}</div></div>
      <div style="text-align:center">${o.rep_page ? `${o.rep_page.logo ? `<img src="${esc(o.rep_page.logo)}" alt="">` : ''}<div style="font-weight:700">${esc(o.rep_page.name)}</div>` : '<img src="/img/logo-sm.png" alt=""><div style="font-weight:700">روسم تاتو</div>'}</div></div>
    <div class="inv-meta">
      <div><span>الزبون</span><b>${esc(o.name)}</b>${c ? ` <small style="color:var(--mut)">(${c.orders} طلب${c.shop_name ? ' · ' + esc(c.shop_name) : ''})</small>` : ''}</div>
      <div><span>رقم الهاتف</span><b dir="ltr">${esc(o.phone)}</b>${c && c.phone2 ? `<div style="font-size:13px">رقم ثاني: <b dir="ltr">${esc(c.phone2)}</b></div>` : ''}</div>
      <div><span>الفرع</span><b>${BR[o.branch]}</b></div>
      <div><span>المحافظة</span><b>${esc(o.city)}</b></div>
      <div style="grid-column:1/-1"><span>${o.pick ? 'الاستلام' : 'العنوان'}</span><b>${o.pick ? 'استلام من فرع ' + BR[o.branch] : esc(o.addr)}</b></div>
    </div>
    <table class="items"><thead><tr><th>المادة</th><th style="text-align:center">العدد</th><th style="text-align:end">السعر</th><th style="text-align:end">المجموع</th></tr></thead><tbody>${items}</tbody></table>
    <div class="totals"><div><span>مجموع المواد</span><b>${fmt(o.sub)}</b></div>${o.disc ? `<div class="disc"><span>${o.source === 'rep' ? 'خصم المندوب' : o.promo ? 'خصم كود ' + esc(o.promo) : 'خصم 3%'}</span><b>− ${fmt(o.disc)}</b></div>` : ''}
      ${o.credit ? `<div class="disc"><span>رصيد دعوة صديق</span><b>− ${fmt(o.credit)}</b></div>` : ''}
      <div><span>التوصيل</span><b>${o.pick ? 'استلام من الفرع' : o.free_ship ? '<span style="color:var(--green)">مجاني 🎁 هدية الطلب الثاني</span>' : o.fee ? fmt(o.fee) : 'مجاني'}</b></div><div class="tot"><span>المجموع النهائي</span><span>${fmt(o.total)}</span></div>
      ${o.partial ? '<small style="color:var(--amber)">بعض المواد سعرها غير محدد، يُضاف عند التأكيد</small>' : ''}</div>
    ${o.note ? `<div class="cnote"><b>ملاحظة الزبون:</b> ${esc(o.note)}</div>` : ''}
    ${o.staff_note ? `<div class="snote"><b>ملاحظتنا للزبون:</b> ${esc(o.staff_note)}</div>` : ''}
    ${withActions ? actionsHTML(o) : ''}
    ${withActions && o.history ? `<div class="hist">${o.history.map(h => `<div>${ST[h.s]} — ${dt(h.t)}${h.by ? ' · ' + esc(h.by) : ''}${h.note ? ' · ' + esc(h.note) : ''}</div>`).join('')}</div>` : ''}
  </div>`;
}
function actionsHTML(o) {
  const waBtn = `<a class="btn wa sm" target="_blank" rel="noopener" href="https://wa.me/${intlPhone(o.phone)}?text=${encodeURIComponent(`${WA_MSG[o.status] || 'بخصوص طلبك'} — طلب رقم #${o.id} من روسم تاتو${o.staff_note ? '\n' + o.staff_note : ''}`)}">واتساب الزبون</a>`;
  const print = `<button class="btn sm" data-print="a4">طباعة / PDF</button><button class="btn sm" data-print="rcpt">طباعة إيصال</button>`;
  let main = '';
  if (o.status === 'new') main = `<label>ملاحظة للزبون مع القبول <small>(اختياري)</small><textarea id="snote" maxlength="300" placeholder="مثلاً: سيصل الطلب خلال ساعتين"></textarea></label>
    <div class="quick">${QUICK.map(q => `<button type="button" data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>
    <div class="row"><button class="btn ok" data-s="accepted">✓ قبول الطلب</button><button class="btn no" data-s="rejected">رفض</button></div>`;
  else if (o.status === 'accepted') main = `<div class="row"><button class="btn pri" data-s="out">${o.pick ? 'جاهز للاستلام' : 'خرج للتوصيل'}</button><button class="btn ok" data-s="delivered">تم التسليم</button><button class="btn no sm" data-s="rejected">إلغاء الطلب</button></div>`;
  else if (o.status === 'out') main = `<div class="row"><button class="btn ok" data-s="delivered">تم التسليم</button></div>`;
  else if (o.status === 'cancelled') main = `<div class="panel" style="background:#f6f4f0;margin:0">${o.source === 'rep' ? 'ألغى المندوب' : 'ألغى الزبون'} هذا الطلب قبل قبوله، وانرجعت الكميات للمخزون.</div>`;
  return `<div class="acts">${main}<div class="row">${waBtn}${print}</div></div>`;
}
function renderOrder() {
  const o = current; const box = $('#odet'); if (!box) return;
  box.innerHTML = invoiceHTML(o, true);
  box.querySelector('[data-back]').onclick = () => { current = null; document.title = baseTitle(); $('#ol').classList.remove('detail'); renderList(); box.innerHTML = '<div class="panel empty">اختر طلباً من القائمة</div>'; };
  box.querySelectorAll('[data-q]').forEach(b => b.onclick = () => { $('#snote').value = b.dataset.q; });
  box.querySelectorAll('[data-print]').forEach(b => b.onclick = () => printInvoice(b.dataset.print));
  box.querySelectorAll('[data-s]').forEach(b => b.onclick = async () => {
    const s = b.dataset.s; let note = $('#snote')?.value.trim() || '';
    if (s === 'rejected') { note = prompt(o.source === 'rep' ? 'سبب الرفض (يشوفه المندوب):' : 'سبب الرفض (يصل للزبون):', note) ?? null; if (note === null) return; }
    b.disabled = true;
    try { const d = await api('POST', `/admin/orders/${o.id}/status`, { status: s, note, v: o.updated_at }); current = { ...d.order, _c: o._c }; toast(`تم: ${ST[s]}`);
      const i = orders.findIndex(x => x.id === o.id); if (i >= 0) orders[i] = current; renderList(); renderOrder(); checkNew(); }
    catch (e) { toast(e.message); b.disabled = false; if (/عدّل/.test(e.message)) openOrder(o.id); }
  });
  if (o.rep_id && me.role === 'owner') box.querySelector('.acts')?.insertAdjacentHTML('beforeend', `<div class="row" style="align-items:center"><b>ربح المندوب:</b>
    ${o.rep_state === 'settled' ? `${fmt(o.rep_profit)} · تمت المحاسبة` : `<input id="rprof" type="number" inputmode="numeric" style="width:140px" value="${o.rep_profit ?? ''}" placeholder="المبلغ"><button class="btn sm" id="rpsave">حفظ</button>
    ${o.status === 'delivered' ? `<label class="switch"><input type="checkbox" id="rpcnt"${o.rep_state === 'counted' ? ' checked' : ''}> تم الحساب</label>` : '<small style="color:var(--mut)">"تم الحساب" بعد التسليم</small>'}`}</div>`);
  $('#rpsave') && ($('#rpsave').onclick = async () => { try { const v = $('#rprof').value.trim(); await api('POST', `/admin/orders/${o.id}/rep-profit`, { profit: v === '' ? null : +v }); current.rep_profit = v === '' ? null : +v; toast('تم حفظ الربح'); } catch (e) { toast(e.message); } });
  $('#rpcnt') && ($('#rpcnt').onchange = async e => { try { await api('POST', `/admin/orders/${o.id}/rep-count`, { counted: e.target.checked }); current.rep_state = e.target.checked ? 'counted' : null; toast(e.target.checked ? 'انضاف لرصيد المندوب' : 'انشال من رصيد المندوب'); } catch (x) { toast(x.message); e.target.checked = !e.target.checked; } });
}
const baseTitle = () => current ? `رقم الطلب ${current.id}` : 'روسم — إدارة الطلبات';
const BRI = { k: { name: 'فرع الكرادة', addr: 'الكرادة داخل، شارع 7 قصور، مول الفرحان', tel: '07702039791' }, m: { name: 'فرع المنصور', addr: 'المنصور، شارع بابل مول، تقاطع نادي الصيد', tel: '07730017778' } };
const invDate = t => new Date(t * 1000).toLocaleString('ar-IQ-u-nu-latn', { year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit' });
const num = n => n == null ? '—' : Number(n).toLocaleString('en-US');

// Printable invoice (A4 or 80mm receipt): bordered tables, one page, no app buttons.
function printHTML(o, kind) {
  const b = BRI[o.branch] || { name: BR[o.branch] || '', addr: '', tel: '' };
  const rp = o.rep_page;
  const rows = o.items.map((i, n) => `<tr><td class="c">${n + 1}</td><td>${esc(i.name)}</td>${kind === 'rcpt' ? '' : `<td>${esc(i.note || '')}</td>`}<td class="c">${i.qty}</td><td class="m">${num(i.price)}</td><td class="m">${num(i.line)}</td></tr>`).join('');
  return `<div class="pi pi-${kind}">
    <table class="pi-head"><tr>
      ${rp ? `<td><div class="pi-co">${esc(rp.name)}</div></td><td class="pi-logo">${rp.logo ? `<img src="${esc(rp.logo)}" alt="">` : ''}</td>`
        : `<td><div class="pi-co">روسم تاتو</div><div class="pi-sub">لمستلزمات التاتو</div><div class="pi-sub">${esc(b.name)} · ${esc(b.addr)}</div><div class="pi-sub" dir="ltr" style="text-align:end">${b.tel}</div></td>
      <td class="pi-logo"><img src="/img/logo-sm.png" alt=""></td>`}</tr></table>
    <div class="pi-title"><span>رقم الطلب ${o.id}</span><span class="pi-date">${invDate(o.created_at)}</span></div>
    <table class="pi-grid pi-info">
      <tr><th>اسم الزبون</th><td>${esc(o.name)}</td><th>رقم الهاتف</th><td dir="ltr" style="text-align:end">${esc(o.phone)}</td></tr>
      <tr><th>المحافظة</th><td>${esc(o.city)}</td><th>الاستلام</th><td>${o.pick ? (rp ? 'استلام' : 'من ' + esc(b.name)) : 'توصيل'}</td></tr>
      ${o.pick ? '' : `<tr><th>العنوان</th><td colspan="3">${esc(o.addr || '')}</td></tr>`}
      ${o.wholesale ? '<tr><th>نوع الحساب</th><td colspan="3">حساب جملة</td></tr>' : ''}
    </table>
    <table class="pi-grid pi-items"><thead><tr><th class="c">ت</th><th>المادة</th>${kind === 'rcpt' ? '' : '<th>النوع / الحجم</th>'}<th class="c">العدد</th><th class="m">سعر القطعة</th><th class="m">المجموع</th></tr></thead><tbody>${rows}</tbody></table>
    <table class="pi-grid pi-tot">
      <tr><th>مجموع المواد</th><td class="m">${num(o.sub)} د.ع</td></tr>
      ${o.disc ? `<tr><th>${rp ? 'خصم' : o.promo ? 'خصم (كود ' + esc(o.promo) + ')' : 'خصم 3%'}</th><td class="m">− ${num(o.disc)} د.ع</td></tr>` : ''}
      ${o.credit ? `<tr><th>رصيد دعوة صديق</th><td class="m">− ${num(o.credit)} د.ع</td></tr>` : ''}
      <tr><th>التوصيل</th><td class="m">${o.pick ? 'استلام' : o.free_ship ? 'مجاني (هدية)' : o.fee ? num(o.fee) + ' د.ع' : 'مجاني'}</td></tr>
      <tr class="pi-final"><th>المجموع النهائي</th><td class="m">${num(o.total)} د.ع</td></tr>
    </table>
    ${o.partial ? '<div class="pi-note">بعض المواد سعرها غير محدد، يُضاف عند التأكيد.</div>' : ''}
    ${o.note ? `<div class="pi-note"><b>ملاحظة الزبون:</b> ${esc(o.note)}</div>` : ''}
    ${o.staff_note && !rp ? `<div class="pi-note"><b>ملاحظة:</b> ${esc(o.staff_note)}</div>` : ''}
    <div class="pi-foot">${rp ? 'شكراً لتسوقكم من ' + esc(rp.name) : 'شكراً لتسوقكم من روسم تاتو · rawsamtattoo.com · الكرادة 07702039791 · المنصور 07730017778'}</div>
  </div>`;
}
function preparePrint(kind) {
  if (!current) return false;
  $('#invoice-print').innerHTML = printHTML(current, kind);
  document.body.classList.toggle('rcpt', kind === 'rcpt');
  document.body.classList.add('printing');
  let st = $('#pagesz'); if (!st) { st = document.createElement('style'); st.id = 'pagesz'; document.head.appendChild(st); }
  // margin 0 removes the browser's own header/footer (page link, date, page numbers)
  st.textContent = kind === 'rcpt' ? '@page{size:80mm auto;margin:0}' : '@page{size:A4;margin:0}';
  document.title = `رقم الطلب ${current.id}`;
  return true;
}
function printInvoice(kind) { if (preparePrint(kind)) setTimeout(() => window.print(), 60); }
// printing from the phone's share menu / Ctrl+P also gives the clean invoice
window.addEventListener('beforeprint', () => { if (current && !document.body.classList.contains('printing')) preparePrint('a4'); });
window.addEventListener('afterprint', () => { document.body.classList.remove('printing'); document.title = (newCount ? `(${newCount}) ` : '') + baseTitle(); });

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
const WCS = { active: ['فعّال', 'accepted'], used: ['مستخدم', 'out'], expired: ['منتهي', 'delivered'], cancelled: ['ملغي', 'rejected'] };
async function loadCodes() {
  try {
    const d = await api('GET', '/admin/wcodes');
    $('#wc').outerHTML = d.codes.length ? `<table class="tbl" id="wc"><thead><tr><th>الكود</th><th>لمن</th><th>الحالة</th><th>التفاصيل</th><th></th></tr></thead><tbody>${d.codes.map(c => `<tr>
      <td><b class="wcode" dir="ltr">${esc(c.code)}</b></td><td>${esc(c.note || '—')}</td>
      <td><span class="st st-${WCS[c.status][1]}">${WCS[c.status][0]}</span></td>
      <td style="font-size:13px">${c.status === 'used' ? (c.customer ? `${esc(c.customer.shop || '')} · ${esc(c.customer.name)} · <span dir="ltr">${esc(c.customer.phone)}</span><br>` : '') + `<span style="color:var(--mut)">${invDate(c.used_at)}</span>`
        : c.status === 'active' ? `<span style="color:var(--mut)">ينتهي ${invDate(c.expires_at)}</span>` : `<span style="color:var(--mut)">أُنشئ ${invDate(c.created_at)}</span>`}</td>
      <td style="white-space:nowrap">${c.status === 'active' ? `<button class="btn sm" data-cp="${esc(c.code)}">نسخ</button> <a class="btn wa sm" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(`هلا بيك 🌟\nكود الدعوة لحساب الجملة بتطبيق روسم تاتو:\n${c.code}\n\nمن تطبيق روسم ← حسابي ← اختر "عندي محل وأريد أسعار الجملة"، واكتب اسم المحل وعنوانه والكود.\nالكود يُستخدم مرة وحدة وينتهي بعد ${d.days} أيام.`)}">واتساب</a> <button class="btn no sm" data-cx="${esc(c.code)}">إلغاء</button>` : ''}</td></tr>`).join('')}</tbody></table>`
      : '<div class="empty" id="wc">لا توجد أكواد بعد.</div>';
    document.querySelectorAll('[data-cp]').forEach(b => b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.cp); toast('تم نسخ الكود ✓'); } catch { toast(b.dataset.cp); } });
    document.querySelectorAll('[data-cx]').forEach(b => b.onclick = async () => { if (!await confirmText(`إلغاء الكود ${b.dataset.cx}؟`)) return; try { await api('POST', `/admin/wcodes/${b.dataset.cx}/cancel`); toast('تم إلغاء الكود'); loadCodes(); } catch (e) { toast(e.message); } });
  } catch (e) { const el = $('#wc'); if (el) el.textContent = e.message; }
}
async function viewWholesale() {
  $('#main').innerHTML = `<div class="panel" style="display:grid;gap:10px;margin-bottom:16px"><h3 style="margin:0">أكواد الدعوة للجملة</h3>
      <p style="margin:0;color:var(--mut);font-size:14px">سوّ كود وأرسله لصاحب المحل. يسجّل بيه من التطبيق ويتفعّل حسابه جملة مباشرة. الكود يُستخدم مرة وحدة، وإذا ما انستخدم خلال 7 أيام يتوقف (الحسابات اللي سجلت بيه تبقى مفعّلة).</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><input id="wnote" placeholder="لمن هذا الكود؟ (مثلاً: استوديو أحمد - الحلة)" style="flex:1;min-width:220px" maxlength="120"><button class="btn pri" id="wnew">+ إنشاء كود دعوة</button></div>
      <div id="wc" class="empty">جاري التحميل…</div></div>
    <div class="bar"><b>حسابات الجملة</b></div><div id="wl" class="empty">جاري التحميل…</div>`;
  $('#wnew').onclick = async () => { $('#wnew').disabled = true;
    try { const d = await api('POST', '/admin/wcodes', { note: $('#wnote').value.trim() }); $('#wnote').value = ''; toast('الكود الجديد: ' + d.code); loadCodes(); } catch (e) { toast(e.message); } finally { $('#wnew').disabled = false; } };
  loadCodes();
  try {
    const d = await api('GET', '/admin/customers');
    const list = d.customers.filter(c => c.w_status);
    $('#wl').outerHTML = list.length ? `<table class="tbl"><thead><tr><th>الاسم</th><th>المحل</th><th>الرقم</th><th>الطلبات</th><th>الحالة</th><th></th></tr></thead><tbody>${list.map(c => `<tr>
      <td>${esc(c.name)}</td><td>${esc(c.shop_name || '—')}${c.shop_addr ? `<br><small style="color:var(--mut)">${esc(c.shop_addr)}</small>` : ''}</td><td dir="ltr">${esc(c.phone)}</td><td>${c.orders}</td>
      <td><span class="st st-${c.w_status === 'approved' ? 'accepted' : c.w_status === 'pending' ? 'new' : 'rejected'}">${{ approved: 'موافق عليه', pending: 'بانتظار الموافقة', rejected: 'مرفوض' }[c.w_status]}</span></td>
      <td style="white-space:nowrap">${c.w_status !== 'approved' ? `<button class="btn ok sm" data-w="${c.id}" data-s="approved">موافقة</button>` : ''} ${c.w_status !== 'rejected' ? `<button class="btn no sm" data-w="${c.id}" data-s="rejected">${c.w_status === 'approved' ? 'إلغاء الجملة' : 'رفض'}</button>` : ''}</td></tr>`).join('')}</tbody></table>`
      : '<div class="empty">لا توجد طلبات حساب جملة بعد. صاحب المحل يطلبها من التطبيق.</div>';
    document.querySelectorAll('[data-w]').forEach(b => b.onclick = async () => { try { await api('POST', `/admin/customers/${b.dataset.w}/wholesale`, { status: b.dataset.s }); toast('تم'); viewWholesale(); } catch (e) { toast(e.message); } });
  } catch (e) { $('#wl').textContent = e.message; }
}

// ---------- promo codes (owner) ----------
const dIn = (d, end) => Math.floor(new Date(d + (end ? 'T23:59:59' : 'T00:00:00')).getTime() / 1000) + (end ? 1 : 0);
async function viewPromos() {
  const t = new Date(), w = new Date(Date.now() + 7 * 864e5);
  $('#main').innerHTML = `<div class="panel" style="display:grid;gap:12px;margin-bottom:16px;max-width:820px"><h3 style="margin:0">كود خصم جديد</h3>
    <p style="margin:0;color:var(--mut);font-size:14px">للمناسبات والعروض. يستخدمه الزبون المسجّل بالتطبيق عند إكمال الطلب. الكود ما ينضاف فوق خصم 3%، الزبون ياخذ الخصم الأكبر. حسابات الجملة ما يشملها.</p>
    <div class="grid3"><label>الكود (إنگليزي/أرقام)<input id="pc" dir="ltr" placeholder="EID10" maxlength="20" style="text-transform:uppercase"></label>
      <label>نوع الخصم<select id="pk"><option value="pct">نسبة %</option><option value="amt">مبلغ ثابت (د.ع)</option></select></label>
      <label>القيمة<input id="pv" type="number" min="1" placeholder="10"></label></div>
    <div class="grid3"><label>من تاريخ<input id="ps" type="date" value="${ymd(t)}"></label><label>إلى تاريخ<input id="pe" type="date" value="${ymd(w)}"></label>
      <label>أقل مجموع للطلب (د.ع)<input id="pm" type="number" min="0" value="0"></label></div>
    <div class="grid3"><label>أقصى عدد استخدام (فارغ = بلا حد)<input id="pu" type="number" min="1" placeholder="مثلاً 100"></label>
      <label>مرات لكل زبون<input id="pp1" type="number" min="1" value="1"></label><label>ملاحظة<input id="pn" placeholder="عرض العيد" maxlength="120"></label></div>
    <div><button class="btn pri" id="padd">+ إنشاء الكود</button> <span class="err" id="perr2"></span></div></div>
    <div id="pl" class="empty">جاري التحميل…</div>`;
  $('#padd').onclick = async () => {
    $('#perr2').textContent = '';
    try { await api('POST', '/admin/promos', { code: $('#pc').value, kind: $('#pk').value, value: +$('#pv').value, starts_at: dIn($('#ps').value), ends_at: dIn($('#pe').value, true),
        min_sub: +$('#pm').value || 0, max_uses: $('#pu').value, per_customer: +$('#pp1').value || 1, note: $('#pn').value });
      toast('تم إنشاء الكود ✓'); viewPromos(); } catch (e) { $('#perr2').textContent = e.message; }
  };
  try {
    const d = await api('GET', '/admin/promos'), nowT = Date.now() / 1000;
    $('#pl').outerHTML = d.promos.length ? `<table class="tbl" id="pl"><thead><tr><th>الكود</th><th>الخصم</th><th>الشروط</th><th>المدة</th><th>الاستخدام</th><th>الحالة</th><th></th></tr></thead><tbody>${d.promos.map(p => {
      const st = !p.active ? ['موقوف', 'rejected'] : nowT >= p.ends_at ? ['منتهي', 'delivered'] : nowT < p.starts_at ? ['لم يبدأ', 'new'] : (p.max_uses !== null && p.uses >= p.max_uses) ? ['اكتمل', 'delivered'] : ['فعّال', 'accepted'];
      return `<tr><td><b class="wcode" dir="ltr">${esc(p.code)}</b>${p.note ? `<br><small style="color:var(--mut)">${esc(p.note)}</small>` : ''}</td>
      <td>${p.kind === 'pct' ? p.value + '%' : fmt(p.value)}</td>
      <td style="font-size:13px">${p.min_sub ? 'من ' + fmt(p.min_sub) : 'بدون حد أدنى'}<br>${p.per_customer} مرة لكل زبون</td>
      <td style="font-size:13px">${invDate(p.starts_at).split('،')[0]}<br>إلى ${invDate(p.ends_at - 1).split('،')[0]}</td>
      <td style="font-size:13px">${p.uses}${p.max_uses !== null ? ' / ' + p.max_uses : ''} استخدام<br><span style="color:var(--mut)">منفّذة ${p.done_orders} · خصم ${fmt(p.done_disc)}</span></td>
      <td><span class="st st-${st[1]}">${st[0]}</span></td>
      <td>${p.active ? `<button class="btn no sm" data-pa="${esc(p.code)}" data-v="0">إيقاف</button>` : `<button class="btn ok sm" data-pa="${esc(p.code)}" data-v="1">تفعيل</button>`}</td></tr>`; }).join('')}</tbody></table>`
      : '<div class="empty" id="pl">لا توجد أكواد بعد.</div>';
    document.querySelectorAll('[data-pa]').forEach(b => b.onclick = async () => { try { await api('POST', `/admin/promos/${b.dataset.pa}/active`, { active: b.dataset.v === '1' }); viewPromos(); } catch (e) { toast(e.message); } });
  } catch (e) { $('#pl').textContent = e.message; }
}

// ---------- stock ----------
let sview = 'out', sq = '', srows = [];
async function viewStock() {
  $('#main').innerHTML = `<div class="bar"><div class="chips" id="sch"></div><input id="sq" type="search" placeholder="ابحث عن منتج…" style="max-width:260px" value="${esc(sq)}"></div>
    <p style="color:var(--mut);margin:0 0 10px;font-size:14px">${me.role === 'cashier' ? `هذا مخزون فرع ${BR[me.branch]}. تعديل الأعداد من المدير أو الموظف.` : me.branch === 'all'
      ? 'لكل فرع عدده. التطبيق يعرض للزبون مجموع الفرعين، وطلب الزبون ينقص من الفرع اللي اختاره. اترك الخانتين فارغتين حتى ما ينحسب له عدد.'
      : `اكتب عدد فرع ${BR[me.branch]}. عدد الفرع الثاني ظاهر للاطلاع. كل بيع أو طلب ينقص العدد، والمرفوض والمرتجع يرجّعه.`}</p>
    <div id="sl" class="empty">جاري التحميل…</div>`;
  let t; $('#sq').oninput = e => { clearTimeout(t); t = setTimeout(() => { sq = e.target.value.trim(); renderStock(); }, 200); };
  try { srows = (await api('GET', '/admin/stock')).rows; renderStock(); } catch (e) { $('#sl').textContent = e.message; }
}
const isOut = r => !r.on || r.qty === 0;
const isLow = r => r.on && r.qty !== null && r.qty > 0 && r.qty < 10;
function stockBadge() { const c = $('#scnt'); if (!c) return; const n = srows.filter(r => !r.hidden && isOut(r)).length; c.textContent = n; c.classList.toggle('hide', !n); }
function renderStock() {
  const vis = srows.filter(r => !r.hidden);
  const counts = { out: vis.filter(isOut).length, low: vis.filter(isLow).length, all: vis.length, none: vis.filter(r => r.qty === null).length };
  $('#sch').innerHTML = [['out', 'نفذت'], ['low', 'أقل من 10'], ['none', 'بدون عدد'], ['all', 'الكل']].map(([k, l]) => `<button class="chip${sview === k ? ' on' : ''}" data-sv="${k}">${l} <b>${counts[k]}</b></button>`).join('');
  $('#sch').querySelectorAll('[data-sv]').forEach(b => b.onclick = () => { sview = b.dataset.sv; renderStock(); });
  let list = sview === 'out' ? vis.filter(isOut) : sview === 'low' ? vis.filter(isLow) : sview === 'none' ? vis.filter(r => r.qty === null) : srows;
  if (sq) { const q = sq.toLowerCase(); list = list.filter(r => (r.name + ' ' + r.variant).toLowerCase().includes(q)); }
  if (sview === 'out' || sview === 'low') list = [...list].sort((a, b) => (a.qty ?? -1) - (b.qty ?? -1) || a.name.localeCompare(b.name, 'ar'));
  stockBadge();
  const empty = { out: 'لا توجد مواد نافذة 👍', low: 'لا توجد مواد أقل من 10', none: 'كل المنتجات محسوب لها عدد', all: 'لا توجد منتجات' }[sview];
  const all = me.branch === 'all', ro = me.role === 'cashier';
  const cell = (r, b) => ro || (!all && b !== me.branch) ? `<span class="sro">${r['q' + b] ?? '—'}</span>`
    : `<input class="sqty" type="number" min="0" max="100000" inputmode="numeric" placeholder="—" value="${r['q' + b] ?? ''}" data-id="${esc(r.id)}" data-v="${esc(r.variant)}" data-b="${b}">`;
  $('#sl').outerHTML = list.length ? `<table class="tbl" id="sl"><thead><tr><th></th><th>المنتج</th><th>النوع / الحجم</th><th style="width:110px">الكرادة</th><th style="width:110px">المنصور</th>${all ? '<th>المجموع</th>' : ''}<th>ينتظرون التوفر</th></tr></thead><tbody>${list.map(r => `<tr class="${isOut(r) ? 'srow-out' : isLow(r) ? 'srow-low' : ''}">
    <td style="width:48px">${r.img ? `<img class="sthumb" src="${esc(r.img.replace(/^img\//, '/img/t/').replace('/api/img/u/', '/api/img/t/'))}" alt="">` : ''}</td>
    <td><b>${esc(r.name)}</b>${!r.on ? ' <span class="st st-rejected">موقوف يدوياً</span>' : ''}${r.hidden ? ' <span class="st st-delivered">مخفي</span>' : ''}</td><td>${esc(r.variant || '—')}</td>
    <td>${cell(r, 'k')}</td><td>${cell(r, 'm')}</td>${all ? `<td><b>${r.qty ?? '—'}</b></td>` : ''}
    <td>${r.waiting ? `<span class="st st-out">${r.waiting} زبون</span>` : ''}</td></tr>`).join('')}</tbody></table>` : `<div class="empty" id="sl">${empty}</div>`;
  document.querySelectorAll('.sqty').forEach(inp => {
    const save = async () => {
      const raw = inp.value.trim(); const row = srows.find(r => r.id === inp.dataset.id && r.variant === inp.dataset.v); const b = inp.dataset.b;
      const qty = raw === '' ? null : Math.max(0, Math.floor(+raw));
      if (!row || qty === row['q' + b] || (raw !== '' && !isFinite(+raw))) return;
      if (qty === null && !all) { toast('إلغاء العدّ للمدير فقط'); inp.value = row['q' + b] ?? ''; return; }
      if (qty === null && !confirm('تلغي عدّ هذا المنتج بالفرعين؟')) { inp.value = row['q' + b] ?? ''; return; }
      inp.disabled = true;
      try { await api('PUT', '/admin/stock', { product_id: row.id, variant: row.variant, qty, branch: b }); const wasOut = row.qty === 0;
        if (qty === null) { row.qk = row.qm = row.qty = null; } else { if (row.qk === null) { row.qk = 0; row.qm = 0; } row['q' + b] = qty; row.qty = all ? Math.max(0, row.qk) + Math.max(0, row.qm) : row['q' + me.branch]; }
        const tr = inp.closest('tr'); if (all && tr.children[5]) tr.children[5].innerHTML = `<b>${row.qty ?? '—'}</b>`;
        tr.querySelectorAll('.sqty').forEach(x => { x.value = row['q' + x.dataset.b] ?? ''; });
        toast(qty === null ? 'تم: بدون عدد' : `تم: ${BR[b]} ${qty}${wasOut && row.qty > 0 && row.waiting ? ' · انرسل تنبيه للزبائن' : ''}`); if (wasOut && row.qty > 0) row.waiting = 0; stockBadge(); tr.className = isOut(row) ? 'srow-out' : isLow(row) ? 'srow-low' : ''; }
      catch (e) { toast(e.message); inp.value = row['q' + b] ?? ''; } finally { inp.disabled = false; }
    };
    inp.onchange = save; inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } };
  });
}

// ---------- customer files ----------
let cq = '';
const WS = { approved: 'جملة مفعّل', pending: 'طلب جملة بالانتظار', rejected: 'جملة مرفوض' };
async function viewClients() {
  $('#main').innerHTML = `<div class="bar"><input id="cq" type="search" placeholder="ابحث بالاسم أو الرقم…" style="max-width:300px" value="${esc(cq)}"><span id="ctot" style="color:var(--mut)"></span></div><div id="cl" class="empty">جاري التحميل…</div>`;
  let t; $('#cq').oninput = e => { clearTimeout(t); t = setTimeout(() => { cq = e.target.value.trim(); loadClients(); }, 300); };
  loadClients();
}
async function loadClients() {
  try {
    const d = await api('GET', '/admin/clients' + (cq ? '?q=' + encodeURIComponent(cq) : ''));
    $('#ctot').textContent = `${d.total} زبون`;
    $('#cl').outerHTML = d.clients.length ? `<table class="tbl" id="cl"><thead><tr><th>الزبون</th><th>الرقم</th><th>المحافظة</th><th>الحساب</th><th>الطلبات</th><th>مجموع المشتريات</th><th>آخر طلب</th></tr></thead><tbody>${d.clients.map(c => `<tr class="click" data-ph="${esc(c.phone)}">
      <td><b>${esc(c.name || c.acc_name || '—')}</b>${c.shop_name ? `<br><small style="color:var(--mut)">${esc(c.shop_name)}</small>` : ''}</td><td dir="ltr" style="text-align:end">${esc(c.phone)}</td><td>${esc(c.city || '—')}</td>
      <td>${c.registered && c.deleted_at ? '<span class="st st-rejected">حساب محذوف</span>' : c.registered ? `<span class="st st-accepted">مسجّل</span>${c.w_status ? ` <span class="st st-${c.w_status === 'approved' ? 'out' : 'new'}">${WS[c.w_status]}</span>` : ''}` : '<span class="st st-delivered">بدون حساب</span>'}</td>
      <td>${c.n}</td><td>${fmt(c.spent)}</td><td>${c.last ? ago(c.last) : '—'}</td></tr>`).join('')}</tbody></table>`
      : '<div class="empty" id="cl">لا يوجد زبائن بعد. كل زبون يطلب (من الموقع أو التطبيق) ينضاف هنا تلقائياً.</div>';
    document.querySelectorAll('[data-ph]').forEach(r => r.onclick = () => openClient(r.dataset.ph));
  } catch (e) { const el = $('#cl'); if (el) el.textContent = e.message; }
}
async function openClient(phone) {
  $('#main').innerHTML = '<div class="empty">جاري التحميل…</div>';
  try {
    const c = await api('GET', '/admin/clients/' + phone), st = c.stats, a = c.account;
    $('#main').innerHTML = `<div class="cfile">
      <div class="bar"><button class="btn sm" id="cback">→ رجوع للزبائن</button></div>
      <div class="panel chead"><div><h2 style="margin:0">${esc(c.name || '—')}</h2>
        <div style="color:var(--mut)"><span dir="ltr">${esc(c.phone)}</span>${a?.phone2 ? ` · رقم ثاني <span dir="ltr">${esc(a.phone2)}</span>` : ''} · ${esc(c.city || '')}${a ? (a.phone_verified ? ' · <span style="color:var(--green)">رقمه مؤكّد ✓</span>' : ' · رقمه غير مؤكّد') : ''}</div>
        ${c.shop && c.shop.n ? `<div style="margin-top:4px">مشتريات من المحل: <b>${c.shop.n}</b> فاتورة · ${fmt(c.shop.total)}${c.shop.debt > 0 ? ` · <span class="st st-rejected">عليه دين ${fmt(c.shop.debt)}</span>` : ''}</div>` : ''}</div>
        <div class="row">${a && a.deleted_at ? `<span class="st st-rejected">حذف حسابه، يُحذف نهائياً ${new Date((a.deleted_at + 30 * 86400) * 1000).toLocaleDateString('ar-IQ-u-nu-latn')}</span>` : a ? `<span class="st st-accepted">حساب مسجّل منذ ${new Date(a.created_at * 1000).toLocaleDateString('ar-IQ-u-nu-latn')}</span>` : '<span class="st st-delivered">يطلب بدون حساب</span>'}
        ${a?.w_status ? `<span class="st st-out">${WS[a.w_status]}${a.shop_name ? ' · ' + esc(a.shop_name) : ''}${a.shop_addr ? ' · ' + esc(a.shop_addr) : ''}${a.w_code ? ' · كود ' + esc(a.w_code) : ''}</span>` : ''}
        <a class="btn wa sm" target="_blank" rel="noopener" href="https://wa.me/${intlPhone(c.phone)}">واتساب</a><a class="btn sm" href="tel:${esc(c.phone)}">اتصال</a></div></div>
      <div class="stats">
        <div class="stat"><span>مجموع المشتريات</span><b>${fmt(st.spent)}</b></div>
        <div class="stat"><span>الطلبات</span><b>${st.orders}</b><small style="color:var(--mut)">منفّذة ${st.done} · مرفوضة ${st.rejected}</small></div>
        <div class="stat"><span>متوسط الطلب</span><b>${st.done ? fmt(Math.round(st.spent / st.done)) : '—'}</b></div>
        <div class="stat"><span>أول طلب / آخر طلب</span><b style="font-size:16px">${st.first ? invDate(st.first).split('،')[0] : '—'}<br>${st.last ? ago(st.last) : '—'}</b></div>
      </div>
      <div class="grid2" style="gap:12px;margin-bottom:12px">
        <div class="panel"><h3 style="margin-top:0">العناوين</h3>${c.addresses.length ? c.addresses.map(x => `<div style="padding:4px 0;border-bottom:1px solid var(--line)">${esc(x)}</div>`).join('') : '<div style="color:var(--mut)">استلام من الفرع فقط</div>'}
          <div style="color:var(--mut);font-size:13px;margin-top:8px">الكرادة ${st.branches.k} طلب · المنصور ${st.branches.m} طلب · من التطبيق ${st.sources.app} · من الموقع ${st.sources.web}</div></div>
        <div class="panel"><h3 style="margin-top:0">أكثر ما يشتريه</h3>${c.top.length ? c.top.map(x => `<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid var(--line)"><span>${esc(x.name)}</span><b>${x.qty}</b></div>`).join('') : '<div style="color:var(--mut)">لا توجد طلبات منفّذة بعد</div>'}</div>
      </div>
      <h3>الطلبات</h3>
      ${c.orders.length ? `<table class="tbl"><thead><tr><th>رقم الطلب</th><th>التاريخ</th><th>الفرع</th><th>المصدر</th><th>القطع</th><th>الإجمالي</th><th>الحالة</th></tr></thead><tbody>${c.orders.map(o => `<tr class="click" data-oid="${o.id}">
        <td><b>${o.id}</b></td><td>${invDate(o.created_at)}</td><td>${BR[o.branch]}</td><td>${o.source === 'app' ? 'التطبيق' : 'الموقع'}</td><td>${o.count}</td><td>${fmt(o.total)}</td><td><span class="st st-${o.status}">${ST[o.status]}</span></td></tr>`).join('')}</tbody></table>` : '<div class="empty">لا توجد طلبات</div>'}
    </div>`;
    $('#cback').onclick = () => viewClients();
    document.querySelectorAll('[data-oid]').forEach(r => r.onclick = async () => { go('orders'); setTimeout(() => openOrder(+r.dataset.oid), 50); });
  } catch (e) { $('#main').innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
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
      <td>${esc(s.name)}</td><td dir="ltr">${esc(s.username)}</td><td>${s.role === 'owner' ? 'مدير (كل الصلاحيات)' : s.role === 'cashier' ? 'كاشير (نقطة البيع فقط)' : 'موظف (الطلبات والمخزون والكاشير)'}</td><td>${BR[s.branch]}</td>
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
    <div class="grid2"><label>الصلاحية<select name="role"><option value="cashier"${s?.role === 'cashier' ? ' selected' : ''}>كاشير — نقطة البيع لفرعه فقط</option><option value="staff"${!s || s.role === 'staff' ? ' selected' : ''}>موظف — الطلبات والمخزون والكاشير</option><option value="owner"${s?.role === 'owner' ? ' selected' : ''}>مدير — كل الصلاحيات</option></select></label>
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

// ---------- Excel (.xlsx) writer, no libraries ----------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function zip(files) { // files: [[name, string]] — stored (no compression)
  const enc = new TextEncoder(), parts = [], cen = []; let off = 0;
  for (const [name, text] of files) {
    const n = enc.encode(name), d = enc.encode(text), c = crc32(d);
    const h = new DataView(new ArrayBuffer(30)); h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true);
    h.setUint32(14, c, true); h.setUint32(18, d.length, true); h.setUint32(22, d.length, true); h.setUint16(26, n.length, true);
    parts.push(h.buffer, n, d);
    const e = new DataView(new ArrayBuffer(46)); e.setUint32(0, 0x02014b50, true); e.setUint16(4, 20, true); e.setUint16(6, 20, true); e.setUint16(8, 0x0800, true);
    e.setUint32(16, c, true); e.setUint32(20, d.length, true); e.setUint32(24, d.length, true); e.setUint16(28, n.length, true); e.setUint32(42, off, true);
    cen.push(e.buffer, n); off += 30 + n.length + d.length;
  }
  const size = cen.reduce((a, x) => a + (x.byteLength ?? x.length), 0);
  const end = new DataView(new ArrayBuffer(22)); end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, off, true);
  return new Blob([...parts, ...cen, end.buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
const xe = s => String(s ?? '').replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const colName = i => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
function sheetXml(rows, widths) { // rows[0] = header; numbers become number cells
  const body = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => { const ref = colName(ci) + (ri + 1);
    if (ri === 0) return `<c r="${ref}" t="inlineStr" s="1"><is><t>${xe(v)}</t></is></c>`;
    if (typeof v === 'number' && isFinite(v)) return `<c r="${ref}" s="2"><v>${v}</v></c>`;
    if (v == null || v === '') return '';
    return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xe(v)}</t></is></c>`; }).join('')}</row>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView rightToLeft="1" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${body}</sheetData>${rows.length > 1 ? `<autoFilter ref="A1:${colName(rows[0].length - 1)}${rows.length}"/>` : ''}</worksheet>`;
}
function workbook(sheets) { // [{name, rows, widths}]
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${sheets.map((s, i) => `<sheet name="${xe(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Arial"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF4A2FD0"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s.rows, s.widths)]),
  ];
  return zip(files);
}
function download(blob, name) { const u = URL.createObjectURL(blob), a = document.createElement('a'); a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000); }

const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const xdt = t => { const d = new Date(t * 1000); return `${ymd(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const dayStart = s => Math.floor(new Date(s + 'T00:00:00').getTime() / 1000);
const SRC = { app: 'التطبيق', web: 'الموقع' };

function buildReport(list, label) {
  const done = o => ['accepted', 'out', 'delivered'].includes(o.status);
  const orders = [['رقم الطلب', 'التاريخ', 'الفرع', 'المصدر', 'الحالة', 'الزبون', 'الهاتف', 'المحافظة', 'الاستلام', 'العنوان', 'المجموع', 'الخصم', 'التوصيل', 'الإجمالي', 'جملة', 'توصيل مجاني (هدية)', 'كود الخصم', 'ملاحظة الزبون', 'ملاحظة الفرع', 'آخر تحديث']];
  const items = [['رقم الطلب', 'التاريخ', 'الفرع', 'الحالة', 'المنتج', 'الخيار', 'الكمية', 'سعر القطعة', 'المجموع']];
  for (const o of list) {
    orders.push([o.id, xdt(o.created_at), BR[o.branch] || o.branch, SRC[o.source] || o.source, ST[o.status] || o.status, o.name, o.phone, o.city, o.pick ? 'استلام من الفرع' : 'توصيل', o.addr || '',
      o.sub, o.disc, o.fee, o.total, o.wholesale ? 'نعم' : '', o.free_ship ? 'نعم' : '', o.promo || '', o.note || '', o.staff_note || '', xdt(o.updated_at || o.created_at)]);
    for (const it of o.items) items.push([o.id, xdt(o.created_at), BR[o.branch] || o.branch, ST[o.status] || o.status, it.name, it.note || '', it.qty, it.price ?? '', it.line ?? '']);
  }
  const sum = [['البند', 'كل الفروع', 'الكرادة', 'المنصور']];
  const by = f => ['all', 'k', 'm'].map(b => list.filter(o => (b === 'all' || o.branch === b) && f(o)));
  const add = (name, f, val) => sum.push([name, ...by(f).map(val)]);
  add('عدد الطلبات المنفّذة (مقبول/خرج/مسلّم)', done, a => a.length);
  add('مجموع المبيعات قبل الخصم', done, a => a.reduce((x, o) => x + o.sub, 0));
  add('مجموع الخصومات', done, a => a.reduce((x, o) => x + o.disc, 0));
  add('مجموع التوصيل', done, a => a.reduce((x, o) => x + o.fee, 0));
  add('الإجمالي المستلم', done, a => a.reduce((x, o) => x + o.total, 0));
  add('طلبات الجملة المنفّذة', o => done(o) && o.wholesale, a => a.length);
  add('طلبات بتوصيل مجاني (هدية الطلب الثاني)', o => done(o) && o.free_ship, a => a.length);
  add('طلبات من التطبيق', o => o.source === 'app', a => a.length);
  add('طلبات من الموقع', o => o.source === 'web', a => a.length);
  add('طلبات مرفوضة', o => o.status === 'rejected', a => a.length);
  add('طلبات ألغاها الزبون', o => o.status === 'cancelled', a => a.length);
  add('طلبات بكود خصم (منفّذة)', o => done(o) && o.promo, a => a.length);
  add('طلبات لم تُنفّذ بعد (جديد)', o => o.status === 'new', a => a.length);
  sum.push([]); sum.push(['الفترة', label]);
  const top = {};
  for (const o of list) if (done(o)) for (const it of o.items) { const k = it.name + (it.note ? ' — ' + it.note : ''); top[k] = top[k] || [0, 0]; top[k][0] += it.qty; top[k][1] += it.line || 0; }
  const best = [['المنتج', 'الكمية المباعة', 'المبيعات'], ...Object.entries(top).sort((a, b) => b[1][0] - a[1][0]).map(([k, v]) => [k, v[0], v[1]])];
  return workbook([
    { name: 'الملخص', rows: sum, widths: [40, 16, 16, 16] },
    { name: 'الطلبات', rows: orders, widths: [10, 17, 10, 10, 13, 20, 14, 12, 15, 34, 12, 10, 10, 12, 7, 12, 12, 30, 30, 17] },
    { name: 'تفاصيل المنتجات', rows: items, widths: [10, 17, 10, 13, 34, 26, 8, 12, 12] },
    { name: 'الأكثر مبيعاً', rows: best, widths: [44, 14, 14] },
  ]);
}

// ---------- reports (owner) ----------
async function viewReports() {
  const now = new Date(), first = new Date(now.getFullYear(), now.getMonth(), 1);
  const old = new Date(now.getFullYear(), now.getMonth() - 3, now.getDate());
  $('#main').innerHTML = `<div class="rep">
    <div class="panel" style="display:grid;gap:12px"><h3>تصدير تقرير Excel</h3>
      <p class="note">يطلع ملف Excel بيه 4 صفحات: الملخص، الطلبات، تفاصيل المنتجات، والأكثر مبيعاً. احفظه على الحاسبة قبل حذف الطلبات القديمة.</p>
      <div class="grid3"><label>من تاريخ<input type="date" id="rf" value="${ymd(first)}"></label><label>إلى تاريخ<input type="date" id="rt" value="${ymd(now)}"></label>
      <label>الفرع<select id="rb"><option value="">كل الفروع</option><option value="k">الكرادة</option><option value="m">المنصور</option></select></label></div>
      <div class="bar" style="margin:0"><button class="btn sm" data-rng="month">هذا الشهر</button><button class="btn sm" data-rng="last">الشهر الماضي</button><button class="btn sm" data-rng="year">هذه السنة</button><button class="btn sm" data-rng="all">كل الطلبات</button></div>
      <div><button class="btn pri" id="rx">⬇ تحميل ملف Excel</button> <span class="note" id="rm"></span></div></div>
    <div class="panel danger" style="display:grid;gap:12px"><h3>حذف الطلبات القديمة</h3>
      <p class="note">يحذف الطلبات المسلّمة والمرفوضة الأقدم من التاريخ المختار، حتى تبقى قاعدة البيانات خفيفة. الطلبات المفتوحة (جديد، مقبول، خرج للتوصيل) ما تنحذف إلا إذا اخترت ذلك. لا يمكن التراجع، فصدّر التقرير أولاً.</p>
      <div class="grid2"><label>احذف الطلبات الأقدم من<input type="date" id="pb" value="${ymd(old)}"></label>
        <label>كلمة سر المدير<input type="password" id="pp" autocomplete="current-password" dir="ltr"></label></div>
      <label class="switch"><input type="checkbox" id="po"> احذف حتى الطلبات المفتوحة الأقدم من هذا التاريخ</label>
      <label class="switch"><input type="checkbox" id="pe"> صدّرت تقرير هذه الفترة وحفظته</label>
      <div class="note" id="pc"></div>
      <div><button class="btn no" id="px" disabled>حذف الطلبات القديمة</button></div><div class="err" id="perr"></div></div></div>`;
  const rng = { month: () => [first, now], last: () => [new Date(now.getFullYear(), now.getMonth() - 1, 1), new Date(now.getFullYear(), now.getMonth(), 0)], year: () => [new Date(now.getFullYear(), 0, 1), now], all: () => [new Date(2024, 0, 1), now] };
  document.querySelectorAll('[data-rng]').forEach(b => b.onclick = () => { const [a, z] = rng[b.dataset.rng](); $('#rf').value = ymd(a); $('#rt').value = ymd(z); });
  $('#rx').onclick = async () => {
    const f = $('#rf').value, t = $('#rt').value, br = $('#rb').value; if (!f || !t) return toast('اختر التاريخ');
    $('#rx').disabled = true; $('#rm').textContent = 'جاري التجهيز…';
    try { const d = await api('GET', `/admin/export?from=${dayStart(f)}&to=${dayStart(t) + 86400}${br ? '&branch=' + br : ''}`);
      if (!d.orders.length) { $('#rm').textContent = 'لا توجد طلبات بهذه الفترة'; return; }
      const label = `${f} إلى ${t}${br ? ' — ' + BR[br] : ''}`;
      download(buildReport(d.orders, label), `Rawsam-report-${f}-to-${t}${br ? '-' + (br === 'k' ? 'Karrada' : 'Mansour') : ''}.xlsx`);
      $('#rm').textContent = `تم تحميل ${d.orders.length} طلب ✓`;
    } catch (e) { $('#rm').textContent = e.message; } finally { $('#rx').disabled = false; }
  };
  const count = async () => { const b = $('#pb').value; if (!b) return;
    try { const d = await api('GET', '/admin/orders-count?before=' + dayStart(b)); const n = $('#po').checked ? d.before_total : d.before_done;
      $('#pc').textContent = `سيتم حذف ${n} طلب من أصل ${d.total} طلب محفوظ.`; $('#pc').dataset.n = n; } catch {} ; ready(); };
  const ready = () => { $('#px').disabled = !($('#pe').checked && $('#pp').value && +($('#pc').dataset.n || 0) > 0); };
  $('#pb').onchange = count; $('#po').onchange = count; $('#pe').onchange = ready; $('#pp').oninput = ready; count();
  $('#px').onclick = async () => {
    const n = $('#pc').dataset.n; if (!await confirmText(`تأكيد حذف ${n} طلب نهائياً؟`)) return;
    $('#perr').textContent = ''; $('#px').disabled = true;
    try { const d = await api('POST', '/admin/orders/purge', { password: $('#pp').value, before: dayStart($('#pb').value), include_open: $('#po').checked });
      $('#pp').value = ''; $('#pe').checked = false; toast(`تم حذف ${d.deleted} طلب`); count();
    } catch (e) { $('#perr').textContent = e.message; ready(); }
  };
}
// in-page confirmation (no browser dialogs)
function confirmText(msg) { return new Promise(res => {
  modal(`<div style="display:grid;gap:14px"><h3 style="margin:0">${esc(msg)}</h3><p style="margin:0;color:var(--mut)">لا يمكن التراجع عن الحذف.</p>
    <div style="display:flex;gap:8px"><button class="btn no" id="cy">نعم، احذف</button><button class="btn" id="cn">إلغاء</button></div></div>`);
  $('#cy').onclick = () => { closeModal(); res(true); }; $('#cn').onclick = () => { closeModal(); res(false); };
  $('#modal').addEventListener('click', e => { if (e.target.id === 'modal') res(false); });
}); }

// ---------- settings ----------
async function viewSettings() {
  const pushOn = window.Notification?.permission === 'granted' && await hasPush();
  $('#main').innerHTML = `<div class="panel" style="max-width:640px;display:grid;gap:14px">
    <div><b>إشعارات الطلبات الجديدة</b><div style="color:var(--mut);font-size:14px">${pushOn ? 'مفعّلة على هذا الجهاز ✓' : 'غير مفعّلة على هذا الجهاز'}</div>
      <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">${pushOn ? '<button class="btn sm" id="tpush">إرسال إشعار تجريبي</button>' : '<button class="btn pri sm" id="epush">تفعيل الإشعارات</button>'}</div></div>
    <div><label class="switch"><input type="checkbox" id="snd"${get('rs-admin-sound') === 'off' ? '' : ' checked'}> صوت تنبيه عند وصول طلب جديد (والبرنامج مفتوح)</label>
      <div class="tones" id="tones">${Object.entries(SOUNDS).map(([k, x]) => `<div class="tone${(get('rs-admin-tone') || 'classic') === k ? ' on' : ''}" data-tone="${k}"><span>${x.name}</span><button class="btn sm" type="button" data-play="${k}" aria-label="تجربة ${x.name}">▶ تجربة</button></div>`).join('')}</div>
      <label style="margin-top:10px">مستوى الصوت<input type="range" id="vol" min="0.1" max="1" step="0.05" value="${get('rs-admin-vol') || .8}"></label>
      <div style="color:var(--mut);font-size:13px">اختيار النغمة يخص هذا الجهاز فقط، فكل فرع يكدر يختار نغمته.</div></div>
    <div><b>تثبيت البرنامج على الحاسبة</b><div style="color:var(--mut);font-size:14px">من متصفح Chrome أو Edge: اضغط أيقونة التثبيت بشريط العنوان (أو القائمة ← تثبيت روسم إدارة)، فيصير له أيقونة على سطح المكتب ويفتح مثل البرنامج.</div></div>
    ${me.role === 'owner' ? `<div><b>رابط تطبيق روسم</b><div style="color:var(--mut);font-size:14px">يظهر بالموقع زر "حمّل التطبيق". إذا فارغ يظهر "قريباً".</div>
      <div style="display:flex;gap:8px;margin-top:8px"><input id="appurl" dir="ltr" placeholder="https://apps.apple.com/..." style="flex:1"><button class="btn sm" id="appsave">حفظ</button></div></div>` : ''}
    <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" id="cpw">تغيير كلمة السر</button><button class="btn no" id="lo">تسجيل الخروج</button></div></div>`;
  if ($('#appurl')) { api('GET', '/admin/links').then(d => { $('#appurl').value = d.app_url; }).catch(() => {});
    $('#appsave').onclick = async () => { try { await api('PUT', '/admin/links', { app_url: $('#appurl').value.trim() }); toast('تم الحفظ'); } catch (e) { toast(e.message); } }; }
  $('#epush') && ($('#epush').onclick = async () => { await enablePush(); viewSettings(); });
  $('#tpush') && ($('#tpush').onclick = async () => { try { const d = await api('POST', '/admin/push/test'); toast(d.sent ? 'تم الإرسال، انتظر الإشعار' : 'لم يتم الإرسال، أعد التفعيل'); } catch (e) { toast(e.message); } });
  $('#snd').onchange = e => { set('rs-admin-sound', e.target.checked ? null : 'off'); if (e.target.checked) beep(); };
  $('#tones').onclick = e => {
    const p = e.target.closest('[data-play]'); if (p) { beep(p.dataset.play); return; }
    const t = e.target.closest('[data-tone]'); if (!t) return;
    set('rs-admin-tone', t.dataset.tone); document.querySelectorAll('.tone').forEach(x => x.classList.toggle('on', x === t)); beep(t.dataset.tone); toast('تم اختيار نغمة: ' + SOUNDS[t.dataset.tone].name);
  };
  $('#vol').onchange = e => { set('rs-admin-vol', e.target.value); beep(get('rs-admin-tone') || 'classic'); };
  $('#cpw').onclick = () => renderChangePass(false); $('#lo').onclick = () => logout();
}

// shared with pos.js (cashier, delegates management, activity log)
window.RS = { api, $, esc, fmt, num, toast, modal, closeModal, get, set, dt, ago, BR, BRI, ST, invDate, confirmText, download, workbook, printOrder: o => { current = o; printInvoice('a4'); }, me: () => me };
boot();
})();
