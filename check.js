// End-to-end self-check: sign-up, MCP OAuth (DCR + PKCE + consent), then ubots, common space, sharing, copy.
// Usage: BASE=http://localhost:8787 node check.js   (creates fresh random accounts on each run)
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE = process.env.BASE ?? "http://localhost:8787";
const REDIRECT = "http://127.0.0.1:9999/callback";
const rnd = () => crypto.randomBytes(3).toString("hex");
const cookiesOf = (res) => res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const authApi = (path, body, cookie = "") => fetch(`${BASE}/api/auth${path}`, {
  method: "POST", headers: { "Content-Type": "application/json", Origin: BASE, cookie }, body: JSON.stringify(body),
});

// ---------- accounts ----------

async function signUp() {
  const email = `test-${rnd()}@example.com`, password = `pw-${crypto.randomBytes(8).toString("hex")}`;
  const res = await authApi("/sign-up/email", { email, password, name: "Test" });
  assert.equal(res.status, 200, await res.clone().text());
  return { id: (await res.json()).user.id, email, password, cookie: cookiesOf(res) };
}

// MCP OAuth as a client would do it, with an already signed-in browser cookie.
async function mcpToken(cookie) {
  const challenge = await fetch(`${BASE}/mcp`, { method: "POST" });
  assert.equal(challenge.status, 401);
  const prmUrl = challenge.headers.get("www-authenticate").match(/resource_metadata="([^"]+)"/)[1];
  const { resource } = await (await fetch(prmUrl)).json();
  const reg = await (await fetch(`${BASE}/oauth/register`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "check", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }),
  })).json();
  const verifier = crypto.randomBytes(32).toString("base64url");
  const authUrl = `${BASE}/authorize?${new URLSearchParams({
    response_type: "code", client_id: reg.client_id, redirect_uri: REDIRECT, state: "s", resource, scope: "mcp",
    code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  })}`;
  const anon = await fetch(authUrl, { redirect: "manual" });                       // not signed in → login page
  assert.equal(anon.status, 302);
  assert.match(anon.headers.get("location"), /\/login\?next=%2Fauthorize/);
  const page = await fetch(authUrl, { headers: { cookie } });
  assert.equal(page.status, 200);
  const handle = (await page.text()).match(/name="handle" value="([^"]+)"/)[1];
  const approved = await fetch(authUrl, {
    method: "POST", redirect: "manual",
    headers: { cookie: `${cookie}; ${cookiesOf(page)}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ handle, decision: "approve" }),
  });
  assert.equal(approved.status, 302);
  const code = new URL(approved.headers.get("location")).searchParams.get("code");
  const tok = await (await fetch(`${BASE}/oauth/token`, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: reg.client_id, code_verifier: verifier, resource }),
  })).json();
  assert.ok(tok.access_token, JSON.stringify(tok));
  return tok.access_token;
}

const asUser = (token) => ({
  connect: async (p = "/mcp") => {
    const c = new Client({ name: "check", version: "0" });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${BASE}${p}`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    return c;
  },
  status: async (p) => (await fetch(`${BASE}${p}`, { method: "POST", headers: { Authorization: `Bearer ${token}` } })).status,
});
const call = async (c, name, args = {}) => {
  const r = await c.callTool({ name, arguments: args });
  return { err: !!r.isError, text: r.content[0].text };
};

const alice = await signUp();
const bob = await signUp();
assert.equal((await authApi("/sign-in/email", { email: alice.email, password: "wrong-password" })).status, 401);
assert.equal((await authApi("/sign-in/email", { email: alice.email, password: alice.password })).status, 200);
assert.equal((await fetch(`${BASE}/account`, { headers: { cookie: alice.cookie } })).status, 200);
const A = asUser(await mcpToken(alice.cookie));
const B = asUser(await mcpToken(bob.cookie));

// ---------- ubots ----------

