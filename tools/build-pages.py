#!/usr/bin/env python3
"""Builds p/<id>.html for every product in products.json.
Each page carries the product's own title, price and photo for WhatsApp/Facebook link previews,
then sends the visitor straight to the product on the main page (/?p=<id>).
Run after every change to products.json:  python3 tools/build-pages.py"""
import json, html, os, pathlib
ROOT = pathlib.Path(__file__).resolve().parent.parent
SITE = 'https://rawsamtattoo.com'
d = json.loads((ROOT / 'products.json').read_text(encoding='utf-8'))
out = ROOT / 'p'; out.mkdir(exist_ok=True)
for f in out.glob('*.html'): f.unlink()

def fmt(n): return f'{n:,}'
def price(p):
    if p.get('price'): return f"{fmt(p['price'])} د.ع"
    items = [i for g in (p.get('variants') or {}).get('groups', []) for i in g['items'] if isinstance(i, dict) and i.get('price')]
    return f"من {fmt(min(i['price'] for i in items))} د.ع" if items else ''

for p in d['products']:
    e = lambda s: html.escape(s, quote=True)
    title = f"{p['ar']} | روسم تاتو"
    first = (p.get('intro') or {}).get('ar') or p.get('dar', '').split('\n')[0]
    pr = price(p)
    desc = (pr + ' — ' if pr else '') + first
    if len(desc) > 190: desc = desc[:187] + '…'
    img = f"{SITE}/{p['img'][0]}"
    url = f"{SITE}/p/{p['id']}"
    dest = f"/?p={p['id']}"
    page = f"""<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{e(title)}</title>
<meta name="description" content="{e(desc)}">
<meta property="og:type" content="product">
<meta property="og:site_name" content="روسم تاتو | Rawsam Tattoo">
<meta property="og:title" content="{e(title)}">
<meta property="og:description" content="{e(desc)}">
<meta property="og:image" content="{e(img)}">
<meta property="og:url" content="{e(url)}">
<meta name="twitter:card" content="summary_large_image">
<link rel="canonical" href="{e(url)}">
<link rel="icon" type="image/png" href="/img/favicon.png">
<meta http-equiv="refresh" content="0;url={e(dest)}">
<script>location.replace({json.dumps(dest)})</script>
</head><body style="font-family:sans-serif;text-align:center;padding:40px">
<p><a href="{e(dest)}">{e(p['ar'])}</a></p></body></html>
"""
    (out / f"{p['id']}.html").write_text(page, encoding='utf-8')
print(len(d['products']), 'pages written to', out)
