// Rawsam — delegate page (مندوب): send orders for your customers under your own page name and logo.
(() => {
'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const num = n => n == null ? '—' : Number(n).toLocaleString('en-US');
const fmt = n => n == null ? '—' : num(n) + ' د.ع';
const get = k => { try { return localStorage.getItem(k); } catch { return null; } };
const set = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} };
const dt = t => new Date(t * 1000).toLocaleString('ar-IQ', { dateStyle: 'medium', timeStyle: 'short' });
const CITIES = ['بغداد', 'البصرة', 'نينوى', 'كركوك', 'النجف', 'كربلاء', 'بابل', 'الأنبار', 'ديالى', 'صلاح الدين', 'واسط', 'ذي قار', 'ميسان', 'المثنى', 'القادسية'];
const ST = { new: 'بانتظار قبول الفرع', accepted: 'مقبول', out: 'خرج للتوصيل', delivered: 'تم التسليم', rejected: 'مرفوض', cancelled: 'ملغي', edited: 'تعديل' };
let token = get('rs-rep-token'), me = null, pages = [], balance = 0, view = 'new', prods = null, poll = null;

function toast(t) { const e = $('#toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove('on'), 2600); }
async function api(method, path, body, raw) {
  const h = {}; if (token) h.authorization = 'Bearer ' + token;
  let b; if (raw) { b = raw; h['content-type'] = 'image/jpeg'; } else if (body !== undefined) { b = JSON.stringify(body); h['content-type'] = 'application/json'; }
  let r; try { r = await fetch('/api' + path, { method, headers: h, body: b }); } catch { throw new Error('لا يوجد اتصال بالإنترنت'); }
  let d = {}; try { d = await r.json(); } catch {}
  if (r.status === 401 && path !== '/rep/login' && path !== '/rep/password') { logout(); throw new Error(d.message || 'انتهت الجلسة'); }
  if (!r.ok) throw new Error(d.message || 'حدث خطأ');
  return d;
}
function modal(html) { closeModal(); const m = document.createElement('div'); m.className = 'modal'; m.id = 'modal'; m.innerHTML = `<div class="panel">${html}</div>`; document.body.appendChild(m);
  m.addEventListener('click', e => { if (e.target === m || e.target.closest('[data-close]')) closeModal(); }); }
function closeModal() { $('#modal')?.remove(); }
function logout() { if (token) fetch('/api/auth/logout', { method: 'POST', headers: { authorization: 'Bearer ' + token } }).catch(() => {}); token = null; set('rs-rep-token', null); clearInterval(poll); login(); }

function login(msg) {
  $('#app').innerHTML = `<div class="login"><form id="lf"><img src="/img/logo-sm.png" alt=""><h1>روسم — صفحة المندوب</h1>
    <label>اسم المستخدم<input name="u" autocomplete="username" dir="ltr" required></label><label>كلمة السر<input name="p" type="password" autocomplete="current-password" dir="ltr" required></label>
    <div class="err" id="le">${esc(msg || '')}</div><button class="btn pri">دخول</button></form></div>`;
  $('#lf').onsubmit = async e => { e.preventDefault(); const f = e.target;
    try { const d = await api('POST', '/rep/login', { username: f.u.value, password: f.p.value }); token = d.token; set('rs-rep-token', token); boot(); } catch (x) { $('#le').textContent = x.message; } };
}
function changePass(forced) {
  const html = `<form id="pf" class="form"><h3 style="margin:0">${forced ? 'اختر كلمة سر خاصة بك قبل البدء' : 'تغيير كلمة السر'}</h3>
    <label>كلمة السر الحالية<input name="old" type="password" dir="ltr" required></label><label>كلمة السر الجديدة (8 أحرف أو أكثر)<input name="p1" type="password" dir="ltr" minlength="8" required></label>
    <label>أعد كتابتها<input name="p2" type="password" dir="ltr" minlength="8" required></label><div class="err" id="pe"></div>
    <div style="display:flex;gap:8px"><button class="btn pri">حفظ</button>${forced ? '' : '<button class="btn" type="button" data-close>إلغاء</button>'}</div></form>`;
  if (forced) $('#app').innerHTML = `<div class="login"><div class="panel" style="width:min(420px,100%)">${html}</div></div>`; else modal(html);
  $('#pf').onsubmit = async e => { e.preventDefault(); const f = e.target; if (f.p1.value !== f.p2.value) return ($('#pe').textContent = 'كلمتا السر غير متطابقتين');
    try { const d = await api('POST', '/rep/password', { old: f.old.value, password: f.p1.value }); token = d.token; set('rs-rep-token', token); closeModal(); toast('تم تغيير كلمة السر'); if (forced) boot(); } catch (x) { $('#pe').textContent = x.message; } };
}
async function refreshMe() { const d = await api('GET', '/rep/me'); me = d.rep; pages = d.pages; balance = d.balance; const b = $('#rbal'); if (b) b.textContent = fmt(balance); return d; }
async function boot() {
  if (!token) return login();
  try { await refreshMe(); } catch { return; }
  if (me.must_change) return changePass(true);
  const tabs = [['new', 'طلب جديد'], ['orders', 'طلباتي'], ['account', 'حسابي'], ['pages', 'البيجات'], ['settings', 'الإعدادات']];
  $('#app').innerHTML = `<header class="top"><div class="brand"><img src="/admin/icon-192.png" alt="">روسم · مندوب</div>
    <nav class="tabs">${tabs.map(([k, t]) => `<button class="tab" data-go="${k}">${t}</button>`).join('')}</nav><div class="who">${esc(me.name)} · رصيدك: <b id="rbal">${fmt(balance)}</b></div></header><main id="main"></main>`;
  $('#app').addEventListener('click', e => { const t = e.target.closest('[data-go]'); if (t) go(t.dataset.go); });
  go(pages.length ? 'new' : 'pages');
  clearInterval(poll); poll = setInterval(() => { if (view === 'orders') loadOrders(true); refreshMe().catch(() => {}); }, 15000);
}
function go(v, arg) { view = v; document.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t.dataset.go === v)); window.scrollTo(0, 0);
  ({ new: () => orderForm(arg), orders: ordersView, account: accountView, pages: pagesView, settings: settingsView })[v](); }

