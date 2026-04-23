-- Contoh struktur database untuk inbox multi-alias terisolasi.
-- Prinsip utama: setiap pesan harus punya recipient_alias_id yang jelas.

CREATE TABLE aliases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  local_part TEXT NOT NULL UNIQUE,        -- contoh: kyycaan1
  domain TEXT NOT NULL,                   -- contoh: depoizon.my.id
  full_address TEXT NOT NULL UNIQUE,      -- contoh: kyycaan1@depoizon.my.id
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_message_id TEXT NOT NULL UNIQUE, -- Gmail UID/message id
  recipient_alias_id INTEGER NOT NULL,
  sender TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  preview TEXT NOT NULL,
  received_at TEXT NOT NULL,
  read_at TEXT,
  raw_headers TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (recipient_alias_id) REFERENCES aliases(id)
);

CREATE INDEX idx_messages_alias_received
  ON messages (recipient_alias_id, received_at DESC);

-- Daftar alias.
SELECT id, local_part, full_address, is_active
FROM aliases
WHERE is_active = 1
ORDER BY local_part;

-- Query inbox untuk satu alias saja.
SELECT
  m.id,
  m.sender,
  m.subject,
  m.preview,
  m.received_at,
  CASE WHEN m.read_at IS NULL THEN 0 ELSE 1 END AS is_read
FROM messages m
JOIN aliases a ON a.id = m.recipient_alias_id
WHERE a.full_address = :active_alias
ORDER BY m.received_at DESC
LIMIT :limit OFFSET :offset;

-- Query pencarian tetap dibatasi alias aktif.
SELECT
  m.id,
  m.sender,
  m.subject,
  m.preview,
  m.received_at,
  CASE WHEN m.read_at IS NULL THEN 0 ELSE 1 END AS is_read
FROM messages m
JOIN aliases a ON a.id = m.recipient_alias_id
WHERE a.full_address = :active_alias
  AND (
    m.sender LIKE '%' || :q || '%'
    OR m.subject LIKE '%' || :q || '%'
    OR m.body_text LIKE '%' || :q || '%'
  )
ORDER BY m.received_at DESC
LIMIT :limit OFFSET :offset;
