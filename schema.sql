-- ---------- Better Auth (generated with getMigrations: emailAndPassword, passkey, rateLimit storage "database") ----------
create table if not exists "user" ("id" text not null primary key, "name" text not null, "email" text not null unique, "emailVerified" integer not null, "image" text, "createdAt" date not null, "updatedAt" date not null);
create table if not exists "session" ("id" text not null primary key, "expiresAt" date not null, "token" text not null unique, "createdAt" date not null, "updatedAt" date not null, "ipAddress" text, "userAgent" text, "userId" text not null references "user" ("id") on delete cascade);
create table if not exists "account" ("id" text not null primary key, "accountId" text not null, "providerId" text not null, "userId" text not null references "user" ("id") on delete cascade, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" date, "refreshTokenExpiresAt" date, "scope" text, "password" text, "createdAt" date not null, "updatedAt" date not null);
create table if not exists "verification" ("id" text not null primary key, "identifier" text not null, "value" text not null, "expiresAt" date not null, "createdAt" date not null, "updatedAt" date not null);
create table if not exists "passkey" ("id" text not null primary key, "name" text, "publicKey" text not null, "userId" text not null references "user" ("id") on delete cascade, "credentialID" text not null, "counter" integer not null, "deviceType" text not null, "backedUp" integer not null, "transports" text, "createdAt" date, "aaguid" text);
create table if not exists "rateLimit" ("id" text not null primary key, "key" text not null unique, "count" integer not null, "lastRequest" bigint not null);
create index if not exists "session_userId_idx" on "session" ("userId");
create index if not exists "account_userId_idx" on "account" ("userId");
create index if not exists "verification_identifier_idx" on "verification" ("identifier");
create index if not exists "passkey_userId_idx" on "passkey" ("userId");
create index if not exists "passkey_credentialID_idx" on "passkey" ("credentialID");

-- ---------- Ubots ----------
-- Ubot = persona (AGENTS.md) + skills, stored as text in docs. Working files live in the ubot's GitHub repo.
CREATE TABLE IF NOT EXISTS ubots (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  forked_from TEXT
);

-- Live, read-only share: grantee uses the owner's ubot as-is.
CREATE TABLE IF NOT EXISTS shares (
  ubot_id TEXT NOT NULL REFERENCES ubots (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  PRIMARY KEY (ubot_id, user_id)
);

-- default_ubot: served by /mcp. ask: at session start, ask which ubot to use instead of loading the default.
CREATE TABLE IF NOT EXISTS settings (
  user_id TEXT PRIMARY KEY REFERENCES "user" (id) ON DELETE CASCADE,
  default_ubot TEXT REFERENCES ubots (id) ON DELETE SET NULL,
  ask INTEGER NOT NULL DEFAULT 0
);

-- Text files of a space: a ubot's (AGENTS.md, skills/<name>/...) or a user's common space (skills/<name>/...).
-- Exactly one owner column is set; deleting the ubot or the user deletes its docs.
CREATE TABLE IF NOT EXISTS docs (
  ubot_id TEXT REFERENCES ubots (id) ON DELETE CASCADE,
  user_id TEXT REFERENCES "user" (id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK ((ubot_id IS NULL) <> (user_id IS NULL)),
  UNIQUE (ubot_id, path),
  UNIQUE (user_id, path)
);
