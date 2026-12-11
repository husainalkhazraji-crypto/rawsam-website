#!/usr/bin/env python3
"""Writes db/seed.sql from products.json (one-time move of the catalogue into the database)."""
import json, pathlib, time
ROOT = pathlib.Path(__file__).resolve().parent.parent
d = json.loads((ROOT / 'products.json').read_text(encoding='utf-8'))
q = lambda s: "'" + str(s).replace("'", "''") + "'"
t = int(time.time())
out = [f"INSERT OR REPLACE INTO settings(key,value) VALUES('categories',{q(json.dumps(d['categories'], ensure_ascii=False))});"]
for i, p in enumerate(d['products']):
    data = {k: v for k, v in p.items() if k not in ('id', 'cat', 'price')}
    price = 'NULL' if p.get('price') is None else int(p['price'])
    out.append(f"INSERT OR REPLACE INTO products(id,cat,sort,data,price,in_stock,hidden,created_at,updated_at) VALUES({q(p['id'])},{q(p['cat'])},{i*10},{q(json.dumps(data, ensure_ascii=False))},{price},1,0,{t-(len(d['products'])-i)*60},{t});")
(ROOT / 'db' / 'seed.sql').write_text('\n'.join(out) + '\n', encoding='utf-8')
print(len(d['products']), 'products ->', ROOT / 'db' / 'seed.sql')