// New account: starter ubot, default.
const a0 = await A.connect();
assert.match(a0.getInstructions(), /🤖 Assistant \([0-9a-f-]{36}\)/);

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
const idIn = (text) => text.match(UUID)?.[0];
const create = async (name, avatar) => idIn((await call(a0, "create_ubot", { agents_md: `---\nname: ${name}\navatar: ${avatar}\n---\nTu es ${name}.` })).text);
const marcel = await create("Marcel", "🦉"), ginette = await create("Ginette", "🦊"), pixel = await create("Pixel", "🎨"), secret = await create("Secret", "🔒");
assert.ok(marcel && ginette && pixel && secret && new Set([marcel, ginette, pixel, secret]).size === 4); // ids are server-made UUIDs

// Common space: shared by all of a user's ubots, skills listed in instructions.
const m = await A.connect(`/mcp/${marcel}`);
const g = await A.connect(`/mcp/${ginette}`);
assert.ok(!(await call(g, "write_file", { path: "common/skills/compte-rendu/SKILL.md", content: "---\nname: compte-rendu\ndescription: Rédiger un CR.\n---\n1. Décisions" })).err);
assert.ok(!(await call(g, "write_file", { path: "common/skills/notes/SKILL.md", content: "# Notes communes" })).err);
assert.match((await call(m, "read_file", { path: "common/skills/notes/SKILL.md" })).text, /Notes communes/);
assert.match((await A.connect(`/mcp/${marcel}`)).getInstructions(), /common\/skills\/compte-rendu\/SKILL\.md : compte-rendu — Rédiger un CR\./);
assert.ok((await call(m, "write_file", { path: "common/AGENTS.md", content: "x" })).err);

// Own ubot space: private to that ubot, persona editable.
assert.ok(!(await call(m, "write_file", { path: "ubot/skills/journal/SKILL.md", content: "Marcel était là" })).err);
assert.match((await call(m, "list_files")).text, /ubot\/skills\/journal\/SKILL.md/);
assert.ok((await call(g, "read_file", { path: "ubot/skills/journal/SKILL.md" })).err);
assert.ok(!(await call(m, "write_file", { path: "ubot/AGENTS.md", content: "---\nname: Marcel\navatar: 🦉\n---\nTu es Marcel, archiviste." })).err);
assert.match((await A.connect(`/mcp/${marcel}`)).getInstructions(), /archiviste/);
assert.match((await call(a0, "use_ubot", { ubot: ginette })).text, /Ginette/);
assert.ok((await call(m, "read_file", { path: "ubot/../../ubot/x/AGENTS.md" })).err);
assert.match((await call(m, "write_file", { path: "ubot/files/notes.md", content: "x" })).text, /repo GitHub/); // only AGENTS.md + skills stored
assert.ok((await call(m, "read_file", { path: "user/x/common/skills/notes/SKILL.md" })).err);

// ---------- sharing (alice → bob) ----------

const p = await A.connect(`/mcp/${pixel}`);
assert.ok(!(await call(p, "write_file", { path: "ubot/skills/palette/SKILL.md", content: "Corail #FF6F59" })).err);
assert.match((await call(p, "share_ubot", { ubot: pixel, user_id: "nobody" })).text, /inconnu/);
assert.ok(!(await call(p, "share_ubot", { ubot: pixel, user_id: bob.id })).err);
assert.equal(await B.status(`/mcp/${secret}`), 404);                                    // not shared
assert.equal(await B.status(`/mcp/${marcel}`), 404);

const bp = await B.connect(`/mcp/${pixel}`);
assert.match(bp.getInstructions(), /🎨 Pixel.*partagé par/);
assert.doesNotMatch(bp.getInstructions(), /compte-rendu/);                              // bob's common, not alice's
assert.match((await call(bp, "read_file", { path: "ubot/skills/palette/SKILL.md" })).text, /Corail/);
assert.ok((await call(bp, "read_file", { path: "common/skills/notes/SKILL.md" })).err);
assert.match((await call(bp, "write_file", { path: "ubot/skills/x/SKILL.md", content: "no" })).text, /lecture seule/);
assert.ok((await call(bp, "write_file", { path: "ubot/AGENTS.md", content: "pwned" })).err);
assert.ok((await call(bp, "share_ubot", { ubot: pixel, user_id: bob.id })).err);       // only owner shares
assert.ok(!(await call(bp, "write_file", { path: "common/skills/mine/SKILL.md", content: "à Bob" })).err);
assert.match((await call((await B.connect()), "list_ubots")).text, new RegExp(`${pixel}.*partagé par`));

