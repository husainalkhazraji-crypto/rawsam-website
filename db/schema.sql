-- Rawsam Tattoo database (Cloudflare D1 / SQLite)
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY, cat TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL,                 -- JSON: ar,en,dar,den,img[],unit,variants,msg,badge,intro
  price INTEGER,                      -- retail price (NULL = price on request / per variant)
  w_price INTEGER, w_min INTEGER, w_stock INTEGER, w_prices TEXT, -- wholesale (visible only to approved wholesale)
  in_stock INTEGER NOT NULL DEFAULT 1, hidden INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  pass TEXT NOT NULL, salt TEXT NOT NULL,
  w_status TEXT,                      -- NULL | pending | approved | rejected
  shop_name TEXT, city TEXT, addr TEXT,
  created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS staff (
  id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  pass TEXT NOT NULL, salt TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'staff', -- owner | staff
  branch TEXT NOT NULL DEFAULT 'all', -- all | k | m
  must_change INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, kind TEXT NOT NULL, uid INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS sessions_uid ON sessions(kind, uid);
CREATE TABLE IF NOT EXISTS login_fail (key TEXT PRIMARY KEY, count INTEGER NOT NULL, until INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE,
  customer_id INTEGER, source TEXT NOT NULL, branch TEXT NOT NULL,
  name TEXT NOT NULL, phone TEXT NOT NULL, city TEXT NOT NULL, pick INTEGER NOT NULL, addr TEXT, note TEXT,
  items TEXT NOT NULL, sub INTEGER NOT NULL, disc INTEGER NOT NULL, fee INTEGER NOT NULL, total INTEGER NOT NULL,
  partial INTEGER NOT NULL DEFAULT 0, wholesale INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'new', staff_note TEXT, history TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS orders_status ON orders(status, branch, created_at);
CREATE INDEX IF NOT EXISTS orders_customer ON orders(customer_id, created_at);
CREATE TABLE IF NOT EXISTS favorites (customer_id INTEGER NOT NULL, product_id TEXT NOT NULL, PRIMARY KEY (customer_id, product_id));
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY, kind TEXT NOT NULL, uid INTEGER NOT NULL, branch TEXT, data TEXT, created_at INTEGER NOT NULL);
