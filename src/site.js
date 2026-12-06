// Web app: ubot gallery, ubot page (persona, files, sharing), common space, file viewer. Plain HTML forms, POST → 303.
import { Marked } from "marked";
import { accountPage, authFor, authorize, loginPage } from "./auth.js";
import { asText, blob, isTextType, mimeOf, serve } from "./blob.js";
import { escape, hue, page, redirect } from "./html.js";
import { agentsMd, frontmatter, openRepo } from "./ubots.js";

const kb = (n) => (n < 1024 ? `${n} o` : `${(n / 1024).toFixed(1)} Ko`);
const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v != null)).toString();
const fileUrl = (ubot, path) => `/file?${qs({ ubot, path })}`;
const rawUrl = (ubot, path, dl) => `/raw?${qs({ ubot, path, dl: dl ? 1 : null })}`;
const TEXT_MAX = 1024 * 1024;

// Markdown → HTML. Raw HTML in the file is shown as text, non-web link schemes are dropped,
// and the file page also forbids scripts via CSP.
const marked = new Marked({
  renderer: { html: ({ text }) => escape(text) },
  walkTokens(t) {
    if ((t.type === "link" || t.type === "image") && /^[a-z][a-z0-9+.-]*:/i.test(t.href.replace(/[\x00-\x20]/g, "")) && !/^(https?|mailto):/i.test(t.href)) t.href = "#";
  },
});
const FILE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https: data:; media-src 'self'; frame-src 'self'; form-action 'self'; base-uri 'none'";
const confirmJs = (msg) => `onsubmit="return confirm('${msg}')"`;

function badges(repo, u) {
  return `${u.id === repo.defaultId ? '<span class="badge">⭐ défaut</span>' : ""}${u.owned ? "" : `<span class="badge">🔗 partagé par ${escape(u.owner_name)}</span>`}`;
}

function fileTable(files, ubot) {
  if (!files.length) return '<p class="muted">Aucun fichier.</p>';
  return `<table>${files.map((f) => `<tr><td><a href="${escape(fileUrl(ubot, f.path))}">${escape(f.path)}</a></td><td class="num">${kb(f.size)}</td></tr>`).join("")}</table>`;
}

const newFileForm = (ubot, prefix) => `<form method="post" action="/file" enctype="multipart/form-data" class="inline"><input type="hidden" name="ubot" value="${escape(ubot ?? "")}"><input type="hidden" name="action" value="upload">
<input name="dir" value="${escape(prefix)}" required size="14"><input type="file" name="files" multiple required><button>⬆️ Envoyer</button></form>
<details><summary>➕ Nouveau fichier texte</summary>
<form method="post" action="/file" class="stack"><input type="hidden" name="ubot" value="${escape(ubot ?? "")}"><input type="hidden" name="action" value="save">
<input name="path" value="${escape(prefix)}" required><textarea name="content" placeholder="Contenu (texte, Markdown…)"></textarea><div><button>Créer</button></div></form></details>`;

// ---------- pages ----------

