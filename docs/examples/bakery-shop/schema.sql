PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);

-- E-products owned by F-Shop
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  name TEXT,
  price_cents INTEGER,
  available INTEGER DEFAULT 1
);


-- E-orders owned by F-Orders
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  order_number TEXT UNIQUE,
  customer_name TEXT,
  pickup_time TEXT,
  status TEXT DEFAULT 'received',
  total_cents INTEGER
);

