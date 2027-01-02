// Rawsam Tattoo API — Cloudflare Pages Function (catch-all for /api/*)
// Bindings (set in Cloudflare Pages → Settings → Functions):
//   DB      D1 database
//   IMAGES  KV namespace for uploaded product photos
// Variables / secrets:
//   VAPID_PRIVATE  JWK (JSON) of the P-256 key used for staff browser notifications
//   PBKDF2_ITER    optional, password hashing iterations

import { SCHEMA, SEED } from '../../db/setup-data.js';
import { registerPos, POS_SCHEMA } from '../../srv/pos.js';
import { registerReps, REP_SCHEMA } from '../../srv/reps.js';
import { growth, GROWTH_SCHEMA } from '../../srv/growth.js';

const VAPID_PUBLIC = 'BKPW3k7RXYEM6DozubIWFSM5BAcB2wDWAiRIwasw2YrQzeP5ROg01XALg-yFKM44MyMlCNTEAyC6Et6-9Y_jHM8';
const KURDISTAN = ['أربيل', 'دهوك', 'السليمانية', 'حلبجة'];
const CITIES = ['بغداد', 'البصرة', 'نينوى', 'كركوك', 'النجف', 'كربلاء', 'بابل', 'الأنبار', 'ديالى', 'صلاح الدين', 'واسط', 'ذي قار', 'ميسان', 'المثنى', 'القادسية'];
const BRANCHES = { k: 'الكرادة', m: 'المنصور' };
const STATUSES = ['new', 'accepted', 'out', 'delivered', 'rejected', 'cancelled']; // cancelled = by the customer, before the branch accepted
const DISC_MIN = 100000, DISC_RATE = 0.03, DELIVERY = 5000;
const DAY = 86400;

// ---------- helpers ----------
const now = () => Math.floor(Date.now() / 1000);
const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra } });
const err = (status, code, msg) => json({ error: code, message: msg }, status);
class HttpError extends Error { constructor(s, c, m) { super(m); this.s = s; this.c = c; } }
const fail = (s, c, m) => { throw new HttpError(s, c, m); };
const enc = new TextEncoder();
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const rand = (n = 32) => b64u(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async s => b64u(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const digits = s => String(s || '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/\D/g, '');
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const int = v => { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : null; };

async function body(request) {
  const t = request.headers.get('content-type') || '';
  if (!t.includes('application/json')) fail(415, 'bad_type', 'JSON body required');
  try { return await request.json(); } catch { fail(400, 'bad_json', 'Invalid JSON'); }
}

async function hashPass(pass, salt, env) {
  const iter = int(env.PBKDF2_ITER) || 40000;
  const key = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: iter }, key, 256);
  return `${iter}$${b64u(bits)}`;
}
async function checkPass(pass, salt, stored, env) {
  const iter = int(String(stored).split('$')[0]) || 40000;
  const h = await hashPass(pass, salt, { PBKDF2_ITER: iter });
  if (h.length !== stored.length) return false;
  let d = 0; for (let i = 0; i < h.length; i++) d |= h.charCodeAt(i) ^ stored.charCodeAt(i);
  return d === 0;
}

// ---------- rate limiting for logins ----------
async function guard(env, key) {
  const r = await env.DB.prepare('SELECT count, until FROM login_fail WHERE key=?').bind(key).first();
  if (r && r.count >= 5 && r.until > now()) fail(429, 'locked', 'محاولات كثيرة، حاول بعد 15 دقيقة');
}
async function failed(env, key) {
  await env.DB.prepare(`INSERT INTO login_fail(key,count,until) VALUES(?,1,?)
    ON CONFLICT(key) DO UPDATE SET count = CASE WHEN until < ?3 THEN 1 ELSE count+1 END, until = ?2`)
    .bind(key, now() + 900, now()).run();
}
const cleared = (env, key) => env.DB.prepare('DELETE FROM login_fail WHERE key=?').bind(key).run();

// ---------- sessions ----------
async function newSession(env, kind, uid, days) {
  const token = rand(32);
  await env.DB.prepare('INSERT INTO sessions(token,kind,uid,expires) VALUES(?,?,?,?)').bind(await sha256(token), kind, uid, now() + days * DAY).run();
  return token;
}
async function session(request, env, kind) {
  const a = request.headers.get('authorization') || '';
  const t = a.startsWith('Bearer ') ? a.slice(7) : '';
  if (!t || t.length > 100) return null;
  const s = await env.DB.prepare('SELECT uid, expires FROM sessions WHERE token=? AND kind=?').bind(await sha256(t), kind).first();
  if (!s || s.expires < now()) return null;
  return s.uid;
}
async function customer(request, env, required = true) {
  const uid = await session(request, env, 'c');
  const c = uid ? await env.DB.prepare('SELECT id,phone,phone2,name,w_status,shop_name,shop_addr,city,addr,created_at,phone_verified FROM customers WHERE id=? AND deleted_at IS NULL').bind(uid).first() : null;
  if (!c && required) fail(401, 'auth', 'سجّل الدخول أولاً');
  return c;
}
// roles: owner (everything) · staff (orders, stock, customers, POS) · cashier (POS of one branch only)
async function staffUser(request, env, ownerOnly = false, allowCashier = false) {
  const uid = await session(request, env, 's');
  const s = uid ? await env.DB.prepare('SELECT id,username,name,role,branch,must_change,active FROM staff WHERE id=?').bind(uid).first() : null;
  if (!s || !s.active) fail(401, 'auth', 'سجّل الدخول أولاً');
  if (ownerOnly && s.role !== 'owner') fail(403, 'forbidden', 'هذه الصلاحية للمدير فقط');
  if (s.role === 'cashier' && !allowCashier) fail(403, 'forbidden', 'هذه الصفحة غير متاحة لحساب الكاشير');
  return s;
}
// record who did what (owner sees it in "سجل العمليات")
async function audit(env, s, action, ref, detail) {
  try {
    await env.DB.prepare('INSERT INTO audit(t,staff_id,staff_name,role,branch,action,ref,detail) VALUES(?,?,?,?,?,?,?,?)')
      .bind(now(), s ? s.id : null, s ? s.name : '', s ? s.role : '', s ? s.branch : '', action, ref == null ? null : String(ref).slice(0, 80), detail == null ? null : JSON.stringify(detail).slice(0, 4000)).run();
  } catch (e) { console.error('audit', e); }
}
// calendar day in Baghdad (UTC+3), e.g. 2027-01-02
const dayOf = t => new Date((t + 3 * 3600) * 1000).toISOString().slice(0, 10);

// ---------- products ----------
const parseP = r => ({ ...JSON.parse(r.data), id: r.id, cat: r.cat, price: r.price, in_stock: !!r.in_stock, created_at: r.created_at,
  _w: { price: r.w_price, min: r.w_min, stock: r.w_stock, prices: r.w_prices ? JSON.parse(r.w_prices) : null }, hidden: !!r.hidden });
function publicP(p, wholesale) {
  const { _w, _stock, _bstock, hidden, ...o } = p;
  o.avail = availOf(p);
  o.in_stock = effectiveInStock(p);
  if (wholesale) o.wholesale = { price: _w.price, min: _w.min, stock: _w.stock, prices: _w.prices };
  return o;
}
// stock is kept per branch (bstock). A product/choice is "counted" once it has a row; the app sees the sum of both branches.
async function stockMap(env) {
  const { results } = await env.DB.prepare('SELECT branch,product_id,variant,qty FROM bstock').all();
  const m = new Map();
  for (const r of results) {
    if (!m.has(r.product_id)) m.set(r.product_id, { t: {}, k: {}, m: {} });
    const e = m.get(r.product_id);
    e.t[r.variant] = (e.t[r.variant] || 0) + Math.max(0, r.qty);
    if (e[r.branch]) e[r.branch][r.variant] = r.qty;
  }
  return m;
}
async function allProducts(env, withHidden = false) {
  const [{ results }, sm] = await Promise.all([env.DB.prepare(`SELECT * FROM products ${withHidden ? '' : 'WHERE hidden=0'} ORDER BY sort, created_at`).all(), stockMap(env)]);
  return results.map(r => { const p = parseP(r); const e = sm.get(p.id); p._stock = e ? e.t : {}; p._bstock = e ? { k: e.k, m: e.m } : { k: {}, m: {} }; return p; });
}
const stockKey = (p, note) => p.variants ? note : '';
// counts the customer may see: '_' = the product itself, otherwise the variant name
function availOf(p) {
  const out = {}; for (const [k, q] of Object.entries(p._stock || {})) out[k || '_'] = Math.max(0, q);
  return out;
}
// false when the shop switched it off, or every tracked choice is at 0
function effectiveInStock(p) {
  if (!p.in_stock) return false;
  const st = p._stock || {};
  if (!p.variants) return st[''] === undefined || st[''] > 0;
  const names = vItems(p).map(v => v.n);
  return !names.length || !names.every(n => st[n] !== undefined && st[n] <= 0);
}
const vItems = p => p.variants ? p.variants.groups.flatMap(g => g.items.map(x => typeof x === 'string' ? { n: x } : x)) : [];

// price a cart on the server — never trust prices sent by the client
async function priceCart(env, items, { wholesale, pick, member = false, freeShip = false, promo = null, branch = null, credits = [] }) {
  if (!Array.isArray(items) || !items.length) fail(400, 'empty', 'السلة فارغة');
  if (items.length > 80) fail(400, 'too_many', 'عدد المنتجات كبير');
  const prods = new Map((await allProducts(env)).map(p => [p.id, p]));
  let sub = 0, partial = false; const lines = [];
  for (const it of items) {
    const p = prods.get(str(it.id, 80)); const qty = int(it.qty);
    if (!p) fail(400, 'gone', 'أحد المنتجات لم يعد متوفراً، حدّث السلة');
    if (!p.in_stock) fail(400, 'out_of_stock', `${p.ar} نفذ من المخزن`);
    if (!qty || qty < 1 || qty > 999) fail(400, 'qty', 'كمية غير صحيحة');
    const note = str(it.note, 120);
    let unit = null;
    if (p.variants) {
      const v = vItems(p).find(x => x.n === note);
      if (!v && p.variants) fail(400, 'variant', `اختر ${p.variants.label.ar} لـ ${p.ar}`);
      unit = (wholesale && p._w.prices && p._w.prices[note]) || (wholesale && p._w.price) || v.price || p.price;
    } else unit = (wholesale && p._w.price) || p.price;
    if (wholesale && p._w.min && qty < p._w.min) fail(400, 'w_min', `أقل كمية جملة لـ ${p.ar} هي ${p._w.min}`);
    if (unit) sub += unit * qty; else partial = true;
    lines.push({ id: p.id, name: p.msg ? p.msg.ar : p.ar, note, unit: p.unit ? p.unit.ar : '', qty, price: unit || null, line: unit ? unit * qty : null, img: (p.img || [])[0] || '' });
  }
  // stock: add up the same product/choice across lines, then compare with what is left
  const need = new Map();
  for (const l of lines) { const p = prods.get(l.id), k = stockKey(p, l.note); const key = l.id + '\u0001' + k; need.set(key, { p, k, note: l.note, qty: (need.get(key)?.qty || 0) + l.qty }); }
  const take = [];
  for (const n of need.values()) {
    const total = (n.p._stock || {})[n.k];
    if (total === undefined) continue;
    const label = n.p.ar + (n.note ? ` (${n.note})` : '');
    if (total <= 0) fail(409, 'out_of_stock', `${label} نفذ من المخزن`);
    if (n.qty > total) fail(409, 'stock', `${label}: المتوفر ${total} فقط`);
    if (branch) {
      const here = Math.max(0, n.p._bstock[branch][n.k] || 0), other = branch === 'k' ? 'm' : 'k';
      if (n.qty > here) fail(409, 'branch_stock', here > 0
        ? `${label}: المتوفر بفرع ${BRANCHES[branch]} ${here} فقط، والباقي بفرع ${BRANCHES[other]}. قلّل العدد أو اختر فرع ${BRANCHES[other]}`
        : `${label} غير متوفر بفرع ${BRANCHES[branch]}، متوفر بفرع ${BRANCHES[other]}. اختر فرع ${BRANCHES[other]}`);
    }
    take.push({ id: n.p.id, variant: n.k, qty: n.qty, branch });
  }
  const memberDisc = member && !wholesale && sub >= DISC_MIN ? Math.round(sub * DISC_RATE / 1000) * 1000 : 0;
  // a promo code does not add on top of the 3%: the customer gets whichever is bigger
  let promoDisc = 0, promoInfo = null;
  if (promo) {
    if (sub < promo.min_sub) promoInfo = { code: promo.code, ok: false, message: `الكود يعمل على الطلبات من ${promo.min_sub.toLocaleString('en-US')} د.ع فما فوق` };
    else {
      promoDisc = promo.kind === 'pct' ? Math.round(sub * promo.value / 100 / 250) * 250 : Math.min(promo.value, sub);
      promoInfo = promoDisc > memberDisc
        ? { code: promo.code, ok: true, amount: promoDisc, message: `تم تطبيق الكود ${promo.code}` }
        : { code: promo.code, ok: false, amount: promoDisc, message: 'خصم 3% الحالي أكبر من خصم الكود، فبقي الخصم الأكبر' };
    }
  }
  const usePromo = !!(promoInfo && promoInfo.ok);
  const disc = usePromo ? promoDisc : memberDisc;
  const free = !pick && freeShip && !wholesale;
  const fee = pick || free ? 0 : DELIVERY;
  // invite-a-friend credits come on top of the other discounts (never below zero)
  const useCredits = wholesale ? [] : credits;
  const credit = Math.min(sub - disc, useCredits.reduce((a, x) => a + x.amount, 0));
  return { lines, sub, disc, credit, credit_list: credit ? useCredits : [], fee, total: sub - disc - credit + fee, partial, free_ship: free, take, promo: promoInfo, promo_used: usePromo ? promo.code : null };
}

// ---------- wholesale invitation codes ----------
// one-time codes the owner hands to shop owners; unused codes stop working after 7 days.
// An account that already used a code stays wholesale — the expiry only applies to unused codes.
const CODE_ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
const CODE_DAYS = 7;
const normCode = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^RW/, '');
function newCode() {
  const b = crypto.getRandomValues(new Uint8Array(6));
  return 'RW-' + [...b].map(x => CODE_ABC[x % CODE_ABC.length]).join('');
}
function clientIp(request) { return request.headers.get('cf-connecting-ip') || 'x'; }
// reserve the code before the account is saved, so two people can never use the same code
async function claimCode(env, request, raw) {
  const ipKey = 'wc:' + clientIp(request);
  await guard(env, ipKey);
  const n = normCode(raw);
  if (n.length !== 6) { await failed(env, ipKey); fail(400, 'w_code', 'اكتب كود الدعوة الذي حصلت عليه من روسم'); }
  const code = 'RW-' + n;
  const r = await env.DB.prepare('UPDATE wholesale_codes SET used_by=0, used_at=? WHERE code=? AND used_by IS NULL AND cancelled=0 AND expires_at>?').bind(now(), code, now()).run();
  if (!r.meta.changes) { await failed(env, ipKey); fail(400, 'w_code', 'كود الدعوة غير صحيح أو مستخدم أو منتهي، تواصل مع روسم'); }
  await cleared(env, ipKey);
  return code;
}
const releaseCode = (env, code) => env.DB.prepare('UPDATE wholesale_codes SET used_by=NULL, used_at=NULL WHERE code=? AND used_by=0').bind(code).run();
const bindCode = (env, code, id) => env.DB.prepare('UPDATE wholesale_codes SET used_by=? WHERE code=?').bind(id, code).run();
function shopFields(b) {
  const shop = str(b.shop_name, 80), addr = str(b.shop_addr, 200);
  if (shop.length < 2) fail(400, 'shop_name', 'اكتب اسم المحل');
  if (addr.length < 3) fail(400, 'shop_addr', 'اكتب عنوان المحل');
  return { shop, addr };
}

