#!/usr/bin/env python3
"""Rawsam site build step. Run after every change to products.json, images or index.html:
    python3 tools/build.py
It writes:
  img/t/*.jpg   small 600px copies used on product cards (faster on phones)
  p/<id>.html   one share page per product (photo, name and price in WhatsApp/Facebook previews)
  _headers      security headers for Cloudflare Pages, with the hash of index.html's inline script
"""
import json, html, hashlib, base64, re, pathlib
from PIL import Image
ROOT = pathlib.Path(__file__).resolve().parent.parent
SITE = 'https://rawsamtattoo.com'
d = json.loads((ROOT / 'products.json').read_text(encoding='utf-8'))

# 1) thumbnails
t = ROOT / 'img' / 't'; t.mkdir(exist_ok=True)
for src in sorted((ROOT / 'img').glob('*.jpg')):
    dst = t / src.name
    if dst.exists() and dst.stat().st_mtime >= src.stat().st_mtime: continue
    im = Image.open(src).convert('RGB'); im.thumbnail((600, 600), Image.LANCZOS)
    im.save(dst, quality=78, optimize=True, progressive=True)

# 2) product share pages
out = ROOT / 'p'; out.mkdir(exist_ok=True)
for f in out.glob('*.html'): f.unlink()
def fmt(n): return f'{n:,}'
def price(p):
    if p.get('price'): return f"{fmt(p['price'])} د.ع"
    items = [i for g in (p.get('variants') or {}).get('groups', []) for i in g['items'] if isinstance(i, dict) and i.get('price')]
    return f"من {fmt(min(i['price'] for i in items))} د.ع" if items else ''
e = lambda s: html.escape(s, quote=True)
for p in d['products']:
    title = f"{p['ar']} | روسم تاتو"
    first = (p.get('intro') or {}).get('ar') or p.get('dar', '').split('\n')[0]
    pr = price(p); desc = (pr + ' — ' if pr else '') + first
    if len(desc) > 190: desc = desc[:187] + '…'
    img, url, dest = f"{SITE}/{p['img'][0]}", f"{SITE}/p/{p['id']}", f"/?p={p['id']}"
    (out / f"{p['id']}.html").write_text(f"""<!doctype html>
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
</head><body style="font-family:sans-serif;text-align:center;padding:40px">
<p><a href="{e(dest)}">{e(p['ar'])}</a></p></body></html>
""", encoding='utf-8')

# 3) security headers (Cloudflare Pages reads _headers)
idx = (ROOT / 'index.html').read_text(encoding='utf-8')
scripts = re.findall(r'<script>(.*?)</script>', idx, re.S)
hashes = ' '.join("'sha256-%s'" % base64.b64encode(hashlib.sha256(s.encode('utf-8')).digest()).decode() for s in scripts)
csp = ("default-src 'self'; "
       f"script-src 'self' {hashes}; "
       "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
       "font-src https://fonts.gstatic.com; "
       "img-src 'self' data: blob:; connect-src 'self'; "
       "object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'; upgrade-insecure-requests")
(ROOT / '_headers').write_text(f"""/*
  Content-Security-Policy: {csp}
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()
  Cross-Origin-Opener-Policy: same-origin

/img/*
  Cache-Control: public, max-age=604800

/admin/*
  Cache-Control: no-cache

/rep/*
  Cache-Control: no-cache
""", encoding='utf-8')
print(f"{len(list(t.glob('*.jpg')))} thumbnails, {len(d['products'])} pages, _headers with {len(scripts)} script hash(es)")