async function home(repo, origin) {
  const cards = await Promise.all(Object.values(repo.ubots).map(async (u) => {
    const p = await repo.persona(u.id);
    return `<a class="card" href="/u/${escape(u.id)}"><div class="avatar" style="--h:${hue(u.id)}">${escape(p.avatar)}</div>
<strong>${escape(p.name)}</strong> <span class="muted">${escape(u.id)}</span><br>${escape(p.tagline)}<br>${badges(repo, u)}</a>`;
  }));
  const options = Object.keys(repo.ubots).map((id) => `<option ${id === repo.defaultId ? "selected" : ""}>${escape(id)}</option>`).join("");
  return `<h1>Tes ubots</h1>
<div class="grid">${cards.join("") || '<p class="muted">Aucun ubot pour l\'instant.</p>'}</div>
<section><h2>➕ Nouveau ubot</h2>
<form method="post" class="stack"><input type="hidden" name="action" value="create">
<input name="id" placeholder="id (ex. marcel) : a-z, 0-9, tirets" pattern="[a-z0-9][a-z0-9\\-]{1,31}" required>
<div style="display:flex;gap:.5rem"><input name="avatar" placeholder="🦉" maxlength="8" style="width:4rem"><input name="name" placeholder="Nom" required style="flex:1"></div>
<input name="tagline" placeholder="Une phrase qui le résume"><div><button>Créer</button></div></form></section>
<section><h2>🚀 Au démarrage d'une session MCP</h2>
<form method="post" class="stack"><input type="hidden" name="action" value="settings">
<label><input type="radio" name="ask" value="0" ${repo.settings.ask ? "" : "checked"}> Charger l'ubot par défaut : <select name="default_ubot">${options}</select></label>
<label><input type="radio" name="ask" value="1" ${repo.settings.ask ? "checked" : ""}> Me demander quel ubot utiliser</label>
<div><button>Enregistrer</button></div></form>
<p class="muted">URL à donner à ton client MCP : <code>${escape(origin)}/mcp</code> (suit ce réglage).<br>
Forcer pour un client : <code>${escape(origin)}/mcp?ask=1</code> (demande toujours) ou <code>${escape(origin)}/mcp/&lt;ubot&gt;</code> (toujours cet ubot).</p></section>`;
}

async function ubotPage(repo, id, origin) {
  const u = repo.pick(id);
  const [p, files, skills, shares] = await Promise.all([
    repo.persona(id), repo.files(id, ["ubot"]), repo.skills(id), u.owned ? repo.shares(id) : [],
  ]);
  const owner = u.owned ? `
<section><h2>✏️ Persona</h2>
<form method="post" class="stack"><input type="hidden" name="action" value="persona">
<div style="display:flex;gap:.5rem"><input name="avatar" value="${escape(p.avatar)}" maxlength="8" style="width:4rem"><input name="name" value="${escape(p.name)}" required style="flex:1"></div>
<input name="tagline" value="${escape(p.tagline)}" placeholder="Tagline">
<input name="repo" value="${escape(p.repo)}" placeholder="Repo GitHub (owner/nom ou URL), optionnel"><textarea name="body" placeholder="Instructions">${escape(p.body)}</textarea>
<div><button>Enregistrer</button></div></form></section>` : "";
  const sharing = u.owned ? `
<section><h2>🔗 Partage (lecture seule, mises à jour en direct)</h2>
${shares.map((s) => `<form method="post" class="inline"><input type="hidden" name="action" value="unshare"><input type="hidden" name="user_id" value="${escape(s.user_id)}">
${escape(s.name)} <span class="muted">${escape(s.email)}</span> <button class="ghost">Retirer</button></form>`).join("<br>") || '<p class="muted">Partagé avec personne.</p>'}
<form method="post" class="inline"><input type="hidden" name="action" value="share"><input name="user_id" placeholder="Identifiant de la personne (page Compte)" required size="36"><button>Partager</button></form></section>` : "";
  return `<div class="hero"><div class="avatar" style="--h:${hue(id)}">${escape(p.avatar)}</div>
<div><h1>${escape(p.name)}</h1><p class="muted" style="margin:.2rem 0">${escape(p.tagline)}</p>${badges(repo, u)}${p.repo ? ` <a href="https://github.com/${escape(p.repo)}">🐙 ${escape(p.repo)}</a>` : ""}<br><code class="muted">${escape(origin)}/mcp/${escape(id)}</code></div></div>
${u.owned ? "" : `<pre>${escape(p.body)}</pre>`}
<section><h2>📄 Fichiers du ubot</h2>${fileTable(files, id)}${u.owned ? newFileForm(id, "ubot/files/") : ""}</section>
<section><h2>🧠 Skills</h2>${skills.map((s) => `<a href="${escape(fileUrl(id, s.path))}">${escape(s.name)}</a> <span class="muted">— ${escape(s.description)}</span>`).join("<br>") || '<p class="muted">Aucune. Ajoute un fichier skills/&lt;nom&gt;/SKILL.md.</p>'}</section>
${owner}${sharing}
<section><h2>🧬 Actions</h2><form method="post" class="inline"><input type="hidden" name="action" value="copy">
<input name="new_id" value="${escape(id)}-copie" required><button class="ghost">Copier dans mes ubots</button></form>
${u.owned && id !== repo.defaultId ? '<form method="post" class="inline"><input type="hidden" name="action" value="default"><button class="ghost">⭐ Définir par défaut</button></form>' : ""}
${u.owned ? `<form method="post" class="inline" ${confirmJs("Supprimer cet ubot et tous ses fichiers ?")}><input type="hidden" name="action" value="delete"><button class="danger">Supprimer</button></form>` : ""}</section>`;
}

