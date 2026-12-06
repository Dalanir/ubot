// Tiny server-rendered HTML layer: escaping, layout, redirects. No framework, no client bundle.
export const escape = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Stable pastel hue per ubot id, for the avatar bubble.
export const hue = (id) => [...String(id)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

const CSS = `:root{color-scheme:light dark;--bg:#faf7f2;--fg:#222;--card:#fff;--muted:#777;--line:#0000001a;--accent:#ff6f59}
@media(prefers-color-scheme:dark){:root{--bg:#16161d;--fg:#eee;--card:#22222b;--muted:#999;--line:#ffffff22}}
body{font:16px/1.5 system-ui,sans-serif;background:var(--bg);color:var(--fg);max-width:56rem;margin:0 auto;padding:1rem 1rem 4rem}
a{color:var(--accent)}nav{display:flex;gap:1.2rem;align-items:center;margin-bottom:2rem;flex-wrap:wrap}nav a{color:inherit;text-decoration:none}nav .brand{font-weight:800;margin-right:auto;font-size:1.2rem}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(14rem,1fr));gap:1rem}
.card{background:var(--card);border-radius:1.2rem;padding:1.2rem;box-shadow:0 1px 4px var(--line);text-decoration:none;color:inherit;display:block;transition:transform .15s}
a.card:hover{transform:translateY(-3px) rotate(-1deg)}
.avatar{font-size:2.6rem;width:4.5rem;height:4.5rem;display:grid;place-items:center;border-radius:50%;background:hsl(var(--h) 85% 85%);margin-bottom:.5rem}
.hero{display:flex;gap:1.5rem;align-items:center;margin-bottom:1.5rem}.hero .avatar{font-size:4rem;width:7rem;height:7rem;flex:none}
.hero h1{margin:0}.muted{color:var(--muted)}.badge{font-size:.75rem;padding:.1rem .6rem;border-radius:1rem;background:var(--line);margin-right:.3rem;white-space:nowrap}
input,textarea,select,button{font:inherit;padding:.45rem .7rem;border-radius:.6rem;border:1px solid var(--line);background:var(--card);color:inherit}
button{cursor:pointer;background:var(--accent);color:#fff;border:0}button.ghost{background:var(--line);color:inherit}button.danger{background:#c33}
textarea{width:100%;box-sizing:border-box;min-height:14rem;font-family:ui-monospace,monospace;font-size:.9rem}
form.stack{display:grid;gap:.6rem;max-width:30rem}form.inline{display:inline-flex;gap:.4rem;flex-wrap:wrap;align-items:center;margin:.2rem 0}
table{width:100%;border-collapse:collapse}td{padding:.4rem;border-bottom:1px solid var(--line)}td.num{text-align:right;color:var(--muted)}
pre{white-space:pre-wrap;background:var(--card);padding:1rem;border-radius:.8rem}code{word-break:break-all}
.md{background:var(--card);padding:1rem 1.5rem;border-radius:.8rem;overflow-wrap:break-word}.md img,.media{max-width:100%;border-radius:.6rem}
.md table{width:auto}.md th,.md td{border:1px solid var(--line);padding:.3rem .6rem}.md blockquote{border-left:4px solid var(--accent);margin:0;padding-left:1rem;color:var(--muted)}
.md pre{background:var(--bg)}.md code{background:var(--line);padding:0 .25rem;border-radius:.3rem}.md pre code{background:none}
iframe.media{width:100%;height:80vh;border:0}
section{margin:2rem 0}.err{color:#c33;font-weight:600}.ok{color:#2a8}`;

// csp: optional Content-Security-Policy, e.g. no scripts at all on pages that render user content.
export function page(body, { status = 200, headers = new Headers(), nav = true, err, csp } = {}) {
  headers.set("Content-Type", "text/html; charset=utf-8");
  if (csp) headers.set("Content-Security-Policy", csp);
  const top = nav ? `<nav><a class="brand" href="/">🦉 Ubot</a><a href="/">🤖 Ubots</a><a href="/common">📁 Espace commun</a><a href="/account">👤 Compte</a></nav>` : "";
  return new Response(`<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Ubot</title><style>${CSS}</style>
${top}${err ? `<p class="err">${escape(err)}</p>` : ""}${body}`, { status, headers });
}

export const redirect = (url) => new Response(null, { status: 303, headers: { Location: url } });