// ---------- promo codes ----------
const normPromo = v => String(v || '').toUpperCase().replace(/[^A-Z0-9\u0600-\u06FF]/g, '').slice(0, 20);
// returns the code row if this customer may use it now, otherwise throws a clear message
async function checkPromo(env, raw, c) {
  const code = normPromo(raw);
  if (!code) return null;
  if (!c) fail(400, 'promo', 'سجّل حساب حتى تستخدم أكواد الخصم');
  if (c.w_status === 'approved') fail(400, 'promo', 'أكواد الخصم لا تشمل حسابات الجملة');
  const p = await env.DB.prepare('SELECT * FROM promo_codes WHERE code=?').bind(code).first();
  const t = now();
  if (!p || !p.active) fail(400, 'promo', 'كود الخصم غير صحيح');
  if (t < p.starts_at) fail(400, 'promo', 'كود الخصم لم يبدأ بعد');
  if (t >= p.ends_at) fail(400, 'promo', 'انتهت صلاحية كود الخصم');
  if (p.max_uses !== null && p.uses >= p.max_uses) fail(400, 'promo', 'انتهى عدد مرات استخدام هذا الكود');
  const u = await env.DB.prepare('SELECT COUNT(*) n FROM promo_uses WHERE code=? AND customer_id=?').bind(code, c.id).first();
  if (u.n >= p.per_customer) fail(400, 'promo', 'استخدمت هذا الكود من قبل');
  return p;
}
// give back what an order took when it is rejected or cancelled: stock, free delivery, promo use
async function releaseOrder(env, o) {
  const back = JSON.parse(o.items).filter(l => l.s);
  for (const l of back) {
    const p = await env.DB.prepare('SELECT data FROM products WHERE id=?').bind(l.id).first();
    const variant = p && JSON.parse(p.data).variants ? l.note : '';
    await env.DB.prepare('UPDATE bstock SET qty=qty+?, updated_at=? WHERE branch=? AND product_id=? AND variant=?').bind(l.qty, now(), o.branch, l.id, variant).run();
  }
  if (o.perk === 'free_ship' && o.customer_id) await env.DB.prepare('UPDATE customers SET free_ship=1 WHERE id=? AND free_ship=2').bind(o.customer_id).run();
  await G.releaseCredits(env, o);
  if (o.promo) {
    const r = await env.DB.prepare('DELETE FROM promo_uses WHERE order_id=?').bind(o.id).run();
    if (r.meta.changes) await env.DB.prepare('UPDATE promo_codes SET uses=MAX(uses-1,0) WHERE code=?').bind(o.promo).run();
  }
}

// ---------- "often bought together" ----------
let relCache = { t: 0, map: new Map() };
async function relatedMap(env) {
  if (Date.now() - relCache.t < 3600e3) return relCache.map;
  const { results } = await env.DB.prepare(`SELECT items FROM orders WHERE status IN ('accepted','out','delivered','new') AND created_at>? ORDER BY id DESC LIMIT 2000`).bind(now() - 365 * DAY).all();
  const m = new Map();
  for (const r of results) {
    const ids = [...new Set(JSON.parse(r.items).map(l => l.id))];
    for (const a of ids) for (const b of ids) if (a !== b) {
      if (!m.has(a)) m.set(a, new Map());
      m.get(a).set(b, (m.get(a).get(b) || 0) + 1);
    }
  }
  relCache = { t: Date.now(), map: m };
  return m;
}
// products customers bought with this one; filled up with products from the same section
const relatedHandler = async ({ env, params }) => {
  const prods = (await allProducts(env)).filter(p => effectiveInStock(p));
  const me = prods.find(p => p.id === params.id);
  const m = (await relatedMap(env)).get(params.id) || new Map();
  const ok = new Set(prods.map(p => p.id));
  const out = [...m.entries()].filter(([id]) => ok.has(id)).sort((a, b) => b[1] - a[1]).map(([id]) => id);
  if (me) for (const p of prods) if (out.length < 8 && p.id !== me.id && p.cat === me.cat && !out.includes(p.id)) out.push(p.id);
  for (const p of prods) if (out.length < 8 && p.id !== params.id && !out.includes(p.id) && p.badge === 'offer') out.push(p.id);
  return json({ ids: out.slice(0, 8) }, 200, { 'cache-control': 'public, max-age=600' });
};

// ---------- customer perks ----------
// free delivery once, on the next order after the first delivered order (retail accounts only)
async function freeShipState(env, c) {
  if (!c || c.w_status === 'approved') return false;
  const row = await env.DB.prepare('SELECT free_ship FROM customers WHERE id=?').bind(c.id).first();
  const st = row ? row.free_ship : 0;
  if (st === 1) return true;
  if (st === 2) return false;
  const d = await env.DB.prepare(`SELECT 1 FROM orders WHERE customer_id=? AND status='delivered' LIMIT 1`).bind(c.id).first();
  return !!d;
}
async function takeStock(env, take, branch) {
  const done = [];
  for (const t0 of take) {
    const t = { ...t0, branch };
    const r = await env.DB.prepare('UPDATE bstock SET qty=qty-?, updated_at=? WHERE branch=? AND product_id=? AND variant=? AND qty>=?').bind(t.qty, now(), branch, t.id, t.variant, t.qty).run();
    if (!r.meta.changes) { await giveStock(env, done); fail(409, 'stock', 'الكمية المتوفرة تغيّرت، حدّث السلة وحاول مرة ثانية'); }
    done.push(t);
  }
  return done;
}
async function giveStock(env, list) {
  for (const t of list) await env.DB.prepare('UPDATE bstock SET qty=qty+?, updated_at=? WHERE branch=? AND product_id=? AND variant=?').bind(t.qty, now(), t.branch, t.id, t.variant).run();
}
// tell customers who asked "notify me" that a product/choice is back
async function restocked(env, productId, variant, waitUntil) {
  const t = now();
  const where = variant === null ? 'product_id=?' : 'product_id=? AND variant=?';
  const args = variant === null ? [productId] : [productId, variant];
  const { results } = await env.DB.prepare(`SELECT customer_id, variant FROM restock_alerts WHERE ${where} AND ready_at IS NULL`).bind(...args).all();
  if (!results.length) return;
  await env.DB.prepare(`UPDATE restock_alerts SET ready_at=? WHERE ${where} AND ready_at IS NULL`).bind(t, ...args).run();
  const p = await env.DB.prepare('SELECT data FROM products WHERE id=?').bind(productId).first();
  const name = p ? JSON.parse(p.data).ar : 'منتج';
  waitUntil(Promise.allSettled(results.map(r => notifyCustomer(env, r.customer_id, 'صار متوفر من جديد', name + (r.variant ? ` (${r.variant})` : ''), { product: productId }))));
}

