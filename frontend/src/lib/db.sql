-- ═══════════════════════════════════════════════════════════════════
-- DATABASE SCHEMA — Ubuntu Localization Tool
-- PostgreSQL-compatible (Neon, self-hosted, etc.)
-- ═══════════════════════════════════════════════════════════════════

-- Users table — identity for contributors
-- is_admin is never granted by open registration. To promote an existing
-- account once, set ADMIN_USERNAME=<username> in the server environment and
-- restart: initDB() applies the promotion on startup (blank values are
-- ignored and unknown usernames are a no-op).
CREATE TABLE IF NOT EXISTS users (
  id              SERIAL PRIMARY KEY,
  launchpad_id    VARCHAR(255) NOT NULL UNIQUE,
  username        VARCHAR(255) NOT NULL,
  display_name    VARCHAR(512) DEFAULT '',
  karma           INTEGER DEFAULT 0,
  avatar_url      VARCHAR(1024) DEFAULT '',
  created_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- User sessions — persistent login sessions
CREATE TABLE IF NOT EXISTS user_sessions (
  id              SERIAL PRIMARY KEY,
  session_token   VARCHAR(512) NOT NULL UNIQUE,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  expires_at      TIMESTAMP WITH TIME ZONE NOT NULL
);

-- Glossary — community-contributed translation terms
CREATE TABLE IF NOT EXISTS glossary (
  id              SERIAL PRIMARY KEY,
  en              TEXT NOT NULL,
  my              TEXT DEFAULT '',
  shn             TEXT DEFAULT '',
  mnw             TEXT DEFAULT '',
  ksw             TEXT DEFAULT '',
  created_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Launchpad translation progress — last successful fetch per language
CREATE TABLE IF NOT EXISTS launchpad_stats_cache (
  lang        VARCHAR(16)  PRIMARY KEY,
  series      VARCHAR(64)  NOT NULL,
  payload     JSONB        NOT NULL,
  fetched_at  TIMESTAMPTZ  NOT NULL
);

-- Translation history — server-side activity log
CREATE TABLE IF NOT EXISTS translation_history (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action          VARCHAR(50) NOT NULL,
  description     TEXT NOT NULL,
  description_key VARCHAR(255),
  description_params JSONB,
  language        VARCHAR(100),
  details         TEXT,
  details_key     VARCHAR(255),
  details_params  JSONB,
  created_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_user_sessions_token ON user_sessions(session_token);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_glossary_created_by ON glossary(created_by);
CREATE INDEX IF NOT EXISTS idx_translation_history_user ON translation_history(user_id);
CREATE INDEX IF NOT EXISTS idx_translation_history_action ON translation_history(action);

-- Migrations for existing databases (auth columns added in place)
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash VARCHAR(512);
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE;
ALTER TABLE glossary ADD COLUMN IF NOT EXISTS note TEXT DEFAULT '';