// Live link: owner edits propagate.
assert.ok(!(await call(p, "write_file", { path: "ubot/skills/palette/SKILL.md", content: "Corail #FF6F59\nMenthe #3EB489" })).err);
assert.match((await call(bp, "read_file", { path: "ubot/skills/palette/SKILL.md" })).text, /Menthe/);

// Copy: independent, owned by bob, writable; original untouched.
const copy = idIn((await call(bp, "copy_ubot", { from: pixel })).text);
assert.ok(copy && copy !== pixel);
const bc = await B.connect(`/mcp/${copy}`);
assert.match(bc.getInstructions(), /Pixel/);
assert.doesNotMatch(bc.getInstructions(), /partagé par/);
assert.ok(!(await call(bc, "write_file", { path: "ubot/skills/palette/SKILL.md", content: "Ma palette" })).err);
assert.match((await call(p, "read_file", { path: "ubot/skills/palette/SKILL.md" })).text, /Corail/);
assert.equal(await A.status(`/mcp/${copy}`), 404);

// Revoke.
assert.ok(!(await call(p, "share_ubot", { ubot: pixel, user_id: bob.id, revoke: true })).err);
assert.equal(await B.status(`/mcp/${pixel}`), 404);

// ---------- start mode: default ubot vs ask ----------

