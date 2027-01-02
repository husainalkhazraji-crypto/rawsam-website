// Rawsam — point of sale (cashier), stock transfers, delegates management and activity log.
// Uses the helpers app.js shares on window.RS. Works offline: sales, repayments and cash movements are kept on
// this device and sent when the internet is back (each one has its own id, so nothing is counted twice).
(() => {
'use strict';
const R = () => window.RS;
const $ = s => document.querySelector(s);
const esc = s => R().esc(s);
const num = n => n == null ? '—' : Number(n).toLocaleString('en-US');
const fmt = n => n == null ? '—' : num(n) + ' د.ع';
const usd = n => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const lget = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const lset = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const newUid = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : Math.random().toString(36).slice(2) + Date.now().toString(36)).slice(0, 24);
const nowS = () => Math.floor(Date.now() / 1000);
const today = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
const BRN = { k: 'الكرادة', m: 'المنصور' };
const me = () => R().me();
const canPickBranch = () => me().branch === 'all';
let branch = null;
const getBranch = () => me().branch !== 'all' ? me().branch : (branch || lget('rs-pos-branch', 'k'));

// ---------- network: tell "no internet" apart from a refused request ----------
class NetErr extends Error {}
async function call(method, path, body) {
  const token = localStorage.getItem('rs-admin-token');
  let r;
  try { r = await fetch('/api' + path, { method, headers: { authorization: 'Bearer ' + token, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined }); }
  catch { throw new NetErr('لا يوجد اتصال بالإنترنت'); }
  let d = {}; try { d = await r.json(); } catch {}
  if (r.status === 401) { location.reload(); throw new Error('انتهت الجلسة'); }
  if (!r.ok) { const e = new Error(d.message || 'حدث خطأ'); e.code = d.error; e.status = r.status; throw e; }
  return d;
}

// ---------- offline queue ----------
const Q = 'rs-pos-queue', QF = 'rs-pos-failed';
let online = navigator.onLine, syncing = false;
function queue() { return lget(Q, []); }
function enqueue(item) { const q = queue(); q.push(item); lset(Q, q); badge(); }
async function sync() {
  if (syncing) return; syncing = true;
  try {
    let q = queue();
    while (q.length) {
      const it = q[0];
      try { await call('POST', it.path, it.body); setOnline(true); }
      catch (e) {
        if (e instanceof NetErr) { setOnline(false); break; }
        const f = lget(QF, []); f.push({ ...it, error: e.message, at: nowS() }); lset(QF, f); // refused: keep it aside for the owner to see
      }
      q = queue(); q.shift(); lset(Q, q);
    }
  } finally { syncing = false; badge(); }
}
function setOnline(v) { if (online !== v) { online = v; badge(); if (v) sync(); } }
window.addEventListener('online', () => { setOnline(true); sync(); });
window.addEventListener('offline', () => setOnline(false));
setInterval(() => { if (queue().length) sync(); }, 20000);
function badge() {
  const b = $('#posnet'); if (!b) return;
  const n = queue().length, f = lget(QF, []).length;
  b.className = 'posnet ' + (online ? (n ? 'wait' : 'on') : 'off');
  b.innerHTML = online ? (n ? `يرفع ${n} عملية…` : 'متصل') : `بدون اتصال${n ? ` · ${n} عملية محفوظة بالجهاز` : ''}`;
  if (f) b.innerHTML += ` · <button class="linkbtn" id="qfail">${f} عملية مرفوضة</button>`;
  $('#qfail') && ($('#qfail').onclick = showFailed);
}
function showFailed() {
  const f = lget(QF, []);
  R().modal(`<h3 style="margin-top:0">عمليات انحفظت بدون نت ورفضها السيرفر</h3><p style="color:var(--mut)">راجعها وسجّلها من جديد إذا لازم.</p>
    ${f.map(x => `<div class="panel" style="margin:6px 0"><b>${esc(x.label || x.path)}</b><div>${esc(x.error)}</div><small>${R().dt(x.at)}</small></div>`).join('')}
    <div style="display:flex;gap:8px"><button class="btn no" id="qclr">مسح القائمة</button><button class="btn" data-close>إغلاق</button></div>`);
  $('#qclr').onclick = () => { lset(QF, null); R().closeModal(); badge(); };
}

// ---------- products (kept on the device for offline selling) ----------
let prods = lget('rs-pos-products', { products: [], categories: [] });
async function loadProducts() {
  try { const d = await call('GET', '/pos/products'); prods = d; lset('rs-pos-products', d); setOnline(true); }
  catch (e) { if (e instanceof NetErr) setOnline(false); else R().toast(e.message); }
  return prods;
}
const stockOf = (st) => st ? st[getBranch()] : null;
const findCode = code => {
  for (const p of prods.products) {
    if (p.codes?.includes(code)) return { p, v: null };
    for (const v of p.variants || []) if (v.codes?.includes(code)) return { p, v };
  }
  return null;
};

// ---------- printing ----------
function printDoc(html, kind) {
  $('#invoice-print').innerHTML = html;
  document.body.classList.toggle('rcpt', kind === 'rcpt');
  document.body.classList.add('printing');
  let st = $('#pagesz'); if (!st) { st = document.createElement('style'); st.id = 'pagesz'; document.head.appendChild(st); }
  st.textContent = kind === 'rcpt' ? '@page{size:80mm auto;margin:0}' : '@page{size:A4;margin:0}';
  setTimeout(() => window.print(), 80);
}
const pdate = t => R().invDate(t);
function headHTML(b) {
  const i = R().BRI[b] || { name: '', addr: '', tel: '' };
  return `<table class="pi-head"><tr><td><div class="pi-co">روسم تاتو</div><div class="pi-sub">لمستلزمات التاتو</div><div class="pi-sub">${esc(i.name)} · ${esc(i.addr)}</div><div class="pi-sub" dir="ltr" style="text-align:end">${i.tel}</div></td>
    <td class="pi-logo"><img src="/img/logo-sm.png" alt=""></td></tr></table>`;
}
const foot = '<div class="pi-foot">شكراً لتسوقكم من روسم تاتو · rawsamtattoo.com · الكرادة 07702039791 · المنصور 07730017778</div>';
function saleHTML(s, kind, extra = {}) {
  const isRet = s.kind === 'return';
  const title = s.id ? `${isRet ? 'وصل مرتجع' : 'فاتورة'} رقم ${s.id}` : 'فاتورة (محفوظة بالجهاز، تُرفع عند رجوع النت)';
  const rows = s.items.map((i, n) => `<tr><td class="c">${n + 1}</td><td>${esc(i.name)}${i.variant ? ' — ' + esc(i.variant) : ''}</td><td class="c">${i.qty}</td><td class="m">${num(i.price)}</td><td class="m">${num(i.line)}</td></tr>`).join('');
  const dollars = s.cur === 'USD';
  const debtTot = extra.debt_total;
  return `<div class="pi pi-${kind}">${headHTML(s.branch)}
    <div class="pi-title"><span>${title}</span><span class="pi-date">${pdate(s.created_at)}</span></div>
    <table class="pi-grid pi-info">
      ${s.name || s.phone ? `<tr><th>الزبون</th><td>${esc(s.name || '')}</td><th>الهاتف</th><td dir="ltr" style="text-align:end">${esc(s.phone || '')}</td></tr>` : ''}
      <tr><th>الكاشير</th><td>${esc(s.staff_name || me().name)}</td><th>الفرع</th><td>${BRN[s.branch]}</td></tr>
      ${isRet ? `<tr><th>من فاتورة</th><td colspan="3">رقم ${s.ref_id}</td></tr>` : ''}
    </table>
    <table class="pi-grid pi-items"><thead><tr><th class="c">ت</th><th>المادة</th><th class="c">العدد</th><th class="m">السعر</th><th class="m">المجموع</th></tr></thead><tbody>${rows}</tbody></table>
    <table class="pi-grid pi-tot">
      ${isRet ? `<tr><th>قيمة المواد الراجعة</th><td class="m">${num(s.sub)} د.ع</td></tr>
        ${s.total !== s.sub ? `<tr><th>بعد خصم الفاتورة</th><td class="m">${num(s.total)} د.ع</td></tr>` : ''}
        ${s.debt ? `<tr><th>انخصم من الدين</th><td class="m">${num(-s.debt)} د.ع</td></tr>` : ''}
        <tr class="pi-final"><th>المبلغ المرجّع نقداً</th><td class="m">${dollars ? usd(-s.paid_cur) : num(-s.paid_iqd) + ' د.ع'}</td></tr>`
      : `<tr><th>المجموع</th><td class="m">${num(s.sub)} د.ع</td></tr>
        ${s.disc ? `<tr><th>الخصم</th><td class="m">− ${num(s.disc)} د.ع</td></tr>` : ''}
        <tr class="pi-final"><th>المطلوب</th><td class="m">${num(s.total)} د.ع</td></tr>
        ${dollars ? `<tr><th>بالدولار (سعر ${num(s.rate)})</th><td class="m">${usd(s.total / s.rate)}</td></tr>` : ''}
        <tr><th>المدفوع</th><td class="m">${dollars ? usd(s.paid_cur) : num(s.paid_iqd) + ' د.ع'}</td></tr>
        ${s.debt > 0 ? `<tr><th>الباقي على هذه الفاتورة</th><td class="m">${num(s.debt)} د.ع</td></tr>` : ''}`}
      ${debtTot ? `<tr class="pi-final"><th>مجموع الدين على الزبون</th><td class="m">${num(debtTot)} د.ع</td></tr>` : ''}
    </table>
    ${s.note ? `<div class="pi-note"><b>ملاحظة:</b> ${esc(s.note)}</div>` : ''}${foot}</div>`;
}
function payHTML(p, owed, kind) {
  return `<div class="pi pi-${kind}">${headHTML(p.branch)}
    <div class="pi-title"><span>${p.id ? 'وصل تسديد رقم ' + p.id : 'وصل تسديد (محفوظ بالجهاز)'}</span><span class="pi-date">${pdate(p.created_at)}</span></div>
    <table class="pi-grid pi-info"><tr><th>الزبون</th><td>${esc(p.name || '')}</td><th>الهاتف</th><td dir="ltr" style="text-align:end">${esc(p.phone)}</td></tr>
      <tr><th>الكاشير</th><td>${esc(p.staff_name || me().name)}</td><th>الفرع</th><td>${BRN[p.branch]}</td></tr></table>
    <table class="pi-grid pi-tot">
      <tr><th>الدين قبل التسديد</th><td class="m">${num(p.before_iqd)} د.ع</td></tr>
      <tr><th>المبلغ المسدّد</th><td class="m">${p.cur === 'USD' ? usd(p.amount_cur) + ` (= ${num(p.amount_iqd)} د.ع)` : num(p.amount_iqd) + ' د.ع'}</td></tr>
      <tr class="pi-final"><th>الباقي عليه</th><td class="m">${num(owed)} د.ع</td></tr></table>${foot}</div>`;
}
const printKind = () => lget('rs-pos-print', 'rcpt');

// ---------- the POS page ----------
let sub = 'sell';
function view(s) {
  if (s) sub = s;
  const m = $('#main');
  const tabs = [['sell', 'بيع'], ['sales', 'الفواتير والمرتجع'], ['debts', 'الديون (آجل)'], ['box', 'الصندوق'], ['transfers', 'نقل مواد بين الفرعين']];
  m.innerHTML = `<div class="bar posbar"><div class="chips">${tabs.map(([k, t]) => `<button class="chip${sub === k ? ' on' : ''}" data-ps="${k}">${t}</button>`).join('')}</div>
    <div style="display:flex;gap:8px;align-items:center;margin-inline-start:auto">${canPickBranch() ? `<select id="posbr" style="width:auto">${Object.entries(BRN).map(([k, n]) => `<option value="${k}"${getBranch() === k ? ' selected' : ''}>فرع ${n}</option>`).join('')}</select>` : `<b>فرع ${BRN[getBranch()]}</b>`}
    <span id="posnet" class="posnet"></span></div></div><div id="posv"></div>`;
  m.querySelectorAll('[data-ps]').forEach(b => b.onclick = () => view(b.dataset.ps));
  $('#posbr') && ($('#posbr').onchange = e => { branch = e.target.value; lset('rs-pos-branch', branch); view(); });
  badge(); if (queue().length) sync();
  ({ sell: sellView, sales: salesView, debts: debtsView, box: boxView, transfers: transfersView })[sub]();
}

// ----- sell -----
let cart = lget('rs-pos-cart', []), cust = { phone: '', name: '', info: null }, pcat = '', pq = '';
const saveCart = () => lset('rs-pos-cart', cart);
async function sellView() {
  $('#posv').innerHTML = `<div class="pos">
    <section class="pos-left"><div class="bar" style="margin:0 0 8px"><input id="pq" type="search" placeholder="ابحث باسم المادة… أو امسح الباركود" value="${esc(pq)}" autocomplete="off"></div>
      <div class="chips" id="pcats" style="margin-bottom:8px"></div><div class="pgrid" id="pgrid"><div class="empty">جاري التحميل…</div></div></section>
    <section class="pos-right panel" id="cartbox"></section></div>`;
  let t; $('#pq').oninput = e => { clearTimeout(t); t = setTimeout(() => { pq = e.target.value.trim(); renderGrid(); }, 120); };
  $('#pq').onkeydown = e => { if (e.key !== 'Enter') return; e.preventDefault();
    const code = e.target.value.trim(); const f = code && findCode(code);
    if (f) { addLine(f.p, f.v); e.target.value = ''; pq = ''; renderGrid(); return; }
    const list = filtered(); if (list.length === 1) { pick(list[0]); e.target.value = ''; pq = ''; renderGrid(); } };
  renderCart(); if (prods.products.length) renderGrid();
  await loadProducts(); renderGrid(); renderCart();
  setTimeout(() => $('#pq')?.focus(), 50);
}
function filtered() {
  let l = prods.products;
  if (pcat) l = l.filter(p => p.cat === pcat);
  if (pq) { const q = pq.toLowerCase(); l = l.filter(p => (p.name + ' ' + (p.variants || []).map(v => v.n).join(' ')).toLowerCase().includes(q)); }
  return l;
}
function renderGrid() {
  const g = $('#pgrid'); if (!g) return;
  $('#pcats').innerHTML = [['', 'الكل'], ...prods.categories.map(c => [c.id, c.ar])].map(([k, n]) => `<button class="chip${pcat === k ? ' on' : ''}" data-pc="${k}">${esc(n)}</button>`).join('');
  $('#pcats').querySelectorAll('[data-pc]').forEach(b => b.onclick = () => { pcat = b.dataset.pc; renderGrid(); });
  const list = filtered();
  g.innerHTML = list.length ? list.map(p => {
    const st = p.variants ? null : stockOf(p.stock);
    const pr = p.variants ? (() => { const ps = p.variants.map(v => v.price).filter(Boolean); return ps.length ? 'من ' + num(Math.min(...ps)) : 'حسب النوع'; })() : p.price ? num(p.price) : 'بدون سعر';
    return `<button class="pcard" data-pid="${esc(p.id)}">${p.img ? `<img src="${esc(p.img)}" alt="" loading="lazy">` : '<span class="noimg"></span>'}<b>${esc(p.name)}</b>
      <span class="pp">${pr}</span>${st != null ? `<span class="ps${st <= 0 ? ' out' : st < 10 ? ' low' : ''}">بالفرع: ${st}</span>` : p.variants ? `<span class="ps">${p.variants.length} نوع</span>` : ''}</button>`;
  }).join('') : '<div class="empty">لا توجد مواد</div>';
  g.querySelectorAll('[data-pid]').forEach(b => b.onclick = () => pick(prods.products.find(p => p.id === b.dataset.pid)));
}
function pick(p) {
  if (!p.variants) return addLine(p, null);
  R().modal(`<h3 style="margin-top:0">${esc(p.name)}</h3><input id="vq" type="search" placeholder="ابحث عن النوع…" style="margin-bottom:8px"><div class="vlist" id="vlist"></div>
    <div style="margin-top:10px"><button class="btn" data-close>إغلاق</button></div>`);
  const draw = q => { $('#vlist').innerHTML = p.variants.filter(v => !q || v.n.toLowerCase().includes(q)).map((v, i) => { const st = stockOf(v.stock);
    return `<button class="vrow" data-vi="${p.variants.indexOf(v)}"><span>${esc(v.n)}</span><span>${v.price ? num(v.price) : 'بدون سعر'}${st != null ? ` · <b class="${st <= 0 ? 'out' : ''}">${st}</b>` : ''}</span></button>`; }).join('');
    $('#vlist').querySelectorAll('[data-vi]').forEach(b => b.onclick = () => { addLine(p, p.variants[+b.dataset.vi]); R().closeModal(); }); };
  draw(''); $('#vq').oninput = e => draw(e.target.value.trim().toLowerCase()); $('#vq').focus();
}
function addLine(p, v) {
  const key = p.id + '\u0001' + (v ? v.n : '');
  const ex = cart.find(l => l.key === key);
  if (ex) ex.qty++;
  else cart.push({ key, id: p.id, variant: v ? v.n : '', name: p.name, price: v ? v.price : p.price, fixed: !!(v ? v.price : p.price), qty: 1 });
  saveCart(); renderCart(); R().toast('انضاف: ' + p.name + (v ? ' — ' + v.n : ''));
}
function totals() {
  const sub = cart.reduce((a, l) => a + (l.price || 0) * l.qty, 0);
  const disc = Math.min(sub, Math.max(0, Math.round(+($('#pdisc')?.value || 0)) || 0));
  return { sub, disc, total: sub - disc };
}
function renderCart() {
  const box = $('#cartbox'); if (!box) return;
  const cur = lget('rs-pos-cur', 'IQD'), rate = lget('rs-pos-rate', '');
  box.innerHTML = `<h3 style="margin:0 0 8px">الفاتورة</h3>
    <div class="clines">${cart.length ? cart.map((l, i) => `<div class="cline"><div class="cn"><b>${esc(l.name)}</b>${l.variant ? `<small>${esc(l.variant)}</small>` : ''}</div>
      <div class="cq"><button class="qb" data-dec="${i}">−</button><input type="number" min="1" inputmode="numeric" value="${l.qty}" data-q="${i}"><button class="qb" data-inc="${i}">+</button></div>
      <div class="cp">${l.fixed ? num(l.price) : `<input type="number" min="1" inputmode="numeric" placeholder="السعر" value="${l.price || ''}" data-pr="${i}" class="prin">`}</div>
      <div class="ct">${l.price ? num(l.price * l.qty) : '—'}</div><button class="qb x" data-rm="${i}" aria-label="حذف">✕</button></div>`).join('') : '<div class="empty" style="padding:20px">اختر المواد من القائمة</div>'}</div>
    <div class="grid2" style="margin-top:10px"><label>رقم الزبون <small>(اختياري، ضروري للآجل)</small><input id="pphone" inputmode="numeric" dir="ltr" maxlength="11" value="${esc(cust.phone)}" placeholder="07xxxxxxxxx"></label>
      <label>اسم الزبون<input id="pname" value="${esc(cust.name)}"></label></div>
    <div id="pcust" class="pcust"></div>
    <div class="grid2"><label>خصم <small>(بالدينار)</small><input id="pdisc" type="number" min="0" inputmode="numeric" placeholder="0"></label>
      <label>العملة<div class="seg"><button type="button" class="${cur === 'IQD' ? 'on' : ''}" data-cur="IQD">دينار</button><button type="button" class="${cur === 'USD' ? 'on' : ''}" data-cur="USD">دولار</button></div></label></div>
    <div class="grid2 ${cur === 'USD' ? '' : 'hide'}" id="usdrow"><label>سعر الصرف <small>(دينار لكل 1$)</small><input id="prate" type="number" min="100" inputmode="numeric" value="${esc(rate)}" placeholder="1500"></label><div class="usdv" id="usdv"></div></div>
    <div class="ptot" id="ptot"></div>
    <div class="grid2"><label>المبلغ المدفوع <small id="paidcur">(${cur === 'USD' ? 'دولار' : 'دينار'})</small><input id="ppaid" type="number" min="0" step="any" inputmode="decimal" placeholder="كامل المبلغ"></label>
      <label>ملاحظة<input id="pnote" maxlength="300"></label></div>
    <div id="pdebt" class="pdebt"></div>
    <div class="row" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><button class="btn pri" id="psell" style="flex:1">بيع وطباعة</button>
      <select id="pkind" style="width:auto"><option value="rcpt"${printKind() === 'rcpt' ? ' selected' : ''}>إيصال 80 ملم</option><option value="a4"${printKind() === 'a4' ? ' selected' : ''}>ورقة A4</option><option value="none"${printKind() === 'none' ? ' selected' : ''}>بدون طباعة</option></select>
      ${cart.length ? '<button class="btn no sm" id="pclear">تفريغ</button>' : ''}</div>`;
  const upd = () => {
    const t = totals(), c = lget('rs-pos-cur', 'IQD'), r = +$('#prate').value;
    $('#ptot').innerHTML = `<div><span>المجموع</span><b>${fmt(t.sub)}</b></div>${t.disc ? `<div><span>الخصم</span><b>− ${fmt(t.disc)}</b></div>` : ''}<div class="big"><span>المطلوب</span><b>${fmt(t.total)}</b></div>`;
    $('#usdv').innerHTML = c === 'USD' && r >= 100 ? `= <b>${usd(t.total / r)}</b>` : '';
    const paidRaw = $('#ppaid').value.trim();
    const paidIqd = paidRaw === '' ? t.total : c === 'USD' ? Math.round(+paidRaw * (r || 0)) : Math.round(+paidRaw);
    const rest = t.total - paidIqd;
    $('#pdebt').innerHTML = rest > 0 ? `<b>بالآجل:</b> يبقى على الزبون ${fmt(rest)}` : rest < 0 ? `<b>الباقي للزبون (خردة):</b> ${c === 'USD' ? usd(-rest / r) : fmt(-rest)}` : '';
    $('#pdebt').className = 'pdebt' + (rest > 0 ? ' on' : rest < 0 ? ' chg' : '');
  };
  box.querySelectorAll('[data-dec]').forEach(b => b.onclick = () => { const l = cart[+b.dataset.dec]; l.qty = Math.max(1, l.qty - 1); saveCart(); renderCart(); });
  box.querySelectorAll('[data-inc]').forEach(b => b.onclick = () => { cart[+b.dataset.inc].qty++; saveCart(); renderCart(); });
  box.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { cart.splice(+b.dataset.rm, 1); saveCart(); renderCart(); });
  // re-draw after the current event, so a change fired by leaving the field never collides with a click
  box.querySelectorAll('[data-q]').forEach(i => i.onchange = () => { cart[+i.dataset.q].qty = Math.max(1, Math.floor(+i.value) || 1); saveCart(); setTimeout(renderCart); });
  box.querySelectorAll('[data-pr]').forEach(i => i.onchange = () => { cart[+i.dataset.pr].price = Math.max(0, Math.round(+i.value)) || null; saveCart(); setTimeout(renderCart); });
  box.querySelectorAll('[data-cur]').forEach(b => b.onclick = () => { lset('rs-pos-cur', b.dataset.cur); renderCart(); });
  $('#prate').oninput = () => { lset('rs-pos-rate', $('#prate').value); upd(); };
  ['#pdisc', '#ppaid'].forEach(s => $(s).oninput = upd);
  $('#pname').oninput = e => { cust.name = e.target.value; };
  $('#pphone').oninput = e => { cust.phone = e.target.value.replace(/\D/g, ''); cust.info = null; $('#pcust').innerHTML = ''; if (cust.phone.length === 11) lookup(); };
  $('#pkind').onchange = e => lset('rs-pos-print', e.target.value);
  $('#pclear') && ($('#pclear').onclick = () => { if (confirm('تفرّغ الفاتورة؟')) { cart = []; cust = { phone: '', name: '', info: null }; saveCart(); renderCart(); } });
  $('#psell').onclick = () => sell(false);
  if (cust.info) showCust();
  upd();
}
async function lookup() {
  try { cust.info = await call('GET', '/pos/customer/' + cust.phone); if (!cust.name && cust.info.name) { cust.name = cust.info.name; $('#pname').value = cust.name; } showCust(); }
  catch { /* offline: fine, the name can be typed */ }
}
function showCust() {
  const i = cust.info; if (!i || !$('#pcust')) return;
  $('#pcust').innerHTML = `${i.account ? `<span class="st st-delivered">عنده حساب بالتطبيق: ${esc(i.account.name)}</span> <small>الفاتورة تنسجل بحسابه</small>` : '<span class="st">ما عنده حساب بالتطبيق</span>'}
    ${i.debt > 0 ? ` <span class="st st-rejected">عليه دين ${fmt(i.debt)}</span>` : ''}`;
}
async function sell(force) {
  if (!cart.length) return R().toast('الفاتورة فارغة');
  const miss = cart.find(l => !l.price); if (miss) return R().toast('اكتب سعر: ' + miss.name);
  const t = totals(), curr = lget('rs-pos-cur', 'IQD'), rate = +$('#prate').value;
  if (curr === 'USD' && !(rate >= 100)) return R().toast('اكتب سعر صرف الدولار');
  const paidRaw = $('#ppaid').value.trim();
  const body = { uid: newUid(), branch: getBranch(), phone: cust.phone || undefined, name: $('#pname').value.trim() || undefined, items: cart.map(l => ({ id: l.id, variant: l.variant, qty: l.qty, price: l.price })),
    disc: t.disc, cur: curr, rate: curr === 'USD' ? rate : undefined, paid: paidRaw === '' ? undefined : +paidRaw, note: $('#pnote').value.trim() || undefined, force: force || undefined, created_at: nowS() };
  const paidIqd = paidRaw === '' ? t.total : curr === 'USD' ? Math.round(+paidRaw * rate) : Math.round(+paidRaw);
  if (t.total - paidIqd > 0 && (!body.phone || body.phone.length !== 11 || !body.name)) return R().toast('البيع بالآجل يحتاج اسم الزبون ورقمه');
  const kind = $('#pkind').value; lset('rs-pos-print', kind);
  $('#psell').disabled = true;
  let sale, debtTotal;
  try { const d = await call('POST', '/pos/sales', body); sale = d.sale; debtTotal = d.debt_total; setOnline(true); }
  catch (e) {
    $('#psell') && ($('#psell').disabled = false);
    if (e instanceof NetErr) {
      // no internet: keep the sale on this device, print it, send it later
      setOnline(false); body.offline = true;
      enqueue({ path: '/pos/sales', body, label: `بيع ${fmt(t.total)} — ${new Date().toLocaleString('ar-IQ')}` });
      sale = { ...body, id: null, kind: 'sale', staff_name: me().name, items: cart.map(l => ({ ...l, line: l.price * l.qty })), sub: t.sub, total: t.total, rate: rate || 1,
        paid_cur: paidRaw === '' ? (curr === 'USD' ? t.total / rate : t.total) : +paidRaw, paid_iqd: Math.min(paidIqd, t.total), debt: Math.max(0, t.total - paidIqd) };
      for (const l of cart) { const p = prods.products.find(x => x.id === l.id); const st = l.variant ? p?.variants?.find(v => v.n === l.variant)?.stock : p?.stock; if (st) st[getBranch()] -= l.qty; }
      lset('rs-pos-products', prods);
      R().toast('انحفظت الفاتورة بالجهاز وراح ترتفع من يرجع النت');
    } else if (e.code === 'stock') {
      if (confirm(e.message + '\n\nتبيع رغم ذلك؟ (يصير العدد بالسالب لحد ما تصحّحه)')) return sell(true);
      return;
    } else return R().toast(e.message);
  }
  if (kind !== 'none') printDoc(saleHTML(sale, kind, { debt_total: debtTotal }), kind);
  if (sale.id) R().toast(`تم البيع · فاتورة رقم ${sale.id}`);
  cart = []; cust = { phone: '', name: '', info: null }; saveCart();
  if (online) loadProducts().then(renderGrid);
  renderCart(); renderGrid(); $('#pq')?.focus();
}

// ----- sales list, reprint, returns -----
let sday = today(), sq = '';
async function salesView() {
  $('#posv').innerHTML = `<div class="bar"><input id="sq" type="search" placeholder="رقم الفاتورة، رقم الزبون أو اسمه…" value="${esc(sq)}" style="max-width:320px"><input id="sday" type="date" value="${sday}" style="width:auto"><button class="chip" id="sdebt">الآجل فقط</button></div><div id="slist" class="empty">جاري التحميل…</div>`;
  let t; $('#sq').oninput = e => { clearTimeout(t); t = setTimeout(() => { sq = e.target.value.trim(); load(); }, 300); };
  $('#sday').onchange = e => { sday = e.target.value; load(); };
  let onlyDebt = false; $('#sdebt').onclick = e => { onlyDebt = !onlyDebt; e.target.classList.toggle('on', onlyDebt); load(); };
  async function load() {
    try {
      const d = await call('GET', `/pos/sales?branch=${getBranch()}&day=${sday}${sq ? '&q=' + encodeURIComponent(sq) : ''}${onlyDebt ? '&debt=1' : ''}`);
      const l = d.sales;
      const tot = l.filter(x => x.kind === 'sale').reduce((a, x) => a + x.total, 0), ret = l.filter(x => x.kind === 'return').reduce((a, x) => a + x.total, 0);
      $('#slist').outerHTML = `<div id="slist">${!sq ? `<div class="stats"><div class="stat"><span>مبيعات</span><b>${fmt(tot)}</b><span>${l.filter(x => x.kind === 'sale').length} فاتورة</span></div><div class="stat"><span>مرتجع</span><b>${fmt(ret)}</b></div></div>` : ''}
        ${l.length ? `<table class="tbl"><thead><tr><th>رقم</th><th>الوقت</th><th>الزبون</th><th>المبلغ</th><th>الدفع</th><th>الكاشير</th><th></th></tr></thead><tbody>${l.map(x => `<tr class="${x.kind === 'return' ? 'srow-low' : ''}">
          <td><b>${x.id}</b>${x.kind === 'return' ? ' <span class="st st-rejected">مرتجع</span>' : ''}${x.offline ? ' <small title="انعملت بدون نت">📴</small>' : ''}</td><td>${R().dt(x.created_at)}</td>
          <td>${esc(x.name || '')} <span dir="ltr">${esc(x.phone || '')}</span></td><td>${fmt(x.total)}</td>
          <td>${x.kind === 'return' ? 'رجّعنا ' + (x.cur === 'USD' ? usd(-x.paid_cur) : fmt(-x.paid_iqd)) : x.debt > 0 ? `<span class="st st-rejected">آجل ${fmt(x.debt)}</span>` : x.cur === 'USD' ? usd(x.paid_cur) : 'نقد'}</td>
          <td>${esc(x.staff_name)} · ${BRN[x.branch]}</td><td><button class="btn sm" data-sid="${x.id}">فتح</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">لا توجد فواتير</div>'}</div>`;
      document.querySelectorAll('[data-sid]').forEach(b => b.onclick = () => openSale(+b.dataset.sid));
    } catch (e) { $('#slist').textContent = e instanceof NetErr ? 'الفواتير تحتاج اتصال بالإنترنت' : e.message; }
  }
  load();
}
async function openSale(id) {
  let d; try { d = await call('GET', '/pos/sales/' + id); } catch (e) { return R().toast(e.message); }
  const s = d.sale;
  const canRet = s.kind === 'sale' && s.items.some((l, i) => l.qty - (d.returned[i] || 0) > 0);
  R().modal(`<h3 style="margin-top:0">${s.kind === 'return' ? 'مرتجع' : 'فاتورة'} رقم ${s.id} <small style="color:var(--mut)">${R().dt(s.created_at)} · ${BRN[s.branch]} · ${esc(s.staff_name)}</small></h3>
    ${s.name || s.phone ? `<div>${esc(s.name || '')} <span dir="ltr">${esc(s.phone || '')}</span></div>` : ''}
    <table class="tbl"><thead><tr><th>المادة</th><th>العدد</th><th>السعر</th><th>المجموع</th>${canRet ? '<th>يرجع</th>' : ''}</tr></thead><tbody>${s.items.map((l, i) => { const left = l.qty - (d.returned[i] || 0);
      return `<tr><td>${esc(l.name)}${l.variant ? ' — ' + esc(l.variant) : ''}${d.returned[i] ? ` <small class="st st-rejected">رجع ${d.returned[i]}</small>` : ''}</td><td>${l.qty}</td><td>${num(l.price)}</td><td>${num(l.line)}</td>
      ${canRet ? `<td>${left > 0 ? `<input type="number" min="0" max="${left}" value="0" data-ri="${i}" style="width:80px">` : '—'}</td>` : ''}</tr>`; }).join('')}</tbody></table>
    <div class="ptot"><div><span>المجموع</span><b>${fmt(s.sub)}</b></div>${s.disc ? `<div><span>الخصم</span><b>− ${fmt(s.disc)}</b></div>` : ''}<div class="big"><span>${s.kind === 'return' ? 'قيمة المرتجع' : 'المطلوب'}</span><b>${fmt(s.total)}</b></div>
      ${s.debt > 0 ? `<div><span>بالآجل</span><b>${fmt(s.debt)}</b></div>` : ''}${d.debt_total > 0 ? `<div><span>مجموع دين الزبون الآن</span><b>${fmt(d.debt_total)}</b></div>` : ''}</div>
    ${d.returns.length ? `<div class="hist">${d.returns.map(r => `<div>مرتجع رقم ${r.id} — ${fmt(r.total)} — ${R().dt(r.created_at)} · ${esc(r.staff_name)}</div>`).join('')}</div>` : ''}
    ${canRet ? `<label>سبب الإرجاع<input id="rnote" maxlength="300"></label>` : ''}
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px"><button class="btn" id="rp80">طباعة إيصال</button><button class="btn" id="rpa4">طباعة A4</button>${canRet ? '<button class="btn no" id="rdo">تسجيل المرتجع</button>' : ''}<button class="btn" data-close>إغلاق</button></div>`);
  $('#rp80').onclick = () => printDoc(saleHTML(s, 'rcpt', { debt_total: d.debt_total }), 'rcpt');
  $('#rpa4').onclick = () => printDoc(saleHTML(s, 'a4', { debt_total: d.debt_total }), 'a4');
  $('#rdo') && ($('#rdo').onclick = async () => {
    const lines = [...document.querySelectorAll('[data-ri]')].map(i => ({ idx: +i.dataset.ri, qty: Math.floor(+i.value) || 0 })).filter(x => x.qty > 0);
    if (!lines.length) return R().toast('اكتب عدد المواد الراجعة');
    if (!confirm('تسجّل المرتجع وترجّع المبلغ نقداً؟')) return;
    try { const r = await call('POST', '/pos/returns', { uid: newUid(), branch: getBranch(), sale_id: s.id, lines, note: $('#rnote').value.trim() || undefined });
      R().closeModal(); R().toast(`تم المرتجع رقم ${r.ret.id}`); printDoc(saleHTML(r.ret, printKind() === 'a4' ? 'a4' : 'rcpt', { debt_total: r.debt_total }), printKind() === 'a4' ? 'a4' : 'rcpt'); salesView(); }
    catch (e) { R().toast(e instanceof NetErr ? 'المرتجع يحتاج اتصال بالإنترنت' : e.message); }
  });
}

// ----- debts -----
async function debtsView() {
  $('#posv').innerHTML = `<div class="bar"><input id="dq" type="search" placeholder="ابحث بالرقم أو الاسم…" style="max-width:300px"><span id="dtot" style="color:var(--mut)"></span></div><div id="dlist" class="empty">جاري التحميل…</div>`;
  let t; $('#dq').oninput = e => { clearTimeout(t); t = setTimeout(() => load(e.target.value.trim()), 300); };
  async function load(q = '') {
    try { const d = await call('GET', '/pos/debts' + (q ? '?q=' + encodeURIComponent(q) : ''));
      $('#dtot').textContent = `مجموع الديون: ${fmt(d.total)} · ${d.debts.length} زبون`;
      $('#dlist').outerHTML = d.debts.length ? `<table class="tbl" id="dlist"><thead><tr><th>الزبون</th><th>الرقم</th><th>عليه</th><th>آخر حركة</th><th></th></tr></thead><tbody>${d.debts.map(x => `<tr>
        <td>${esc(x.name || '')}</td><td dir="ltr">${esc(x.phone)}</td><td><b>${fmt(x.owed)}</b></td><td>${R().ago(x.last)}</td><td><button class="btn sm pri" data-dp="${esc(x.phone)}">تسديد / كشف</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty" id="dlist">ماكو ديون 👍</div>';
      document.querySelectorAll('[data-dp]').forEach(b => b.onclick = () => openDebt(b.dataset.dp));
    } catch (e) { $('#dlist').textContent = e instanceof NetErr ? 'الديون تحتاج اتصال بالإنترنت' : e.message; }
  }
  load();
}
async function openDebt(phone) {
  let d; try { d = await call('GET', '/pos/debts/' + phone); } catch (e) { return R().toast(e.message); }
  const L = { sale: 'فاتورة آجل', return: 'مرتجع (انخصم من الدين)', pay: 'تسديد' };
  R().modal(`<h3 style="margin-top:0">${esc(d.name)} <span dir="ltr" style="color:var(--mut)">${esc(phone)}</span></h3>
    <div class="ptot"><div class="big"><span>عليه الآن</span><b>${fmt(d.owed)}</b></div></div>
    ${d.owed > 0 ? `<div class="grid2"><label>المبلغ المسدّد<input id="pyamt" type="number" min="0" step="any" inputmode="decimal"></label>
      <label>العملة<div class="seg"><button type="button" class="on" data-pc="IQD">دينار</button><button type="button" data-pc="USD">دولار</button></div></label></div>
      <div class="grid2 hide" id="pyusd"><label>سعر الصرف<input id="pyrate" type="number" value="${esc(lget('rs-pos-rate', ''))}"></label><div></div></div>
      <div style="display:flex;gap:8px;margin:8px 0"><button class="btn pri" id="pydo">تسجيل التسديد وطباعة الوصل</button><button class="btn sm" id="pyall">كامل الدين</button></div>` : ''}
    <h4>كشف الحساب</h4><table class="tbl"><thead><tr><th>التاريخ</th><th>الحركة</th><th>المبلغ</th><th>الرصيد بعدها</th></tr></thead><tbody>${d.moves.map(m => `<tr><td>${R().dt(m.t)}</td>
      <td>${L[m.kind]} ${m.kind === 'pay' ? 'رقم ' + m.id : 'رقم ' + m.id} · ${BRN[m.branch]}</td><td>${m.amount > 0 ? '+' : '−'} ${num(Math.abs(m.amount))}${m.cur === 'USD' ? ` (${usd(m.amount_cur)})` : ''}</td><td>${num(m.after)}</td></tr>`).join('')}</tbody></table>
    <button class="btn" data-close style="margin-top:8px">إغلاق</button>`);
  let pc = 'IQD';
  document.querySelectorAll('[data-pc]').forEach(b => b.onclick = () => { pc = b.dataset.pc; document.querySelectorAll('[data-pc]').forEach(x => x.classList.toggle('on', x === b)); $('#pyusd').classList.toggle('hide', pc !== 'USD'); });
  $('#pyall') && ($('#pyall').onclick = () => { $('#pyamt').value = pc === 'USD' ? (d.owed / (+$('#pyrate').value || 1)).toFixed(2) : d.owed; });
  $('#pydo') && ($('#pydo').onclick = async () => {
    const amount = +$('#pyamt').value; if (!(amount > 0)) return R().toast('اكتب المبلغ');
    const rate = +$('#pyrate').value; if (pc === 'USD' && !(rate >= 100)) return R().toast('اكتب سعر الصرف');
    const body = { uid: newUid(), branch: getBranch(), phone, amount, cur: pc, rate: pc === 'USD' ? rate : undefined, created_at: nowS() };
    try { const r = await call('POST', '/pos/payments', body); R().closeModal(); R().toast('تم التسديد'); printDoc(payHTML(r.payment, r.owed, printKind() === 'a4' ? 'a4' : 'rcpt'), printKind() === 'a4' ? 'a4' : 'rcpt'); debtsView(); }
    catch (e) {
      if (!(e instanceof NetErr)) return R().toast(e.message);
      body.offline = true; enqueue({ path: '/pos/payments', body, label: `تسديد ${phone} ${amount}` });
      const iqd = pc === 'USD' ? Math.round(amount * rate) : amount;
      printDoc(payHTML({ ...body, id: null, name: d.name, amount_cur: amount, amount_iqd: iqd, before_iqd: d.owed, staff_name: me().name }, d.owed - iqd, 'rcpt'), 'rcpt');
      R().closeModal(); R().toast('انحفظ التسديد بالجهاز وراح يرتفع من يرجع النت');
    }
  });
}

// ----- the cash box -----
async function boxView(day) {
  day = day || today();
  $('#posv').innerHTML = '<div class="empty">جاري التحميل…</div>';
  let d; try { d = await call('GET', `/pos/day?branch=${getBranch()}&day=${day}`); }
  catch (e) { $('#posv').innerHTML = `<div class="empty">${e instanceof NetErr ? 'الصندوق يحتاج اتصال بالإنترنت' : esc(e.message)}</div>`; return; }
  let moves = { cash: [], payments: [] }; try { moves = await call('GET', `/pos/cash?branch=${getBranch()}&day=${day}`); } catch {}
  const x = d.day, closed = !!x.closed_at, isToday = day === today();
  $('#posv').innerHTML = `<div class="bar"><b>صندوق فرع ${BRN[getBranch()]}</b><input type="date" id="bday" value="${day}" style="width:auto">${closed ? `<span class="st st-delivered">مسدود · ${esc(x.closed_by)} · ${R().dt(x.closed_at)}</span>` : '<span class="st st-out">مفتوح</span>'}</div>
    <div class="stats">
      <div class="stat"><span>فكّة بداية اليوم</span><b>${fmt(x.opening_iqd)}</b>${x.opening_usd ? `<span>${usd(x.opening_usd)}</span>` : ''}${!closed && isToday ? '<button class="linkbtn" id="bopen">تعديل</button>' : ''}</div>
      <div class="stat"><span>المبيعات</span><b>${fmt(d.sales.total)}</b><span>${d.sales.n} فاتورة${d.sales.disc ? ' · خصم ' + num(d.sales.disc) : ''}</span></div>
      <div class="stat"><span>منها بالآجل</span><b>${fmt(d.sales.debt)}</b></div>
      <div class="stat"><span>تسديد ديون</span><b>${fmt(d.payments.iqd)}</b><span>${d.payments.n} وصل</span></div>
      <div class="stat"><span>المرتجع</span><b>${fmt(d.returns.total)}</b><span>نقداً ${num(d.returns.cash_iqd)}${d.returns.debt_cut ? ' · من الدين ' + num(d.returns.debt_cut) : ''}</span></div>
      <div class="stat"><span>مصروف / سحب</span><b>${fmt(d.cash_out.iqd)}</b>${d.cash_out.usd ? `<span>${usd(d.cash_out.usd)}</span>` : ''}</div>
      <div class="stat"><span>إيداع</span><b>${fmt(d.cash_in.iqd)}</b>${d.cash_in.usd ? `<span>${usd(d.cash_in.usd)}</span>` : ''}</div>
      <div class="stat big"><span>المفروض بالدرج</span><b>${fmt(d.expected_iqd)}</b><span>${usd(d.expected_usd)}</span></div>
    </div>
    ${closed ? `<div class="panel"><h3 style="margin-top:0">التقفيل</h3><div class="ptot">
        <div><span>الموجود (دينار)</span><b>${fmt(x.counted_iqd)}</b></div><div><span>الفرق</span><b class="${x.counted_iqd - x.expected_iqd < 0 ? 'neg' : ''}">${fmt(x.counted_iqd - x.expected_iqd)}</b></div>
        <div><span>الموجود (دولار)</span><b>${usd(x.counted_usd)}</b></div><div><span>الفرق</span><b>${usd(x.counted_usd - x.expected_usd)}</b></div>
        <div><span>فكّة لباچر</span><b>${fmt(x.next_iqd)} ${x.next_usd ? '· ' + usd(x.next_usd) : ''}</b></div></div>${x.note ? `<div class="cnote">${esc(x.note)}</div>` : ''}
        ${isToday || me().role === 'owner' ? '<button class="btn" id="breopen">فتح الصندوق من جديد</button>' : ''}</div>`
    : `<div class="grid2">
      <div class="panel"><h3 style="margin-top:0">حركة نقدية</h3><div class="grid2"><label>النوع<select id="ckind"><option value="out">مصروف / سحب من الدرج</option><option value="in">إيداع بالدرج</option></select></label>
        <label>العملة<select id="ccur"><option value="IQD">دينار</option><option value="USD">دولار</option></select></label></div>
        <div class="grid2"><label>المبلغ<input id="camt" type="number" min="0" step="any" inputmode="decimal"></label><label>السبب<input id="cnote" placeholder="مثلاً: تسليم للمدير، أجور نقل"></label></div>
        <button class="btn" id="cdo">تسجيل</button></div>
      <div class="panel"><h3 style="margin-top:0">تقفيل الصندوق</h3><p style="color:var(--mut);margin:0 0 8px;font-size:14px">اعدّ الفلوس الموجودة بالدرج واكتبها، وحدد الفكّة اللي تبقى لباچر.</p>
        <div class="grid2"><label>الموجود بالدرج (دينار)<input id="kiqd" type="number" min="0" inputmode="numeric"></label><label>الموجود (دولار)<input id="kusd" type="number" min="0" step="any" value="0"></label></div>
        <div class="grid2"><label>فكّة لباچر (دينار)<input id="niqd" type="number" min="0" inputmode="numeric" value="${x.opening_iqd}"></label><label>فكّة لباچر (دولار)<input id="nusd" type="number" min="0" step="any" value="0"></label></div>
        <label>ملاحظة<input id="knote" maxlength="300"></label><div id="kdiff" class="pdebt"></div>
        <button class="btn pri" id="kdo">تقفيل اليوم</button></div></div>`}
    ${moves.cash.length || moves.payments.length ? `<div class="panel"><h3 style="margin-top:0">حركات اليوم</h3><table class="tbl"><tbody>
      ${moves.cash.map(c => `<tr><td>${R().dt(c.created_at)}</td><td>${c.kind === 'in' ? 'إيداع' : 'مصروف / سحب'}</td><td>${c.cur === 'USD' ? usd(c.amount) : fmt(c.amount)}</td><td>${esc(c.note)}</td><td>${esc(c.staff_name)}</td></tr>`).join('')}
      ${moves.payments.map(p => `<tr><td>${R().dt(p.created_at)}</td><td>تسديد دين</td><td>${p.cur === 'USD' ? usd(p.amount_cur) : fmt(p.amount_iqd)}</td><td>${esc(p.name || '')} ${esc(p.phone)}</td><td>${esc(p.staff_name)}</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${me().role === 'owner' ? '<div class="panel" id="bhist"><h3 style="margin-top:0">الأيام السابقة</h3><div class="empty">جاري التحميل…</div></div>' : ''}`;
  $('#bday').onchange = e => boxView(e.target.value);
  $('#bopen') && ($('#bopen').onclick = async () => {
    const v = prompt('فكّة بداية اليوم بالدينار:', x.opening_iqd); if (v === null) return;
    const u = prompt('فكّة بداية اليوم بالدولار:', x.opening_usd || 0); if (u === null) return;
    try { await call('POST', '/pos/day/opening', { branch: getBranch(), opening_iqd: +v, opening_usd: +u }); boxView(day); } catch (e) { R().toast(e.message); } });
  $('#breopen') && ($('#breopen').onclick = async () => { if (!confirm('تفتح الصندوق من جديد؟')) return; try { await call('POST', '/pos/day/reopen', { branch: getBranch(), day }); boxView(day); } catch (e) { R().toast(e.message); } });
  $('#cdo') && ($('#cdo').onclick = async () => {
    const body = { uid: newUid(), branch: getBranch(), kind: $('#ckind').value, cur: $('#ccur').value, amount: +$('#camt').value, note: $('#cnote').value.trim() };
    if (!(body.amount > 0)) return R().toast('اكتب المبلغ'); if (body.note.length < 2) return R().toast('اكتب السبب');
    try { await call('POST', '/pos/cash', body); R().toast('تم التسجيل'); boxView(day); } catch (e) { R().toast(e instanceof NetErr ? 'يحتاج اتصال بالإنترنت' : e.message); } });
  const diff = () => { const k = $('#kiqd').value; $('#kdiff').innerHTML = k === '' ? '' : `الفرق: <b>${fmt(+k - d.expected_iqd)}</b>${+$('#kusd').value || d.expected_usd ? ` · دولار: <b>${usd(+$('#kusd').value - d.expected_usd)}</b>` : ''}`;
    $('#kdiff').className = 'pdebt' + (k !== '' && +k !== d.expected_iqd ? ' on' : ''); };
  $('#kiqd') && ($('#kiqd').oninput = diff); $('#kusd') && ($('#kusd').oninput = diff);
  $('#kdo') && ($('#kdo').onclick = async () => {
    if ($('#kiqd').value === '') return R().toast('اكتب المبلغ الموجود بالدرج');
    if (queue().length) return R().toast('أكو عمليات بعدها ما ارتفعت، انتظر رجوع النت قبل التقفيل');
    if (!confirm('تقفل صندوق اليوم؟')) return;
    try { await call('POST', '/pos/day/close', { branch: getBranch(), day, counted_iqd: +$('#kiqd').value, counted_usd: +$('#kusd').value || 0, next_iqd: +$('#niqd').value || 0, next_usd: +$('#nusd').value || 0, note: $('#knote').value.trim() || undefined });
      R().toast('تم تقفيل الصندوق'); boxView(day); } catch (e) { R().toast(e.message); } });
  if ($('#bhist')) try {
    const h = await call('GET', `/pos/days?branch=${getBranch()}`);
    $('#bhist').innerHTML = `<h3 style="margin-top:0">الأيام السابقة</h3>${h.days.length ? `<table class="tbl"><thead><tr><th>اليوم</th><th>المبيعات</th><th>المرتجع</th><th>المفروض</th><th>الموجود</th><th>الفرق</th><th>قفله</th></tr></thead><tbody>${h.days.map(x => `<tr>
      <td><button class="linkbtn" data-bd="${x.day}">${x.day}</button></td><td>${fmt(x.sales)} <small>(${x.n})</small></td><td>${fmt(x.returns)}</td><td>${x.closed_at ? fmt(x.expected_iqd) : '—'}</td><td>${x.closed_at ? fmt(x.counted_iqd) : '<span class="st st-out">مفتوح</span>'}</td>
      <td>${x.closed_at ? `<b class="${x.counted_iqd - x.expected_iqd < 0 ? 'neg' : ''}">${num(x.counted_iqd - x.expected_iqd)}</b>` : ''}</td><td>${esc(x.closed_by || '')}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">لا توجد أيام</div>'}`;
    document.querySelectorAll('[data-bd]').forEach(b => b.onclick = () => boxView(b.dataset.bd));
  } catch {}
}

// ----- transfers between the shops -----
let tlines = [];
async function transfersView() {
  const from = getBranch(), to = from === 'k' ? 'm' : 'k';
  if (!prods.products.length) await loadProducts();
  $('#posv').innerHTML = `<div class="grid2 tgrid"><div class="panel"><h3 style="margin-top:0">نقل من ${BRN[from]} إلى ${BRN[to]}</h3>
      <input id="tq" type="search" placeholder="ابحث عن المادة…" autocomplete="off"><div id="tres" class="vlist" style="max-height:260px;overflow:auto;margin:6px 0"></div>
      <div id="tl"></div><label>ملاحظة<input id="tnote" maxlength="200"></label><button class="btn pri" id="tdo" style="margin-top:8px">تسجيل النقل</button></div>
    <div class="panel"><h3 style="margin-top:0">آخر النقلات</h3><div id="th" class="empty">جاري التحميل…</div></div></div>`;
  const drawLines = () => { $('#tl').innerHTML = tlines.length ? `<table class="tbl"><tbody>${tlines.map((l, i) => `<tr><td>${esc(l.name)}${l.variant ? ' — ' + esc(l.variant) : ''}</td><td><small>الموجود ${l.have}</small></td>
    <td><input type="number" min="1" max="${Math.max(1, l.have)}" value="${l.qty}" data-tq="${i}" style="width:80px"></td><td><button class="qb x" data-tr="${i}">✕</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty" style="padding:10px">اختر المواد المنقولة</div>';
    document.querySelectorAll('[data-tq]').forEach(x => x.onchange = () => { tlines[+x.dataset.tq].qty = Math.max(1, Math.floor(+x.value) || 1); });
    document.querySelectorAll('[data-tr]').forEach(x => x.onclick = () => { tlines.splice(+x.dataset.tr, 1); drawLines(); }); };
  $('#tq').oninput = e => { const q = e.target.value.trim().toLowerCase(); if (!q) { $('#tres').innerHTML = ''; return; }
    const rows = [];
    for (const p of prods.products) { if (p.variants) { for (const v of p.variants) if ((p.name + ' ' + v.n).toLowerCase().includes(q) && v.stock) rows.push({ p, v, have: v.stock[from] }); }
      else if (p.name.toLowerCase().includes(q) && p.stock) rows.push({ p, v: null, have: p.stock[from] }); }
    $('#tres').innerHTML = rows.slice(0, 40).map((r, i) => `<button class="vrow" data-ti="${i}"><span>${esc(r.p.name)}${r.v ? ' — ' + esc(r.v.n) : ''}</span><span>بالفرع: <b>${r.have}</b></span></button>`).join('') || '<div class="empty" style="padding:8px">لا توجد مادة محسوب لها عدد بهذا الاسم</div>';
    $('#tres').querySelectorAll('[data-ti]').forEach(b => b.onclick = () => { const r = rows[+b.dataset.ti];
      if (!tlines.some(l => l.product_id === r.p.id && l.variant === (r.v ? r.v.n : ''))) tlines.push({ product_id: r.p.id, variant: r.v ? r.v.n : '', name: r.p.name, qty: 1, have: r.have });
      drawLines(); }); };
  $('#tdo').onclick = async () => {
    if (!tlines.length) return R().toast('اختر المواد');
    if (!confirm(`تنقل ${tlines.length} مادة من ${BRN[from]} إلى ${BRN[to]}؟`)) return;
    try { await call('POST', '/admin/transfers', { from, items: tlines.map(l => ({ product_id: l.product_id, variant: l.variant, qty: l.qty })), note: $('#tnote').value.trim() || undefined });
      R().toast('تم النقل'); tlines = []; await loadProducts(); transfersView(); } catch (e) { R().toast(e instanceof NetErr ? 'النقل يحتاج اتصال بالإنترنت' : e.message); } };
  drawLines();
  try { const h = await call('GET', '/admin/transfers');
    $('#th').outerHTML = h.transfers.length ? `<div id="th">${h.transfers.map(t => `<div class="tcard"><b>${BRN[t.from_b]} ← ${BRN[t.to_b]}</b> <small>${R().dt(t.created_at)} · ${esc(t.staff_name)}</small>
      <div>${t.items.map(i => `${esc(i.name)}${i.variant ? ' (' + esc(i.variant) + ')' : ''} × ${i.qty}`).join('، ')}</div>${t.note ? `<small>${esc(t.note)}</small>` : ''}</div>`).join('')}</div>` : '<div class="empty" id="th">لا توجد نقلات</div>';
  } catch (e) { $('#th').textContent = e.message; }
}

// ---------- delegates (owner) ----------
async function reps() {
  const m = $('#main');
  m.innerHTML = `<div class="bar"><b>المندوبين</b><button class="btn pri sm" id="radd">+ مندوب جديد</button><span style="color:var(--mut);font-size:14px">المندوب يدخل من <b dir="ltr">rawsamtattoo.com/rep</b></span></div><div id="rl" class="empty">جاري التحميل…</div>`;
  $('#radd').onclick = () => repForm();
  try { const d = await R().api('GET', '/admin/reps');
    $('#rl').outerHTML = d.reps.length ? `<table class="tbl" id="rl"><thead><tr><th>المندوب</th><th>اسم الدخول</th><th>طلبات قيد التنفيذ</th><th>تنتظر حساب الربح</th><th>رصيده الحالي</th><th>دُفع له سابقاً</th><th></th></tr></thead><tbody>${d.reps.map(r => `<tr class="${r.active ? '' : 'srow-out'}">
      <td><b>${esc(r.name)}</b>${r.active ? '' : ' <span class="st st-rejected">موقوف</span>'}<div dir="ltr" style="color:var(--mut);font-size:13px;text-align:end">${esc(r.phone || '')}</div></td><td dir="ltr">${esc(r.username)}</td><td>${r.open}</td><td>${r.todo ? `<span class="st st-out">${r.todo}</span>` : 0}</td>
      <td><b>${fmt(r.balance)}</b></td><td>${fmt(r.paid)}</td><td><button class="btn sm pri" data-ro="${r.id}">الطلبات والحساب</button> <button class="btn sm" data-re="${r.id}">تعديل</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty" id="rl">ما أكو مندوبين بعد</div>';
    document.querySelectorAll('[data-ro]').forEach(b => b.onclick = () => repDetail(+b.dataset.ro));
    document.querySelectorAll('[data-re]').forEach(b => b.onclick = () => repForm(d.reps.find(r => r.id === +b.dataset.re)));
  } catch (e) { $('#rl').textContent = e.message; }
}
function repForm(r) {
  const n = !r;
  R().modal(`<form id="rf" class="form"><h3 style="margin:0">${n ? 'مندوب جديد' : 'تعديل ' + esc(r.name)}</h3>
    <div class="grid2"><label>الاسم<input name="name" required value="${esc(r?.name || '')}"></label><label>رقم الهاتف<input name="phone" dir="ltr" inputmode="numeric" value="${esc(r?.phone || '')}"></label></div>
    <label>اسم الدخول <small>(إنگليزي)</small><input name="username" dir="ltr" ${n ? 'required' : 'readonly'} pattern="[a-z0-9_.]{3,40}" value="${esc(r?.username || '')}"></label>
    <label>${n ? 'كلمة سر مؤقتة (يغيّرها أول دخول)' : 'كلمة سر جديدة <small>(اتركها فارغة إذا ما تريد تغييرها)</small>'}<input name="password" dir="ltr" ${n ? 'required' : ''} minlength="8" autocomplete="new-password"></label>
    ${n ? '' : `<label class="switch"><input type="checkbox" name="active"${r.active ? ' checked' : ''}> الحساب فعّال</label>`}
    <div class="err" id="rfe"></div><div style="display:flex;gap:8px"><button class="btn pri">حفظ</button><button class="btn" type="button" data-close>إلغاء</button></div></form>`);
  $('#rf').onsubmit = async e => { e.preventDefault(); const f = e.target; const b = { name: f.name.value, phone: f.phone.value }; if (f.password.value) b.password = f.password.value;
    try { if (n) await R().api('POST', '/admin/reps', { ...b, username: f.username.value }); else await R().api('PATCH', '/admin/reps/' + r.id, { ...b, active: f.active.checked });
      R().closeModal(); R().toast('تم الحفظ'); reps(); } catch (x) { $('#rfe').textContent = x.message; } };
}
let rstate = 'todo';
async function repDetail(id, settle) {
  const m = $('#main'); m.innerHTML = '<div class="empty">جاري التحميل…</div>';
  let d; try { d = await R().api('GET', `/admin/reps/${id}?${settle ? 'settle=' + settle : 'state=' + rstate}`); } catch (e) { m.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const tabs = [['todo', 'تم التسليم — ينتظر الربح'], ['counted', 'تم الحساب (بالرصيد)'], ['open', 'قيد التنفيذ']];
  m.innerHTML = `<div class="bar"><button class="btn sm" id="rback">→ المندوبين</button><b>${esc(d.rep.name)}</b>
      <span class="st st-delivered">رصيده الحالي: ${fmt(d.balance)} (${d.counted} طلب)</span>${d.counted ? '<button class="btn ok sm" id="rsettle">تمت المحاسبة</button>' : ''}</div>
    <div class="bar">${tabs.map(([k, t]) => `<button class="chip${!settle && rstate === k ? ' on' : ''}" data-rs="${k}">${t}</button>`).join('')}
      ${d.settlements.length ? `<select id="rarch" style="width:auto"><option value="">الأرشيف (محاسبات سابقة)</option>${d.settlements.map(s => `<option value="${s.id}"${settle === s.id ? ' selected' : ''}>${new Date(s.created_at * 1000).toLocaleDateString('ar-IQ')} — ${num(s.amount)} د.ع (${s.n} طلب)</option>`).join('')}</select>` : ''}</div>
    ${d.pages.length ? `<div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:10px">${d.pages.map(p => `<span class="pagechip">${p.logo ? `<img src="${esc(p.logo)}" alt="">` : ''}${esc(p.name)}</span>`).join('')}</div>` : ''}
    ${d.orders.length ? `<table class="tbl"><thead><tr><th>الطلب</th><th>البيج</th><th>الزبون</th><th>سعر روسم</th><th>سعر المندوب</th><th>الخصم</th><th>المجموع</th><th>الحالة</th><th>ربح المندوب</th><th></th></tr></thead><tbody>${d.orders.map(o => `<tr>
      <td><b>${o.id}</b><div style="font-size:12px;color:var(--mut)">${R().dt(o.created_at)}</div></td><td>${esc(o.page?.name || '')}</td><td>${esc(o.name)}<div dir="ltr" style="font-size:12px;text-align:end">${esc(o.phone)}</div></td>
      <td>${num(o.base)}</td><td>${num(o.sub)}</td><td>${o.disc ? num(o.disc) : '—'}</td><td>${num(o.total)}</td><td><span class="st st-${o.status}">${R().ST[o.status]}</span></td>
      <td>${o.state === 'settled' ? `<b>${fmt(o.profit)}</b>` : `<input type="number" inputmode="numeric" style="width:120px" value="${o.profit ?? ''}" data-prof="${o.id}" placeholder="اكتب الربح">`}</td>
      <td>${o.state === 'settled' ? '' : o.status === 'delivered' ? `<label class="switch"><input type="checkbox" data-cnt="${o.id}"${o.state === 'counted' ? ' checked' : ''}> تم الحساب</label>` : ''}</td></tr>`).join('')}</tbody></table>`
      : '<div class="empty">لا توجد طلبات هنا</div>'}`;
  $('#rback').onclick = reps;
  m.querySelectorAll('[data-rs]').forEach(b => b.onclick = () => { rstate = b.dataset.rs; repDetail(id); });
  $('#rarch') && ($('#rarch').onchange = e => e.target.value ? repDetail(id, +e.target.value) : repDetail(id));
  m.querySelectorAll('[data-prof]').forEach(i => i.onchange = async () => { try { await R().api('POST', `/admin/orders/${i.dataset.prof}/rep-profit`, { profit: i.value === '' ? null : +i.value }); R().toast('تم حفظ الربح'); } catch (e) { R().toast(e.message); } });
  m.querySelectorAll('[data-cnt]').forEach(c => c.onchange = async () => {
    const inp = m.querySelector(`[data-prof="${c.dataset.cnt}"]`);
    try { if (inp && inp.value !== '') await R().api('POST', `/admin/orders/${c.dataset.cnt}/rep-profit`, { profit: +inp.value });
      await R().api('POST', `/admin/orders/${c.dataset.cnt}/rep-count`, { counted: c.checked }); R().toast(c.checked ? 'انضاف لرصيد المندوب' : 'انشال من الرصيد'); repDetail(id, settle); }
    catch (e) { R().toast(e.message); c.checked = !c.checked; } });
  $('#rsettle') && ($('#rsettle').onclick = async () => {
    if (!confirm(`تمت المحاسبة ويا ${d.rep.name} بمبلغ ${num(d.balance)} د.ع؟\nالطلبات تنتقل للأرشيف والرصيد يرجع صفر.`)) return;
    const note = prompt('ملاحظة (اختياري):', '') ?? '';
    try { const r = await R().api('POST', `/admin/reps/${id}/settle`, { note }); R().toast(`تمت المحاسبة: ${num(r.amount)} د.ع`); rstate = 'todo'; repDetail(id); } catch (e) { R().toast(e.message); } });
}

// ---------- activity log (owner) ----------
const ACT = { pos_sale: 'بيع بالكاشير', pos_return: 'مرتجع', pos_payment: 'تسديد دين', cash_in: 'إيداع بالصندوق', cash_out: 'مصروف / سحب من الصندوق', day_close: 'تقفيل صندوق',
  day_reopen: 'فتح صندوق من جديد', day_opening: 'تعديل فكّة البداية', transfer: 'نقل مواد', stock: 'تعديل مخزون', barcode: 'ربط باركود', order_status: 'تغيير حالة طلب', product_add: 'إضافة منتج',
  product_edit: 'تعديل منتج', product_delete: 'حذف منتج', product_onoff: 'إيقاف/تشغيل منتج', orders_purge: 'حذف طلبات قديمة', staff_add: 'حساب موظف جديد', staff_edit: 'تعديل حساب موظف',
  promo_add: 'كود خصم جديد', wcode_add: 'كود دعوة جملة', rep_add: 'مندوب جديد', rep_edit: 'تعديل مندوب', rep_profit: 'ربح مندوب', rep_counted: 'تم الحساب (مندوب)', rep_uncounted: 'إلغاء تم الحساب', rep_settle: 'محاسبة مندوب' };
async function audit() {
  const m = $('#main');
  m.innerHTML = `<div class="bar"><b>سجل العمليات</b><select id="aact" style="width:auto"><option value="">كل العمليات</option>${Object.entries(ACT).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
    <input id="aq" type="search" placeholder="اسم الموظف أو رقم…" style="max-width:220px"><input type="date" id="afrom" style="width:auto"></div><div id="al" class="empty">جاري التحميل…</div>`;
  const load = async () => {
    const f = $('#afrom').value; const from = f ? Math.floor(new Date(f + 'T00:00:00+03:00').getTime() / 1000) : '';
    try { const d = await R().api('GET', `/admin/audit?action=${$('#aact').value}&q=${encodeURIComponent($('#aq').value.trim())}${from ? `&from=${from}&to=${from + 86400}` : ''}`);
      $('#al').outerHTML = d.log.length ? `<table class="tbl" id="al"><thead><tr><th>الوقت</th><th>الموظف</th><th>العملية</th><th>رقم</th><th>التفاصيل</th></tr></thead><tbody>${d.log.map(l => `<tr>
        <td style="white-space:nowrap">${R().dt(l.t)}</td><td>${esc(l.staff_name)} <small>${R().BR[l.branch] || ''}</small></td><td>${ACT[l.action] || esc(l.action)}</td><td>${esc(l.ref || '')}</td>
        <td style="font-size:13px">${l.detail ? esc(Object.entries(l.detail).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ')) : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty" id="al">لا توجد عمليات</div>';
    } catch (e) { $('#al').textContent = e.message; } };
  let t; $('#aq').oninput = () => { clearTimeout(t); t = setTimeout(load, 300); };
  $('#aact').onchange = load; $('#afrom').onchange = load; load();
}

window.RSPOS = { view: () => view(), reps, audit };
})();