// ---------- staff browser notifications (Web Push, empty payload) ----------
async function vapidKey(env) {
  if (!env.VAPID_PRIVATE) return null;
  return crypto.subtle.importKey('jwk', JSON.parse(env.VAPID_PRIVATE), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}
async function pushTo(env, endpoint) {
  const key = await vapidKey(env); if (!key) return false;
  const u = new URL(endpoint);
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(enc.encode(JSON.stringify({ aud: u.origin, exp: now() + 12 * 3600, sub: 'mailto:husain_alkhazraji@yahoo.com' })));
  const sig = b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${claims}`)));
  const r = await fetch(endpoint, { method: 'POST', headers: { Authorization: `vapid t=${head}.${claims}.${sig}, k=${VAPID_PUBLIC}`, TTL: '86400', Urgency: 'high', 'Content-Length': '0' } });
  if (r.status === 404 || r.status === 410) await env.DB.prepare('DELETE FROM push_subs WHERE endpoint=?').bind(endpoint).run();
  return r.ok;
}
async function notifyStaff(env, branch) {
  const { results } = await env.DB.prepare(`SELECT p.endpoint FROM push_subs p JOIN staff s ON s.id=p.uid
    WHERE p.kind='staff' AND s.active=1 AND (s.branch='all' OR s.branch=?)`).bind(branch).all();
  await Promise.allSettled(results.map(r => pushTo(env, r.endpoint)));
}
// customer app notifications go through Expo's free push service
async function notifyCustomer(env, customerId, title, text, data) {
  if (!customerId) return;
  const { results } = await env.DB.prepare(`SELECT endpoint FROM push_subs WHERE kind='customer' AND uid=?`).bind(customerId).all();
  const msgs = results.filter(r => r.endpoint.startsWith('ExponentPushToken')).map(r => ({ to: r.endpoint, title, body: text, data, sound: 'default' }));
  if (msgs.length) await fetch('https://exp.host/--/api/v2/push/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(msgs) }).catch(() => {});
}

const orderOut = (o, full) => {
  const r = { id: o.id, code: o.code, status: o.status, branch: o.branch, branch_name: BRANCHES[o.branch], name: o.name, phone: o.phone, city: o.city,
    pick: !!o.pick, addr: o.addr, note: o.note, items: JSON.parse(o.items), sub: o.sub, disc: o.disc, fee: o.fee, total: o.total,
    partial: !!o.partial, wholesale: !!o.wholesale, staff_note: o.staff_note, source: o.source, created_at: o.created_at, updated_at: o.updated_at, free_ship: o.perk === 'free_ship', promo: o.promo || null, credit: o.credit || 0 };
  if (o.rep_id) { r.rep_id = o.rep_id; r.rep_page = o.rep_page ? JSON.parse(o.rep_page) : null; r.rep_state = o.rep_state || null; r.rep_profit = o.rep_profit ?? null; }
  if (full) r.history = JSON.parse(o.history || '[]');
  return r;
};
const STATUS_MSG = { accepted: 'تم قبول طلبك', out: 'طلبك خرج للتوصيل', delivered: 'تم تسليم طلبك، شكراً لك', rejected: 'تعذّر تنفيذ طلبك' };

// ---------- routes ----------
const routes = [];
const on = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });

on('GET', '/health', async () => json({ ok: true }));

// public catalogue (wholesale prices only for approved wholesale customers)
on('GET', '/products', async ({ request, env }) => {
  const c = await customer(request, env, false);
  const w = c && c.w_status === 'approved';
  const cats = await env.DB.prepare(`SELECT value FROM settings WHERE key='categories'`).first();
  const app = await env.DB.prepare(`SELECT value FROM settings WHERE key='app_url'`).first();
  const products = (await allProducts(env)).map(p => publicP(p, w));
  return json({ currency: 'IQD', delivery: { default: DELIVERY }, discount: { min: DISC_MIN, rate: DISC_RATE, members_only: true }, wholesale: !!w,
    app_url: app ? app.value : '',
    categories: cats ? JSON.parse(cats.value) : [], products }, 200, w ? {} : { 'cache-control': 'public, max-age=60' });
});
on('GET', '/products/:id/related', relatedHandler);

// uploaded product photos
on('GET', '/img/:a/:b', async ({ env, params }) => {
  const v = await env.IMAGES.get(`${params.a}/${params.b}`, 'arrayBuffer');
  if (!v) return err(404, 'not_found', 'Not found');
  return new Response(v, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=31536000, immutable' } });
});

// ----- customer accounts -----
on('POST', '/auth/register', async ({ request, env }) => {
  const b = await body(request);
  const phone = digits(b.phone), name = str(b.name, 60), pass = String(b.password || '');
  if (phone.length !== 11) fail(400, 'phone', 'رقم الهاتف يجب أن يكون 11 رقماً');
  if (name.length < 2) fail(400, 'name', 'اكتب الاسم');
  if (pass.length < 6 || pass.length > 100) fail(400, 'password', 'كلمة السر يجب أن تكون 6 أحرف على الأقل');
  const old = await env.DB.prepare('SELECT deleted_at FROM customers WHERE phone=?').bind(phone).first();
  if (old && old.deleted_at) fail(409, 'deleted', 'على هذا الرقم حساب محذوف مؤقتاً. سجّل الدخول بكلمة السر القديمة خلال 30 يوماً من الحذف لاسترجاعه.');
  if (old) fail(409, 'exists', 'هذا الرقم مسجّل مسبقاً، سجّل الدخول');
  const main = await env.DB.prepare('SELECT phone FROM customers WHERE phone2=? AND deleted_at IS NULL').bind(phone).first();
  if (main) fail(409, 'second_phone', `أنت لديك حساب بالفعل برقم آخر (ينتهي بـ ${main.phone.slice(-4)}). سجّل الدخول به، وهذا الرقم مضاف كرقم ثاني`);
  // once WhatsApp codes are on, every new account confirms its number
  let verified = 0;
  if (G.otpOn(env)) { await G.checkOtp(env, phone, 'register', b.otp); verified = 1; }
  const seen = await env.DB.prepare('SELECT 1 FROM referral_phones WHERE phone=?').bind(phone).first();
  const inviter = b.wholesale ? null : await G.inviterFor(env, b.ref, phone, !seen);
  const salt = rand(16);
  let shop = null, code = null;
  if (b.wholesale) { shop = shopFields(b); code = await claimCode(env, request, b.wholesale_code); }
  let r;
  try {
    r = await env.DB.prepare('INSERT INTO customers(phone,name,pass,salt,w_status,shop_name,shop_addr,w_code,city,addr,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .bind(phone, name, await hashPass(pass, salt, env), salt, code ? 'approved' : null, shop ? shop.shop : null, shop ? shop.addr : null, code,
        str(b.city, 40) || null, str(b.addr, 200) || null, now()).run();
  } catch (e) { if (code) await releaseCode(env, code); throw e; }
  const id = r.meta.last_row_id;
  if (code) await bindCode(env, code, id);
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO referral_phones(phone,first_at) VALUES(?,?)').bind(phone, now()),
    env.DB.prepare('UPDATE customers SET phone_verified=?, verified_at=?, referred_by=?, ref_state=? WHERE id=?').bind(verified, verified ? now() : null, inviter, inviter ? 'pending' : null, id)]);
  return json({ token: await newSession(env, 'c', id, 180), customer: { id, phone, name, w_status: code ? 'approved' : null, shop_name: shop ? shop.shop : null } }, 201);
});
on('POST', '/auth/login', async ({ request, env }) => {
  const b = await body(request); const phone = digits(b.phone); const key = 'c:' + phone;
  await guard(env, key);
  const c = await env.DB.prepare('SELECT * FROM customers WHERE phone=?').bind(phone).first();
  if (!c || !(await checkPass(String(b.password || ''), c.salt, c.pass, env))) { await failed(env, key); fail(401, 'bad_login', 'الرقم أو كلمة السر غير صحيحة'); }
  await cleared(env, key);
  let restored = false;
  if (c.deleted_at) {
    if (c.deleted_at < now() - GRACE_DAYS * DAY) { await eraseCustomer(env, c.id); fail(401, 'bad_login', 'الرقم أو كلمة السر غير صحيحة'); }
    await env.DB.prepare('UPDATE customers SET deleted_at=NULL WHERE id=?').bind(c.id).run();
    restored = true;
  }
  return json({ token: await newSession(env, 'c', c.id, 180), customer: { id: c.id, phone: c.phone, name: c.name, w_status: c.w_status }, restored });
});
on('POST', '/auth/logout', async ({ request, env }) => {
  const a = request.headers.get('authorization') || '';
  if (a.startsWith('Bearer ')) await env.DB.prepare('DELETE FROM sessions WHERE token=?').bind(await sha256(a.slice(7))).run();
  return json({ ok: true });
});
on('GET', '/me', async ({ request, env }) => {
  const c = await customer(request, env);
  const credits = await G.creditsOf(env, c);
  return json({ customer: { ...c, phone_verified: !!c.phone_verified, perks: { member_discount: c.w_status !== 'approved', free_ship: await freeShipState(env, c),
    credit: credits.reduce((a, x) => a + x.amount, 0), credit_expires: credits.length ? credits[0].expires_at : null } }, features: { otp: G.otpOn(env), referral: G.otpOn(env) } });
});
// "notify me when it is back"
on('GET', '/me/alerts', async ({ request, env }) => {
  const c = await customer(request, env);
  const { results } = await env.DB.prepare('SELECT product_id,variant,created_at,ready_at FROM restock_alerts WHERE customer_id=? ORDER BY created_at DESC LIMIT 100').bind(c.id).all();
  return json({ waiting: results.filter(r => !r.ready_at), ready: results.filter(r => r.ready_at) });
});
on('POST', '/me/alerts', async ({ request, env }) => {
  const c = await customer(request, env); const b = await body(request);
  const pid = str(b.product_id, 80), variant = str(b.variant, 120);
  if (!(await env.DB.prepare('SELECT 1 FROM products WHERE id=?').bind(pid).first())) fail(404, 'nf', 'المنتج غير موجود');
  const n = await env.DB.prepare('SELECT COUNT(*) n FROM restock_alerts WHERE customer_id=? AND ready_at IS NULL').bind(c.id).first();
  if (n.n >= 50) fail(400, 'too_many', 'وصلت للحد الأعلى من التنبيهات');
  await env.DB.prepare('INSERT INTO restock_alerts(customer_id,product_id,variant,created_at,ready_at) VALUES(?,?,?,?,NULL) ON CONFLICT(customer_id,product_id,variant) DO UPDATE SET created_at=excluded.created_at, ready_at=NULL')
    .bind(c.id, pid, variant, now()).run();
  return json({ ok: true });
});
on('POST', '/me/alerts/remove', async ({ request, env }) => {
  const c = await customer(request, env); const b = await body(request);
  await env.DB.prepare('DELETE FROM restock_alerts WHERE customer_id=? AND product_id=? AND variant=?').bind(c.id, str(b.product_id, 80), str(b.variant, 120)).run();
  return json({ ok: true });
});
// the app shows "back in stock" once, then clears them
on('POST', '/me/alerts/seen', async ({ request, env }) => {
  const c = await customer(request, env);
  await env.DB.prepare('DELETE FROM restock_alerts WHERE customer_id=? AND ready_at IS NOT NULL').bind(c.id).run();
  return json({ ok: true });
});
on('PATCH', '/me', async ({ request, env }) => {
  const c = await customer(request, env); const b = await body(request);
  // a second number, only for contacting and delivery
  if (b.phone2 !== undefined) {
    const p2 = digits(b.phone2);
    if (p2 && p2.length !== 11) fail(400, 'phone2', 'الرقم الثاني يجب أن يكون 11 رقماً');
    if (p2 && p2 === c.phone) fail(400, 'phone2', 'الرقم الثاني نفس رقم حسابك');
    if (p2 && await env.DB.prepare('SELECT 1 FROM customers WHERE phone=? AND id<>?').bind(p2, c.id).first()) fail(409, 'phone2', 'هذا الرقم عليه حساب ثاني، ما يصير تضيفه');
    await env.DB.prepare('UPDATE customers SET phone2=? WHERE id=?').bind(p2 || null, c.id).run();
  }
  await env.DB.prepare('UPDATE customers SET name=COALESCE(?,name), city=COALESCE(?,city), addr=COALESCE(?,addr), shop_name=COALESCE(?,shop_name) WHERE id=?')
    .bind(b.name ? str(b.name, 60) : null, b.city ? str(b.city, 40) : null, b.addr ? str(b.addr, 200) : null, b.shop_name ? str(b.shop_name, 80) : null, c.id).run();
  return json({ customer: await customer(request, env) });
});
on('POST', '/me/password', async ({ request, env }) => {
  const c = await customer(request, env); const b = await body(request);
  const row = await env.DB.prepare('SELECT pass,salt FROM customers WHERE id=?').bind(c.id).first();
  if (!(await checkPass(String(b.old || ''), row.salt, row.pass, env))) fail(401, 'bad_login', 'كلمة السر الحالية غير صحيحة');
  const p = String(b.password || ''); if (p.length < 6) fail(400, 'password', 'كلمة السر يجب أن تكون 6 أحرف على الأقل');
  const salt = rand(16);
  await env.DB.batch([env.DB.prepare('UPDATE customers SET pass=?, salt=? WHERE id=?').bind(await hashPass(p, salt, env), salt, c.id),
    env.DB.prepare(`DELETE FROM sessions WHERE kind='c' AND uid=?`).bind(c.id)]);
  return json({ token: await newSession(env, 'c', c.id, 180) });
});
on('POST', '/me/wholesale', async ({ request, env }) => {
  const c = await customer(request, env); const b = await body(request);
  if (c.w_status === 'approved') return json({ w_status: 'approved' });
  const shop = shopFields(b);
  const code = await claimCode(env, request, b.wholesale_code);
  await env.DB.prepare(`UPDATE customers SET w_status='approved', shop_name=?, shop_addr=?, w_code=? WHERE id=?`).bind(shop.shop, shop.addr, code, c.id).run();
  await bindCode(env, code, c.id);
  return json({ w_status: 'approved' });
});
// Apple requires in-app account deletion
on('DELETE', '/me', async ({ request, env }) => {
  const c = await customer(request, env);
  const t = now();
  await env.DB.batch([
    env.DB.prepare('UPDATE customers SET deleted_at=? WHERE id=?').bind(t, c.id),
    env.DB.prepare(`DELETE FROM sessions WHERE kind='c' AND uid=?`).bind(c.id),
    env.DB.prepare(`DELETE FROM push_subs WHERE kind='customer' AND uid=?`).bind(c.id)]);
  return json({ ok: true, deleted_at: t, erase_at: t + GRACE_DAYS * DAY });
});
on('POST', '/me/push', async ({ request, env }) => {
  const c = await customer(request, env); const b = await body(request); const t = str(b.token, 300);
  if (!t.startsWith('ExponentPushToken')) fail(400, 'token', 'Invalid token');
  await env.DB.prepare(`INSERT INTO push_subs(endpoint,kind,uid,created_at) VALUES(?, 'customer', ?, ?) ON CONFLICT(endpoint) DO UPDATE SET uid=excluded.uid`).bind(t, c.id, now()).run();
  return json({ ok: true });
});

// favourites
on('GET', '/me/favorites', async ({ request, env }) => {
  const c = await customer(request, env);
  const { results } = await env.DB.prepare('SELECT product_id FROM favorites WHERE customer_id=?').bind(c.id).all();
  return json({ favorites: results.map(r => r.product_id) });
});
on('PUT', '/me/favorites/:pid', async ({ request, env, params }) => {
  const c = await customer(request, env);
  if (!(await env.DB.prepare('SELECT 1 FROM products WHERE id=?').bind(params.pid).first())) fail(404, 'not_found', 'المنتج غير موجود');
  await env.DB.prepare('INSERT OR IGNORE INTO favorites(customer_id,product_id) VALUES(?,?)').bind(c.id, params.pid).run();
  return json({ ok: true });
});
on('DELETE', '/me/favorites/:pid', async ({ request, env, params }) => {
  const c = await customer(request, env);
  await env.DB.prepare('DELETE FROM favorites WHERE customer_id=? AND product_id=?').bind(c.id, params.pid).run();
  return json({ ok: true });
});

// ----- orders -----
on('POST', '/orders/quote', async ({ request, env }) => {
  const c = await customer(request, env, false); const b = await body(request);
  let promo = null, promoErr = null;
  if (b.promo) { try { promo = await checkPromo(env, b.promo, c); } catch (e) { if (e.c === 'promo') promoErr = { code: normPromo(b.promo), ok: false, message: e.message }; else throw e; } }
  const br = b.branch === 'k' || b.branch === 'm' ? b.branch : null;
  const { take, promo_used, credit_list, ...q } = await priceCart(env, b.items, { wholesale: c && c.w_status === 'approved', pick: !!b.pick, member: !!c, freeShip: await freeShipState(env, c), promo, branch: br, credits: await G.creditsOf(env, c) });
  if (promoErr) q.promo = promoErr;
  return json(q);
});
on('POST', '/orders', async ({ request, env, waitUntil }) => {
  const c = await customer(request, env, false); const b = await body(request);
  const name = str(b.name, 60), phone = digits(b.phone), city = str(b.city, 40), pick = !!b.pick, addr = str(b.addr, 250), note = str(b.note, 500);
  const branch = b.branch === 'm' ? 'm' : b.branch === 'k' ? 'k' : fail(400, 'branch', 'اختر الفرع');
  if (name.length < 2) fail(400, 'name', 'اكتب الاسم');
  if (phone.length !== 11) fail(400, 'phone', 'رقم الهاتف يجب أن يكون 11 رقماً');
  if (!CITIES.includes(city) || KURDISTAN.includes(city)) fail(400, 'city', 'المحافظة غير صحيحة');
  if (!pick && addr.length < 3) fail(400, 'addr', 'اكتب العنوان');
  // simple flood protection: max 5 orders per phone per hour
  const recent = await env.DB.prepare('SELECT COUNT(*) n FROM orders WHERE phone=? AND created_at>?').bind(phone, now() - 3600).first();
  if (recent.n >= 5) fail(429, 'too_many', 'عدد الطلبات كبير، تواصل معنا بالواتساب');
  const wholesale = !!(c && c.w_status === 'approved');
  const promo = b.promo ? await checkPromo(env, b.promo, c) : null;
  const q = await priceCart(env, b.items, { wholesale, pick, member: !!c, freeShip: await freeShipState(env, c), promo, branch, credits: await G.creditsOf(env, c) });
  if (promo && !q.promo_used) fail(400, 'promo', q.promo.message);
  if (q.promo_used) {
    const u = await env.DB.prepare('UPDATE promo_codes SET uses=uses+1 WHERE code=? AND active=1 AND (max_uses IS NULL OR uses<max_uses)').bind(q.promo_used).run();
    if (!u.meta.changes) fail(409, 'promo', 'انتهى عدد مرات استخدام هذا الكود');
  }
  // use the free delivery exactly once (two orders at the same moment cannot both take it)
  if (q.free_ship) {
    const u = await env.DB.prepare('UPDATE customers SET free_ship=2 WHERE id=? AND free_ship IN (0,1)').bind(c.id).run();
    if (!u.meta.changes) { if (q.promo_used) await env.DB.prepare('UPDATE promo_codes SET uses=MAX(uses-1,0) WHERE code=?').bind(q.promo_used).run(); fail(409, 'perk', 'تغيّر حساب التوصيل، حدّث السلة وحاول مرة ثانية'); }
  }
  let taken = [];
  try { taken = await takeStock(env, q.take, branch); }
  catch (e) { if (q.free_ship) await env.DB.prepare('UPDATE customers SET free_ship=1 WHERE id=?').bind(c.id).run(); if (q.promo_used) await env.DB.prepare('UPDATE promo_codes SET uses=MAX(uses-1,0) WHERE code=?').bind(q.promo_used).run(); throw e; }
  const tookKeys = new Set(taken.map(x => x.id + '\u0001' + x.variant));
  // mark lines whose stock was taken, so a rejection gives exactly those back
  const lines = q.lines.map(l => tookKeys.has(l.id + '\u0001' + l.note) || tookKeys.has(l.id + '\u0001') ? { ...l, s: 1 } : l);
  const t = now(), code = rand(9);
  const hist = JSON.stringify([{ s: 'new', t }]);
  let r;
  try {
    r = await env.DB.prepare(`INSERT INTO orders(code,customer_id,source,branch,name,phone,city,pick,addr,note,items,sub,disc,fee,total,partial,wholesale,status,history,created_at,updated_at,perk,promo)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'new',?,?,?,?,?)`)
    .bind(code, c ? c.id : null, b.source === 'web' ? 'web' : 'app', branch, name, phone, city, pick ? 1 : 0, pick ? null : addr, note || null,
      JSON.stringify(lines), q.sub, q.disc, q.fee, q.total, q.partial ? 1 : 0, wholesale ? 1 : 0, hist, t, t, q.free_ship ? 'free_ship' : null, q.promo_used).run();
  } catch (e) {
    await giveStock(env, taken);
    if (q.free_ship) await env.DB.prepare('UPDATE customers SET free_ship=1 WHERE id=?').bind(c.id).run();
    if (q.promo_used) await env.DB.prepare('UPDATE promo_codes SET uses=MAX(uses-1,0) WHERE code=?').bind(q.promo_used).run();
    throw e;
  }
  if (q.promo_used) await env.DB.prepare('INSERT INTO promo_uses(code,customer_id,order_id,created_at) VALUES(?,?,?,?)').bind(q.promo_used, c.id, r.meta.last_row_id, t).run();
  // credits are taken after the order exists (so they point at it); if one was used up meanwhile, the total is corrected
  if (q.credit) {
    const oid = r.meta.last_row_id;
    const got = await G.reserveCredits(env, c, q.credit_list, oid);
    const credit = Math.min(q.sub - q.disc, got.reduce((a, x) => a + x.amount, 0));
    await env.DB.prepare('UPDATE orders SET credit=?, credit_ids=?, total=? WHERE id=?').bind(credit, JSON.stringify(got.map(x => x.id)), q.sub - q.disc - credit + q.fee, oid).run();
  }
  const o = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(r.meta.last_row_id).first();
  waitUntil(notifyStaff(env, branch));
  if (c) waitUntil(env.DB.prepare('UPDATE customers SET city=?, addr=COALESCE(?,addr) WHERE id=?').bind(city, pick ? null : addr, c.id).run());
  return json({ order: orderOut(o) }, 201);
});
on('GET', '/orders', async ({ request, env }) => {
  const c = await customer(request, env);
  const { results } = await env.DB.prepare('SELECT * FROM orders WHERE customer_id=? ORDER BY id DESC LIMIT 50').bind(c.id).all();
  return json({ orders: results.map(o => orderOut(o)) });
});
// the customer cancels before the branch accepts (by the order's secret code, so guests can too)
on('POST', '/orders/cancel/:code', async ({ env, params, waitUntil }) => {
  const o = await env.DB.prepare('SELECT * FROM orders WHERE code=?').bind(str(params.code, 20)).first();
  if (!o) fail(404, 'not_found', 'الطلب غير موجود');
  if (o.status === 'cancelled') return json({ order: orderOut(o, true) });
  if (o.status !== 'new') fail(409, 'accepted', 'الفرع بدأ بتجهيز طلبك ولا يمكن إلغاؤه من التطبيق، تواصل مع الفرع بالواتساب');
  const hist = JSON.parse(o.history || '[]'); hist.push({ s: 'cancelled', t: now(), by: 'الزبون' });
  const r = await env.DB.prepare(`UPDATE orders SET status='cancelled', history=?, updated_at=? WHERE id=? AND status='new'`).bind(JSON.stringify(hist), now(), o.id).run();
  if (!r.meta.changes) fail(409, 'accepted', 'الفرع بدأ بتجهيز طلبك ولا يمكن إلغاؤه من التطبيق');
  await releaseOrder(env, o);
  waitUntil(notifyStaff(env, o.branch));
  const u = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(o.id).first();
  return json({ order: orderOut(u, true) });
});
// order status page by secret code (works for website orders without an account)
on('GET', '/orders/track/:code', async ({ env, params }) => {
  const o = await env.DB.prepare('SELECT * FROM orders WHERE code=?').bind(params.code).first();
  if (!o) fail(404, 'not_found', 'الطلب غير موجود');
  return json({ order: orderOut(o, true) });
});

// ----- staff / admin -----
on('POST', '/admin/login', async ({ request, env }) => {
  const b = await body(request); const u = str(b.username, 40).toLowerCase(); const key = 's:' + u;
  await guard(env, key);
  const s = await env.DB.prepare('SELECT * FROM staff WHERE username=? AND active=1').bind(u).first();
  if (!s || !(await checkPass(String(b.password || ''), s.salt, s.pass, env))) { await failed(env, key); fail(401, 'bad_login', 'اسم المستخدم أو كلمة السر غير صحيحة'); }
  await cleared(env, key);
  return json({ token: await newSession(env, 's', s.id, 30), staff: { id: s.id, username: s.username, name: s.name, role: s.role, branch: s.branch, must_change: !!s.must_change } });
});
on('GET', '/admin/me', async ({ request, env }) => json({ staff: await staffUser(request, env, false, true), vapid: VAPID_PUBLIC }));
on('POST', '/admin/password', async ({ request, env }) => {
  const s = await staffUser(request, env, false, true); const b = await body(request);
  const row = await env.DB.prepare('SELECT pass,salt FROM staff WHERE id=?').bind(s.id).first();
  if (!(await checkPass(String(b.old || ''), row.salt, row.pass, env))) fail(401, 'bad_login', 'كلمة السر الحالية غير صحيحة');
  const p = String(b.password || ''); if (p.length < 8) fail(400, 'password', 'كلمة السر يجب أن تكون 8 أحرف على الأقل');
  const salt = rand(16);
  await env.DB.batch([env.DB.prepare('UPDATE staff SET pass=?, salt=?, must_change=0 WHERE id=?').bind(await hashPass(p, salt, env), salt, s.id),
    env.DB.prepare(`DELETE FROM sessions WHERE kind='s' AND uid=?`).bind(s.id)]);
  return json({ token: await newSession(env, 's', s.id, 30) });
});
on('POST', '/admin/push', async ({ request, env }) => {
  const s = await staffUser(request, env, false, true); const b = await body(request);
  const ep = str(b.endpoint, 600); if (!/^https:\/\//.test(ep)) fail(400, 'endpoint', 'Invalid endpoint');
  await env.DB.prepare(`INSERT INTO push_subs(endpoint,kind,uid,branch,created_at) VALUES(?, 'staff', ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET uid=excluded.uid, branch=excluded.branch`)
    .bind(ep, s.id, s.branch, now()).run();
  return json({ ok: true });
});
on('POST', '/admin/push/test', async ({ request, env }) => {
  const s = await staffUser(request, env);
  const { results } = await env.DB.prepare(`SELECT endpoint FROM push_subs WHERE kind='staff' AND uid=?`).bind(s.id).all();
  const r = await Promise.allSettled(results.map(x => pushTo(env, x.endpoint)));
  return json({ sent: r.filter(x => x.status === 'fulfilled' && x.value).length, devices: results.length });
});

const branchFilter = s => s.branch === 'all' ? ['1=1', []] : ['branch=?', [s.branch]];
on('GET', '/admin/orders', async ({ request, env, url }) => {
  const s = await staffUser(request, env);
  const st = url.searchParams.get('status'); const since = int(url.searchParams.get('since')) || 0;
  const [bf, bp] = branchFilter(s);
  const where = [bf], args = [...bp];
  const q = str(url.searchParams.get('q'), 40).replace(/[%_]/g, '');
  if (q) {
    const d = q.replace(/[,\s]/g, '').replace(/[٠-٩]/g, x => '٠١٢٣٤٥٦٧٨٩'.indexOf(x));
    if (/^\d+$/.test(d)) { where.push('(id=? OR total=? OR phone LIKE ?)'); args.push(+d, +d, `%${d}%`); }
    else { where.push('name LIKE ?'); args.push(`%${q}%`); }
  } else {
    if (st && STATUSES.includes(st)) { where.push('status=?'); args.push(st); }
    if (st === 'open') where.push(`status IN ('new','accepted','out')`);
  }
  if (since) { where.push('updated_at>?'); args.push(since); }
  const { results } = await env.DB.prepare(`SELECT * FROM orders WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 200`).bind(...args).all();
  const nw = await env.DB.prepare(`SELECT COUNT(*) n FROM orders WHERE status='new' AND ${bf}`).bind(...bp).first();
  return json({ orders: results.map(o => orderOut(o)), new_count: nw.n, server_time: now() });
});
on('GET', '/admin/orders/:id', async ({ request, env, params }) => {
  const s = await staffUser(request, env);
  const o = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(int(params.id)).first();
  if (!o || (s.branch !== 'all' && o.branch !== s.branch)) fail(404, 'not_found', 'الطلب غير موجود');
  let cust = null;
  if (o.customer_id) cust = await env.DB.prepare('SELECT id,phone,phone2,name,w_status,shop_name,created_at,(SELECT COUNT(*) FROM orders WHERE customer_id=customers.id) orders FROM customers WHERE id=?').bind(o.customer_id).first();
  return json({ order: orderOut(o, true), customer: cust });
});
on('POST', '/admin/orders/:id/status', async ({ request, env, params, waitUntil }) => {
  const s = await staffUser(request, env); const b = await body(request);
  const o = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(int(params.id)).first();
  if (!o || (s.branch !== 'all' && o.branch !== s.branch)) fail(404, 'not_found', 'الطلب غير موجود');
  const to = str(b.status, 20); if (!STATUSES.includes(to) || to === 'new' || to === 'cancelled') fail(400, 'status', 'حالة غير صحيحة');
  if (o.status === 'rejected') fail(400, 'closed', 'هذا الطلب مرفوض ولا يمكن تغييره');
  if (o.status === 'cancelled') fail(400, 'closed', 'ألغى الزبون هذا الطلب');
  if (o.status === to) fail(400, 'same', 'الطلب بهذه الحالة أصلاً');
  // the delegate may have just changed the order: accept only the version the staff member is looking at
  if (b.v && int(b.v) !== o.updated_at) fail(409, 'edited', 'المندوب عدّل هذا الطلب قبل لحظات، راجع التعديل ثم اضغط مرة ثانية');
  const note = str(b.note, 300);
  const hist = JSON.parse(o.history || '[]'); hist.push({ s: to, t: now(), by: s.name, note: note || undefined });
  // only move from the status we read, so a customer cancelling at the same moment wins cleanly
  const ch = await env.DB.prepare('UPDATE orders SET status=?, staff_note=COALESCE(?,staff_note), history=?, updated_at=? WHERE id=? AND status=?')
    .bind(to, note || null, JSON.stringify(hist), now(), o.id, o.status).run();
  if (!ch.meta.changes) fail(409, 'changed', 'تغيّرت حالة الطلب، حدّث الصفحة');
  if (to === 'rejected') await releaseOrder(env, o);
  await audit(env, s, 'order_status', o.id, { from: o.status, to, note: note || undefined });
  if (to === 'delivered') waitUntil(G.rewardReferral(env, o, (id, t, m) => notifyCustomer(env, id, t, m, {})).catch(e => console.error('referral', e)));
  waitUntil(notifyCustomer(env, o.customer_id, STATUS_MSG[to], note || `طلب رقم #${o.id}`, { order: o.id }));
  const u = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(o.id).first();
  return json({ order: orderOut(u, true) });
});
on('GET', '/admin/summary', async ({ request, env }) => {
  const s = await staffUser(request, env); const [bf, bp] = branchFilter(s);
  const d = new Date(); const baghdad = new Date(d.getTime() + 3 * 3600e3);
  const dayStart = Math.floor(Date.UTC(baghdad.getUTCFullYear(), baghdad.getUTCMonth(), baghdad.getUTCDate()) / 1000) - 3 * 3600;
  const monthStart = Math.floor(Date.UTC(baghdad.getUTCFullYear(), baghdad.getUTCMonth(), 1) / 1000) - 3 * 3600;
  const q = since => env.DB.prepare(`SELECT COUNT(*) n, COALESCE(SUM(total),0) total FROM orders WHERE status IN ('accepted','out','delivered') AND created_at>=? AND ${bf}`).bind(since, ...bp).first();
  const [today, month] = await Promise.all([q(dayStart), q(monthStart)]);
  const { results } = await env.DB.prepare(`SELECT items FROM orders WHERE status IN ('accepted','out','delivered') AND created_at>=? AND ${bf}`).bind(monthStart, ...bp).all();
  const top = {};
  for (const r of results) for (const it of JSON.parse(r.items)) { const k = it.name + (it.note ? ' ' + it.note : ''); top[k] = (top[k] || 0) + it.qty; }
  const best = Object.entries(top).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, qty]) => ({ name, qty }));
  const pending = await env.DB.prepare(`SELECT COUNT(*) n FROM customers WHERE w_status='pending'`).first();
  return json({ today, month, best, wholesale_pending: pending.n });
});

