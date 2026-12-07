# 🦉 Ubot

Host your AI agent personas ("ubots") in one place and load them from any MCP client: Claude Code, Claude.ai, ChatGPT, Cursor, Codex…

A ubot is an `AGENTS.md` (who the agent is and how it works) plus `skills/`, optionally linked to a GitHub repo where its working files live. Connect once to the remote MCP server and every session starts with the right persona.

> The web UI and the agent-facing texts are in French for now.

## Features

- **Ubots**: `AGENTS.md` with frontmatter (`name`, `avatar`, `tagline`, `repo`) + skills (`skills/<name>/SKILL.md`).
- **Common skills** per user, available to all of your ubots.
- **GitHub repo** per ubot (`repo: owner/name`): working files (code, docs, data) live there, not on the server. No file storage, no sync.
- **Sharing**: share a ubot read-only with another user (live, like a symlink), or copy it (independent fork).
- **Remote MCP server** with OAuth 2.1 (dynamic client registration and client ID metadata documents).
  - `/mcp` loads your default ubot, `/mcp?ask=1` asks which ubot to use, `/mcp/<ubot>` always loads that one.
  - Each ubot is also exposed as an MCP prompt (`/ubot-<name>` in clients that show prompts).
- **Ids** are random UUIDs; a ubot's name lives in its `AGENTS.md` and can change freely.
- **Accounts**: email/password and passkeys via [Better Auth](https://www.better-auth.com), GitHub sign-in optional. No public sign-up: only emails listed in `SIGNUP_EMAILS` can create an account.
- **Web editor** for `AGENTS.md` and skills, with Markdown rendering.

## Stack

100% Cloudflare: **Workers** (runtime), **D1** (accounts, ubots, shares, `AGENTS.md` and skills), **KV** (OAuth state).
Built with [`@cloudflare/workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider), the [`agents`](https://github.com/cloudflare/agents) MCP handler, Better Auth and `marked`. No build step, plain JavaScript.

## Run locally

Requires Node 20+.

```sh
npm install
cp .dev.vars.example .dev.vars   # then set BETTER_AUTH_SECRET (openssl rand -base64 32)
npm run db:local                 # create the local D1 schema
npm run dev                      # http://localhost:8787
```

Create an account (the example `.dev.vars` sets `SIGNUP_EMAILS=*`, open to anyone locally):

```sh
curl -X POST http://localhost:8787/api/auth/sign-up/email -H 'Content-Type: application/json' -H 'Origin: http://localhost:8787' \
  -d '{"email":"you@example.com","password":"at-least-10-chars","name":"You"}'
```

Sign in at http://localhost:8787, then add the MCP server to your client, for example with Claude Code:

```sh
claude mcp add --transport http ubot http://localhost:8787/mcp
```

End-to-end check (creates throwaway accounts against the running dev server):

```sh
npm run check
```

## Deploy

```sh
npx wrangler login
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put SIGNUP_EMAILS   # who may create an account, e.g. you@example.com,friend@example.com
npm run deploy        # D1 and KV are provisioned on first deploy
npm run db:remote     # create the D1 schema in production
```

Optional GitHub sign-in: create a GitHub OAuth app with callback `https://<your-worker>/api/auth/callback/github`, then set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` as secrets.

## MCP tools

| Tool | Purpose |
|---|---|
| `use_ubot` | Load a ubot persona (instructions, skills, linked repo) |
| `list_ubots` | List your ubots and the ones shared with you |
| `list_files`, `read_file`, `write_file` | Browse and edit a ubot's `AGENTS.md` and skills, or your common skills |
| `create_ubot`, `copy_ubot`, `share_ubot` | Manage ubots |
| `settings` | Default ubot, ask-at-start mode |

## Default ubot per folder

`/mcp/<id>` always loads that ubot, so a project-level MCP entry with the same name as your global one pins a folder to a ubot. With Claude Code, from that folder:

```sh
claude mcp add -s local --transport http ubot https://<your-worker>/mcp/<id>   # or -s project to share it via .mcp.json
```

Just ask your agent to do it: the MCP instructions tell it how.

## Local instructions take precedence

MCP clients load a local `CLAUDE.md` / `AGENTS.md` with higher priority than MCP instructions. When one conflicts with the loaded ubot, the agent is told to warn you once so you can remove it or start from another folder.

## License

[MIT](LICENSE)
