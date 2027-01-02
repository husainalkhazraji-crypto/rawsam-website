// Rawsam — delegates (مندوبين).
// A delegate signs in to /rep/ with their own account, keeps their own shop pages (name + logo),
// and sends orders for their customers. The order lands in the branch order list marked with the delegate,
// prints with the delegate's page name and logo, and takes stock from Karrada.
// Delegate prices: each line at least our retail price (higher is fine); a discount on the whole order is allowed.
// Their customers get no app perks and no Rawsam messages.
// The owner types the delegate's profit on each order, marks orders "تم الحساب" (added to the delegate's balance),
// then "تمت المحاسبة" pays the balance out and moves those orders to the archive.

export const REP_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS reps (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL, phone TEXT,
    pass TEXT NOT NULL, salt TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, must_change INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS rep_pages (id INTEGER PRIMARY KEY AUTOINCREMENT, rep_id INTEGER NOT NULL, name TEXT NOT NULL, logo TEXT,
    active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS rep_settlements (id INTEGER PRIMARY KEY AUTOINCREMENT, rep_id INTEGER NOT NULL, amount INTEGER NOT NULL, n INTEGER NOT NULL,
    by_name TEXT, note TEXT, created_at INTEGER NOT NULL)`,
  'ALTER TABLE orders ADD COLUMN rep_id INTEGER',
  'ALTER TABLE orders ADD COLUMN rep_page TEXT',
  'ALTER TABLE orders ADD COLUMN rep_profit INTEGER',
  'ALTER TABLE orders ADD COLUMN rep_state TEXT',
  'ALTER TABLE orders ADD COLUMN rep_settle INTEGER',
  'CREATE INDEX IF NOT EXISTS orders_rep ON orders(rep_id, rep_state)',
];
const REP_BRANCH = 'k';

export function registerReps(on, H) {
  const { json, fail, str, int, digits, now, DAY, body, staffUser, session, newSession, allProducts, vItems, stockKey, BRANCHES, CITIES, KURDISTAN, rand, sha256,
    hashPass, checkPass, guard, failed, cleared, audit, orderOut, notifyStaff, publicP, effectiveInStock } = H;

  async function repUser(request, env) {
    const uid = await session(request, env, 'r');
    const r = uid ? await env.DB.prepare('SELECT id,username,name,phone,active,must_change FROM reps WHERE id=?').bind(uid).first() : null;
    if (!r || !r.active) fail(401, 'auth', 'سجّل الدخول أولاً');
    return r;
  }
  const balanceOf = async (env, id) => (await env.DB.prepare(`SELECT COALESCE(SUM(rep_profit),0) b, COUNT(*) n FROM orders WHERE rep_id=? AND rep_state='counted'`).bind(id).first());
  const pagesOf = async (env, id) => (await env.DB.prepare('SELECT id,name,logo,active FROM rep_pages WHERE rep_id=? ORDER BY id').bind(id).all()).results;
  // what the delegate may see of their own order: everything except staff-only notes; profit once it is counted
  const repOrderOut = o => {
    const x = orderOut(o, true);
    return { ...x, staff_note: undefined, page: o.rep_page ? JSON.parse(o.rep_page) : null, state: o.rep_state,
      profit: o.rep_state ? o.rep_profit : null, settle: o.rep_settle };
  };

  // price a delegate's cart against our retail prices, and check Karrada's stock
  async function priceRep(env, b) {
    if (!Array.isArray(b.items) || !b.items.length) fail(400, 'empty', 'الطلب فارغ');
    if (b.items.length > 80) fail(400, 'too_many', 'عدد المواد كبير');
    const prods = new Map((await allProducts(env)).map(p => [p.id, p]));
    const lines = []; let sub = 0;
    for (const it of b.items) {
      const p = prods.get(str(it.id, 80)); const qty = int(it.qty);
      if (!p) fail(400, 'gone', 'أحد المواد لم يعد متوفراً، حدّث الصفحة');
      if (!effectiveInStock(p)) fail(400, 'out_of_stock', `${p.ar} نفذ`);
      if (!qty || qty < 1 || qty > 999) fail(400, 'qty', `العدد غير صحيح: ${p.ar}`);
      const note = str(it.note, 120);
      let base = p.price;
      if (p.variants) { const v = vItems(p).find(x => x.n === note); if (!v) fail(400, 'variant', `اختر ${p.variants.label.ar} لـ ${p.ar}`); base = v.price || p.price || null; }
      const price = int(it.price) || base;
      if (!price || price < 1) fail(400, 'price', `اكتب سعر ${p.ar}`);
      if (base && price < base) fail(400, 'price', `${p.ar}${note ? ' (' + note + ')' : ''}: ما تكدر تبيع أقل من سعر روسم ${base.toLocaleString('en-US')} د.ع. تكدر تسوي خصم على الطلب`);
      sub += price * qty;
      lines.push({ id: p.id, name: p.msg ? p.msg.ar : p.ar, note, unit: p.unit ? p.unit.ar : '', qty, price, base: base || null, line: price * qty, img: (p.img || [])[0] || '' });
    }
    const disc = Math.max(0, int(b.disc) || 0); if (disc > sub) fail(400, 'disc', 'الخصم أكبر من مجموع الطلب');
    const pick = !!b.pick;
    const fee = pick ? 0 : Math.min(100000, Math.max(0, int(b.fee) ?? 5000));
    const need = new Map();
    for (const l of lines) { const p = prods.get(l.id), k = stockKey(p, l.note); const key = l.id + '\u0001' + k; need.set(key, { p, k, note: l.note, qty: (need.get(key)?.qty || 0) + l.qty }); }
    const take = [];
    for (const n of need.values()) {
      if (n.p._stock[n.k] === undefined) continue;
      const here = Math.max(0, n.p._bstock[REP_BRANCH][n.k] ?? 0);
      const label = n.p.ar + (n.note ? ` (${n.note})` : '');
      if (n.qty > here) fail(409, 'stock', here ? `${label}: المتوفر ${here} فقط` : `${label} نفذ من مخزن الكرادة`);
      take.push({ id: n.p.id, variant: n.k, qty: n.qty, branch: REP_BRANCH });
    }
    return { lines, sub, disc, fee, total: sub - disc + fee, pick, take };
  }
  async function take(env, list) {
    const done = [];
    for (const t of list) {
      const r = await env.DB.prepare('UPDATE bstock SET qty=qty-?, updated_at=? WHERE branch=? AND product_id=? AND variant=? AND qty>=?').bind(t.qty, now(), t.branch, t.id, t.variant, t.qty).run();
      if (!r.meta.changes) { await give(env, done); fail(409, 'stock', 'الكمية المتوفرة تغيّرت، حدّث الصفحة وحاول مرة ثانية'); }
      done.push(t);
    }
    return done;
  }
  const give = async (env, list) => { for (const t of list) await env.DB.prepare('UPDATE bstock SET qty=qty+?, updated_at=? WHERE branch=? AND product_id=? AND variant=?').bind(t.qty, now(), t.branch, t.id, t.variant).run(); };
  const takenOf = async (env, o) => {
    const out = [];
    for (const l of JSON.parse(o.items).filter(l => l.s)) {
      const p = await env.DB.prepare('SELECT data FROM products WHERE id=?').bind(l.id).first();
      out.push({ id: l.id, variant: p && JSON.parse(p.data).variants ? l.note : '', qty: l.qty, branch: o.branch });
    }
    return out;
  };
  const markTaken = (lines, taken) => { const k = new Set(taken.map(x => x.id + '\u0001' + x.variant)); return lines.map(l => k.has(l.id + '\u0001' + l.note) || k.has(l.id + '\u0001') ? { ...l, s: 1 } : l); };
  function customerFields(b) {
    const name = str(b.name, 60), phone = digits(b.phone), city = str(b.city, 40), addr = str(b.addr, 250), note = str(b.note, 500);
    if (name.length < 2) fail(400, 'name', 'اكتب اسم الزبون');
    if (phone.length !== 11) fail(400, 'phone', 'رقم الزبون يجب أن يكون 11 رقماً');
    if (!CITIES.includes(city) || KURDISTAN.includes(city)) fail(400, 'city', 'اختر المحافظة');
    if (!b.pick && addr.length < 3) fail(400, 'addr', 'اكتب العنوان');
    return { name, phone, city, addr: b.pick ? null : addr, note: note || null };
  }
  async function pageOf(env, rep, id) {
    const p = await env.DB.prepare('SELECT id,name,logo FROM rep_pages WHERE id=? AND rep_id=? AND active=1').bind(int(id), rep.id).first();
    if (!p) fail(400, 'page', 'اختر البيج اللي ينطلب باسمه');
    return JSON.stringify({ id: p.id, name: p.name, logo: p.logo || null, rep: rep.name });
  }

  // ----- delegate sign-in -----
  on('POST', '/rep/login', async ({ request, env }) => {
    const b = await body(request); const u = str(b.username, 40).toLowerCase(); const key = 'r:' + u;
    await guard(env, key);
    const r = await env.DB.prepare('SELECT * FROM reps WHERE username=? AND active=1').bind(u).first();
    if (!r || !(await checkPass(String(b.password || ''), r.salt, r.pass, env))) { await failed(env, key); fail(401, 'bad_login', 'اسم المستخدم أو كلمة السر غير صحيحة'); }
    await cleared(env, key);
    return json({ token: await newSession(env, 'r', r.id, 30), rep: { id: r.id, name: r.name, must_change: !!r.must_change } });
  });
  on('GET', '/rep/me', async ({ request, env }) => {
    const r = await repUser(request, env); const bal = await balanceOf(env, r.id);
    return json({ rep: r, pages: await pagesOf(env, r.id), balance: bal.b, counted: bal.n });
  });
  on('POST', '/rep/password', async ({ request, env }) => {
    const r = await repUser(request, env); const b = await body(request);
    const row = await env.DB.prepare('SELECT pass,salt FROM reps WHERE id=?').bind(r.id).first();
    if (!(await checkPass(String(b.old || ''), row.salt, row.pass, env))) fail(401, 'bad_login', 'كلمة السر الحالية غير صحيحة');
    const p = String(b.password || ''); if (p.length < 8) fail(400, 'password', 'كلمة السر يجب أن تكون 8 أحرف على الأقل');
    const salt = rand(16);
    await env.DB.batch([env.DB.prepare('UPDATE reps SET pass=?, salt=?, must_change=0 WHERE id=?').bind(await hashPass(p, salt, env), salt, r.id),
      env.DB.prepare(`DELETE FROM sessions WHERE kind='r' AND uid=?`).bind(r.id)]);
    return json({ token: await newSession(env, 'r', r.id, 30) });
  });
  on('GET', '/rep/products', async ({ request, env }) => {
    await repUser(request, env);
    const cats = await env.DB.prepare(`SELECT value FROM settings WHERE key='categories'`).first();
    const prods = (await allProducts(env)).filter(effectiveInStock);
    return json({ categories: cats ? JSON.parse(cats.value) : [], products: prods.map(p => {
      const o = publicP(p, false);
      const left = k => p._stock[k] === undefined ? null : Math.max(0, p._bstock[REP_BRANCH][k] ?? 0);
      o.left = p.variants ? Object.fromEntries(vItems(p).map(v => [v.n, left(v.n)])) : { '': left('') };
      delete o.avail; return o;
    }) });
  });

  // ----- the delegate's own shop pages (name + logo printed on the invoice) -----
  on('POST', '/rep/images', async ({ request, env }) => {
    const r = await repUser(request, env);
    if ((request.headers.get('content-type') || '') !== 'image/jpeg') fail(415, 'type', 'JPEG فقط');
    const buf = await request.arrayBuffer();
    if (buf.byteLength > 1_000_000) fail(413, 'big', 'الصورة كبيرة');
    const u8 = new Uint8Array(buf); if (u8[0] !== 0xFF || u8[1] !== 0xD8) fail(400, 'type', 'JPEG فقط');
    const name = `r${r.id}` + rand(9).replace(/[^a-zA-Z0-9]/g, '');
    await env.IMAGES.put(`r/${name}.jpg`, buf);
    return json({ path: `/api/img/r/${name}.jpg` });
  });
  const logoOf = v => { const l = str(v, 200); if (l && !/^\/api\/img\/r\/r\d+[A-Za-z0-9]+\.jpg$/.test(l)) fail(400, 'logo', 'اللوكو غير صحيح'); return l || null; };
  on('POST', '/rep/pages', async ({ request, env }) => {
    const r = await repUser(request, env); const b = await body(request);
    const name = str(b.name, 60); if (name.length < 2) fail(400, 'name', 'اكتب اسم البيج');
    const n = await env.DB.prepare('SELECT COUNT(*) n FROM rep_pages WHERE rep_id=?').bind(r.id).first();
    if (n.n >= 20) fail(400, 'many', 'عدد البيجات كبير');
    await env.DB.prepare('INSERT INTO rep_pages(rep_id,name,logo,active,created_at) VALUES(?,?,?,1,?)').bind(r.id, name, logoOf(b.logo), now()).run();
    return json({ pages: await pagesOf(env, r.id) }, 201);
  });
  on('PATCH', '/rep/pages/:id', async ({ request, env, params }) => {
    const r = await repUser(request, env); const b = await body(request);
    const p = await env.DB.prepare('SELECT * FROM rep_pages WHERE id=? AND rep_id=?').bind(int(params.id), r.id).first();
    if (!p) fail(404, 'nf', 'البيج غير موجود');
    const name = b.name !== undefined ? str(b.name, 60) : p.name; if (name.length < 2) fail(400, 'name', 'اكتب اسم البيج');
    const logo = b.logo !== undefined ? logoOf(b.logo) : p.logo;
    const active = typeof b.active === 'boolean' ? (b.active ? 1 : 0) : p.active;
    await env.DB.prepare('UPDATE rep_pages SET name=?, logo=?, active=? WHERE id=?').bind(name, logo, active, p.id).run();
    return json({ pages: await pagesOf(env, r.id) });
  });

  // ----- delegate orders -----
  on('POST', '/rep/orders/quote', async ({ request, env }) => {
    await repUser(request, env); const b = await body(request);
    const { take: _t, ...q } = await priceRep(env, b);
    return json(q);
  });
  on('POST', '/rep/orders', async ({ request, env, waitUntil }) => {
    const r = await repUser(request, env); const b = await body(request);
    const cf = customerFields(b), page = await pageOf(env, r, b.page_id);
    const recent = await env.DB.prepare('SELECT COUNT(*) n FROM orders WHERE rep_id=? AND created_at>?').bind(r.id, now() - 600).first();
    if (recent.n >= 30) fail(429, 'too_many', 'طلبات كثيرة خلال وقت قصير، انتظر شوي');
    const q = await priceRep(env, b);
    const taken = await take(env, q.take);
    const t = now();
    let res;
    try {
      res = await env.DB.prepare(`INSERT INTO orders(code,customer_id,source,branch,name,phone,city,pick,addr,note,items,sub,disc,fee,total,partial,wholesale,status,history,created_at,updated_at,rep_id,rep_page)
        VALUES(?,NULL,'rep',?,?,?,?,?,?,?,?,?,?,?,?,0,0,'new',?,?,?,?,?)`)
        .bind(rand(9), REP_BRANCH, cf.name, cf.phone, cf.city, q.pick ? 1 : 0, cf.addr, cf.note, JSON.stringify(markTaken(q.lines, taken)), q.sub, q.disc, q.fee, q.total,
          JSON.stringify([{ s: 'new', t, by: 'المندوب ' + r.name }]), t, t, r.id, page).run();
    } catch (e) { await give(env, taken); throw e; }
    waitUntil(notifyStaff(env, REP_BRANCH));
    const o = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(res.meta.last_row_id).first();
    return json({ order: repOrderOut(o) }, 201);
  });
  // change an order before the branch accepts it; the branch sees the change within seconds
  on('PUT', '/rep/orders/:id', async ({ request, env, params, waitUntil }) => {
    const r = await repUser(request, env); const b = await body(request);
    const o = await env.DB.prepare('SELECT * FROM orders WHERE id=? AND rep_id=?').bind(int(params.id), r.id).first();
    if (!o) fail(404, 'nf', 'الطلب غير موجود');
    if (o.status !== 'new') fail(409, 'accepted', 'الفرع قبل الطلب، ما يصير تعديله. تواصل ويا الفرع');
    const cf = customerFields(b), page = await pageOf(env, r, b.page_id);
    const old = await takenOf(env, o);
    await give(env, old);
    let q, taken;
    try { q = await priceRep(env, b); taken = await take(env, q.take); }
    catch (e) { await take(env, old).catch(() => {}); throw e; }
    const hist = JSON.parse(o.history || '[]'); hist.push({ s: 'edited', t: now(), by: 'المندوب ' + r.name });
    const t = Math.max(now(), o.updated_at + 1);
    const u = await env.DB.prepare(`UPDATE orders SET name=?, phone=?, city=?, pick=?, addr=?, note=?, items=?, sub=?, disc=?, fee=?, total=?, rep_page=?, history=?, updated_at=?
      WHERE id=? AND status='new' AND updated_at=?`).bind(cf.name, cf.phone, cf.city, q.pick ? 1 : 0, cf.addr, cf.note, JSON.stringify(markTaken(q.lines, taken)), q.sub, q.disc, q.fee, q.total,
      page, JSON.stringify(hist), t, o.id, o.updated_at).run();
    if (!u.meta.changes) { await give(env, taken); await take(env, old).catch(() => {}); fail(409, 'accepted', 'تغيّر الطلب من الفرع قبل لحظات، حدّث الصفحة'); }
    waitUntil(notifyStaff(env, o.branch));
    return json({ order: repOrderOut(await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(o.id).first()) });
  });
  on('POST', '/rep/orders/:id/cancel', async ({ request, env, params, waitUntil }) => {
    const r = await repUser(request, env);
    const o = await env.DB.prepare('SELECT * FROM orders WHERE id=? AND rep_id=?').bind(int(params.id), r.id).first();
    if (!o) fail(404, 'nf', 'الطلب غير موجود');
    if (o.status !== 'new') fail(409, 'accepted', 'الفرع قبل الطلب، ما يصير إلغاؤه من هنا');
    const hist = JSON.parse(o.history || '[]'); hist.push({ s: 'cancelled', t: now(), by: 'المندوب ' + r.name });
    const u = await env.DB.prepare(`UPDATE orders SET status='cancelled', history=?, updated_at=? WHERE id=? AND status='new'`).bind(JSON.stringify(hist), Math.max(now(), o.updated_at + 1), o.id).run();
    if (!u.meta.changes) fail(409, 'accepted', 'الفرع قبل الطلب');
    await give(env, await takenOf(env, o));
    waitUntil(notifyStaff(env, o.branch));
    return json({ order: repOrderOut(await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(o.id).first()) });
  });
  on('GET', '/rep/orders', async ({ request, env, url }) => {
    const r = await repUser(request, env);
    const st = url.searchParams.get('state');
    const where = st === 'settled' ? `rep_state='settled'` : st === 'counted' ? `rep_state='counted'` : `(rep_state IS NULL)`;
    const { results } = await env.DB.prepare(`SELECT * FROM orders WHERE rep_id=? AND ${where} ORDER BY id DESC LIMIT 300`).bind(r.id).all();
    const { results: sets } = st === 'settled' ? await env.DB.prepare('SELECT * FROM rep_settlements WHERE rep_id=? ORDER BY id DESC LIMIT 100').bind(r.id).all() : { results: [] };
    return json({ orders: results.map(repOrderOut), settlements: sets, server_time: now() });
  });
  on('GET', '/rep/orders/:id', async ({ request, env, params }) => {
    const r = await repUser(request, env);
    const o = await env.DB.prepare('SELECT * FROM orders WHERE id=? AND rep_id=?').bind(int(params.id), r.id).first();
    if (!o) fail(404, 'nf', 'الطلب غير موجود');
    return json({ order: repOrderOut(o) });
  });

  // ----- owner: delegate accounts, profit and settling -----
  on('GET', '/admin/reps', async ({ request, env }) => {
    await staffUser(request, env, true);
    const { results } = await env.DB.prepare(`SELECT r.id,r.username,r.name,r.phone,r.active,r.must_change,r.created_at,
      (SELECT COUNT(*) FROM orders o WHERE o.rep_id=r.id AND o.status IN ('new','accepted','out')) open,
      (SELECT COUNT(*) FROM orders o WHERE o.rep_id=r.id AND o.status='delivered' AND o.rep_state IS NULL) todo,
      (SELECT COALESCE(SUM(rep_profit),0) FROM orders o WHERE o.rep_id=r.id AND o.rep_state='counted') balance,
      (SELECT COALESCE(SUM(amount),0) FROM rep_settlements s WHERE s.rep_id=r.id) paid
      FROM reps r ORDER BY r.active DESC, r.name`).all();
    return json({ reps: results });
  });
  on('POST', '/admin/reps', async ({ request, env }) => {
    const s = await staffUser(request, env, true); const b = await body(request);
    const username = str(b.username, 40).toLowerCase(); if (!/^[a-z0-9_.]{3,40}$/.test(username)) fail(400, 'username', 'اسم المستخدم: أحرف إنگليزية وأرقام فقط');
    const name = str(b.name, 60); if (name.length < 2) fail(400, 'name', 'اكتب اسم المندوب');
    const pass = String(b.password || ''); if (pass.length < 8) fail(400, 'password', 'كلمة السر يجب أن تكون 8 أحرف على الأقل');
    if (await env.DB.prepare('SELECT 1 FROM reps WHERE username=?').bind(username).first()) fail(409, 'username', 'اسم المستخدم موجود');
    const salt = rand(16);
    await env.DB.prepare('INSERT INTO reps(username,name,phone,pass,salt,active,must_change,created_at) VALUES(?,?,?,?,?,1,1,?)').bind(username, name, digits(b.phone) || null, await hashPass(pass, salt, env), salt, now()).run();
    await audit(env, s, 'rep_add', username, { name });
    return json({ ok: true }, 201);
  });
  on('PATCH', '/admin/reps/:id', async ({ request, env, params }) => {
    const s = await staffUser(request, env, true); const b = await body(request); const id = int(params.id);
    const sets = [], args = [];
    if (b.name) { sets.push('name=?'); args.push(str(b.name, 60)); }
    if (b.phone !== undefined) { sets.push('phone=?'); args.push(digits(b.phone) || null); }
    if (typeof b.active === 'boolean') { sets.push('active=?'); args.push(b.active ? 1 : 0); }
    if (b.password) { if (String(b.password).length < 8) fail(400, 'password', 'كلمة السر يجب أن تكون 8 أحرف على الأقل');
      const salt = rand(16); sets.push('pass=?', 'salt=?', 'must_change=1'); args.push(await hashPass(String(b.password), salt, env), salt); }
    if (!sets.length) return json({ ok: true });
    await env.DB.prepare(`UPDATE reps SET ${sets.join(', ')} WHERE id=?`).bind(...args, id).run();
    if (b.active === false || b.password) await env.DB.prepare(`DELETE FROM sessions WHERE kind='r' AND uid=?`).bind(id).run();
    await audit(env, s, 'rep_edit', id, { name: b.name, active: b.active, password: b.password ? 'تغيّرت' : undefined });
    return json({ ok: true });
  });
  on('GET', '/admin/reps/:id', async ({ request, env, params, url }) => {
    await staffUser(request, env, true); const id = int(params.id);
    const rep = await env.DB.prepare('SELECT id,username,name,phone,active,created_at FROM reps WHERE id=?').bind(id).first();
    if (!rep) fail(404, 'nf', 'المندوب غير موجود');
    const st = url.searchParams.get('state');
    const sid = int(url.searchParams.get('settle'));
    const where = sid ? 'rep_settle=?' : st === 'counted' ? `rep_state='counted'` : st === 'open' ? `status IN ('new','accepted','out')` : `rep_state IS NULL AND status='delivered'`;
    const { results } = await env.DB.prepare(`SELECT * FROM orders WHERE rep_id=? AND ${where} ORDER BY id DESC LIMIT 500`).bind(id, ...(sid ? [sid] : [])).all();
    const { results: sets } = await env.DB.prepare('SELECT * FROM rep_settlements WHERE rep_id=? ORDER BY id DESC LIMIT 100').bind(id).all();
    const bal = await balanceOf(env, id);
    return json({ rep, pages: await pagesOf(env, id), orders: results.map(o => ({ ...orderOut(o), page: o.rep_page ? JSON.parse(o.rep_page) : null, profit: o.rep_profit, state: o.rep_state, base: JSON.parse(o.items).reduce((a, l) => a + (l.base || 0) * l.qty, 0) })),
      balance: bal.b, counted: bal.n, settlements: sets });
  });
  // the profit the owner worked out for one order
  on('POST', '/admin/orders/:id/rep-profit', async ({ request, env, params }) => {
    const s = await staffUser(request, env, true); const b = await body(request);
    const o = await env.DB.prepare('SELECT id,rep_id,rep_state,rep_profit FROM orders WHERE id=?').bind(int(params.id)).first();
    if (!o || !o.rep_id) fail(404, 'nf', 'هذا مو طلب مندوب');
    if (o.rep_state === 'settled') fail(409, 'settled', 'هذا الطلب تمت محاسبته، ما يصير تغيير ربحه');
    const p = b.profit === null || b.profit === '' ? null : int(b.profit);
    if (p !== null && (p < -10_000_000 || p > 10_000_000)) fail(400, 'profit', 'المبلغ غير صحيح');
    if (p === null && o.rep_state === 'counted') fail(400, 'profit', 'ألغِ "تم الحساب" أولاً');
    await env.DB.prepare('UPDATE orders SET rep_profit=? WHERE id=?').bind(p, o.id).run();
    await audit(env, s, 'rep_profit', o.id, { from: o.rep_profit, to: p });
    return json({ ok: true });
  });
  // "تم الحساب": the profit is added to the delegate's balance (can be undone until settled)
  on('POST', '/admin/orders/:id/rep-count', async ({ request, env, params }) => {
    const s = await staffUser(request, env, true); const b = await body(request);
    const o = await env.DB.prepare('SELECT id,rep_id,rep_state,rep_profit,status FROM orders WHERE id=?').bind(int(params.id)).first();
    if (!o || !o.rep_id) fail(404, 'nf', 'هذا مو طلب مندوب');
    if (o.rep_state === 'settled') fail(409, 'settled', 'هذا الطلب تمت محاسبته');
    if (b.counted) {
      if (o.rep_profit === null) fail(400, 'profit', 'اكتب ربح المندوب أولاً');
      if (['rejected', 'cancelled'].includes(o.status)) fail(400, 'status', 'الطلب مرفوض أو ملغي');
      await env.DB.prepare(`UPDATE orders SET rep_state='counted' WHERE id=? AND rep_state IS NULL`).bind(o.id).run();
    } else await env.DB.prepare(`UPDATE orders SET rep_state=NULL WHERE id=? AND rep_state='counted'`).bind(o.id).run();
    await audit(env, s, b.counted ? 'rep_counted' : 'rep_uncounted', o.id, { profit: o.rep_profit });
    return json({ ok: true });
  });
  // "تمت المحاسبة": pay the balance out; those orders move to the archive and the balance goes back to 0
  on('POST', '/admin/reps/:id/settle', async ({ request, env, params }) => {
    const s = await staffUser(request, env, true); const b = await body(request); const id = int(params.id);
    const bal = await balanceOf(env, id);
    if (!bal.n) fail(400, 'none', 'ماكو طلبات "تم الحساب" حتى تتحاسب');
    const t = now();
    const r = await env.DB.prepare('INSERT INTO rep_settlements(rep_id,amount,n,by_name,note,created_at) VALUES(?,?,?,?,?,?)').bind(id, bal.b, bal.n, s.name, str(b.note, 200) || null, t).run();
    const sid = r.meta.last_row_id;
    await env.DB.prepare(`UPDATE orders SET rep_state='settled', rep_settle=? WHERE rep_id=? AND rep_state='counted'`).bind(sid, id).run();
    const chk = await env.DB.prepare('SELECT COALESCE(SUM(rep_profit),0) b, COUNT(*) n FROM orders WHERE rep_settle=?').bind(sid).first();
    if (chk.b !== bal.b || chk.n !== bal.n) await env.DB.prepare('UPDATE rep_settlements SET amount=?, n=? WHERE id=?').bind(chk.b, chk.n, sid).run();
    await audit(env, s, 'rep_settle', id, { amount: chk.b, orders: chk.n });
    return json({ ok: true, amount: chk.b, orders: chk.n });
  });
}