// reports: every order in a date range, for the Excel export (owner only)
on('GET', '/admin/export', async ({ request, env, url }) => {
  await staffUser(request, env, true);
  const from = int(url.searchParams.get('from')) || 0, to = int(url.searchParams.get('to')) || now() + DAY;
  const br = url.searchParams.get('branch');
  const where = ['created_at>=?', 'created_at<?'], args = [from, to];
  if (br === 'k' || br === 'm') { where.push('branch=?'); args.push(br); }
  const { results } = await env.DB.prepare(`SELECT * FROM orders WHERE ${where.join(' AND ')} ORDER BY id LIMIT 20000`).bind(...args).all();
  return json({ orders: results.map(o => orderOut(o, true)), from, to });
});
// delete old finished orders (delivered / rejected) — owner must type their password again
on('POST', '/admin/orders/purge', async ({ request, env }) => {
  const s = await staffUser(request, env, true); const b = await body(request);
  const key = 'purge:' + s.id;
  await guard(env, key);
  const row = await env.DB.prepare('SELECT pass,salt FROM staff WHERE id=?').bind(s.id).first();
  if (!(await checkPass(String(b.password || ''), row.salt, row.pass, env))) { await failed(env, key); fail(403, 'bad_password', 'كلمة سر المدير غير صحيحة'); }
  await cleared(env, key);
  let before = int(b.before);
  if (!before || before < 0) fail(400, 'before', 'التاريخ غير صحيح');
  before = Math.min(before, now());
  const st = b.include_open ? ['new', 'accepted', 'out', 'delivered', 'rejected'] : ['delivered', 'rejected'];
  const r = await env.DB.prepare(`DELETE FROM orders WHERE created_at<? AND status IN (${st.map(() => '?').join(',')})`).bind(before, ...st).run();
  await audit(env, s, 'orders_purge', null, { before, deleted: r.meta.changes || 0 });
  return json({ deleted: r.meta.changes || 0 });
});
on('GET', '/admin/orders-count', async ({ request, env, url }) => {
  await staffUser(request, env, true);
  const before = int(url.searchParams.get('before')) || now();
  const r = await env.DB.prepare(`SELECT COUNT(*) n, SUM(status IN ('delivered','rejected')) done FROM orders WHERE created_at<?`).bind(before).first();
  const all = await env.DB.prepare('SELECT COUNT(*) n FROM orders').first();
  return json({ before_total: r.n || 0, before_done: r.done || 0, total: all.n || 0 });
});

