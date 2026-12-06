// Domain: ubots, spaces, shares, settings. Used by both the MCP server and the web pages.
// D1: ubots (owner), shares (read-only, live), settings (default ubot, ask-at-start), docs (text files:
//   a ubot's AGENTS.md and skills/<name>/..., a user's common skills/<name>/...).
// Paths seen by agents and the web: "ubot/..." (a ubot's space) and "common/..." (the current user's common space).
// Any other file (code, docs, data) lives in the ubot's GitHub repo, not here.

export const ID = /^[a-z0-9][a-z0-9-]{1,31}$/;

const STARTER = { name: "Assistant", avatar: "🤖", tagline: "Ton premier ubot", body: "Tu es l'assistant personnel de l'utilisateur. Réponds de façon concise.\nPour te personnaliser, modifie ubot/AGENTS.md avec write_file." };

// Minimal "key: value" frontmatter, enough for AGENTS.md and SKILL.md.
export function frontmatter(md) {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: md };
  const meta = Object.fromEntries(m[1].split(/\r?\n/).map((l) => l.match(/^(\w+):\s*(.*)$/)).filter(Boolean)
    .map(([, k, v]) => [k, v.trim().replace(/^(["'])(.*)\1$/, "$2")]));
  return { meta, body: md.slice(m[0].length) };
}

const oneLine = (s) => String(s ?? "").replace(/[\r\n]+/g, " ").trim();
// GitHub repo the ubot works on: "owner/name" or a github.com URL -> "owner/name", anything else -> "".
export const ghRepo = (s) => (oneLine(s).replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "").replace(/(\.git)?\/*$/, "").match(/^[\w.-]+\/[\w.-]+$/) ?? [""])[0];
export const agentsMd = ({ name, avatar, tagline, repo, body }) =>
  `---\nname: ${oneLine(name)}\navatar: ${oneLine(avatar)}\ntagline: ${oneLine(tagline)}\n${ghRepo(repo) ? `repo: ${ghRepo(repo)}\n` : ""}---\n${String(body ?? "").trim()}\n`;

// Every new account gets one ubot, set as default, so /mcp works right after sign-up.
export async function starterUbot(env, userId) {
  const id = `ubot-${crypto.randomUUID().slice(0, 8)}`;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO ubots (id, owner_id) VALUES (?, ?)").bind(id, userId),
    env.DB.prepare("INSERT INTO settings (user_id, default_ubot) VALUES (?, ?)").bind(userId, id),
    env.DB.prepare("INSERT INTO docs (ubot_id, path, content) VALUES (?, 'AGENTS.md', ?)").bind(id, agentsMd(STARTER)),
  ]);
}

// Everything one user can see and do. Throws Error with a user-facing French message on refusal.
export async function openRepo(env, userId) {
  const db = env.DB;
  const [list, conf] = await db.batch([
    db.prepare(`SELECT u.id, u.owner_id, o.name AS owner_name, u.owner_id = ?1 AS owned FROM ubots u
      JOIN "user" o ON o.id = u.owner_id
      LEFT JOIN shares s ON s.ubot_id = u.id AND s.user_id = ?1
      WHERE u.owner_id = ?1 OR s.user_id IS NOT NULL ORDER BY u.owner_id <> ?1, u.id`).bind(userId),
    db.prepare("SELECT default_ubot, ask FROM settings WHERE user_id = ?").bind(userId),
  ]);
  const ubots = Object.fromEntries(list.results.map((u) => [u.id, { ...u, owned: !!u.owned }]));
  const settings = { default_ubot: conf.results[0]?.default_ubot ?? null, ask: !!conf.results[0]?.ask };
  const defaultId = ubots[settings.default_ubot] ? settings.default_ubot : (Object.values(ubots).find((u) => u.owned) ?? Object.values(ubots)[0])?.id;

  const pick = (id) => {
    if (!ubots[id]) throw new Error(`Ubot inconnu : ${id}`);
    return ubots[id];
  };
  const owned = (id) => {
    const u = pick(id);
    if (!u.owned) throw new Error(`Ubot partagé par ${u.owner_name} : lecture seule.`);
    return u;
  };
  // Space root → [owner column in docs, owner id]. Column names are constants, safe to interpolate in SQL.
  const spaces = (ubot) => ({ ...(ubot && { ubot: ["ubot_id", ubot.id] }), common: ["user_id", userId] });

  // "ubot/skills/x/SKILL.md" / "common/skills/y/SKILL.md" → { col, owner, path } in docs, after access checks.
  // ubot may be null for common/ paths.
  const key = (ubot, path, write) => {
    const [root, ...rest] = String(path).replace(/^\/+/, "").split("/");
    const space = spaces(ubot)[root];
    if (!space || !rest.length || rest.some((p) => p === "" || p === "." || p === "..")) {
      throw new Error("Chemin invalide. Format : ubot/... ou common/...");
    }
    const sub = rest.join("/");
    if (!(root === "ubot" && sub === "AGENTS.md") && !(rest[0] === "skills" && rest.length > 2)) {
      throw new Error("Seuls ubot/AGENTS.md et skills/<nom>/... sont stockés ici. Les autres fichiers vont dans le repo GitHub du ubot.");
    }
    if (write && root === "ubot") owned(ubot.id);
    return { col: space[0], owner: space[1], path: sub };
  };

  const claim = async (id, forkedFrom = null) => {
    if (!ID.test(id)) throw new Error("Id invalide : 2 à 32 caractères, a-z, 0-9, tirets.");
    try {
      await db.prepare("INSERT INTO ubots (id, owner_id, forked_from) VALUES (?, ?, ?)").bind(id, userId, forkedFrom).run();
    } catch (e) {
      if (/UNIQUE/.test(e.message)) throw new Error(`Id déjà pris : ${id}`);
      throw e;
    }
  };

  const repo = {
    userId, ubots, settings, defaultId, pick,

    async persona(id) {
      const md = (await db.prepare("SELECT content FROM docs WHERE ubot_id = ? AND path = 'AGENTS.md'").bind(pick(id).id).first("content")) ?? "";
      const { meta, body } = frontmatter(md);
      return { name: meta.name || id, avatar: meta.avatar || "🤖", tagline: meta.tagline || "", repo: ghRepo(meta.repo), body: body.trim() };
    },

    // Top-level skills (skills/<name>/SKILL.md) of the ubot, then of the user's common space.
    async skills(id) {
      const { results } = await db.prepare(`SELECT ubot_id IS NULL AS common, path, content FROM docs
        WHERE (ubot_id = ? OR user_id = ?) AND path GLOB 'skills/*/SKILL.md' AND path NOT GLOB 'skills/*/*/*'
        ORDER BY common, path`).bind(pick(id).id, userId).all();
      return results.map((r) => {
        const { meta } = frontmatter(r.content);
        return { path: `${r.common ? "common" : "ubot"}/${r.path}`, name: meta.name || r.path.split("/")[1], description: meta.description || "" };
      });
    },

    // id = null → common space only.
    async files(id, roots = ["ubot", "common"]) {
      const sp = spaces(id ? pick(id) : null);
      const lists = await Promise.all(roots.filter((r) => sp[r]).map(async (root) => {
        const [col, owner] = sp[root];
        const { results } = await db.prepare(`SELECT path, length(CAST(content AS BLOB)) AS size FROM docs WHERE ${col} = ? ORDER BY path`).bind(owner).all();
        return results.map((r) => ({ path: `${root}/${r.path}`, size: r.size }));
      }));
      return lists.flat();
    },
    async read(id, path) {
      const k = key(id ? pick(id) : null, path);
      const content = await db.prepare(`SELECT content FROM docs WHERE ${k.col} = ? AND path = ?`).bind(k.owner, k.path).first("content");
      if (content == null) throw new Error(`Fichier introuvable : ${path}`);
      return content;
    },
    async write(id, path, content) {
      const k = key(id ? pick(id) : null, path, true);
      await db.prepare(`INSERT INTO docs (${k.col}, path, content) VALUES (?, ?, ?)
        ON CONFLICT (${k.col}, path) DO UPDATE SET content = excluded.content, updated_at = unixepoch()`).bind(k.owner, k.path, String(content)).run();
    },
    async remove(id, path) {
      const k = key(id ? pick(id) : null, path, true);
      await db.prepare(`DELETE FROM docs WHERE ${k.col} = ? AND path = ?`).bind(k.owner, k.path).run();
    },
    canWrite: (id, path) => { try { key(id ? pick(id) : null, path, true); return true; } catch { return false; } },

    async create(id, md) {
      await claim(id);
      await db.prepare("INSERT INTO docs (ubot_id, path, content) VALUES (?, 'AGENTS.md', ?)").bind(id, md).run();
    },
    async copy(from, id) {
      const src = pick(from);
      await claim(id, src.id);
      const r = await db.prepare("INSERT INTO docs (ubot_id, path, content) SELECT ?, path, content FROM docs WHERE ubot_id = ?").bind(id, src.id).run();
      return r.meta.changes;
    },
    async destroy(id) {
      await db.prepare("DELETE FROM ubots WHERE id = ?").bind(owned(id).id).run(); // cascades docs and shares, clears defaults
    },

    async shares(id) {
      const u = owned(id);
      return (await db.prepare(`SELECT s.user_id, o.name, o.email FROM shares s JOIN "user" o ON o.id = s.user_id WHERE s.ubot_id = ?`).bind(u.id).all()).results;
    },
    async share(id, grantee) {
      const u = owned(id);
      if (grantee === userId) throw new Error("Tu es déjà propriétaire.");
      if (!(await db.prepare('SELECT 1 FROM "user" WHERE id = ?').bind(grantee).first())) throw new Error(`Utilisateur inconnu : ${grantee}`);
      await db.prepare("INSERT OR IGNORE INTO shares (ubot_id, user_id) VALUES (?, ?)").bind(u.id, grantee).run();
    },
    unshare: async (id, grantee) => db.prepare("DELETE FROM shares WHERE ubot_id = ? AND user_id = ?").bind(owned(id).id, grantee).run(),

    async configure({ default_ubot, ask }) {
      if (default_ubot !== undefined) pick(default_ubot);
      const next = { default_ubot: default_ubot ?? settings.default_ubot, ask: ask ?? settings.ask };
      await db.prepare(`INSERT INTO settings (user_id, default_ubot, ask) VALUES (?1, ?2, ?3)
        ON CONFLICT (user_id) DO UPDATE SET default_ubot = ?2, ask = ?3`).bind(userId, next.default_ubot, next.ask ? 1 : 0).run();
      Object.assign(settings, next);
      return next;
    },
  };
  return repo;
}
