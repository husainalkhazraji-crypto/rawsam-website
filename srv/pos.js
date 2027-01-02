// Rawsam — point of sale (cashier) for the Karrada and Mansour shops.
// Sales, returns, credit (آجل) and repayments, the daily cash box, stock transfers between branches,
// shop barcodes and the owner's activity log. Every money change is written to the activity log.
//
// Money: everything is priced in dinars. A sale may be paid in US dollars at a rate typed on the sale itself;
// the dinar value is kept too, so debts and reports stay in dinars while the cash box counts each currency.

export const POS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS pos_sales (id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, branch TEXT NOT NULL,
    staff_id INTEGER, staff_name TEXT, phone TEXT, name TEXT, customer_id INTEGER, items TEXT NOT NULL, sub INTEGER NOT NULL, disc INTEGER NOT NULL DEFAULT 0,
    total INTEGER NOT NULL, cur TEXT NOT NULL DEFAULT 'IQD', rate REAL NOT NULL DEFAULT 1, paid_cur REAL NOT NULL DEFAULT 0, paid_iqd INTEGER NOT NULL DEFAULT 0,
    debt INTEGER NOT NULL DEFAULT 0, ref_id INTEGER, note TEXT, day TEXT NOT NULL, created_at INTEGER NOT NULL, synced_at INTEGER NOT NULL,
    offline INTEGER NOT NULL DEFAULT 0, late INTEGER NOT NULL DEFAULT 0)`,
  'CREATE INDEX IF NOT EXISTS pos_sales_day ON pos_sales(branch, day)',
  'CREATE INDEX IF NOT EXISTS pos_sales_phone ON pos_sales(phone)',
  'CREATE INDEX IF NOT EXISTS pos_sales_ref ON pos_sales(ref_id)',
  `CREATE TABLE IF NOT EXISTS pos_payments (id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT NOT NULL UNIQUE, branch TEXT NOT NULL, staff_id INTEGER, staff_name TEXT,
    phone TEXT NOT NULL, name TEXT, amount_iqd INTEGER NOT NULL, cur TEXT NOT NULL DEFAULT 'IQD', rate REAL NOT NULL DEFAULT 1, amount_cur REAL NOT NULL,
    before_iqd INTEGER NOT NULL, note TEXT, day TEXT NOT NULL, created_at INTEGER NOT NULL, synced_at INTEGER NOT NULL)`,
  'CREATE INDEX IF NOT EXISTS pos_pay_phone ON pos_payments(phone)',
  'CREATE INDEX IF NOT EXISTS pos_pay_day ON pos_payments(branch, day)',
  `CREATE TABLE IF NOT EXISTS pos_cash (id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT NOT NULL UNIQUE, branch TEXT NOT NULL, staff_id INTEGER, staff_name TEXT,
    kind TEXT NOT NULL, cur TEXT NOT NULL, amount REAL NOT NULL, note TEXT, day TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  'CREATE INDEX IF NOT EXISTS pos_cash_day ON pos_cash(branch, day)',
  `CREATE TABLE IF NOT EXISTS pos_days (branch TEXT NOT NULL, day TEXT NOT NULL, opening_iqd INTEGER NOT NULL DEFAULT 0, opening_usd REAL NOT NULL DEFAULT 0,
    opened_at INTEGER, closed_at INTEGER, closed_by TEXT, counted_iqd INTEGER, counted_usd REAL, expected_iqd INTEGER, expected_usd REAL,
    next_iqd INTEGER, next_usd REAL, note TEXT, PRIMARY KEY (branch, day))`,
  `CREATE TABLE IF NOT EXISTS transfers (id INTEGER PRIMARY KEY AUTOINCREMENT, from_b TEXT NOT NULL, to_b TEXT NOT NULL, items TEXT NOT NULL,
    staff_id INTEGER, staff_name TEXT, note TEXT, created_at INTEGER NOT NULL)`,
  'CREATE TABLE IF NOT EXISTS barcodes (code TEXT PRIMARY KEY, product_id TEXT NOT NULL, variant TEXT NOT NULL DEFAULT \'\')',
];

