// Share page for one product: title, price and photo for WhatsApp/Facebook previews,
// then sends the visitor to the product on the main page. Reads the live catalogue,
// so products added from the order program get a share page automatically.
const SITE = 'https://rawsamtattoo.com';
const esc = s => String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const fmt = n => Number(n).toLocaleString('en-US');

export async function onRequestGet({ params, env, next }) {
  const id = String(params.id || '').replace(/\.html$/, '').slice(0, 80);
  const row = env.DB ? await env.DB.prepare('SELECT * FROM products WHERE id=? AND hidden=0').bind(id).first() : null;
  if (!row) return next();                       // fall back to the static page (or 404)
  const p = JSON.parse(row.data);
  const prices = (p.variants ? p.variants.groups.flatMap(g => g.items) : []).map(i => typeof i === 'object' && i.price).filter(Boolean);
  const price = row.price ? `${fmt(row.price)} د.ع` : prices.length ? `من ${fmt(Math.min(...prices))} د.ع` : '';
  const first = (p.intro && p.intro.ar) || String(p.dar || '').split('\n')[0];
  let desc = (price ? price + ' — ' : '') + first; if (desc.length > 190) desc = desc.slice(0, 187) + '…';
  const img0 = (p.img || [])[0] || 'img/og.jpg';
  const img = img0.startsWith('/') ? SITE + img0 : `${SITE}/${img0}`;
  const title = `${p.ar} | روسم تاتو`, url = `${SITE}/p/${id}`, dest = `/?p=${encodeURIComponent(id)}`;
  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}"><meta property="og:type" content="product">
<meta property="og:site_name" content="روسم تاتو | Rawsam Tattoo"><meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}"><meta property="og:image" content="${esc(img)}">
<meta property="og:url" content="${esc(url)}"><meta name="twitter:card" content="summary_large_image">
<link rel="canonical" href="${esc(url)}"><link rel="icon" type="image/png" href="/img/favicon.png">
<meta http-equiv="refresh" content="0;url=${esc(dest)}"></head>
<body style="font-family:sans-serif;text-align:center;padding:40px"><p><a href="${esc(dest)}">${esc(p.ar)}</a></p></body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' } });
}
