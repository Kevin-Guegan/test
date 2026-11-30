-- Règles : un mot-clé -> une réponse publique + un DM avec bouton
CREATE TABLE IF NOT EXISTS rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  keyword TEXT NOT NULL,
  media_id TEXT,                      -- vide = tous les posts/reels
  public_replies TEXT NOT NULL,       -- variantes séparées par "|"
  dm_text TEXT NOT NULL,
  button_label TEXT NOT NULL,
  link TEXT NOT NULL,
  followup_text TEXT,                 -- vide = pas de relance
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

-- Contacts (personnes qui ont commenté ou écrit)
CREATE TABLE IF NOT EXISTS contacts (
  ig_user_id TEXT PRIMARY KEY,
  username TEXT,
  first_seen_at INTEGER NOT NULL,
  last_user_message_at INTEGER        -- ouvre la fenêtre de 24 h pour écrire
);

-- Commentaires qui ont déclenché une règle
CREATE TABLE IF NOT EXISTS comments (
  comment_id TEXT PRIMARY KEY,
  ig_user_id TEXT NOT NULL,
  username TEXT,
  media_id TEXT,
  text TEXT,
  rule_id INTEGER,
  received_at INTEGER NOT NULL,
  status TEXT NOT NULL,               -- queued | done | duplicate | expired | error
  public_reply_at INTEGER,
  dm_at INTEGER,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_comments_status ON comments(status, received_at);
CREATE INDEX IF NOT EXISTS idx_comments_user_media ON comments(ig_user_id, media_id);

-- Liens suivis (pour compter les clics et décider des relances)
CREATE TABLE IF NOT EXISTS links (
  token TEXT PRIMARY KEY,
  comment_id TEXT NOT NULL,
  ig_user_id TEXT NOT NULL,
  rule_id INTEGER NOT NULL,
  url TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  clicks INTEGER NOT NULL DEFAULT 0,
  clicked_at INTEGER,
  followup_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_links_followup ON links(clicked_at, followup_at, created_at);

-- Journal des envois (limite horaire)
CREATE TABLE IF NOT EXISTS sends (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sends_at ON sends(at);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT
);
