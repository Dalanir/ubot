// Any file type: MIME by extension, safe serving, and signed links (/blob) so agents move files with curl, outside the conversation.
const TYPES = {
  md: "text/markdown", txt: "text/plain", csv: "text/csv", html: "text/html", css: "text/css", js: "text/javascript", ts: "text/plain",
  py: "text/x-python", sh: "text/x-sh", yaml: "text/yaml", yml: "text/yaml", toml: "text/plain", xml: "application/xml", json: "application/json",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif",
  pdf: "application/pdf", mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", m4a: "audio/mp4", mp4: "video/mp4", webm: "video/webm",
  mov: "video/quicktime", zip: "application/zip",
};
export const mimeOf = (path) => TYPES[String(path).split(".").pop().toLowerCase()] ?? "application/octet-stream";
export const isTextType = (ct) => /^text\/|^application\/(json|xml)/.test(ct);

// Unknown types: text if it decodes as strict UTF-8.
export function asText(bytes) {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return null; }
}

// Raw bytes from our origin: sandbox CSP so an uploaded .html/.svg can't run scripts with the user's cookies.
// PDF is exempt because browsers refuse to render PDFs in a sandboxed document.
export function serve(obj, path, download = false) {
  const ct = obj.httpMetadata?.contentType || mimeOf(path);
  const headers = new Headers({ "Content-Type": ct, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" });
  if (ct !== "application/pdf") headers.set("Content-Security-Policy", "sandbox");
  if (download) headers.set("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(path.split("/").pop())}`);
  return new Response(obj.body, { headers });
}

// ---------- signed links: /blob?k=<r2 key>&m=GET|PUT&e=<expiry>&s=<hmac> ----------

const TTL = 600;
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const hmacKey = (env) => crypto.subtle.importKey("raw", new TextEncoder().encode(`blob:${env.BETTER_AUTH_SECRET}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
const payload = (k, m, e) => new TextEncoder().encode(`${m}\n${k}\n${e}`);

// Access is checked by the caller (repo.resolve) when the link is made; the link is a 10-minute bearer capability.
export async function signedUrl(env, origin, key, method) {
  const e = String(Math.floor(Date.now() / 1000) + TTL);
  const s = b64url(await crypto.subtle.sign("HMAC", await hmacKey(env), payload(key, method, e)));
  return `${origin}/blob?${new URLSearchParams({ k: key, m: method, e, s })}`;
}

export async function blob(request, env) {
  const p = new URL(request.url).searchParams;
  const [k, m, e, s] = ["k", "m", "e", "s"].map((x) => p.get(x) ?? "");
  const method = request.method === "HEAD" ? "GET" : request.method;
  let sig;
  try { sig = Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)); } catch { sig = new Uint8Array(); }
  const valid = m === method && Number(e) > Date.now() / 1000 && (await crypto.subtle.verify("HMAC", await hmacKey(env), sig, payload(k, m, e)));
  if (!valid) return new Response("Lien invalide ou expiré.\n", { status: 403 });
  if (method === "PUT") {
    // Workers cap request bodies at 100 MB. ponytail: R2 multipart upload for bigger files.
    await env.FILES.put(k, request.body, { httpMetadata: { contentType: mimeOf(k) } });
    return new Response("OK\n");
  }
  const obj = await env.FILES.get(k);
  return obj ? serve(obj, k, true) : new Response("Fichier introuvable.\n", { status: 404 });
}