// ---------- new / edit order ----------
let cart = [], form = {}, editing = null;
async function orderForm(order) {
  if (!pages.filter(p => p.active).length) { go('pages'); return toast('أضف البيج مالتك أولاً (الاسم واللوكو)'); }
  editing = order || null;
  if (order) { cart = order.items.map(l => ({ id: l.id, note: l.note, name: l.name, qty: l.qty, price: l.price, base: l.base })); form = { page_id: order.page?.id, name: order.name, phone: order.phone, city: order.city, addr: order.addr || '', pick: order.pick, fee: order.fee, disc: order.disc, note: order.note || '' }; }
  else if (!form.page_id) form = { page_id: (pages.find(p => p.active) || {}).id, city: 'بغداد', fee: 5000, disc: 0 };
  const act = pages.filter(p => p.active);
  $('#main').innerHTML = `<div class="pos">
    <section class="pos-left"><input id="pq" type="search" placeholder="ابحث عن مادة…" style="margin-bottom:8px"><div class="pgrid" id="pgrid"><div class="empty">جاري التحميل…</div></div></section>
    <section class="pos-right panel"><h3 style="margin:0 0 8px">${editing ? 'تعديل الطلب رقم ' + editing.id : 'طلب جديد'}</h3>
      <label>الطلب باسم البيج<select id="fpage">${act.map(p => `<option value="${p.id}"${+form.page_id === p.id ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
      <div class="clines" id="clines" style="margin-top:8px"></div>
      <div class="grid2" style="margin-top:8px"><label>اسم الزبون<input id="fname" value="${esc(form.name || '')}"></label><label>رقم الزبون<input id="fphone" dir="ltr" inputmode="numeric" maxlength="11" value="${esc(form.phone || '')}"></label></div>
      <div class="grid2"><label>المحافظة<select id="fcity">${CITIES.map(c => `<option${form.city === c ? ' selected' : ''}>${c}</option>`).join('')}</select></label>
        <label class="switch" style="align-self:end"><input type="checkbox" id="fpick"${form.pick ? ' checked' : ''}> يستلم من الفرع</label></div>
      <label id="faddrw" class="${form.pick ? 'hide' : ''}">العنوان<input id="faddr" value="${esc(form.addr || '')}"></label>
      <div class="grid2"><label>أجور التوصيل على الزبون<input id="ffee" type="number" min="0" inputmode="numeric" value="${form.fee ?? 5000}"></label><label>خصم على الطلب<input id="fdisc" type="number" min="0" inputmode="numeric" value="${form.disc || ''}" placeholder="0"></label></div>
      <label>ملاحظة للفرع<input id="fnote" maxlength="500" value="${esc(form.note || '')}"></label>
      <div class="ptot" id="ftot"></div><div class="err" id="ferr"></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn pri" id="fsend" style="flex:1">${editing ? 'حفظ التعديل' : 'إرسال الطلب'}</button>${editing ? '<button class="btn" id="fcancel">إلغاء التعديل</button>' : cart.length ? '<button class="btn no sm" id="fclear">تفريغ</button>' : ''}</div>
    </section></div>`;
  const keep = () => { form = { page_id: +$('#fpage').value, name: $('#fname').value, phone: $('#fphone').value.replace(/\D/g, ''), city: $('#fcity').value, addr: $('#faddr').value, pick: $('#fpick').checked, fee: +$('#ffee').value || 0, disc: +$('#fdisc').value || 0, note: $('#fnote').value }; };
  ['#fpage', '#fname', '#fphone', '#fcity', '#faddr', '#ffee', '#fdisc', '#fnote'].forEach(s => $(s).addEventListener('input', () => { keep(); drawTot(); }));
  $('#fpick').onchange = () => { keep(); $('#faddrw').classList.toggle('hide', form.pick); drawTot(); };
  $('#fsend').onclick = send;
  $('#fcancel') && ($('#fcancel').onclick = () => { editing = null; cart = []; form = {}; go('orders'); });
  $('#fclear') && ($('#fclear').onclick = () => { cart = []; drawCart(); });
  let t; $('#pq').oninput = () => { clearTimeout(t); t = setTimeout(drawGrid, 150); };
  drawCart();
  if (!prods) try { prods = (await api('GET', '/rep/products')).products; } catch (e) { $('#pgrid').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  drawGrid();
}
function drawGrid() {
  const q = ($('#pq')?.value || '').trim().toLowerCase();
  const list = prods.filter(p => !q || (p.ar + ' ' + (p.variants ? p.variants.groups.flatMap(g => g.items.map(i => typeof i === 'string' ? i : i.n)).join(' ') : '')).toLowerCase().includes(q));
  $('#pgrid').innerHTML = list.map(p => `<button class="pcard" data-pid="${esc(p.id)}">${p.img?.[0] ? `<img src="${esc(thumb(p.img[0]))}" alt="" loading="lazy">` : '<span class="noimg"></span>'}<b>${esc(p.ar)}</b>
    <span class="pp">${p.price ? num(p.price) : 'حسب النوع'}</span>${!p.variants && p.left[''] != null ? `<span class="ps${p.left[''] < 5 ? ' low' : ''}">متوفر: ${p.left['']}</span>` : ''}</button>`).join('') || '<div class="empty">لا توجد مواد</div>';
  $('#pgrid').querySelectorAll('[data-pid]').forEach(b => b.onclick = () => pick(prods.find(p => p.id === b.dataset.pid)));
}
const thumb = src => src.replace(/^img\//, '/img/t/').replace('/api/img/u/', '/api/img/t/');
const itemsOf = p => p.variants.groups.flatMap(g => g.items.map(i => typeof i === 'string' ? { n: i } : i));
function pick(p) {
  if (!p.variants) return add(p, null);
  modal(`<h3 style="margin-top:0">${esc(p.ar)}</h3><div class="vlist">${itemsOf(p).map((v, i) => { const left = p.left[v.n];
    return `<button class="vrow" data-vi="${i}"${left === 0 ? ' disabled' : ''}><span>${esc(v.n)}</span><span>${num(v.price || p.price)}${left != null ? ` · <b class="${left === 0 ? 'out' : ''}">${left === 0 ? 'نفذ' : 'متوفر ' + left}</b>` : ''}</span></button>`; }).join('')}</div>
    <button class="btn" data-close style="margin-top:10px">إغلاق</button>`);
  document.querySelectorAll('[data-vi]').forEach(b => b.onclick = () => { add(p, itemsOf(p)[+b.dataset.vi]); closeModal(); });
}
function add(p, v) {
  const note = v ? v.n : '', base = v ? v.price || p.price : p.price;
  const ex = cart.find(l => l.id === p.id && l.note === note);
  if (ex) ex.qty++; else cart.push({ id: p.id, note, name: p.ar, qty: 1, price: base, base });
  drawCart(); toast('انضاف: ' + p.ar + (note ? ' — ' + note : ''));
}
function drawCart() {
  const c = $('#clines'); if (!c) return;
  c.innerHTML = cart.length ? cart.map((l, i) => `<div class="cline"><div class="cn"><b>${esc(l.name)}</b>${l.note ? `<small>${esc(l.note)}</small>` : ''}<small>سعر روسم: ${l.base ? num(l.base) : 'غير محدد'}</small></div>
    <div class="cq"><button class="qb" data-dec="${i}">−</button><input type="number" min="1" value="${l.qty}" data-q="${i}"><button class="qb" data-inc="${i}">+</button></div>
    <div class="cp"><input class="prin" type="number" min="${l.base || 1}" value="${l.price || ''}" data-pr="${i}" title="سعرك للزبون" placeholder="سعرك"></div>
    <div class="ct">${l.price ? num(l.price * l.qty) : '—'}</div><button class="qb x" data-rm="${i}">✕</button></div>`).join('') : '<div class="empty" style="padding:16px">اختر المواد من القائمة</div>';
  c.querySelectorAll('[data-dec]').forEach(b => b.onclick = () => { const l = cart[+b.dataset.dec]; l.qty = Math.max(1, l.qty - 1); drawCart(); });
  c.querySelectorAll('[data-inc]').forEach(b => b.onclick = () => { cart[+b.dataset.inc].qty++; drawCart(); });
  c.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { cart.splice(+b.dataset.rm, 1); drawCart(); });
  // re-draw after the current event, so a change fired by leaving the field never collides with a click
  const later = () => setTimeout(drawCart);
  c.querySelectorAll('[data-q]').forEach(x => x.onchange = () => { cart[+x.dataset.q].qty = Math.max(1, Math.floor(+x.value) || 1); later(); });
  c.querySelectorAll('[data-pr]').forEach(x => x.onchange = () => { const l = cart[+x.dataset.pr]; const v = Math.round(+x.value) || null;
    if (l.base && v && v < l.base) { toast(`ما تكدر تبيع أقل من سعر روسم ${num(l.base)}. تكدر تسوي خصم على الطلب`); x.value = l.base; l.price = l.base; } else l.price = v; later(); });
  drawTot();
}
function drawTot() {
  const t = $('#ftot'); if (!t) return;
  const sub = cart.reduce((a, l) => a + (l.price || 0) * l.qty, 0), base = cart.reduce((a, l) => a + (l.base || 0) * l.qty, 0);
  const disc = Math.min(sub, +form.disc || 0), fee = form.pick ? 0 : (+form.fee || 0);
  t.innerHTML = `<div><span>مجموع المواد</span><b>${fmt(sub)}</b></div>${disc ? `<div><span>الخصم</span><b>− ${fmt(disc)}</b></div>` : ''}<div><span>التوصيل</span><b>${form.pick ? 'استلام' : fee ? fmt(fee) : 'مجاني'}</b></div>
    <div class="big"><span>على الزبون</span><b>${fmt(sub - disc + fee)}</b></div><div style="color:var(--mut);font-size:13px"><span>مجموع سعر روسم للمواد</span><span>${fmt(base)}</span></div>`;
}
async function send() {
  const keepF = form;
  if (!cart.length) return toast('أضف مواد للطلب');
  const body = { page_id: keepF.page_id, name: keepF.name, phone: keepF.phone, city: keepF.city, addr: keepF.addr, pick: keepF.pick, fee: keepF.fee, disc: keepF.disc, note: keepF.note,
    items: cart.map(l => ({ id: l.id, note: l.note, qty: l.qty, price: l.price })) };
  $('#fsend').disabled = true; $('#ferr').textContent = '';
  try { const d = editing ? await api('PUT', '/rep/orders/' + editing.id, body) : await api('POST', '/rep/orders', body);
    toast(editing ? 'انحفظ التعديل ووصل للفرع' : `انرسل الطلب رقم ${d.order.id} للفرع`); cart = []; form = { page_id: keepF.page_id, city: 'بغداد', fee: 5000 }; editing = null; prods = null; go('orders'); }
  catch (e) { $('#ferr').textContent = e.message; $('#fsend').disabled = false; }
}

// ---------- my orders ----------
let orders = [];
function ordersView() { $('#main').innerHTML = '<div id="ol" class="empty">جاري التحميل…</div>'; loadOrders(); }
async function loadOrders(quiet) {
  try { const d = await api('GET', '/rep/orders'); orders = d.orders; }
  catch (e) { if (!quiet) $('#ol').textContent = e.message; return; }
  if (!$('#ol')) return;
  $('#ol').outerHTML = `<div id="ol">${orders.length ? `<table class="tbl"><thead><tr><th>الطلب</th><th>البيج</th><th>الزبون</th><th>المبلغ</th><th>الحالة</th><th></th></tr></thead><tbody>${orders.map(o => `<tr>
    <td><b>${o.id}</b><div style="font-size:12px;color:var(--mut)">${dt(o.created_at)}</div></td><td>${esc(o.page?.name || '')}</td><td>${esc(o.name)}<div dir="ltr" style="font-size:12px;text-align:end">${esc(o.phone)}</div></td>
    <td>${fmt(o.total)}</td><td><span class="st st-${o.status}">${ST[o.status]}</span></td><td><button class="btn sm" data-oo="${o.id}">فتح</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">ما عندك طلبات مفتوحة. الطلبات المحسوبة تلكاها بصفحة "حسابي".</div>'}</div>`;
  document.querySelectorAll('[data-oo]').forEach(b => b.onclick = () => openOrder(orders.find(o => o.id === +b.dataset.oo)));
}
function orderHTML(o) {
  return `<h3 style="margin-top:0">طلب رقم ${o.id} <span class="st st-${o.status}">${ST[o.status]}</span></h3>
    <div>${esc(o.page?.name || '')} · ${dt(o.created_at)}</div><div>${esc(o.name)} · <span dir="ltr">${esc(o.phone)}</span> · ${esc(o.city)}${o.pick ? ' · استلام' : ' · ' + esc(o.addr || '')}</div>
    <table class="tbl" style="margin-top:8px"><thead><tr><th>المادة</th><th>العدد</th><th>السعر</th><th>المجموع</th></tr></thead><tbody>${o.items.map(l => `<tr><td>${esc(l.name)}${l.note ? ' — ' + esc(l.note) : ''}</td><td>${l.qty}</td><td>${num(l.price)}</td><td>${num(l.line)}</td></tr>`).join('')}</tbody></table>
    <div class="ptot"><div><span>المواد</span><b>${fmt(o.sub)}</b></div>${o.disc ? `<div><span>الخصم</span><b>− ${fmt(o.disc)}</b></div>` : ''}<div><span>التوصيل</span><b>${o.pick ? 'استلام' : o.fee ? fmt(o.fee) : 'مجاني'}</b></div><div class="big"><span>المجموع</span><b>${fmt(o.total)}</b></div>
    ${o.profit != null ? `<div><span>ربحك</span><b>${fmt(o.profit)}</b></div>` : ''}</div>
    ${o.note ? `<div class="cnote">${esc(o.note)}</div>` : ''}
    <div class="hist">${(o.history || []).map(h => `<div>${ST[h.s] || h.s} — ${dt(h.t)}${h.by ? ' · ' + esc(h.by) : ''}${h.note ? ' · ' + esc(h.note) : ''}</div>`).join('')}</div>`;
}
function openOrder(o) {
  modal(orderHTML(o) + `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">${o.status === 'new' ? '<button class="btn pri" id="oedit">تعديل</button><button class="btn no" id="ocancel">إلغاء الطلب</button>' : ''}
    <button class="btn" id="oprint">طباعة الفاتورة</button><button class="btn" data-close>إغلاق</button></div>`);
  $('#oedit') && ($('#oedit').onclick = () => { closeModal(); go('new', o); });
  $('#ocancel') && ($('#ocancel').onclick = async () => { if (!confirm('تلغي الطلب؟')) return; try { await api('POST', `/rep/orders/${o.id}/cancel`); closeModal(); toast('انلغى الطلب'); loadOrders(); } catch (e) { toast(e.message); } });
  $('#oprint').onclick = () => printOrder(o);
}
function printOrder(o) {
  const p = o.page || {};
  $('#invoice-print').innerHTML = `<div class="pi pi-a4"><table class="pi-head"><tr><td><div class="pi-co">${esc(p.name || '')}</div></td><td class="pi-logo">${p.logo ? `<img src="${esc(p.logo)}" alt="">` : ''}</td></tr></table>
    <div class="pi-title"><span>فاتورة رقم ${o.id}</span><span class="pi-date">${dt(o.created_at)}</span></div>
    <table class="pi-grid pi-info"><tr><th>الزبون</th><td>${esc(o.name)}</td><th>الهاتف</th><td dir="ltr" style="text-align:end">${esc(o.phone)}</td></tr><tr><th>المحافظة</th><td>${esc(o.city)}</td><th>العنوان</th><td>${o.pick ? 'استلام' : esc(o.addr || '')}</td></tr></table>
    <table class="pi-grid pi-items"><thead><tr><th class="c">ت</th><th>المادة</th><th class="c">العدد</th><th class="m">السعر</th><th class="m">المجموع</th></tr></thead><tbody>${o.items.map((l, i) => `<tr><td class="c">${i + 1}</td><td>${esc(l.name)}${l.note ? ' — ' + esc(l.note) : ''}</td><td class="c">${l.qty}</td><td class="m">${num(l.price)}</td><td class="m">${num(l.line)}</td></tr>`).join('')}</tbody></table>
    <table class="pi-grid pi-tot"><tr><th>المجموع</th><td class="m">${num(o.sub)} د.ع</td></tr>${o.disc ? `<tr><th>خصم</th><td class="m">− ${num(o.disc)} د.ع</td></tr>` : ''}<tr><th>التوصيل</th><td class="m">${o.pick ? 'استلام' : o.fee ? num(o.fee) + ' د.ع' : 'مجاني'}</td></tr>
      <tr class="pi-final"><th>المجموع النهائي</th><td class="m">${num(o.total)} د.ع</td></tr></table><div class="pi-foot">شكراً لتسوقكم من ${esc(p.name || '')}</div></div>`;
  document.body.classList.add('printing');
  let st = $('#pagesz'); if (!st) { st = document.createElement('style'); st.id = 'pagesz'; document.head.appendChild(st); } st.textContent = '@page{size:A4;margin:0}';
  setTimeout(() => window.print(), 80);
}
window.addEventListener('afterprint', () => document.body.classList.remove('printing'));

// ---------- account: balance and archive ----------
async function accountView() {
  $('#main').innerHTML = '<div class="empty">جاري التحميل…</div>';
  try {
    await refreshMe();
    const [c, s] = await Promise.all([api('GET', '/rep/orders?state=counted'), api('GET', '/rep/orders?state=settled')]);
    $('#main').innerHTML = `<div class="stats"><div class="stat big"><span>رصيدك الحالي (تم الحساب)</span><b>${fmt(balance)}</b><span>${c.orders.length} طلب</span></div>
      <div class="stat"><span>استلمته سابقاً</span><b>${fmt(s.settlements.reduce((a, x) => a + x.amount, 0))}</b><span>${s.settlements.length} محاسبة</span></div></div>
      <div class="panel"><h3 style="margin-top:0">طلبات تم حسابها (تنتظر المحاسبة)</h3>${c.orders.length ? `<table class="tbl"><tbody>${c.orders.map(o => `<tr><td>${o.id}</td><td>${esc(o.name)}</td><td>${fmt(o.total)}</td><td>ربحك: <b>${fmt(o.profit)}</b></td></tr>`).join('')}</tbody></table>` : '<div class="empty">لا يوجد</div>'}</div>
      <div class="panel" style="margin-top:12px"><h3 style="margin-top:0">الأرشيف</h3>${s.settlements.length ? s.settlements.map(x => `<details class="tcard"><summary><b>${new Date(x.created_at * 1000).toLocaleDateString('ar-IQ')}</b> — ${fmt(x.amount)} (${x.n} طلب)${x.note ? ' · ' + esc(x.note) : ''}</summary>
        <table class="tbl"><tbody>${s.orders.filter(o => o.settle === x.id).map(o => `<tr><td>${o.id}</td><td>${esc(o.name)}</td><td>${fmt(o.total)}</td><td>${fmt(o.profit)}</td></tr>`).join('')}</tbody></table></details>`).join('') : '<div class="empty">لا يوجد</div>'}</div>`;
  } catch (e) { $('#main').innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
}

// ---------- pages (name + logo) ----------
function resize(file, max) { return new Promise((res, rej) => { const img = new Image(); img.onload = () => { const s = Math.min(1, max / Math.max(img.width, img.height)); const c = document.createElement('canvas');
  c.width = Math.round(img.width * s); c.height = Math.round(img.height * s); const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
  c.toBlob(b => b ? res(b) : rej(new Error('تعذّر تجهيز الصورة')), 'image/jpeg', .85); }; img.onerror = () => rej(new Error('الصورة غير صالحة')); img.src = URL.createObjectURL(file); }); }
async function upload(file) { const b = await resize(file, 500); return (await api('POST', '/rep/images', undefined, b)).path; }
function pagesView() {
  $('#main').innerHTML = `<div class="panel" style="max-width:720px"><h3 style="margin-top:0">البيجات مالتك</h3><p style="color:var(--mut);margin-top:0">اسم البيج واللوكو يطلعون على فاتورة الزبون بدل روسم.</p>
    <div id="plist">${pages.map(p => `<div class="tcard" style="display:flex;gap:10px;align-items:center">${p.logo ? `<img src="${esc(p.logo)}" alt="" style="width:48px;height:48px;border-radius:50%;object-fit:cover">` : '<span class="noimg" style="width:48px;height:48px;border-radius:50%;background:#eee;display:inline-block"></span>'}
      <b style="flex:1">${esc(p.name)}${p.active ? '' : ' <small class="st st-rejected">موقوف</small>'}</b><button class="btn sm" data-pe="${p.id}">تعديل</button></div>`).join('') || '<div class="empty">ما عندك بيج بعد</div>'}</div>
    <button class="btn pri" id="padd" style="margin-top:10px">+ إضافة بيج</button></div>`;
  $('#padd').onclick = () => pageForm();
  document.querySelectorAll('[data-pe]').forEach(b => b.onclick = () => pageForm(pages.find(p => p.id === +b.dataset.pe)));
}
function pageForm(p) {
  let logo = p?.logo || null;
  modal(`<form id="pgf" class="form"><h3 style="margin:0">${p ? 'تعديل البيج' : 'بيج جديد'}</h3><label>اسم البيج<input name="name" required value="${esc(p?.name || '')}"></label>
    <label>اللوكو<input type="file" accept="image/*" id="plogo"></label><div id="pprev">${logo ? `<img src="${esc(logo)}" style="width:80px;height:80px;border-radius:50%;object-fit:cover">` : ''}</div>
    ${p ? `<label class="switch"><input type="checkbox" name="active"${p.active ? ' checked' : ''}> البيج فعّال</label>` : ''}
    <div class="err" id="pge"></div><div style="display:flex;gap:8px"><button class="btn pri">حفظ</button><button class="btn" type="button" data-close>إلغاء</button></div></form>`);
  $('#plogo').onchange = async e => { const f = e.target.files[0]; if (!f) return; $('#pge').textContent = 'جاري رفع اللوكو…';
    try { logo = await upload(f); $('#pprev').innerHTML = `<img src="${esc(logo)}" style="width:80px;height:80px;border-radius:50%;object-fit:cover">`; $('#pge').textContent = ''; } catch (x) { $('#pge').textContent = x.message; } };
  $('#pgf').onsubmit = async e => { e.preventDefault(); const f = e.target;
    try { const d = p ? await api('PATCH', '/rep/pages/' + p.id, { name: f.name.value, logo, active: f.active.checked }) : await api('POST', '/rep/pages', { name: f.name.value, logo });
      pages = d.pages; closeModal(); toast('تم الحفظ'); pagesView(); } catch (x) { $('#pge').textContent = x.message; } };
}
function settingsView() {
  $('#main').innerHTML = `<div class="panel" style="max-width:520px;display:grid;gap:10px"><div><b>${esc(me.name)}</b><div dir="ltr" style="color:var(--mut);text-align:end">${esc(me.username)}</div></div>
    <button class="btn" id="cpw">تغيير كلمة السر</button><button class="btn no" id="lo">تسجيل الخروج</button></div>`;
  $('#cpw').onclick = () => changePass(false); $('#lo').onclick = logout;
}
boot();
})();