export function registerPos(on, H) {
  const { json, fail, str, int, digits, now, DAY, body, staffUser, allProducts, vItems, BRANCHES, audit, dayOf } = H;
  const pos = (request, env) => staffUser(request, env, false, true);
  const branchOf = (s, b) => s.branch !== 'all' ? s.branch : (b === 'k' || b === 'm' ? b : fail(400, 'branch', 'اختر الفرع'));
  const round2 = n => Math.round(n * 100) / 100;
  const uidOf = v => { const u = str(v, 40); if (!/^[A-Za-z0-9_-]{8,40}$/.test(u)) fail(400, 'uid', 'رقم العملية غير صحيح'); return u; };
  const phoneOf = v => { const p = digits(v); if (p && p.length !== 11) fail(400, 'phone', 'رقم الهاتف يجب أن يكون 11 رقماً'); return p || null; };
  // money in a currency: dinars are whole numbers, dollars keep cents
  function money(b) {
    const cur = b.cur === 'USD' ? 'USD' : 'IQD';
    const rate = cur === 'USD' ? Number(b.rate) : 1;
    if (cur === 'USD' && !(rate >= 100 && rate <= 10000)) fail(400, 'rate', 'اكتب سعر صرف الدولار (مثلاً 1500)');
    return { cur, rate };
  }
  // the time an action happened: offline actions keep the time they were made (up to 3 days back)
  function whenOf(b) {
    const t = now(), c = int(b.created_at);
    if (b.offline && c && c <= t + 300 && c >= t - 3 * DAY) return { t: Math.min(c, t), offline: 1 };
    return { t, offline: 0 };
  }
  async function balance(env, phone) {
    if (!phone) return 0;
    const a = await env.DB.prepare('SELECT COALESCE(SUM(debt),0) d FROM pos_sales WHERE phone=?').bind(phone).first();
    const p = await env.DB.prepare('SELECT COALESCE(SUM(amount_iqd),0) p FROM pos_payments WHERE phone=?').bind(phone).first();
    return a.d - p.p;
  }
  // the day's cash box: opened automatically with the float left at the last close
  async function openDay(env, branch, day) {
    const ex = await env.DB.prepare('SELECT * FROM pos_days WHERE branch=? AND day=?').bind(branch, day).first();
    if (ex) return ex;
    const last = await env.DB.prepare('SELECT next_iqd, next_usd FROM pos_days WHERE branch=? AND day<? AND next_iqd IS NOT NULL ORDER BY day DESC LIMIT 1').bind(branch, day).first();
    await env.DB.prepare('INSERT OR IGNORE INTO pos_days(branch,day,opening_iqd,opening_usd,opened_at) VALUES(?,?,?,?,?)')
      .bind(branch, day, last ? last.next_iqd || 0 : 0, last ? last.next_usd || 0 : 0, now()).run();
    return env.DB.prepare('SELECT * FROM pos_days WHERE branch=? AND day=?').bind(branch, day).first();
  }
  async function dayTotals(env, branch, day) {
    const d = await openDay(env, branch, day);
    const q = (sql) => env.DB.prepare(sql).bind(branch, day).all().then(r => r.results);
    const sales = await q(`SELECT kind, cur, COUNT(*) n, SUM(total) total, SUM(disc) disc, SUM(paid_cur) paid_cur, SUM(paid_iqd) paid_iqd, SUM(debt) debt FROM pos_sales WHERE branch=? AND day=? GROUP BY kind, cur`);
    const pays = await q(`SELECT cur, COUNT(*) n, SUM(amount_cur) amt, SUM(amount_iqd) iqd FROM pos_payments WHERE branch=? AND day=? GROUP BY cur`);
    const cash = await q(`SELECT kind, cur, COUNT(*) n, SUM(amount) amt FROM pos_cash WHERE branch=? AND day=? GROUP BY kind, cur`);
    const sum = (rows, f, pred) => rows.filter(pred).reduce((a, r) => a + (r[f] || 0), 0);
    const flow = cur => sum(sales, 'paid_cur', r => r.cur === cur) + sum(pays, 'amt', r => r.cur === cur)
      + sum(cash, 'amt', r => r.cur === cur && r.kind === 'in') - sum(cash, 'amt', r => r.cur === cur && r.kind === 'out');
    const S = r => r.kind === 'sale', R = r => r.kind === 'return';
    return {
      day: d, branch,
      sales: { n: sum(sales, 'n', S), total: sum(sales, 'total', S), disc: sum(sales, 'disc', S), debt: sum(sales, 'debt', S),
        usd: round2(sum(sales, 'paid_cur', r => S(r) && r.cur === 'USD')), usd_n: sum(sales, 'n', r => S(r) && r.cur === 'USD') },
      returns: { n: sum(sales, 'n', R), total: sum(sales, 'total', R), cash_iqd: -sum(sales, 'paid_iqd', R), debt_cut: -sum(sales, 'debt', R) },
      payments: { n: sum(pays, 'n', () => true), iqd: sum(pays, 'iqd', () => true) },
      cash_in: { iqd: sum(cash, 'amt', r => r.kind === 'in' && r.cur === 'IQD'), usd: round2(sum(cash, 'amt', r => r.kind === 'in' && r.cur === 'USD')) },
      cash_out: { iqd: sum(cash, 'amt', r => r.kind === 'out' && r.cur === 'IQD'), usd: round2(sum(cash, 'amt', r => r.kind === 'out' && r.cur === 'USD')) },
      expected_iqd: Math.round(d.opening_iqd + flow('IQD')), expected_usd: round2(d.opening_usd + flow('USD')),
    };
  }
  const saleOut = r => ({ ...r, items: JSON.parse(r.items), branch_name: BRANCHES[r.branch] });

  // ----- products for the cashier: prices, each branch's count, barcodes -----
  on('GET', '/pos/products', async ({ request, env }) => {
    await pos(request, env);
    const [prods, { results: bc }, cats] = await Promise.all([allProducts(env, true), env.DB.prepare('SELECT code,product_id,variant FROM barcodes').all(),
      env.DB.prepare(`SELECT value FROM settings WHERE key='categories'`).first()]);
    const codes = {};
    for (const r of bc) (codes[r.product_id + '\u0001' + r.variant] ||= []).push(r.code);
    const cnt = (p, v) => p._stock[v] === undefined ? null : { k: p._bstock.k[v] ?? 0, m: p._bstock.m[v] ?? 0 };
    return json({
      categories: cats ? JSON.parse(cats.value) : [],
      products: prods.map(p => ({ id: p.id, name: p.ar, cat: p.cat, price: p.price, hidden: !!p.hidden, img: ((p.img || [])[0] || '').replace(/^img\//, '/img/t/').replace('/api/img/u/', '/api/img/t/'),
        stock: p.variants ? null : cnt(p, ''), codes: p.variants ? [] : codes[p.id + '\u0001'] || [],
        variants: p.variants ? vItems(p).map(v => ({ n: v.n, price: v.price || p.price || null, stock: cnt(p, v.n), codes: codes[p.id + '\u0001' + v.n] || [] })) : null })),
      server_time: now(),
    });
  });
  // link a shop barcode to a product / choice (most items have none, so this is optional)
  on('POST', '/pos/barcode', async ({ request, env }) => {
    const s = await pos(request, env); const b = await body(request);
    const code = str(b.code, 60).replace(/\s/g, ''); if (code.length < 3) fail(400, 'code', 'الباركود قصير');
    const pid = str(b.product_id, 80), variant = str(b.variant, 120);
    if (!(await env.DB.prepare('SELECT 1 FROM products WHERE id=?').bind(pid).first())) fail(404, 'nf', 'المنتج غير موجود');
    await env.DB.prepare('INSERT INTO barcodes(code,product_id,variant) VALUES(?,?,?) ON CONFLICT(code) DO UPDATE SET product_id=excluded.product_id, variant=excluded.variant').bind(code, pid, variant).run();
    await audit(env, s, 'barcode', pid, { code, variant });
    return json({ ok: true });
  });

  // ----- who is this customer? (name, app account, what they owe) -----
  on('GET', '/pos/customer/:phone', async ({ request, env, params }) => {
    await pos(request, env);
    const phone = phoneOf(params.phone); if (!phone) fail(400, 'phone', 'اكتب الرقم');
    const acc = await env.DB.prepare('SELECT id,name,w_status FROM customers WHERE phone=? AND deleted_at IS NULL').bind(phone).first();
    const last = await env.DB.prepare('SELECT name FROM pos_sales WHERE phone=? AND name IS NOT NULL ORDER BY id DESC LIMIT 1').bind(phone).first()
      || await env.DB.prepare('SELECT name FROM orders WHERE phone=? ORDER BY id DESC LIMIT 1').bind(phone).first();
    return json({ phone, name: acc?.name || last?.name || '', account: acc ? { id: acc.id, name: acc.name, wholesale: acc.w_status === 'approved' } : null, debt: await balance(env, phone) });
  });

  // ----- a sale -----
  on('POST', '/pos/sales', async ({ request, env }) => {
    const s = await pos(request, env); const b = await body(request);
    const uid = uidOf(b.uid);
    const dup = await env.DB.prepare('SELECT * FROM pos_sales WHERE uid=?').bind(uid).first();
    if (dup) return json({ sale: saleOut(dup), debt_total: await balance(env, dup.phone), duplicate: true });
    const branch = branchOf(s, b.branch);
    const { t, offline } = whenOf(b);
    const { cur, rate } = money(b);
    const phone = phoneOf(b.phone), name = str(b.name, 60) || null;
    if (!Array.isArray(b.items) || !b.items.length) fail(400, 'empty', 'الفاتورة فارغة');
    if (b.items.length > 150) fail(400, 'too_many', 'عدد المواد كبير');
    const prods = new Map((await allProducts(env, true)).map(p => [p.id, p]));
    const lines = [], diffs = [];
    for (const it of b.items) {
      const p = prods.get(str(it.id, 80)); if (!p) fail(400, 'gone', 'مادة غير موجودة، حدّث قائمة المواد');
      const qty = int(it.qty); if (!qty || qty < 1 || qty > 9999) fail(400, 'qty', `العدد غير صحيح: ${p.ar}`);
      const variant = p.variants ? str(it.variant, 120) : '';
      let list = p.price;
      if (p.variants) { const v = vItems(p).find(x => x.n === variant); if (!v) fail(400, 'variant', `اختر النوع لـ ${p.ar}`); list = v.price || p.price || null; }
      const typed = int(it.price);
      let price = list;
      if (!list) { if (!typed || typed < 1) fail(400, 'price', `اكتب سعر ${p.ar}`); price = typed; }
      else if (offline && typed && typed !== list) { price = typed; diffs.push({ id: p.id, variant, list, typed }); }
      lines.push({ id: p.id, variant, name: p.ar, qty, price, line: price * qty });
    }
    const sub = lines.reduce((a, l) => a + l.line, 0);
    const disc = Math.max(0, int(b.disc) || 0); if (disc > sub) fail(400, 'disc', 'الخصم أكبر من المجموع');
    const total = sub - disc;
    // stock of this branch (untracked items are not counted)
    const need = new Map();
    for (const l of lines) { const k = l.id + '\u0001' + l.variant; need.set(k, { id: l.id, variant: l.variant, name: l.name, qty: (need.get(k)?.qty || 0) + l.qty }); }
    const short = [], take = [];
    for (const n of need.values()) {
      const p = prods.get(n.id); if (p._stock[n.variant] === undefined) continue;
      const here = p._bstock[branch][n.variant] ?? 0;
      if (n.qty > here) short.push(`${n.name}${n.variant ? ' (' + n.variant + ')' : ''}: المسجّل ${Math.max(0, here)}`);
      take.push(n);
    }
    if (short.length && !b.force && !offline) fail(409, 'stock', 'العدد المسجّل بالمخزون أقل من البيع:\n' + short.join('\n'));
    // payment: anything not paid now becomes a debt on this phone number
    let paidCur = Number(b.paid ?? (cur === 'USD' ? total / rate : total));
    if (!Number.isFinite(paidCur) || paidCur < 0) fail(400, 'paid', 'المبلغ المدفوع غير صحيح');
    paidCur = cur === 'USD' ? round2(paidCur) : Math.round(paidCur);
    let paidIqd = cur === 'USD' ? Math.round(paidCur * rate) : paidCur;
    if (paidIqd >= total - (cur === 'USD' ? Math.ceil(rate / 100) : 0)) { paidIqd = total; paidCur = cur === 'USD' ? round2(total / rate) : total; } // full payment (change goes back by hand)
    const debt = total - paidIqd;
    if (debt > 0 && (!phone || !name)) fail(400, 'debt', 'البيع بالآجل يحتاج اسم الزبون ورقمه');
    const acc = phone ? await env.DB.prepare('SELECT id FROM customers WHERE phone=? AND deleted_at IS NULL').bind(phone).first() : null;
    const day = dayOf(t);
    const dd = await openDay(env, branch, day);
    if (dd.closed_at && !offline) fail(409, 'closed', 'صندوق هذا اليوم مسدود. افتحه من صفحة الصندوق حتى تبيع');
    const late = dd.closed_at ? 1 : 0;
    const stmts = [env.DB.prepare(`INSERT INTO pos_sales(uid,kind,branch,staff_id,staff_name,phone,name,customer_id,items,sub,disc,total,cur,rate,paid_cur,paid_iqd,debt,note,day,created_at,synced_at,offline,late)
      VALUES(?,'sale',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(uid, branch, s.id, s.name, phone, name, acc ? acc.id : null, JSON.stringify(lines), sub, disc, total, cur, rate, paidCur, paidIqd, debt,
      str(b.note, 300) || null, day, t, now(), offline, late)];
    for (const n of take) stmts.push(env.DB.prepare('UPDATE bstock SET qty=qty-?, updated_at=? WHERE branch=? AND product_id=? AND variant=?').bind(n.qty, now(), branch, n.id, n.variant));
    try { await env.DB.batch(stmts); }
    catch (e) { const d2 = await env.DB.prepare('SELECT * FROM pos_sales WHERE uid=?').bind(uid).first(); if (d2) return json({ sale: saleOut(d2), duplicate: true }); throw e; }
    const sale = await env.DB.prepare('SELECT * FROM pos_sales WHERE uid=?').bind(uid).first();
    await audit(env, s, 'pos_sale', sale.id, { branch, total, disc, cur, paid: paidCur, debt, offline: offline || undefined, below_stock: short.length ? short : undefined, price_changed: diffs.length ? diffs : undefined });
    return json({ sale: saleOut(sale), debt_total: await balance(env, phone) }, 201);
  });
  on('GET', '/pos/sales', async ({ request, env, url }) => {
    const s = await pos(request, env);
    const where = [], args = [];
    const br = s.branch !== 'all' ? s.branch : url.searchParams.get('branch');
    if (br === 'k' || br === 'm') { where.push('branch=?'); args.push(br); }
    const q = str(url.searchParams.get('q'), 40).replace(/[%_]/g, '');
    const d = q.replace(/[,\s]/g, '').replace(/[٠-٩]/g, x => '٠١٢٣٤٥٦٧٨٩'.indexOf(x));
    if (q && /^\d+$/.test(d)) { where.push('(id=? OR phone LIKE ? OR total=?)'); args.push(+d, `%${d}%`, +d); }
    else if (q) { where.push('name LIKE ?'); args.push(`%${q}%`); }
    else { const day = /^\d{4}-\d\d-\d\d$/.test(url.searchParams.get('day') || '') ? url.searchParams.get('day') : dayOf(now()); where.push('day=?'); args.push(day); }
    if (url.searchParams.get('debt') === '1') where.push('debt>0');
    const { results } = await env.DB.prepare(`SELECT * FROM pos_sales ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 300`).bind(...args).all();
    return json({ sales: results.map(saleOut) });
  });
  on('GET', '/pos/sales/:id', async ({ request, env, params }) => {
    await pos(request, env);
    const r = await env.DB.prepare('SELECT * FROM pos_sales WHERE id=?').bind(int(params.id)).first();
    if (!r) fail(404, 'nf', 'الفاتورة غير موجودة');
    const { results: rets } = await env.DB.prepare(`SELECT * FROM pos_sales WHERE ref_id=? AND kind='return' ORDER BY id`).bind(r.id).all();
    const returned = {};
    for (const x of rets) for (const l of JSON.parse(x.items)) returned[l.idx] = (returned[l.idx] || 0) + l.qty;
    return json({ sale: saleOut(r), returns: rets.map(saleOut), returned, debt_total: await balance(env, r.phone) });
  });

  // ----- a return: cash back, the items go back to this branch's stock. If the customer owes money, the return pays that first. -----
  on('POST', '/pos/returns', async ({ request, env }) => {
    const s = await pos(request, env); const b = await body(request);
    const uid = uidOf(b.uid);
    const dup = await env.DB.prepare('SELECT * FROM pos_sales WHERE uid=?').bind(uid).first();
    if (dup) return json({ ret: saleOut(dup), duplicate: true });
    const branch = branchOf(s, b.branch);
    const o = await env.DB.prepare(`SELECT * FROM pos_sales WHERE id=? AND kind='sale'`).bind(int(b.sale_id)).first();
    if (!o) fail(404, 'nf', 'فاتورة البيع غير موجودة');
    const items = JSON.parse(o.items);
    const { results: rets } = await env.DB.prepare(`SELECT items FROM pos_sales WHERE ref_id=? AND kind='return'`).bind(o.id).all();
    const returned = {}; for (const x of rets) for (const l of JSON.parse(x.items)) returned[l.idx] = (returned[l.idx] || 0) + l.qty;
    const lines = [];
    for (const it of (Array.isArray(b.lines) ? b.lines : [])) {
      const idx = int(it.idx), qty = int(it.qty); const l = items[idx];
      if (!l || !qty || qty < 1) continue;
      const left = l.qty - (returned[idx] || 0);
      if (qty > left) fail(400, 'qty', `${l.name}: تكدر ترجّع ${left} فقط`);
      lines.push({ idx, id: l.id, variant: l.variant, name: l.name, qty, price: l.price, line: l.price * qty });
    }
    if (!lines.length) fail(400, 'empty', 'اختر المواد الراجعة');
    const value = lines.reduce((a, l) => a + l.line, 0);
    const refund = o.sub ? (o.disc ? Math.round(value * o.total / o.sub / 250) * 250 : value) : 0; // the sale's discount is shared across its items
    const owed = Math.max(0, await balance(env, o.phone));
    const cut = Math.min(refund, owed), cashIqd = refund - cut;
    const cashCur = o.cur === 'USD' ? round2(cashIqd / o.rate) : cashIqd;
    const t = now(), day = dayOf(t);
    const dd = await openDay(env, branch, day);
    if (dd.closed_at) fail(409, 'closed', 'صندوق هذا اليوم مسدود. افتحه من صفحة الصندوق');
    const prods = new Map((await allProducts(env, true)).map(p => [p.id, p]));
    const stmts = [env.DB.prepare(`INSERT INTO pos_sales(uid,kind,branch,staff_id,staff_name,phone,name,customer_id,items,sub,disc,total,cur,rate,paid_cur,paid_iqd,debt,ref_id,note,day,created_at,synced_at)
      VALUES(?,'return',?,?,?,?,?,?,?,?,0,?,?,?,?,?,?,?,?,?,?,?)`).bind(uid, branch, s.id, s.name, o.phone, o.name, o.customer_id, JSON.stringify(lines), value, refund, o.cur, o.rate, -cashCur, -cashIqd, -cut, o.id,
      str(b.note, 300) || null, day, t, t)];
    for (const l of lines) { const p = prods.get(l.id); if (p && p._stock[l.variant] !== undefined)
      stmts.push(env.DB.prepare('INSERT INTO bstock(branch,product_id,variant,qty,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(branch,product_id,variant) DO UPDATE SET qty=qty+excluded.qty, updated_at=excluded.updated_at').bind(branch, l.id, l.variant, l.qty, t)); }
    await env.DB.batch(stmts);
    const r = await env.DB.prepare('SELECT * FROM pos_sales WHERE uid=?').bind(uid).first();
    await audit(env, s, 'pos_return', r.id, { sale: o.id, refund, cash: cashCur, cur: o.cur, debt_cut: cut || undefined });
    return json({ ret: saleOut(r), sale: saleOut(o), debt_total: await balance(env, o.phone) }, 201);
  });

  // ----- credit (آجل): who owes what, and repayments -----
  on('GET', '/pos/debts', async ({ request, env, url }) => {
    await pos(request, env);
    const q = str(url.searchParams.get('q'), 40).replace(/[%_]/g, '');
    const { results } = await env.DB.prepare(`SELECT phone, MAX(name) name, SUM(d) owed, MAX(last) last FROM (
        SELECT phone, name, debt d, created_at last FROM pos_sales WHERE phone IS NOT NULL
        UNION ALL SELECT phone, name, -amount_iqd d, created_at last FROM pos_payments)
      GROUP BY phone HAVING SUM(d) > 0 ${q ? 'AND (phone LIKE ? OR MAX(name) LIKE ?)' : ''} ORDER BY owed DESC LIMIT 500`).bind(...(q ? [`%${q}%`, `%${q}%`] : [])).all();
    return json({ debts: results, total: results.reduce((a, r) => a + r.owed, 0) });
  });
  on('GET', '/pos/debts/:phone', async ({ request, env, params }) => {
    await pos(request, env);
    const phone = phoneOf(params.phone);
    const { results: sales } = await env.DB.prepare(`SELECT id,kind,branch,name,total,cur,rate,paid_cur,paid_iqd,debt,ref_id,created_at FROM pos_sales WHERE phone=? AND debt<>0 ORDER BY created_at`).bind(phone).all();
    const { results: pays } = await env.DB.prepare('SELECT * FROM pos_payments WHERE phone=? ORDER BY created_at').bind(phone).all();
    const moves = [...sales.map(x => ({ t: x.created_at, kind: x.kind, id: x.id, branch: x.branch, amount: x.debt, total: x.total })),
      ...pays.map(p => ({ t: p.created_at, kind: 'pay', id: p.id, branch: p.branch, amount: -p.amount_iqd, cur: p.cur, amount_cur: p.amount_cur, staff: p.staff_name }))].sort((a, b) => a.t - b.t);
    let run = 0; for (const m of moves) { run += m.amount; m.after = run; }
    return json({ phone, name: sales.at(-1)?.name || pays.at(-1)?.name || '', owed: run, moves: moves.reverse() });
  });
  on('POST', '/pos/payments', async ({ request, env }) => {
    const s = await pos(request, env); const b = await body(request);
    const uid = uidOf(b.uid);
    const dup = await env.DB.prepare('SELECT * FROM pos_payments WHERE uid=?').bind(uid).first();
    if (dup) return json({ payment: dup, owed: await balance(env, dup.phone), duplicate: true });
    const branch = branchOf(s, b.branch);
    const phone = phoneOf(b.phone); if (!phone) fail(400, 'phone', 'اكتب رقم الزبون');
    const { t, offline } = whenOf(b);
    const { cur, rate } = money(b);
    const before = await balance(env, phone);
    if (before <= 0) fail(400, 'none', 'هذا الزبون ما عليه دين');
    let amt = Number(b.amount); if (!Number.isFinite(amt) || amt <= 0) fail(400, 'amount', 'اكتب المبلغ المسدّد');
    amt = cur === 'USD' ? round2(amt) : Math.round(amt);
    let iqd = cur === 'USD' ? Math.round(amt * rate) : amt;
    if (iqd > before + (cur === 'USD' ? Math.ceil(rate / 100) : 0)) fail(400, 'amount', `المبلغ أكبر من الدين (${before.toLocaleString('en-US')} د.ع)`);
    iqd = Math.min(iqd, before);
    const day = dayOf(t);
    const dd = await openDay(env, branch, day);
    if (dd.closed_at && !offline) fail(409, 'closed', 'صندوق هذا اليوم مسدود. افتحه من صفحة الصندوق');
    const name = (await env.DB.prepare('SELECT name FROM pos_sales WHERE phone=? AND debt>0 ORDER BY id DESC LIMIT 1').bind(phone).first())?.name || str(b.name, 60) || null;
    await env.DB.prepare(`INSERT INTO pos_payments(uid,branch,staff_id,staff_name,phone,name,amount_iqd,cur,rate,amount_cur,before_iqd,note,day,created_at,synced_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(uid, branch, s.id, s.name, phone, name, iqd, cur, rate, amt, before, str(b.note, 300) || null, day, t, now()).run();
    const p = await env.DB.prepare('SELECT * FROM pos_payments WHERE uid=?').bind(uid).first();
    await audit(env, s, 'pos_payment', p.id, { phone, amount: amt, cur, before, after: before - iqd });
    return json({ payment: p, owed: before - iqd }, 201);
  });

  // ----- the daily cash box -----
  on('GET', '/pos/day', async ({ request, env, url }) => {
    const s = await pos(request, env);
    const branch = branchOf(s, url.searchParams.get('branch'));
    const q = url.searchParams.get('day'); const day = /^\d{4}-\d\d-\d\d$/.test(q || '') ? q : dayOf(now());
    if (s.role === 'cashier' && day < dayOf(now() - 7 * DAY)) fail(403, 'forbidden', 'الأيام القديمة يشوفها المدير فقط');
    return json(await dayTotals(env, branch, day));
  });
  // cash put in or taken out of the drawer (expenses, money handed to the owner…)
  on('POST', '/pos/cash', async ({ request, env }) => {
    const s = await pos(request, env); const b = await body(request);
    const uid = uidOf(b.uid);
    if (await env.DB.prepare('SELECT 1 FROM pos_cash WHERE uid=?').bind(uid).first()) return json({ ok: true, duplicate: true });
    const branch = branchOf(s, b.branch);
    const kind = b.kind === 'in' ? 'in' : 'out', cur = b.cur === 'USD' ? 'USD' : 'IQD';
    let amount = Number(b.amount); if (!Number.isFinite(amount) || amount <= 0 || amount > 1e9) fail(400, 'amount', 'المبلغ غير صحيح');
    amount = cur === 'USD' ? round2(amount) : Math.round(amount);
    const note = str(b.note, 200); if (note.length < 2) fail(400, 'note', 'اكتب سبب الحركة (مثلاً: مصروف، تسليم للمدير)');
    const t = now(), day = dayOf(t);
    const dd = await openDay(env, branch, day);
    if (dd.closed_at) fail(409, 'closed', 'صندوق هذا اليوم مسدود');
    await env.DB.prepare('INSERT INTO pos_cash(uid,branch,staff_id,staff_name,kind,cur,amount,note,day,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)').bind(uid, branch, s.id, s.name, kind, cur, amount, note, day, t).run();
    await audit(env, s, kind === 'in' ? 'cash_in' : 'cash_out', branch, { amount, cur, note });
    return json({ ok: true }, 201);
  });
  on('GET', '/pos/cash', async ({ request, env, url }) => {
    const s = await pos(request, env);
    const branch = branchOf(s, url.searchParams.get('branch'));
    const q = url.searchParams.get('day'); const day = /^\d{4}-\d\d-\d\d$/.test(q || '') ? q : dayOf(now());
    const { results } = await env.DB.prepare('SELECT * FROM pos_cash WHERE branch=? AND day=? ORDER BY id DESC').bind(branch, day).all();
    const { results: pays } = await env.DB.prepare('SELECT * FROM pos_payments WHERE branch=? AND day=? ORDER BY id DESC').bind(branch, day).all();
    return json({ cash: results, payments: pays });
  });
  // the float for the morning can be corrected before the first sale of the day
  on('POST', '/pos/day/opening', async ({ request, env }) => {
    const s = await pos(request, env); const b = await body(request);
    const branch = branchOf(s, b.branch), day = dayOf(now());
    const d = await openDay(env, branch, day);
    if (d.closed_at) fail(409, 'closed', 'الصندوق مسدود');
    const iqd = Math.max(0, int(b.opening_iqd) || 0), usd = Math.max(0, round2(Number(b.opening_usd) || 0));
    await env.DB.prepare('UPDATE pos_days SET opening_iqd=?, opening_usd=? WHERE branch=? AND day=?').bind(iqd, usd, branch, day).run();
    await audit(env, s, 'day_opening', branch + ' ' + day, { from: [d.opening_iqd, d.opening_usd], to: [iqd, usd] });
    return json(await dayTotals(env, branch, day));
  });
  on('POST', '/pos/day/close', async ({ request, env }) => {
    const s = await pos(request, env); const b = await body(request);
    const branch = branchOf(s, b.branch);
    const day = /^\d{4}-\d\d-\d\d$/.test(b.day || '') ? b.day : dayOf(now());
    const tot = await dayTotals(env, branch, day);
    if (tot.day.closed_at) fail(409, 'closed', 'الصندوق مسدود أصلاً');
    const cI = int(b.counted_iqd), cU = round2(Number(b.counted_usd) || 0);
    if (cI === null || cI < 0) fail(400, 'counted', 'اكتب المبلغ الموجود بالدرج (دينار)');
    const nI = Math.max(0, int(b.next_iqd) || 0), nU = Math.max(0, round2(Number(b.next_usd) || 0));
    if (nI > cI || nU > cU) fail(400, 'next', 'فكّة باچر لازم تكون من الموجود بالدرج');
    const r = await env.DB.prepare(`UPDATE pos_days SET closed_at=?, closed_by=?, counted_iqd=?, counted_usd=?, expected_iqd=?, expected_usd=?, next_iqd=?, next_usd=?, note=? WHERE branch=? AND day=? AND closed_at IS NULL`)
      .bind(now(), s.name, cI, cU, tot.expected_iqd, tot.expected_usd, nI, nU, str(b.note, 300) || null, branch, day).run();
    if (!r.meta.changes) fail(409, 'closed', 'الصندوق مسدود أصلاً');
    await audit(env, s, 'day_close', branch + ' ' + day, { expected: [tot.expected_iqd, tot.expected_usd], counted: [cI, cU], diff: [cI - tot.expected_iqd, round2(cU - tot.expected_usd)], next: [nI, nU] });
    return json(await dayTotals(env, branch, day));
  });
  on('POST', '/pos/day/reopen', async ({ request, env }) => {
    const s = await pos(request, env); const b = await body(request);
    const branch = branchOf(s, b.branch);
    const day = /^\d{4}-\d\d-\d\d$/.test(b.day || '') ? b.day : dayOf(now());
    if (s.role !== 'owner' && day !== dayOf(now())) fail(403, 'forbidden', 'فتح الأيام السابقة للمدير فقط');
    await env.DB.prepare('UPDATE pos_days SET closed_at=NULL, closed_by=NULL WHERE branch=? AND day=?').bind(branch, day).run();
    await audit(env, s, 'day_reopen', branch + ' ' + day, null);
    return json(await dayTotals(env, branch, day));
  });
  // owner: every closed and open day in a period, with the counted difference
  on('GET', '/pos/days', async ({ request, env, url }) => {
    await staffUser(request, env, true);
    const from = url.searchParams.get('from') || dayOf(now() - 30 * DAY), to = url.searchParams.get('to') || dayOf(now());
    const br = url.searchParams.get('branch');
    const { results } = await env.DB.prepare(`SELECT * FROM pos_days WHERE day>=? AND day<=? ${br === 'k' || br === 'm' ? 'AND branch=?' : ''} ORDER BY day DESC, branch`).bind(from, to, ...(br === 'k' || br === 'm' ? [br] : [])).all();
    const { results: tot } = await env.DB.prepare(`SELECT branch, day, SUM(CASE WHEN kind='sale' THEN total ELSE 0 END) sales, SUM(CASE WHEN kind='return' THEN total ELSE 0 END) rets, SUM(CASE WHEN kind='sale' THEN 1 ELSE 0 END) n
      FROM pos_sales WHERE day>=? AND day<=? GROUP BY branch, day`).bind(from, to).all();
    const m = new Map(tot.map(r => [r.branch + r.day, r]));
    return json({ days: results.map(d => ({ ...d, sales: m.get(d.branch + d.day)?.sales || 0, returns: m.get(d.branch + d.day)?.rets || 0, n: m.get(d.branch + d.day)?.n || 0 })) });
  });

  // ----- moving stock between the two shops -----
  on('POST', '/admin/transfers', async ({ request, env }) => {
    const s = await pos(request, env); const b = await body(request);
    const from = b.from === 'k' || b.from === 'm' ? b.from : fail(400, 'from', 'اختر الفرع المرسِل');
    const to = from === 'k' ? 'm' : 'k';
    if (s.branch !== 'all' && s.branch !== from) fail(403, 'forbidden', 'تكدر ترسل من مخزون فرعك فقط');
    const prods = new Map((await allProducts(env, true)).map(p => [p.id, p]));
    const lines = [];
    for (const it of (Array.isArray(b.items) ? b.items : []).slice(0, 100)) {
      const p = prods.get(str(it.product_id, 80)); const qty = int(it.qty); const variant = str(it.variant, 120);
      if (!p || !qty || qty < 1) continue;
      if (p.variants && !vItems(p).some(v => v.n === variant)) fail(400, 'variant', `اختر النوع لـ ${p.ar}`);
      if (p._stock[variant] === undefined) fail(400, 'untracked', `${p.ar}${variant ? ' (' + variant + ')' : ''} ما محسوب له عدد، سجّل العدد أولاً`);
      const here = p._bstock[from][variant] ?? 0;
      if (qty > here) fail(409, 'stock', `${p.ar}${variant ? ' (' + variant + ')' : ''}: الموجود بفرع ${BRANCHES[from]} ${Math.max(0, here)} فقط`);
      lines.push({ product_id: p.id, variant, name: p.ar, qty });
    }
    if (!lines.length) fail(400, 'empty', 'أضف المواد المنقولة');
    const t = now(), stmts = [];
    for (const l of lines) {
      stmts.push(env.DB.prepare('UPDATE bstock SET qty=qty-?, updated_at=? WHERE branch=? AND product_id=? AND variant=?').bind(l.qty, t, from, l.product_id, l.variant));
      stmts.push(env.DB.prepare('INSERT INTO bstock(branch,product_id,variant,qty,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(branch,product_id,variant) DO UPDATE SET qty=qty+excluded.qty, updated_at=excluded.updated_at').bind(to, l.product_id, l.variant, l.qty, t));
    }
    stmts.push(env.DB.prepare('INSERT INTO transfers(from_b,to_b,items,staff_id,staff_name,note,created_at) VALUES(?,?,?,?,?,?,?)').bind(from, to, JSON.stringify(lines), s.id, s.name, str(b.note, 200) || null, t));
    await env.DB.batch(stmts);
    await audit(env, s, 'transfer', `${from}→${to}`, { items: lines.map(l => `${l.name}${l.variant ? ' ' + l.variant : ''} × ${l.qty}`) });
    return json({ ok: true, items: lines }, 201);
  });
  on('GET', '/admin/transfers', async ({ request, env }) => {
    const s = await pos(request, env);
    const { results } = await env.DB.prepare(`SELECT * FROM transfers ${s.branch !== 'all' ? 'WHERE from_b=?1 OR to_b=?1' : ''} ORDER BY id DESC LIMIT 200`).bind(...(s.branch !== 'all' ? [s.branch] : [])).all();
    return json({ transfers: results.map(r => ({ ...r, items: JSON.parse(r.items) })) });
  });

  // ----- activity log (owner) -----
  on('GET', '/admin/audit', async ({ request, env, url }) => {
    await staffUser(request, env, true);
    const where = [], args = [];
    const from = int(url.searchParams.get('from')), to = int(url.searchParams.get('to'));
    if (from) { where.push('t>=?'); args.push(from); }
    if (to) { where.push('t<?'); args.push(to); }
    const a = str(url.searchParams.get('action'), 30); if (a) { where.push('action LIKE ?'); args.push(a + '%'); }
    const q = str(url.searchParams.get('q'), 40).replace(/[%_]/g, ''); if (q) { where.push('(staff_name LIKE ? OR ref LIKE ? OR detail LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
    const { results } = await env.DB.prepare(`SELECT * FROM audit ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 500`).bind(...args).all();
    return json({ log: results.map(r => ({ ...r, detail: r.detail ? JSON.parse(r.detail) : null })) });
  });
}