// products management
on('GET', '/admin/products', async ({ request, env }) => {
  await staffUser(request, env);
  const cats = await env.DB.prepare(`SELECT value FROM settings WHERE key='categories'`).first();
  return json({ categories: cats ? JSON.parse(cats.value) : [], products: (await allProducts(env, true)).map(p => ({ ...publicP(p, true), hidden: p.hidden })) });
});
on('POST', '/admin/products/:id/stock', async ({ request, env, params, waitUntil }) => {
  const s = await staffUser(request, env); const b = await body(request); await audit(env, s, 'product_onoff', params.id, { on: !!b.in_stock });
  const before = await env.DB.prepare('SELECT in_stock FROM products WHERE id=?').bind(params.id).first();
  await env.DB.prepare('UPDATE products SET in_stock=?, updated_at=? WHERE id=?').bind(b.in_stock ? 1 : 0, now(), params.id).run();
  if (b.in_stock && before && !before.in_stock) await restocked(env, params.id, null, waitUntil);
  return json({ ok: true });
});
function cleanProduct(b) {
  const id = str(b.id, 60).toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (!id) fail(400, 'id', 'معرّف المنتج مطلوب');
  const ar = str(b.ar, 120); if (!ar) fail(400, 'ar', 'اسم المنتج مطلوب');
  const img = (Array.isArray(b.img) ? b.img : []).map(x => str(x, 200)).filter(x => /^(img\/|\/api\/img\/)/.test(x)).slice(0, 12);
  if (!img.length) fail(400, 'img', 'أضف صورة واحدة على الأقل');
  const data = { ar, en: str(b.en, 120) || ar, dar: str(b.dar, 3000), den: str(b.den, 3000), img };
  for (const k of ['unit', 'variants', 'msg', 'intro']) if (b[k] && typeof b[k] === 'object') data[k] = b[k];
  if (b.badge === 'offer') data.badge = 'offer';
  if (data.variants) {
    const v = data.variants;
    if (!v.label || !Array.isArray(v.groups) || !v.groups.length) fail(400, 'variants', 'الخيارات غير صحيحة');
    v.groups = v.groups.slice(0, 10).map(g => ({ ar: str(g.ar, 60), en: str(g.en, 60), items: (g.items || []).slice(0, 60).map(i => typeof i === 'string' ? str(i, 80) :
      { n: str(i.n, 80), ...(int(i.price) ? { price: int(i.price) } : {}), ...(i.img ? { img: str(i.img, 200) } : {}), ...(i.d ? { d: { ar: str(i.d.ar, 800), en: str(i.d.en, 800) } } : {}) }) }));
  }
  const wp = b.w_prices && typeof b.w_prices === 'object' ? Object.fromEntries(Object.entries(b.w_prices).map(([k, v]) => [str(k, 80), int(v)]).filter(([, v]) => v > 0)) : null;
  return { id, cat: str(b.cat, 40), sort: int(b.sort) || 0, data, price: int(b.price) || null, w_price: int(b.w_price) || null, w_min: int(b.w_min) || null,
    w_stock: b.w_stock === '' || b.w_stock == null ? null : int(b.w_stock), w_prices: wp && Object.keys(wp).length ? JSON.stringify(wp) : null,
    in_stock: b.in_stock === false ? 0 : 1, hidden: b.hidden ? 1 : 0 };
}
on('PUT', '/admin/products/:id', async ({ request, env, params }) => {
  const s = await staffUser(request, env, true);
  const p = cleanProduct({ ...(await body(request)), id: params.id }); const t = now();
  const ex = await env.DB.prepare('SELECT created_at FROM products WHERE id=?').bind(p.id).first();
  await env.DB.prepare(`INSERT INTO products(id,cat,sort,data,price,w_price,w_min,w_stock,w_prices,in_stock,hidden,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET cat=excluded.cat, sort=excluded.sort, data=excluded.data, price=excluded.price, w_price=excluded.w_price, w_min=excluded.w_min,
    w_stock=excluded.w_stock, w_prices=excluded.w_prices, in_stock=excluded.in_stock, hidden=excluded.hidden, updated_at=excluded.updated_at`)
    .bind(p.id, p.cat, p.sort, JSON.stringify(p.data), p.price, p.w_price, p.w_min, p.w_stock, p.w_prices, p.in_stock, p.hidden, ex ? ex.created_at : t, t).run();
  await audit(env, s, ex ? 'product_edit' : 'product_add', p.id, { name: p.data.ar, price: p.price });
  return json({ ok: true, id: p.id, created: !ex });
});
on('DELETE', '/admin/products/:id', async ({ request, env, params }) => {
  const s = await staffUser(request, env, true); await audit(env, s, 'product_delete', params.id, null);
  await env.DB.batch([env.DB.prepare('DELETE FROM products WHERE id=?').bind(params.id), env.DB.prepare('DELETE FROM favorites WHERE product_id=?').bind(params.id)]);
  return json({ ok: true });
});
// photo upload: client sends a resized JPEG; we keep a full and a thumbnail copy
on('POST', '/admin/images', async ({ request, env }) => {
  await staffUser(request, env, true);
  const kind = new URL(request.url).searchParams.get('kind') === 't' ? 't' : 'u';
  const name = str(new URL(request.url).searchParams.get('name'), 40).replace(/[^a-zA-Z0-9]/g, '') || rand(9);
  if ((request.headers.get('content-type') || '') !== 'image/jpeg') fail(415, 'type', 'JPEG فقط');
  const buf = await request.arrayBuffer();
  if (buf.byteLength > 3_000_000) fail(413, 'big', 'الصورة كبيرة');
  const u8 = new Uint8Array(buf); if (u8[0] !== 0xFF || u8[1] !== 0xD8) fail(400, 'type', 'JPEG فقط');
  await env.IMAGES.put(`${kind}/${name}.jpg`, buf);
  return json({ path: `/api/img/${kind}/${name}.jpg`, name });
});

