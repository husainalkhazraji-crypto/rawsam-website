// Rawsam — phone verification by WhatsApp code, "invite a friend", discount credits, and a customer's earlier invoices.
//
// WhatsApp codes switch on by themselves once the secrets WA_TOKEN and WA_PHONE_ID are set in Cloudflare
// (Meta WhatsApp Cloud API, with an approved "authentication" template named WA_TEMPLATE, default rawsam_otp).
// Until then accounts open as before but stay unverified, and everything that needs a verified number waits:
// earlier invoices, and invite-a-friend rewards.
//
// Invite a friend: the inviter gets 5,000 IQD off their next order once their friend's FIRST order is delivered.
// The friend must be brand new: their number never had an account before (kept forever in referral_phones,
// so deleting and re-registering never counts twice). Wholesale accounts are not part of it.
// Credits add on top of the 3% and promo codes, and expire 10 days after they are earned.

export const GROWTH_SCHEMA = [
  'ALTER TABLE customers ADD COLUMN phone2 TEXT',
  'ALTER TABLE customers ADD COLUMN phone_verified INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE customers ADD COLUMN verified_at INTEGER',
  'ALTER TABLE customers ADD COLUMN ref_code TEXT',
  'ALTER TABLE customers ADD COLUMN referred_by INTEGER',
  'ALTER TABLE customers ADD COLUMN ref_state TEXT',
  'CREATE INDEX IF NOT EXISTS customers_phone2 ON customers(phone2)',
  'CREATE UNIQUE INDEX IF NOT EXISTS customers_ref ON customers(ref_code)',
  'ALTER TABLE orders ADD COLUMN credit INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE orders ADD COLUMN credit_ids TEXT',
  'CREATE TABLE IF NOT EXISTS otp_codes (phone TEXT NOT NULL, purpose TEXT NOT NULL, hash TEXT NOT NULL, expires INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, sent INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, PRIMARY KEY (phone, purpose))',
  'CREATE TABLE IF NOT EXISTS referral_phones (phone TEXT PRIMARY KEY, first_at INTEGER NOT NULL)',
  `CREATE TABLE IF NOT EXISTS credits (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, amount INTEGER NOT NULL, reason TEXT NOT NULL, ref_customer INTEGER,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_order INTEGER, used_at INTEGER)`,
  'CREATE INDEX IF NOT EXISTS credits_c ON credits(customer_id, used_order, expires_at)',
  // invoices from the old Speedo program (filled by the one-time import)
  `CREATE TABLE IF NOT EXISTS speedo_invoices (id INTEGER PRIMARY KEY, phone TEXT, name TEXT, branch TEXT NOT NULL DEFAULT 'k', created_at INTEGER NOT NULL,
    total INTEGER NOT NULL, items TEXT NOT NULL, visible INTEGER NOT NULL DEFAULT 1)`,
  'CREATE INDEX IF NOT EXISTS speedo_phone ON speedo_invoices(phone, created_at)',
];
export const REF_REWARD = 5000, REF_DAYS = 10;

