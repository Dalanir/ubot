// Accounts (Better Auth: email/password, passkey, GitHub) + the pages around the MCP OAuth flow.
import { AuthorizationError, CimdFetchError } from "@cloudflare/workers-oauth-provider";
import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { escape, page } from "./html.js";
import { starterUbot } from "./ubots.js";

// ponytail: Better Auth hashes passwords with scrypt in JS, which can exceed the Workers Free 10 ms CPU limit; use Workers Paid or a WebCrypto PBKDF2 hasher.
const auths = new Map();
export const authFor = (env, origin) => auths.get(origin) ?? auths.set(origin, betterAuth({
  baseURL: origin,
  secret: env.BETTER_AUTH_SECRET,
  database: env.DB,
  emailAndPassword: { enabled: true, minPasswordLength: 10 },
  socialProviders: env.GITHUB_CLIENT_ID ? { github: { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET } } : {},
  rateLimit: { enabled: true, storage: "database" },
  plugins: [passkey({ rpName: "Ubot" })],
  // No public sign-up: every path (email, GitHub) creates users here, so the allowlist is checked once. "*" = open (dev).
  databaseHooks: { user: { create: {
    before: async (user) => {
      const allowed = (env.SIGNUP_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase());
      if (!allowed.includes("*") && !allowed.includes(user.email.toLowerCase())) throw new APIError("FORBIDDEN", { message: "Inscriptions fermées." });
    },
    after: (user) => starterUbot(env, user.id),
  } } },
})).get(origin);

// ---------- pages ----------

// Shared browser helper: JSON calls to /api/auth, errors shown in #err. Passkeys use the native WebAuthn JSON API, no client lib.
const clientJs = `<p id="err" class="err"></p><script>
const api = async (p, body) => {
  const r = await fetch("/api/auth" + p, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || "Erreur " + r.status);
  return j;
};
const run = (fn) => async (e) => { e?.preventDefault(); err.textContent = ""; try { await fn(e); } catch (x) { err.textContent = x.message; } };
</script>`;

export function loginPage(github) {
  return page(`<h1>🦉 Ubot</h1>
<p class="muted">Tes ubots, partout où tu as une IA.</p>
<form id="f" class="stack">
<input name="email" type="email" placeholder="Email" autocomplete="username webauthn" required>
<input name="password" type="password" placeholder="Mot de passe (10 caractères min.)" autocomplete="current-password" required>
<div><button>Se connecter</button></div>
</form>
<p><button id="pk" class="ghost">🔑 Passkey</button> ${github ? '<button id="gh" class="ghost">GitHub</button>' : ""}</p>
${clientJs}<script>
const q = new URLSearchParams(location.search).get("next");
const next = q && q.startsWith("/") && !q.startsWith("//") ? q : "/";
f.onsubmit = run(async () => {
  const { email, password } = Object.fromEntries(new FormData(f));
  await api("/sign-in/email", { email, password });
  location = next;
});
pk.onclick = run(async () => {
  const opts = await api("/passkey/generate-authenticate-options");
  const cred = await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(opts) });
  const { clientExtensionResults, ...response } = cred.toJSON();
  await api("/passkey/verify-authentication", { response });
  location = next;
});
if (window.gh) gh.onclick = run(async () => { location = (await api("/sign-in/social", { provider: "github", callbackURL: next })).url; });
</script>`, { nav: false });
}

// Body only; the site wraps it in the layout.
export function accountPage(user) {
  return `<h1>👤 ${escape(user.name)}</h1>
<p>${escape(user.email)}</p>
<p>Ton identifiant, à donner à quelqu'un pour qu'il te partage un ubot :<br><code>${escape(user.id)}</code></p>
<p><button id="pk">🔑 Ajouter une passkey</button> <button id="out" class="ghost">Se déconnecter</button></p>
${clientJs}<script>
pk.onclick = run(async () => {
  const opts = await api("/passkey/generate-register-options");
  const cred = await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(opts) });
  const { clientExtensionResults, ...response } = cred.toJSON();
  await api("/passkey/verify-registration", { response, name: navigator.platform });
  err.textContent = "Passkey ajoutée ✓";
});
out.onclick = run(async () => { await api("/sign-out", {}); location = "/login"; });
</script>`;
}

export async function authorize(request, env, session) {
  const oauth = env.OAUTH_PROVIDER;
  try {
    if (request.method === "GET") {
      const authRequest = await oauth.parseAuthRequest(request);
      if (!session) {
        const url = new URL(request.url);
        return Response.redirect(`${url.origin}/login?next=${encodeURIComponent(url.pathname + url.search)}`, 302);
      }
      const d = await oauth.describeConsent(authRequest);
      const consent = await oauth.beginConsent(authRequest);
      return page(`<h1>🦉 Connecter ${escape(d.clientName)} ?</h1>
<p>À ton compte <strong>${escape(session.user.email)}</strong>.
${d.clientDomain ? `Publié par <strong>${escape(d.clientDomain)}</strong>.` : "Cette app s'est enregistrée elle-même ; son nom n'est pas vérifié."}
L'accès sera envoyé à <strong>${escape(d.redirectHost)}</strong>.</p>
${d.redirectIsLoopback ? "<p><strong>L'accès part vers une app sur ton ordinateur.</strong> Continue seulement si tu viens de lancer la connexion.</p>" : ""}
<form method="post"><input type="hidden" name="handle" value="${escape(consent.handle)}">
<button name="decision" value="approve">Autoriser</button> <button name="decision" value="deny" class="ghost">Refuser</button></form>`, { nav: false, headers: consent.headers });
    }
    if (!session) return page("<p>Session expirée. Recommence la connexion depuis ton client.</p>", { status: 401, nav: false });
    const form = await request.formData();
    const handle = String(form.get("handle"));
    if (form.get("decision") !== "approve") {
      return new Response(null, { status: 302, headers: (await oauth.denyConsent(request, handle)).headers });
    }
    const approved = await oauth.approveConsent(request, handle, { scope: ["mcp"] });
    const userId = session.user.id;
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request, userId, metadata: {}, scope: approved.request.scope, props: { userId },
    });
    approved.headers.set("Location", redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (e) {
    if (e instanceof AuthorizationError && e.redirectTo) return Response.redirect(e.redirectTo, 302);
    if (e instanceof AuthorizationError || e instanceof CimdFetchError) {
      return page(`<p>${escape(e instanceof AuthorizationError ? e.description : "Cette app n'a pas pu être vérifiée.")}</p>`, { status: 400, nav: false });
    }
    throw e;
  }
}