async function commonPage(repo) {
  return `<h1>📁 Espace commun</h1><p class="muted">Visible par tous tes ubots (et par les ubots qu'on te partage). Mets les skills dans <code>common/skills/&lt;nom&gt;/SKILL.md</code>.</p>
${fileTable(await repo.files(null, ["common"]), null)}${newFileForm(null, "common/files/")}`;
}

async function filePage(repo, ubot, path) {
  const head = await repo.get(ubot, path, true);
  const ct = head.httpMetadata?.contentType || mimeOf(path);
  const back = ubot ? `/u/${ubot}` : "/common";
  const raw = escape(rawUrl(ubot, path));
  const writable = repo.canWrite(ubot, path);
  const hidden = `<input type="hidden" name="ubot" value="${escape(ubot ?? "")}"><input type="hidden" name="path" value="${escape(path)}">`;
  const text = (isTextType(ct) || ct === "application/octet-stream") && head.size <= TEXT_MAX ? asText(await (await repo.get(ubot, path)).arrayBuffer()) : null;
  const editor = text !== null && writable ? `<form method="post" action="/file">${hidden}<input type="hidden" name="action" value="save"><textarea name="content" style="min-height:24rem">${escape(text)}</textarea><p><button>Enregistrer</button></p></form>` : "";

  let view;
  if (text !== null && ct === "text/markdown") {
    const { meta, body } = frontmatter(text);
    view = `${Object.entries(meta).map(([k, v]) => `<span class="badge">${escape(k)} : ${escape(v)}</span>`).join("")}
<div class="md">${marked.parse(body)}</div>${editor ? `<details><summary>✏️ Modifier</summary>${editor}</details>` : ""}`;
  } else if (text !== null) view = editor || `<pre>${escape(text)}</pre>`;
  else if (ct.startsWith("image/")) view = `<img class="media" src="${raw}" alt="">`;
  else if (ct === "application/pdf") view = `<iframe class="media" src="${raw}"></iframe>`;
  else if (ct.startsWith("audio/")) view = `<audio controls src="${raw}"></audio>`;
  else if (ct.startsWith("video/")) view = `<video class="media" controls src="${raw}"></video>`;
  else view = '<p class="muted">Pas d\'aperçu pour ce type de fichier.</p>';

  return `<p><a href="${escape(back)}">← retour</a></p><h1 style="word-break:break-all">${escape(path)}</h1>
<p class="muted">${escape(ct)} · ${kb(head.size)}${writable ? "" : " · lecture seule"} · <a href="${escape(rawUrl(ubot, path, true))}">⬇️ Télécharger</a></p>
${view}
${writable ? `<details><summary>🗑️ Supprimer…</summary><form method="post" action="/file">${hidden}<input type="hidden" name="action" value="delete"><button class="danger">Supprimer ce fichier</button></form></details>` : ""}`;
}

// ---------- actions (POST) → where to go next ----------