export function growth(H) {
  const { json, fail, str, int, digits, now, DAY, body, customer, rand, sha256, guard, failed, cleared, BRANCHES } = H;
  const otpOn = env => !!(env.WA_TOKEN && env.WA_PHONE_ID);
  const CODE_ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

  // ----- WhatsApp codes -----
  async function sendOtp(env, request, phone, purpose) {
    if (!otpOn(env)) fail(503, 'otp_off', 'التأكيد بالواتساب غير مفعّل بعد');
    const ipKey = 'otp-ip:' + (request.headers.get('cf-connecting-ip') || 'x');
    await guard(env, ipKey);
    const ex = await env.DB.prepare('SELECT created_at, sent FROM otp_codes WHERE phone=? AND purpose=?').bind(phone, purpose).first();
    if (ex && ex.created_at > now() - 60) fail(429, 'wait', 'انتظر دقيقة قبل طلب كود جديد');
    if (ex && ex.sent >= 5 && ex.created_at > now() - 3600) fail(429, 'wait', 'طلبت أكواد كثيرة، حاول بعد ساعة');
    const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
    const sent = ex && ex.created_at > now() - 3600 ? ex.sent + 1 : 1;
    await env.DB.prepare('INSERT INTO otp_codes(phone,purpose,hash,expires,tries,sent,created_at) VALUES(?,?,?,?,0,?,?) ON CONFLICT(phone,purpose) DO UPDATE SET hash=excluded.hash, expires=excluded.expires, tries=0, sent=excluded.sent, created_at=excluded.created_at')
      .bind(phone, purpose, await sha256(phone + ':' + code + ':' + env.WA_TOKEN.slice(-12)), now() + 600, sent, now()).run();
    const r = await fetch(`https://graph.facebook.com/v21.0/${env.WA_PHONE_ID}/messages`, { method: 'POST', headers: { authorization: 'Bearer ' + env.WA_TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: '964' + phone.replace(/^0/, ''), type: 'template',
        template: { name: env.WA_TEMPLATE || 'rawsam_otp', language: { code: env.WA_LANG || 'ar' }, components: [
          { type: 'body', parameters: [{ type: 'text', text: code }] }, { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] }] } }) }).catch(() => null);
    await failed(env, ipKey); // at most 5 codes per 15 minutes from one connection
    if (!r || !r.ok) { console.error('whatsapp', r && r.status, r && await r.text().catch(() => '')); fail(502, 'otp_send', 'تعذّر إرسال الكود على الواتساب، تأكد أن الرقم عليه واتساب وحاول مرة ثانية'); }
    return true;
  }
  async function checkOtp(env, phone, purpose, code) {
    const key = `otp:${purpose}:${phone}`;
    await guard(env, key);
    const r = await env.DB.prepare('SELECT * FROM otp_codes WHERE phone=? AND purpose=?').bind(phone, purpose).first();
    const c = digits(code);
    if (!r || r.expires < now() || r.tries >= 5 || c.length !== 6 || r.hash !== await sha256(phone + ':' + c + ':' + env.WA_TOKEN.slice(-12))) {
      if (r) await env.DB.prepare('UPDATE otp_codes SET tries=tries+1 WHERE phone=? AND purpose=?').bind(phone, purpose).run();
      await failed(env, key);
      fail(400, 'otp', r && r.expires < now() ? 'انتهت صلاحية الكود، اطلب كود جديد' : 'الكود غير صحيح');
    }
    await cleared(env, key);
    await env.DB.prepare('DELETE FROM otp_codes WHERE phone=? AND purpose=?').bind(phone, purpose).run();
    return true;
  }

  // ----- credits -----
  async function creditsOf(env, c) {
    if (!c || c.w_status === 'approved') return [];
    return (await env.DB.prepare('SELECT id, amount, expires_at FROM credits WHERE customer_id=? AND used_order IS NULL AND expires_at>? ORDER BY expires_at').bind(c.id, now()).all()).results;
  }
  // take every valid credit for this order; returns the ids actually taken
  async function reserveCredits(env, c, list, orderId) {
    const got = [];
    for (const x of list) {
      const r = await env.DB.prepare('UPDATE credits SET used_order=?, used_at=? WHERE id=? AND customer_id=? AND used_order IS NULL AND expires_at>?').bind(orderId, now(), x.id, c.id, now()).run();
      if (r.meta.changes) got.push(x);
    }
    return got;
  }
  // an order that is rejected or cancelled gives its credits back (at least 2 more days to use them)
  async function releaseCredits(env, o) {
    if (!o.credit_ids) return;
    for (const id of JSON.parse(o.credit_ids)) await env.DB.prepare('UPDATE credits SET used_order=NULL, used_at=NULL, expires_at=MAX(expires_at, ?) WHERE id=? AND used_order=?').bind(now() + 2 * DAY, id, o.id).run();
  }

  // ----- invite a friend -----
  const ensureRefCode = async (env, c) => {
    const r = await env.DB.prepare('SELECT ref_code FROM customers WHERE id=?').bind(c.id).first();
    if (r && r.ref_code) return r.ref_code;
    for (let i = 0; i < 6; i++) {
      const code = [...crypto.getRandomValues(new Uint8Array(6))].map(x => CODE_ABC[x % CODE_ABC.length]).join('');
      try { const u = await env.DB.prepare('UPDATE customers SET ref_code=? WHERE id=? AND ref_code IS NULL').bind(code, c.id).run(); if (u.meta.changes) return code; } catch {}
      const again = await env.DB.prepare('SELECT ref_code FROM customers WHERE id=?').bind(c.id).first(); if (again.ref_code) return again.ref_code;
    }
    fail(500, 'code', 'تعذّر إنشاء كود الدعوة');
  };
  // at registration: link the new account to its inviter if everything is in order (silently ignored otherwise)
  async function inviterFor(env, raw, phone, isNewPhone) {
    const code = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== 6 || !isNewPhone) return null;
    const inv = await env.DB.prepare('SELECT id, phone, w_status, deleted_at FROM customers WHERE ref_code=?').bind(code).first();
    if (!inv || inv.deleted_at || inv.w_status === 'approved' || inv.phone === phone) return null;
    return inv.id;
  }
  // when an order is delivered: the friend's first delivered order earns the inviter their credit (once)
  async function rewardReferral(env, o, notify) {
    if (!o.customer_id) return;
    const f = await env.DB.prepare('SELECT id, name, referred_by, ref_state, phone_verified, w_status FROM customers WHERE id=?').bind(o.customer_id).first();
    if (!f || !f.referred_by || f.ref_state !== 'pending') return;
    if (f.w_status === 'approved') { await env.DB.prepare(`UPDATE customers SET ref_state='void' WHERE id=?`).bind(f.id).run(); return; }
    if (!f.phone_verified) return; // waits until the friend confirms their number
    const inv = await env.DB.prepare('SELECT id, w_status, deleted_at FROM customers WHERE id=?').bind(f.referred_by).first();
    const u = await env.DB.prepare(`UPDATE customers SET ref_state=? WHERE id=? AND ref_state='pending'`).bind(inv && !inv.deleted_at && inv.w_status !== 'approved' ? 'rewarded' : 'void', f.id).run();
    if (!u.meta.changes || !inv || inv.deleted_at || inv.w_status === 'approved') return;
    await env.DB.prepare('INSERT INTO credits(customer_id,amount,reason,ref_customer,created_at,expires_at) VALUES(?,?,?,?,?,?)').bind(inv.id, REF_REWARD, 'referral', f.id, now(), now() + REF_DAYS * DAY).run();
    if (notify) await notify(inv.id, 'حصلت على خصم 5,000 د.ع 🎁', `صديقك ${f.name} استلم أول طلب. الخصم ينضاف تلقائياً على طلبك الجاي خلال ${REF_DAYS} أيام`);
  }

  function routes(on) {
    on('GET', '/app/config', async ({ env }) => json({ otp: otpOn(env), referral: otpOn(env), ref_reward: REF_REWARD, ref_days: REF_DAYS }));
    // send a code: purpose register (new account), reset (forgotten password), verify (an existing account confirms its number)
    on('POST', '/auth/otp', async ({ request, env }) => {
      const b = await body(request); const phone = digits(b.phone);
      if (phone.length !== 11) fail(400, 'phone', 'رقم الهاتف يجب أن يكون 11 رقماً');
      const purpose = ['register', 'reset'].includes(b.purpose) ? b.purpose : fail(400, 'purpose', 'طلب غير صحيح');
      const acc = await env.DB.prepare('SELECT id, deleted_at FROM customers WHERE phone=?').bind(phone).first();
      if (purpose === 'register' && acc) fail(409, 'exists', acc.deleted_at ? 'على هذا الرقم حساب محذوف مؤقتاً، سجّل الدخول لاسترجاعه' : 'هذا الرقم مسجّل مسبقاً، سجّل الدخول');
      if (purpose === 'reset' && (!acc || acc.deleted_at)) return json({ ok: true }); // never tell who has an account
      await sendOtp(env, request, phone, purpose);
      return json({ ok: true });
    });
    on('POST', '/auth/reset', async ({ request, env }) => {
      const b = await body(request); const phone = digits(b.phone);
      if (!otpOn(env)) fail(503, 'otp_off', 'استرجاع كلمة السر يحتاج التأكيد بالواتساب، تواصل ويانا بالواتساب');
      const pass = String(b.password || ''); if (pass.length < 6 || pass.length > 100) fail(400, 'password', 'كلمة السر يجب أن تكون 6 أحرف على الأقل');
      await checkOtp(env, phone, 'reset', b.otp);
      const c = await env.DB.prepare('SELECT id FROM customers WHERE phone=? AND deleted_at IS NULL').bind(phone).first();
      if (!c) fail(404, 'nf', 'لا يوجد حساب بهذا الرقم');
      const salt = rand(16);
      await env.DB.batch([env.DB.prepare('UPDATE customers SET pass=?, salt=?, phone_verified=1, verified_at=COALESCE(verified_at,?) WHERE id=?').bind(await H.hashPass(pass, salt, env), salt, now(), c.id),
        env.DB.prepare(`DELETE FROM sessions WHERE kind='c' AND uid=?`).bind(c.id)]);
      return json({ token: await H.newSession(env, 'c', c.id, 180) });
    });
    // an account made before codes existed confirms its number
    on('POST', '/me/verify/send', async ({ request, env }) => {
      const c = await customer(request, env);
      await sendOtp(env, request, c.phone, 'verify');
      return json({ ok: true });
    });
    on('POST', '/me/verify', async ({ request, env }) => {
      const c = await customer(request, env); const b = await body(request);
      await checkOtp(env, c.phone, 'verify', b.otp);
      await env.DB.prepare('UPDATE customers SET phone_verified=1, verified_at=? WHERE id=?').bind(now(), c.id).run();
      return json({ ok: true });
    });
    on('GET', '/me/referral', async ({ request, env }) => {
      const c = await customer(request, env);
      if (c.w_status === 'approved') return json({ enabled: false, reason: 'حسابات الجملة غير مشمولة بدعوة صديق' });
      const code = await ensureRefCode(env, c);
      const { results: friends } = await env.DB.prepare('SELECT name, ref_state, created_at FROM customers WHERE referred_by=? ORDER BY id DESC LIMIT 100').bind(c.id).all();
      return json({ enabled: otpOn(env), code, link: `https://rawsamtattoo.com/?ref=${code}`, reward: REF_REWARD, days: REF_DAYS,
        friends: friends.map(f => ({ name: f.name.split(' ')[0], state: f.ref_state, at: f.created_at })), credits: await creditsOf(env, c) });
    });
    // earlier invoices (shop + the old Speedo program): light list, details on tap, only for a confirmed number
    const needVerified = c => { if (!c.phone_verified) fail(403, 'verify', 'أكّد رقمك بكود الواتساب حتى تشوف فواتيرك السابقة'); };
    on('GET', '/me/history', async ({ request, env }) => {
      const c = await customer(request, env); needVerified(c);
      const { results: pos } = await env.DB.prepare(`SELECT id, branch, total, created_at FROM pos_sales WHERE phone=? AND kind='sale' ORDER BY created_at DESC LIMIT 300`).bind(c.phone).all();
      const { results: old } = await env.DB.prepare('SELECT id, branch, total, created_at FROM speedo_invoices WHERE phone=? AND visible=1 ORDER BY created_at DESC LIMIT 500').bind(c.phone).all();
      const list = [...pos.map(x => ({ src: 'shop', ...x })), ...old.map(x => ({ src: 'old', ...x }))].sort((a, b) => b.created_at - a.created_at)
        .map(x => ({ key: x.src + '-' + x.id, src: x.src, id: x.id, branch_name: BRANCHES[x.branch] || '', total: x.total, created_at: x.created_at }));
      return json({ invoices: list });
    });
    on('GET', '/me/history/:src/:id', async ({ request, env, params }) => {
      const c = await customer(request, env); needVerified(c);
      const id = int(params.id);
      const r = params.src === 'shop'
        ? await env.DB.prepare(`SELECT id, branch, items, sub, disc, total, created_at FROM pos_sales WHERE id=? AND phone=? AND kind='sale'`).bind(id, c.phone).first()
        : await env.DB.prepare('SELECT id, branch, items, total, created_at FROM speedo_invoices WHERE id=? AND phone=? AND visible=1').bind(id, c.phone).first();
      if (!r) fail(404, 'nf', 'الفاتورة غير موجودة');
      let returned = {};
      if (params.src === 'shop') { const { results } = await env.DB.prepare(`SELECT items FROM pos_sales WHERE ref_id=? AND kind='return'`).bind(id).all();
        for (const x of results) for (const l of JSON.parse(x.items)) returned[l.idx] = (returned[l.idx] || 0) + l.qty; }
      const items = JSON.parse(r.items).map((l, i) => ({ name: l.name, note: l.variant || l.note || '', qty: l.qty, price: l.price, line: l.line ?? (l.price * l.qty), returned: returned[i] || 0 }));
      return json({ invoice: { src: params.src, id: r.id, branch_name: BRANCHES[r.branch] || '', created_at: r.created_at, sub: r.sub ?? r.total, disc: r.disc || 0, total: r.total, items } });
    });
  }
  return { otpOn, sendOtp, checkOtp, creditsOf, reserveCredits, releaseCredits, inviterFor, rewardReferral, routes };
}