// broadcast to every app user (e.g. "وصل للتو") — owner only
on('POST', '/admin/broadcast', async ({ request, env }) => {
  await staffUser(request, env, true); const b = await body(request);
  const title = str(b.title, 80), text = str(b.body, 300); if (!title) fail(400, 'title', 'اكتب عنوان الإشعار');
  const { results } = await env.DB.prepare(`SELECT endpoint FROM push_subs WHERE kind='customer'`).all();
  const to = results.map(r => r.endpoint).filter(t => t.startsWith('ExponentPushToken'));
  for (let i = 0; i < to.length; i += 100) {
    const chunk = to.slice(i, i + 100).map(t => ({ to: t, title, body: text, sound: 'default', data: { product: str(b.product, 60) || undefined } }));
    await fetch('https://exp.host/--/api/v2/push/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(chunk) }).catch(() => {});
  }
  return json({ sent: to.length });
});

// promo codes (owner)
on('GET', '/admin/promos', async ({ request, env }) => {
  await staffUser(request, env, true);
  const { results } = await env.DB.prepare('SELECT * FROM promo_codes ORDER BY created_at DESC LIMIT 200').all();
  const { results: sums } = await env.DB.prepare(`SELECT promo, COUNT(*) n, SUM(disc) disc, SUM(total) total FROM orders WHERE promo IS NOT NULL AND status IN ('accepted','out','delivered') GROUP BY promo`).all();
  const sm = new Map(sums.map(r => [r.promo, r]));
  return json({ promos: results.map(p => ({ ...p, done_orders: sm.get(p.code)?.n || 0, done_disc: sm.get(p.code)?.disc || 0, done_total: sm.get(p.code)?.total || 0 })) });
});
on('POST', '/admin/promos', async ({ request, env }) => {
  const s = await staffUser(request, env, true); const b = await body(request); await audit(env, s, 'promo_add', b.code, { kind: b.kind, value: b.value });
  const code = normPromo(b.code);
  if (code.length < 3) fail(400, 'code', 'الكود لازم يكون 3 أحرف أو أكثر (إنگليزي أو أرقام)');
  const kind = b.kind === 'amt' ? 'amt' : 'pct';
  const value = int(b.value);
  if (!value || value < 1 || (kind === 'pct' && value > 50) || (kind === 'amt' && value > 1000000)) fail(400, 'value', kind === 'pct' ? 'النسبة بين 1 و 50' : 'المبلغ غير صحيح');
  const starts = int(b.starts_at) || now(), ends = int(b.ends_at);
  if (!ends || ends <= starts) fail(400, 'dates', 'تاريخ الانتهاء لازم يكون بعد تاريخ البداية');
  const maxUses = b.max_uses === '' || b.max_uses == null ? null : Math.max(1, int(b.max_uses) || 1);
  const per = Math.min(100, Math.max(1, int(b.per_customer) || 1));
  const r = await env.DB.prepare('INSERT OR IGNORE INTO promo_codes(code,kind,value,min_sub,max_uses,per_customer,starts_at,ends_at,active,uses,note,created_at) VALUES(?,?,?,?,?,?,?,?,1,0,?,?)')
    .bind(code, kind, value, Math.max(0, int(b.min_sub) || 0), maxUses, per, starts, ends, str(b.note, 120) || null, now()).run();
  if (!r.meta.changes) fail(409, 'exists', 'هذا الكود موجود مسبقاً');
  return json({ ok: true, code }, 201);
});
on('POST', '/admin/promos/:code/active', async ({ request, env, params }) => {
  await staffUser(request, env, true); const b = await body(request);
  await env.DB.prepare('UPDATE promo_codes SET active=? WHERE code=?').bind(b.active ? 1 : 0, normPromo(params.code)).run();
  return json({ ok: true });
});

// wholesale invitation codes (owner)
on('GET', '/admin/wcodes', async ({ request, env }) => {
  await staffUser(request, env, true);
  const { results } = await env.DB.prepare(`SELECT w.*, c.name c_name, c.phone c_phone, c.shop_name c_shop FROM wholesale_codes w
    LEFT JOIN customers c ON c.id=w.used_by AND w.used_by>0 ORDER BY w.created_at DESC LIMIT 300`).all();
  const t = now();
  return json({ codes: results.map(r => ({ code: r.code, note: r.note, created_at: r.created_at, expires_at: r.expires_at, used_at: r.used_by !== null ? r.used_at : null,
    status: r.used_by !== null ? 'used' : r.cancelled ? 'cancelled' : r.expires_at <= t ? 'expired' : 'active',
    customer: r.used_by > 0 ? { name: r.c_name, phone: r.c_phone, shop: r.c_shop } : null })), days: CODE_DAYS });
});
on('POST', '/admin/wcodes', async ({ request, env }) => {
  const s = await staffUser(request, env, true); const b = await body(request); await audit(env, s, 'wcode_add', null, { note: b.note });
  for (let i = 0; i < 5; i++) {
    const code = newCode(), t = now();
    const r = await env.DB.prepare('INSERT OR IGNORE INTO wholesale_codes(code,note,created_by,created_at,expires_at) VALUES(?,?,?,?,?)').bind(code, str(b.note, 120) || null, s.id, t, t + CODE_DAYS * DAY).run();
    if (r.meta.changes) return json({ code, expires_at: t + CODE_DAYS * DAY }, 201);
  }
  fail(500, 'code', 'تعذّر إنشاء الكود، حاول مرة ثانية');
});
on('POST', '/admin/wcodes/:code/cancel', async ({ request, env, params }) => {
  await staffUser(request, env, true);
  await env.DB.prepare('UPDATE wholesale_codes SET cancelled=1 WHERE code=? AND used_by IS NULL').bind(str(params.code, 20)).run();
  return json({ ok: true });
});

// links shown on the website (owner)
on('GET', '/admin/links', async ({ request, env }) => {
  await staffUser(request, env, true);
  const r = await env.DB.prepare(`SELECT value FROM settings WHERE key='app_url'`).first();
  return json({ app_url: r ? r.value : '' });
});
on('PUT', '/admin/links', async ({ request, env }) => {
  await staffUser(request, env, true); const b = await body(request);
  const u = str(b.app_url, 300);
  if (u && !/^https:\/\/(apps\.apple\.com|play\.google\.com|rawsamtattoo\.com)\//.test(u)) fail(400, 'url', 'الرابط لازم يكون من App Store أو Google Play');
  await env.DB.prepare(`INSERT INTO settings(key,value) VALUES('app_url',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`).bind(u).run();
  return json({ ok: true });
});

// stock counts: every product and choice, per branch (untracked = null)
on('GET', '/admin/stock', async ({ request, env }) => {
  const s = await staffUser(request, env, false, true);
  const prods = await allProducts(env, true);
  const rows = [];
  const mine = s.branch === 'all' ? null : s.branch;
  const row = (p, variant, img) => {
    const tracked = p._stock[variant] !== undefined;
    const qk = tracked ? (p._bstock.k[variant] ?? 0) : null, qm = tracked ? (p._bstock.m[variant] ?? 0) : null;
    return { id: p.id, name: p.ar, variant, qk, qm, qty: !tracked ? null : mine ? (mine === 'k' ? qk : qm) : Math.max(0, qk) + Math.max(0, qm), img, on: p.in_stock, hidden: p.hidden, cat: p.cat };
  };
  for (const p of prods) {
    const img = (p.img || [])[0] || '';
    if (p.variants) for (const v of vItems(p)) rows.push(row(p, v.n, v.img || img));
    else rows.push(row(p, '', img));
  }
  const { results: w } = await env.DB.prepare('SELECT product_id,variant,COUNT(*) n FROM restock_alerts WHERE ready_at IS NULL GROUP BY product_id,variant').all();
  const wm = new Map(w.map(r => [r.product_id + '\u0001' + r.variant, r.n]));
  for (const r of rows) r.waiting = wm.get(r.id + '\u0001' + r.variant) || 0;
  return json({ rows, branch: s.branch });
});
// set the count of one branch. Branch staff change their own branch; the owner / all-branch staff pick the branch.
on('PUT', '/admin/stock', async ({ request, env, waitUntil }) => {
  const s = await staffUser(request, env); const b = await body(request);
  const pid = str(b.product_id, 80), variant = str(b.variant, 120);
  const branch = s.branch !== 'all' ? s.branch : (b.branch === 'k' || b.branch === 'm' ? b.branch : fail(400, 'branch', 'اختر الفرع'));
  if (s.branch !== 'all' && b.branch && b.branch !== s.branch) fail(403, 'forbidden', 'تكدر تعدّل مخزون فرعك فقط');
  const p = await env.DB.prepare('SELECT data FROM products WHERE id=?').bind(pid).first();
  if (!p) fail(404, 'nf', 'المنتج غير موجود');
  const d = JSON.parse(p.data);
  if (d.variants ? !vItems(d).some(v => v.n === variant) : variant !== '') fail(400, 'variant', 'الخيار غير موجود');
  const totalOf = async () => (await env.DB.prepare('SELECT SUM(MAX(qty,0)) t, COUNT(*) n FROM bstock WHERE product_id=? AND variant=?').bind(pid, variant).first());
  const before = await totalOf();
  const old = await env.DB.prepare('SELECT qty FROM bstock WHERE branch=? AND product_id=? AND variant=?').bind(branch, pid, variant).first();
  if (b.qty === null || b.qty === '') {
    if (s.branch !== 'all') fail(403, 'forbidden', 'إلغاء العدّ للمدير فقط');
    await env.DB.prepare('DELETE FROM bstock WHERE product_id=? AND variant=?').bind(pid, variant).run();
    if (before.n && !before.t) await restocked(env, pid, variant, waitUntil);
    await audit(env, s, 'stock', pid, { variant, qty: null });
    return json({ ok: true, qty: null });
  }
  const qty = int(b.qty); if (qty === null || qty < 0 || qty > 100000) fail(400, 'qty', 'العدد غير صحيح');
  const t = now(), other = branch === 'k' ? 'm' : 'k';
  await env.DB.batch([
    env.DB.prepare('INSERT INTO bstock(branch,product_id,variant,qty,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(branch,product_id,variant) DO UPDATE SET qty=excluded.qty, updated_at=excluded.updated_at').bind(branch, pid, variant, qty, t),
    env.DB.prepare('INSERT OR IGNORE INTO bstock(branch,product_id,variant,qty,updated_at) VALUES(?,?,?,0,?)').bind(other, pid, variant, t)]);
  const after = await totalOf();
  if (after.t > 0 && (!before.n || before.t <= 0)) await restocked(env, pid, variant, waitUntil);
  await audit(env, s, 'stock', pid, { variant, branch, from: old ? old.qty : null, to: qty });
  return json({ ok: true, qty });
});

// customer files: every phone that ordered (with or without an account) + every registered account
const phoneIndex = async () => {};
const DONE = `status IN ('accepted','out','delivered')`;
on('GET', '/admin/clients', async ({ request, env, url }) => {
  const s = await staffUser(request, env); await phoneIndex(env);
  const q = str(url.searchParams.get('q'), 40).replace(/[%_]/g, '');
  const br = s.branch === 'all' ? '' : ' AND branch=?';
  const brArgs = s.branch === 'all' ? [] : [s.branch];
  const like = q ? ` AND (phone LIKE ? OR name LIKE ?)` : '';
  const likeArgs = q ? [`%${q}%`, `%${q}%`] : [];
  const { results: rows } = await env.DB.prepare(`SELECT phone, COUNT(*) n, SUM(CASE WHEN ${DONE} THEN total ELSE 0 END) spent,
      MIN(created_at) first, MAX(created_at) last, MAX(id) last_id FROM orders WHERE 1=1${br}${like} GROUP BY phone ORDER BY last DESC LIMIT 500`)
    .bind(...brArgs, ...likeArgs).all();
  const byPhone = new Map(rows.map(r => [r.phone, { ...r, registered: false }]));
  // latest name/city for each phone
  if (rows.length) {
    const ids = rows.map(r => r.last_id);
    for (let i = 0; i < ids.length; i += 90) {
      const part = ids.slice(i, i + 90);
      const { results } = await env.DB.prepare(`SELECT phone,name,city FROM orders WHERE id IN (${part.map(() => '?').join(',')})`).bind(...part).all();
      for (const o of results) Object.assign(byPhone.get(o.phone) || {}, { name: o.name, city: o.city });
    }
  }
  // registered accounts (owner / all-branch staff also see accounts that never ordered)
  const { results: accs } = await env.DB.prepare(`SELECT id,phone,name,city,w_status,shop_name,created_at,deleted_at FROM customers WHERE 1=1${like} ORDER BY id DESC LIMIT 500`).bind(...likeArgs).all();
  for (const a of accs) {
    const r = byPhone.get(a.phone);
    if (r) Object.assign(r, { registered: true, deleted_at: a.deleted_at, account_id: a.id, w_status: a.w_status, shop_name: a.shop_name, acc_name: a.name });
    else if (s.branch === 'all') byPhone.set(a.phone, { phone: a.phone, name: a.name, city: a.city, n: 0, spent: 0, first: null, last: a.created_at, registered: true, deleted_at: a.deleted_at, account_id: a.id, w_status: a.w_status, shop_name: a.shop_name });
  }
  const list = [...byPhone.values()].sort((x, y) => (y.last || 0) - (x.last || 0));
  return json({ clients: list.slice(0, 500), total: list.length });
});
on('GET', '/admin/clients/:phone', async ({ request, env, params }) => {
  const s = await staffUser(request, env); await phoneIndex(env);
  const phone = String(params.phone || '').replace(/\D/g, '').slice(0, 11);
  if (phone.length !== 11) fail(400, 'phone', 'رقم غير صحيح');
  const br = s.branch === 'all' ? '' : ' AND branch=?';
  const { results } = await env.DB.prepare(`SELECT * FROM orders WHERE phone=?${br} ORDER BY id DESC LIMIT 300`).bind(phone, ...(s.branch === 'all' ? [] : [s.branch])).all();
  const acc = await env.DB.prepare('SELECT id,phone,phone2,name,w_status,shop_name,shop_addr,w_code,city,addr,created_at,deleted_at,phone_verified,ref_state FROM customers WHERE phone=?').bind(phone).first();
  const shop = await env.DB.prepare(`SELECT SUM(kind='sale') n, COALESCE(SUM(CASE WHEN kind='sale' THEN total ELSE -total END),0) total, COALESCE(SUM(debt),0) debt FROM pos_sales WHERE phone=?`).bind(phone).first();
  const paid = await env.DB.prepare('SELECT COALESCE(SUM(amount_iqd),0) p FROM pos_payments WHERE phone=?').bind(phone).first();
  shop.debt -= paid.p;
  if (!results.length && !shop.n && !(acc && s.branch === 'all')) fail(404, 'nf', 'لا يوجد زبون بهذا الرقم');
  const orders = results.map(o => orderOut(o, true));
  const done = orders.filter(o => ['accepted', 'out', 'delivered'].includes(o.status));
  const addrs = [...new Set(orders.filter(o => !o.pick && o.addr).map(o => `${o.city} — ${o.addr}`))].slice(0, 10);
  const top = {};
  for (const o of done) for (const it of o.items) { const k = it.name + (it.note ? ' — ' + it.note : ''); top[k] = (top[k] || 0) + it.qty; }
  return json({
    phone, account: acc || null, shop,
    name: orders[0]?.name || acc?.name || '', city: orders[0]?.city || acc?.city || '',
    stats: { orders: orders.length, done: done.length, rejected: orders.filter(o => o.status === 'rejected').length,
      spent: done.reduce((a, o) => a + o.total, 0), disc: done.reduce((a, o) => a + o.disc, 0),
      first: orders.length ? orders[orders.length - 1].created_at : null, last: orders[0]?.created_at || null,
      branches: { k: orders.filter(o => o.branch === 'k').length, m: orders.filter(o => o.branch === 'm').length },
      sources: { app: orders.filter(o => o.source === 'app').length, web: orders.filter(o => o.source === 'web').length } },
    addresses: addrs,
    top: Object.entries(top).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, qty]) => ({ name, qty })),
    orders: orders.map(o => ({ id: o.id, created_at: o.created_at, status: o.status, branch: o.branch, source: o.source, total: o.total, count: o.items.reduce((a, i) => a + i.qty, 0) })),
  });
});