async function act(repo, path, f) {
  const a = f.action;
  const ubotId = path.startsWith("/u/") ? decodeURIComponent(path.slice(3)) : null;
  if (path === "/" && a === "create") {
    await repo.create(f.id, agentsMd({ name: f.name, avatar: f.avatar || "🤖", tagline: f.tagline, body: `Tu es ${f.name}.` }));
    return `/u/${f.id}`;
  }
  if (path === "/" && a === "settings") {
    await repo.configure({ default_ubot: f.default_ubot, ask: f.ask === "1" });
    return "/";
  }
  if (ubotId && a === "persona") await repo.write(ubotId, "ubot/AGENTS.md", agentsMd(f));
  else if (ubotId && a === "share") await repo.share(ubotId, f.user_id.trim());
  else if (ubotId && a === "unshare") await repo.unshare(ubotId, f.user_id);
  else if (ubotId && a === "default") await repo.configure({ default_ubot: ubotId });
  else if (ubotId && a === "copy") { await repo.copy(ubotId, f.new_id); return `/u/${f.new_id}`; }
  else if (ubotId && a === "delete") { await repo.destroy(ubotId); return "/"; }
  else if (path === "/file" && a === "save") { await repo.write(f.ubot || null, f.path, f.content ?? ""); return fileUrl(f.ubot || null, f.path); }
  else if (path === "/file" && a === "upload") {
    const files = f.files.filter((x) => typeof x !== "string" && x.name);
    if (!files.length) throw new Error("Aucun fichier choisi.");
    const dir = String(f.dir).replace(/\/*$/, "/");
    for (const file of files) await repo.write(f.ubot || null, dir + file.name.replace(/[\\/]/g, "_"), file);
    return f.ubot ? `/u/${f.ubot}` : "/common";
  }
  else if (path === "/file" && a === "delete") { await repo.remove(f.ubot || null, f.path); return f.ubot ? `/u/${f.ubot}` : "/common"; }
  else throw new Error("Action inconnue.");
  return path;
}

// OAuthProvider defaultHandler: everything that is not /mcp or the OAuth endpoints.
export const site = {
  async fetch(request, env) {
    const url = new URL(request.url);
    const auth = authFor(env, url.origin);
    if (url.pathname.startsWith("/api/auth/")) return auth.handler(request);
    if (url.pathname === "/blob") return blob(request, env); // signed link, no session
    const session = await auth.api.getSession({ headers: request.headers });
    if (url.pathname === "/authorize") return authorize(request, env, session);
    if (url.pathname === "/login") return session ? redirect("/") : loginPage(!!env.GITHUB_CLIENT_ID);
    if (!session) return redirect(`/login?next=${encodeURIComponent(url.pathname + url.search)}`);

    const repo = await openRepo(env, session.user.id);
    if (request.method === "POST") {
      // Session cookie is SameSite=Lax; also require a same-origin Origin header against CSRF.
      if (request.headers.get("Origin") !== url.origin) return new Response("Origine refusée", { status: 403 });
      const fd = await request.formData();
      const form = Object.fromEntries([...fd].filter(([, v]) => typeof v === "string"));
      form.files = fd.getAll("files");
      try {
        return redirect(await act(repo, url.pathname, form));
      } catch (e) {
        const back = url.pathname !== "/file" ? url.pathname : form.action === "upload" ? (form.ubot ? `/u/${form.ubot}` : "/common") : fileUrl(form.ubot || null, form.path);
        return redirect(`${back}${back.includes("?") ? "&" : "?"}${qs({ err: e.message })}`);
      }
    }

    try {
      if (url.pathname === "/raw") {
        const path = url.searchParams.get("path") ?? "";
        return serve(await repo.get(url.searchParams.get("ubot") || null, path), path, url.searchParams.has("dl"));
      }
      let body;
      if (url.pathname === "/") body = await home(repo, url.origin);
      else if (url.pathname === "/account") body = accountPage(session.user);
      else if (url.pathname === "/common") body = await commonPage(repo);
      else if (url.pathname.startsWith("/u/")) body = await ubotPage(repo, decodeURIComponent(url.pathname.slice(3)), url.origin);
      else if (url.pathname === "/file") body = await filePage(repo, url.searchParams.get("ubot") || null, url.searchParams.get("path") ?? "");
      else return page("<h1>404</h1>", { status: 404 });
      return page(body, { err: url.searchParams.get("err"), csp: url.pathname === "/file" ? FILE_CSP : undefined });
    } catch (e) {
      if (/inconnu|introuvable|invalide/.test(e?.message)) return page("", { status: 404, err: e.message });
      throw e;
    }
  },
};
