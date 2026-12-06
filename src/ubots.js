// Domain: ubots, spaces, shares, settings. Used by both the MCP server and the web pages.
// D1: ubots (owner), shares (read-only, live), settings (default ubot, ask-at-start). R2 keys:
//   ubot/<ubotId>/AGENTS.md, ubot/<ubotId>/skills/<name>/SKILL.md, ubot/<ubotId>/files/...
//   user/<userId>/common/skills/..., user/<userId>/common/files/...
// Paths seen by agents and the web: "ubot/..." (a ubot's space) and "common/..." (the current user's common space).

import { mimeOf } from "./blob.js";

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
  ]);
  await env.FILES.put(`ubot/${id}/AGENTS.md`, agentsMd(STARTER), { httpMetadata: { contentType: "text/markdown" } });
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
  const prefixes = (ubot) => ({ ...(ubot && { ubot: `ubot/${ubot.id}/` }), common: `user/${userId}/common/` });

  // "ubot/files/x.md" / "common/skills/y/SKILL.md" → R2 key, after access checks. ubot may be null for common/ paths.
  const key = (ubot, path, write) => {
    const [root, ...rest] = String(path).replace(/^\/+/, "").split("/");
    const prefix = prefixes(ubot)[root];
    if (!prefix || !rest.length || rest.some((p) => p === "" || p === "." || p === "..")) {
      throw new Error("Chemin invalide. Format : ubot/... ou common/...");
    }
    if (write && root === "ubot") owned(ubot.id);
    if (write && root === "common" && rest.join("/") === "AGENTS.md") throw new Error("L'espace commun n'a pas d'AGENTS.md.");
    return prefix + rest.join("/");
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
      const md = (await (await env.FILES.get(`ubot/${pick(id).id}/AGENTS.md`))?.text()) ?? "";
      const { meta, body } = frontmatter(md);
      return { name: meta.name || id, avatar: meta.avatar || "🤖", tagline: meta.tagline || "", repo: ghRepo(meta.repo), body: body.trim() };
    },

    // ponytail: reads every SKILL.md on each call; store name/description in D1 if users get dozens of skills.
    async skills(id) {
      const found = await Promise.all(Object.entries(prefixes(pick(id))).map(async ([root, prefix]) => {
        const { objects } = await env.FILES.list({ prefix: `${prefix}skills/` });
        const keys = objects.map((o) => o.key).filter((k) => /^skills\/[^/]+\/SKILL\.md$/.test(k.slice(prefix.length)));
        return Promise.all(keys.map(async (k) => {
          const { meta } = frontmatter(await (await env.FILES.get(k)).text());
          return { path: `${root}/${k.slice(prefix.length)}`, name: meta.name || k.split("/").at(-2), description: meta.description || "" };
        }));
      }));
      return found.flat();
    },

    // id = null → common space only. ponytail: first 1000 files per space; paginate with list cursors past that.
    async files(id, roots = ["ubot", "common"]) {
      const p = prefixes(id ? pick(id) : null);
      const lists = await Promise.all(roots.filter((r) => p[r]).map(async (root) =>
        (await env.FILES.list({ prefix: p[root] })).objects.map((o) => ({ path: `${root}/${o.key.slice(p[root].length)}`, size: o.size }))));
      return lists.flat();
    },
    // R2 key for a path after access checks (used for signed links too).
    resolve: (id, path, write = false) => key(id ? pick(id) : null, path, write),
    // R2 object (body stream + metadata); head = true skips the body.
    async get(id, path, head = false) {
      const k = repo.resolve(id, path);
      const obj = await (head ? env.FILES.head(k) : env.FILES.get(k));
      if (!obj) throw new Error(`Fichier introuvable : ${path}`);
      return obj;
    },
    read: async (id, path) => (await repo.get(id, path)).text(),
    // content: string, ArrayBuffer, File/Blob or stream.
    write: async (id, path, content) => env.FILES.put(repo.resolve(id, path, true), content, { httpMetadata: { contentType: mimeOf(path) } }),
    remove: async (id, path) => env.FILES.delete(repo.resolve(id, path, true)),
    canWrite: (id, path) => { try { repo.resolve(id, path, true); return true; } catch { return false; } },

    async create(id, md) {
      await claim(id);
      await env.FILES.put(`ubot/${id}/AGENTS.md`, md, { httpMetadata: { contentType: "text/markdown" } });
    },
    async copy(from, id) {
      const src = pick(from);
      await claim(id, src.id);
      // ponytail: copies the first 1000 objects; paginate when ubot spaces grow past that.
      const { objects } = await env.FILES.list({ prefix: `ubot/${src.id}/` });
      await Promise.all(objects.map(async (o) => {
        const obj = await env.FILES.get(o.key);
        await env.FILES.put(`ubot/${id}/${o.key.slice(`ubot/${src.id}/`.length)}`, await obj.arrayBuffer(), { httpMetadata: obj.httpMetadata });
      }));
      return objects.length;
    },
    async destroy(id) {
      const u = owned(id);
      await db.prepare("DELETE FROM ubots WHERE id = ?").bind(u.id).run(); // cascades shares, clears defaults
      const { objects } = await env.FILES.list({ prefix: `ubot/${u.id}/` });
      if (objects.length) await env.FILES.delete(objects.map((o) => o.key));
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