// wholesale customers
on('GET', '/admin/customers', async ({ request, env, url }) => {
  await staffUser(request, env, true);
  const w = url.searchParams.get('w');
  const sql = `SELECT id,phone,name,w_status,shop_name,shop_addr,city,created_at,(SELECT COUNT(*) FROM orders WHERE customer_id=customers.id) orders FROM customers
    ${w ? 'WHERE w_status=?' : ''} ORDER BY (w_status='pending') DESC, id DESC LIMIT 300`;
  const { results } = await (w ? env.DB.prepare(sql).bind(w) : env.DB.prepare(sql)).all();
  return json({ customers: results });
});
on('POST', '/admin/customers/:id/wholesale', async ({ request, env, params, waitUntil }) => {
  await staffUser(request, env, true); const b = await body(request);
  const st = ['approved', 'rejected', null].includes(b.status) ? b.status : fail(400, 'status', 'حالة غير صحيحة');
  await env.DB.prepare('UPDATE customers SET w_status=? WHERE id=?').bind(st, int(params.id)).run();
  if (st === 'approved') waitUntil(notifyCustomer(env, int(params.id), 'تمت الموافقة على حساب الجملة', 'أسعار الجملة ظاهرة لك الآن في التطبيق', {}));
  return json({ ok: true });
});