assert.match((await call(a0, "settings")).text, /charger l'ubot par défaut/);
assert.match((await A.connect("/mcp?ask=1")).getInstructions(), new RegExp(`demande à l'utilisateur quel ubot[\\s\\S]*🦉 Marcel \\(${marcel}\\)`));
assert.ok(!(await call(a0, "settings", { default_ubot: marcel, ask_at_start: true })).err);
assert.ok((await call(a0, "settings", { default_ubot: "nope" })).err);
assert.match((await A.connect()).getInstructions(), /demande à l'utilisateur/);                // setting on
assert.match((await A.connect("/mcp?ask=0")).getInstructions(), /Ubot actif : 🦉 Marcel/);      // per-client override
assert.match((await A.connect("/mcp?ask=0")).getInstructions(), /prend le pas sur le ubot Marcel/); // local-instructions conflict warning
assert.match((await A.connect("/mcp?ask=1")).getInstructions(), /claude mcp add -s local --transport http ubot http:\/\/[^ ]+\/mcp\/<id>/); // per-folder default help
assert.match((await A.connect(`/mcp/${ginette}`)).getInstructions(), /Ubot actif : 🦊 Ginette/); // explicit ubot never asks
assert.ok(!(await call(a0, "settings", { ask_at_start: false })).err);
assert.match((await A.connect()).getInstructions(), /Ubot actif : 🦉 Marcel/);                   // new default

// ---------- web app ----------

const web = (cookie, path, form) => fetch(`${BASE}${path}`, form
  ? { method: "POST", redirect: "manual", headers: { cookie, Origin: BASE, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form) }
  : { redirect: "manual", headers: { cookie } });
assert.equal((await web("", "/")).status, 303);                                                    // not signed in
const homeHtml = await (await web(alice.cookie, "/")).text();
assert.match(homeHtml, /🦉/);
assert.match(homeHtml, new RegExp(`href="/u/${pixel}"`));
assert.equal((await fetch(`${BASE}/`, { method: "POST", headers: { cookie: alice.cookie }, body: new URLSearchParams({ action: "settings" }) })).status, 403); // no Origin
const created = await web(alice.cookie, "/", { action: "create", name: "Webby", avatar: "🕸️", tagline: "Né sur le web" });
const webId = idIn(created.headers.get("location"));
assert.equal(created.headers.get("location"), `/u/${webId}`);
assert.match(await (await web(alice.cookie, "/")).text(), new RegExp(`<option value="${marcel}"[^>]*>🦉 Marcel</option>`)); // names, not ids
assert.match(await (await web(alice.cookie, `/u/${webId}`)).text(), /Webby[\s\S]*Né sur le web/);
await web(alice.cookie, `/u/${webId}`, { action: "persona", name: "Webby", avatar: "🕷️", tagline: "Renommé", body: "Tu tisses." });
assert.match((await A.connect(`/mcp/${webId}`)).getInstructions(), /🕷️ Webby[\s\S]*Tu tisses\./);
await web(alice.cookie, `/u/${webId}`, { action: "persona", name: "Webby", avatar: "🕷️", tagline: "Renommé", repo: "https://github.com/acme/web.git", body: "Tu tisses." });
assert.match((await A.connect(`/mcp/${webId}`)).getInstructions(), /github\.com\/acme\/web\.[\s\S]*git clone https:\/\/github\.com\/acme\/web`/); // URL normalized
assert.match(await (await web(alice.cookie, `/u/${webId}`)).text(), /href="https:\/\/github\.com\/acme\/web"/);
await web(alice.cookie, `/u/${webId}`, { action: "persona", name: "Webby", avatar: "🕷️", tagline: "Renommé", repo: "javascript:alert(1)", body: "Tu tisses." });
assert.doesNotMatch((await A.connect(`/mcp/${webId}`)).getInstructions(), /Repo GitHub/);           // invalid repo dropped
const saved = await web(alice.cookie, "/file", { action: "save", ubot: webId, path: "ubot/skills/a <b>/SKILL.md", content: "<script>x</script>" });
assert.equal(saved.status, 303);
const fileHtml = await (await web(alice.cookie, saved.headers.get("location"))).text();
assert.match(fileHtml, /&#60;script&#62;x&#60;\/script&#62;/);                                     // escaped
assert.doesNotMatch(fileHtml, /<script>x/);
assert.equal((await web(alice.cookie, "/file", { action: "save", path: "common/skills/web/SKILL.md", content: "commun" })).status, 303);
assert.match(await (await web(alice.cookie, "/common")).text(), /common\/skills\/web\/SKILL\.md/);
assert.equal((await web(bob.cookie, `/u/${webId}`)).status, 404);                                   // not shared with bob
const refused = await web(bob.cookie, `/u/${copy}`, { action: "share", user_id: "nobody" });
assert.match(decodeURIComponent(refused.headers.get("location")), /err=Utilisateur\+inconnu/);

// ---------- markdown rendering ----------

const md = "---\nname: Doc\n---\n# Titre\n\n<script>alert(1)</script>\n\n[clic](javascript:alert(1)) et **gras**";
assert.equal((await web(alice.cookie, "/file", { action: "save", ubot: webId, path: "ubot/skills/doc/SKILL.md", content: md })).status, 303);
const mdRes = await web(alice.cookie, `/file?ubot=${webId}&path=ubot/skills/doc/SKILL.md`);
const mdHtml = await mdRes.text();
assert.match(mdHtml, /<h1>Titre<\/h1>[\s\S]*<strong>gras<\/strong>/);                            // rendered
assert.match(mdHtml, /name : Doc/);                                                               // frontmatter as badges
assert.doesNotMatch(mdHtml, /<script>alert/);                                                     // raw HTML neutralized
assert.doesNotMatch(mdHtml, /href="javascript:/i);
assert.match(mdRes.headers.get("content-security-policy"), /default-src 'none'/);                  // no scripts on file page
assert.equal((await fetch(`${BASE}/blob?k=x`, { redirect: "manual" })).status, 303);                                      // signed links gone (login redirect)
assert.doesNotMatch(await (await fetch(`${BASE}/login`)).text(), /sign-up|Créer un compte/);                               // no sign-up on the page
assert.equal((await web(alice.cookie, `/u/${webId}`, { action: "delete" })).headers.get("location"), "/");
assert.equal(await A.status(`/mcp/${webId}`), 404);

const prompts = (await a0.listPrompts()).prompts.map((x) => x.name);
assert.ok(prompts.includes("ubot-marcel") && prompts.includes("ubot-pixel"));
assert.equal((await fetch(`${BASE}/mcp`, { method: "POST", headers: { Authorization: "Bearer nope" } })).status, 401);
console.log("OK");
process.exit(0);
