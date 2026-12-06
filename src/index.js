// Ubot on Cloudflare Workers: MCP server (/mcp), OAuth for MCP clients, accounts and web app.
import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { mcpApi } from "./mcp.js";
import { site } from "./site.js";

// The token resource must equal the URL clients connect to, so build one provider per origin (workers.dev, custom domain, localhost).
// A token for /mcp is also accepted on /mcp/<ubot> (path-prefix match).
const providers = new Map();
const providerFor = (origin) => providers.get(origin) ?? providers.set(origin, new OAuthProvider({
  apiRoute: "/mcp",
  apiHandler: mcpApi,
  defaultHandler: site, // web app, /login, /authorize, /api/auth/*
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/oauth/token",
  clientRegistrationEndpoint: "/oauth/register", // DCR: Claude Code, Cursor
  clientIdMetadataDocumentEnabled: true, // CIMD: Claude.ai, ChatGPT
  scopesSupported: ["mcp", "offline_access"],
  resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin] },
})).get(origin);

export default {
  fetch: (request, env, ctx) => providerFor(new URL(request.url).origin).fetch(request, env, ctx),
};