// staff accounts (owner only)
on('GET', '/admin/staff', async ({ request, env }) => {
  await staffUser(request, env, true);
  const { results } = await env.DB.prepare('SELECT id,username,name,role,branch,active,must_change,created_at FROM staff ORDER BY id').all();
  return json({ staff: results });
});
on('POST', '/admin/staff', async ({ request, env }) => {
  const me = await staffUser(request, env, true); const b = await body(request);
  const username = str(b.username, 40).toLowerCase(); if (!/^[a-z0-9_.]{3,40}$/.test(username)) fail(400, 'username', 'اسم المستخدم: أحرف إنگليزية وأرقام فقط');
  const pass = String(b.password || ''); if (pass.length < 8) fail(400, 'password', 'كلمة السر يجب أن تكون 8 أحرف على الأقل');
  const role = ['owner', 'cashier'].includes(b.role) ? b.role : 'staff', branch = ['k', 'm'].includes(b.branch) ? b.branch : 'all';
  if (role === 'cashier' && branch === 'all') fail(400, 'branch', 'حساب الكاشير لازم يكون لفرع واحد');
  if (await env.DB.prepare('SELECT 1 FROM staff WHERE username=?').bind(username).first()) fail(409, 'username', 'اسم المستخدم موجود، اختر اسم ثاني');
  const salt = rand(16);
  await env.DB.prepare('INSERT INTO staff(username,name,pass,salt,role,branch,must_change,active,created_at) VALUES(?,?,?,?,?,?,1,1,?)')
    .bind(username, str(b.name, 60) || username, await hashPass(pass, salt, env), salt, role, branch, now()).run();
  await audit(env, me, 'staff_add', username, { role, branch });
  return json({ ok: true }, 201);
});
on('PATCH', '/admin/staff/:id', async ({ request, env, params }) => {
  const me = await staffUser(request, env, true); const b = await body(request); const id = int(params.id);
  if (id === me.id && (b.active === false || b.role === 'staff')) fail(400, 'self', 'لا يمكنك إيقاف حسابك أو تقليل صلاحيتك');
  const sets = [], args = [];
  if (b.name) { sets.push('name=?'); args.push(str(b.name, 60)); }
  if (['owner', 'staff', 'cashier'].includes(b.role)) { sets.push('role=?'); args.push(b.role); }
  const cur = await env.DB.prepare('SELECT role,branch,username FROM staff WHERE id=?').bind(id).first();
  if (!cur) fail(404, 'nf', 'الحساب غير موجود');
  if ((b.role || cur.role) === 'cashier' && (b.branch || cur.branch) === 'all') fail(400, 'branch', 'حساب الكاشير لازم يكون لفرع واحد');
  if (['all', 'k', 'm'].includes(b.branch)) { sets.push('branch=?'); args.push(b.branch); }
  if (typeof b.active === 'boolean') { sets.push('active=?'); args.push(b.active ? 1 : 0); }
  if (b.password) { if (String(b.password).length < 8) fail(400, 'password', 'كلمة السر يجب أن تكون 8 أحرف على الأقل');
    const salt = rand(16); sets.push('pass=?', 'salt=?', 'must_change=1'); args.push(await hashPass(String(b.password), salt, env), salt); }
  if (!sets.length) return json({ ok: true });
  await env.DB.prepare(`UPDATE staff SET ${sets.join(', ')} WHERE id=?`).bind(...args, id).run();
  if (b.active === false || b.password || b.role || b.branch) await env.DB.prepare(`DELETE FROM sessions WHERE kind='s' AND uid=?`).bind(id).run();
  await audit(env, me, 'staff_edit', cur.username, { role: b.role, branch: b.branch, active: b.active, password: b.password ? 'تغيّرت' : undefined });
  return json({ ok: true });
});


// ----- POS (cashier), transfers and the activity log live in srv/pos.js; delegates in srv/reps.js -----
const H = { json, fail, str, int, digits, now, DAY, body, staffUser, session, newSession, allProducts, vItems, stockKey, BRANCHES, CITIES, KURDISTAN, rand, sha256,
  hashPass, checkPass, guard, failed, cleared, audit, dayOf, orderOut, notifyStaff, restocked, publicP, effectiveInStock };
H.customer = customer;
const G = growth(H);
registerPos(on, H);
registerReps(on, H);
G.routes(on);

// one-time setup: creates tables, loads the catalogue and the first staff accounts.
// Needs the SETUP_KEY secret and refuses to run once any staff account exists.
on('POST', '/setup', async ({ request, env }) => {
  if (!env.SETUP_KEY || request.headers.get('x-setup-key') !== env.SETUP_KEY) fail(403, 'forbidden', 'Forbidden');
  const split = sql => sql.split(/;\s*\n/).map(x => x.replace(/^\s*--.*$/gm, '').trim()).filter(Boolean);
  for (const q of split(SCHEMA)) await env.DB.prepare(q).run();
  if (await env.DB.prepare('SELECT 1 FROM staff LIMIT 1').first()) fail(409, 'done', 'Setup already done');
  const b = await body(request);
  const seed = split(SEED);
  for (let i = 0; i < seed.length; i += 20) await env.DB.batch(seed.slice(i, i + 20).map(q => env.DB.prepare(q)));
  try { await env.DB.prepare(`INSERT INTO sqlite_sequence(name,seq) SELECT 'orders',1000 WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name='orders')`).run(); } catch {}
  const made = [];
  for (const s of (b.staff || []).slice(0, 10)) {
    const salt = rand(16);
    await env.DB.prepare('INSERT INTO staff(username,name,pass,salt,role,branch,must_change,active,created_at) VALUES(?,?,?,?,?,?,1,1,?)')
      .bind(str(s.username, 40).toLowerCase(), str(s.name, 60), await hashPass(String(s.password), salt, env), salt, s.role === 'owner' ? 'owner' : 'staff', ['k', 'm'].includes(s.branch) ? s.branch : 'all', now()).run();
    made.push(s.username);
  }
  const n = await env.DB.prepare('SELECT COUNT(*) n FROM products').first();
  return json({ ok: true, products: n.n, staff: made });
});

// ---------- entry ----------
// one-time schema additions for the live database (safe to run again)
let migrated = false;
async function migrate(env) {
  if (migrated) return;
  const run = async sql => { try { await env.DB.prepare(sql).run(); } catch (e) { if (!/duplicate column|already exists/i.test(String(e.message))) throw e; } };
  await run('CREATE TABLE IF NOT EXISTS stock (product_id TEXT NOT NULL, variant TEXT NOT NULL DEFAULT \'\', qty INTEGER NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (product_id, variant))');
  await run('CREATE TABLE IF NOT EXISTS restock_alerts (customer_id INTEGER NOT NULL, product_id TEXT NOT NULL, variant TEXT NOT NULL DEFAULT \'\', created_at INTEGER NOT NULL, ready_at INTEGER, PRIMARY KEY (customer_id, product_id, variant))');
  await run('CREATE INDEX IF NOT EXISTS restock_ready ON restock_alerts(product_id, variant, ready_at)');
  await run('CREATE INDEX IF NOT EXISTS orders_phone ON orders(phone, created_at)');
  await run('ALTER TABLE customers ADD COLUMN free_ship INTEGER NOT NULL DEFAULT 0'); // 0 not yet, 1 available, 2 used
  await run('ALTER TABLE orders ADD COLUMN perk TEXT');
  await run('CREATE TABLE IF NOT EXISTS wholesale_codes (code TEXT PRIMARY KEY, note TEXT, created_by INTEGER, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_by INTEGER, used_at INTEGER, cancelled INTEGER NOT NULL DEFAULT 0)');
  await run('ALTER TABLE customers ADD COLUMN shop_addr TEXT');
  await run('ALTER TABLE customers ADD COLUMN w_code TEXT');
  await run('ALTER TABLE customers ADD COLUMN deleted_at INTEGER');
  await run('CREATE TABLE IF NOT EXISTS promo_codes (code TEXT PRIMARY KEY, kind TEXT NOT NULL, value INTEGER NOT NULL, min_sub INTEGER NOT NULL DEFAULT 0, max_uses INTEGER, per_customer INTEGER NOT NULL DEFAULT 1, starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1, uses INTEGER NOT NULL DEFAULT 0, note TEXT, created_at INTEGER NOT NULL)');
  await run('CREATE TABLE IF NOT EXISTS promo_uses (code TEXT NOT NULL, customer_id INTEGER NOT NULL, order_id INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (order_id))');
  await run('CREATE INDEX IF NOT EXISTS promo_uses_c ON promo_uses(code, customer_id)');
  await run('ALTER TABLE orders ADD COLUMN promo TEXT');
  // per-branch stock; the old single count moves to Karrada once
  await run('CREATE TABLE IF NOT EXISTS bstock (branch TEXT NOT NULL, product_id TEXT NOT NULL, variant TEXT NOT NULL DEFAULT \'\', qty INTEGER NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (branch, product_id, variant))');
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE key='bstock_v1'`).first())) {
    await env.DB.batch([
      env.DB.prepare(`INSERT OR IGNORE INTO bstock(branch,product_id,variant,qty,updated_at) SELECT 'k',product_id,variant,qty,updated_at FROM stock`),
      env.DB.prepare(`INSERT OR IGNORE INTO bstock(branch,product_id,variant,qty,updated_at) SELECT 'm',product_id,variant,0,updated_at FROM stock`),
      env.DB.prepare(`INSERT OR REPLACE INTO settings(key,value) VALUES('bstock_v1','1')`)]);
  }
  await run('CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER NOT NULL, staff_id INTEGER, staff_name TEXT, role TEXT, branch TEXT, action TEXT NOT NULL, ref TEXT, detail TEXT)');
  await run('CREATE INDEX IF NOT EXISTS audit_t ON audit(t)');
  for (const q of POS_SCHEMA) await run(q);
  for (const q of REP_SCHEMA) await run(q);
  for (const q of GROWTH_SCHEMA) await run(q);
  if (!(await env.DB.prepare(`SELECT 1 FROM settings WHERE key='refphones_v1'`).first())) // every number that ever had an account can never count as a "new friend"
    await env.DB.batch([env.DB.prepare('INSERT OR IGNORE INTO referral_phones(phone,first_at) SELECT phone, created_at FROM customers'),
      env.DB.prepare(`INSERT OR REPLACE INTO settings(key,value) VALUES('refphones_v1','1')`)]);
  migrated = true;
}

// accounts deleted from the app stay restorable for 30 days, then everything personal is removed
const GRACE_DAYS = 30;
let lastPurge = 0;
async function purgeDeleted(env) {
  if (Date.now() - lastPurge < 3600e3) return;
  lastPurge = Date.now();
  const cut = now() - GRACE_DAYS * DAY;
  const { results } = await env.DB.prepare('SELECT id FROM customers WHERE deleted_at IS NOT NULL AND deleted_at<? LIMIT 200').bind(cut).all();
  for (const { id } of results) await eraseCustomer(env, id);
}
async function eraseCustomer(env, id) {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM sessions WHERE kind='c' AND uid=?`).bind(id),
    env.DB.prepare('DELETE FROM favorites WHERE customer_id=?').bind(id),
    env.DB.prepare('DELETE FROM restock_alerts WHERE customer_id=?').bind(id),
    env.DB.prepare(`DELETE FROM push_subs WHERE kind='customer' AND uid=?`).bind(id),
    env.DB.prepare('UPDATE orders SET customer_id=NULL WHERE customer_id=?').bind(id),
    env.DB.prepare('DELETE FROM customers WHERE id=?').bind(id)]);
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api/, '') || '/';
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE', 'access-control-allow-headers': 'authorization,content-type', 'access-control-max-age': '86400' } });
  if (!env.DB) return err(503, 'not_configured', 'Database not connected');
  try { await migrate(env); } catch (e) { console.error('migrate', e); }
  try { await purgeDeleted(env); } catch (e) { console.error('purge', e); }
  for (const r of routes) {
    if (r.method !== request.method) continue;
    const m = path.match(r.re); if (!m) continue;
    try {
      const res = await r.fn({ request, env, url, params: Object.fromEntries(Object.entries(m.groups || {}).map(([k, v]) => [k, decodeURIComponent(v)])), waitUntil: p => context.waitUntil(p) });
      res.headers.set('access-control-allow-origin', '*');
      return res;
    } catch (e) {
      if (e instanceof HttpError) return err(e.s, e.c, e.message);
      console.error(e);
      return err(500, 'server', 'حدث خطأ، حاول مرة أخرى');
    }
  }
  return err(404, 'not_found', 'Not found');
}
