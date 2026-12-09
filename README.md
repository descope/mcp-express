# Descope MCP Express SDK

![Descope Banner](https://github.com/descope/.github/assets/32936811/d904d37e-e3fa-4331-9f10-2880bb708f64)

Drop‑in Express middleware and helpers to add secure auth to your Model Context Protocol (MCP) server with Descope. Ship an authenticated /mcp endpoint and register tools in minutes.

## Table of Contents

- Prerequisites
- Installation
- Quick Start
- Creating Authenticated Tools
- Which API should I use?
- Features
- OAuth Implementation
- Advanced Usage
  - Legacy Authorization Server Mode (not recommended)
  - Verify Token Options
- Migrating from an existing MCP server
- Upgrading from 1.x
- Migration from v0.0.x
- Attribution
- License

## Prerequisites

- A Descope project
- An Express app
- Node.js 20.19+ or 22.12+

## Installation

```bash
npm install @descope/mcp-express
```

## Quick Start

> Before you get started, you must create an [MCP Server](https://app.descope.com/agentic-hub/mcp-servers) in the Descope Console and get the Discovery URL of your new server.

1. Create `.env`

```bash
# Full MCP endpoint, including /mcp. Must match the MCP server URL configured in Descope.
SERVER_URL=http://localhost:3000/mcp
# Recommended: MCP Server Discovery URL
DESCOPE_MCP_SERVER_WELL_KNOWN_URL=https://api.descope.com/v1/apps/agentic/<project>/<mcp-server-id>/.well-known/openid-configuration

# Optional (advanced): issuer URL — path must be `/v1/apps/agentic/<project>/<mcp-server-id>` or `/v1/apps/<project>`
# DESCOPE_MCP_SERVER_ISSUER=https://api.descope.com/v1/apps/agentic/<project>/<mcp-server-id>

# Optional: override derived values (existing setups)
# DESCOPE_PROJECT_ID=your_project_id
# DESCOPE_BASE_URL=https://api.descope.com
```

2. Minimal server

```typescript
import "dotenv/config";
import express from "express";
import { descopeMcpAuthRouter, defineTool, DescopeMcpProvider } from "@descope/mcp-express";
import { z } from "zod";

const app = express();
// Required: so /mcp can read JSON bodies
app.use(express.json());

// Optional: explicit provider config (env work out of the box)
const provider = new DescopeMcpProvider({
  serverUrl: process.env.SERVER_URL,
  descopeMcpServerWellKnownUrl: process.env.DESCOPE_MCP_SERVER_WELL_KNOWN_URL,

  // Backward-compatible fallback:
  projectId: process.env.DESCOPE_PROJECT_ID,
  baseUrl: process.env.DESCOPE_BASE_URL,
});

// Define an authenticated tool. With no scopes, any signed-in user can call it.
const hello = defineTool({
  name: "hello",
  description: "Say hello to the authenticated user",
  input: {
    name: z.string().describe("Name to greet").optional(),
  },
  handler: async (args, extra) => {
    const result = {
      message: `Hello ${args.name || "there"}!`,
      authenticatedUser: extra.authInfo.clientId,
    };
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  },
});

// Wire the MCP router and register your tools
app.use(
  descopeMcpAuthRouter((server) => {
    hello(server);
  }, provider),
);

app.listen(3000, () => {
  console.log("MCP endpoint: POST http://localhost:3000/mcp");
});
```

Pro tips

- Send `Content-Type: application/json` to `/mcp`.
- `/mcp` requires a valid Bearer token.
- Metadata endpoints are always on. The `/mcp` handler is wired only when you pass a `toolRegistration` function.
- Recommended config is `DESCOPE_MCP_SERVER_WELL_KNOWN_URL`; the SDK derives issuer, project ID, and API `baseUrl` (from the URL origin) automatically.
- Self-provided issuer / discovery URLs must use one of two path shapes only: **`/v1/apps/agentic/<projectId>/<mcpServerId>/...`** (MCP Server) or **`/v1/apps/<projectId>`** (Inbound App).
- `DESCOPE_PROJECT_ID` is optional when those URLs allow deriving the project ID. Otherwise set `DESCOPE_PROJECT_ID` explicitly.
- Backward compatibility: if neither discovery nor issuer is set, provide `DESCOPE_PROJECT_ID` (and optional `DESCOPE_BASE_URL`) as before.
- Advertised OAuth issuer (in `/.well-known/oauth-authorization-server` and `authorization_servers`): for project-only config this stays the historical shape `https://api.descope.com/<projectId>` (via `new URL(projectId, baseUrl)`). When MCP discovery or `DESCOPE_MCP_SERVER_ISSUER` is set, the advertised issuer is the resolved MCP / Descope issuer URL instead.

## Creating Authenticated Tools

Pick your flavor: the ergonomic `defineTool` or the flexible `registerAuthenticatedTool`.

- `defineTool` (with input)

```typescript
import { defineTool } from "@descope/mcp-express";
import { z } from "zod";

const getUser = defineTool({
  name: "get_user",
  description: "Get user information",
  input: { userId: z.string().describe("The user ID to fetch") },
  scopes: ["profile", "email"],
  handler: async (args, extra) => {
    return {
      content: [{ type: "text", text: JSON.stringify({ userId: args.userId, scopes: extra.authInfo.scopes }, null, 2) }],
    };
  },
});
```

- `registerAuthenticatedTool`
  - With input

```typescript
import { registerAuthenticatedTool } from "@descope/mcp-express";
import { z } from "zod";

const getUser = registerAuthenticatedTool(
  "get_user",
  {
    description: "Get user information",
    inputSchema: { userId: z.string().describe("The user ID to fetch") },
  },
  async (args, extra) => {
    return { content: [{ type: "text", text: JSON.stringify({ userId: args.userId }, null, 2) }] };
  },
  ["profile", "email"],
);
```

- Without input

```typescript
const whoami = registerAuthenticatedTool("whoami", { description: "Return authenticated identity info" }, async (extra) => {
  const result = {
    clientId: extra.authInfo.clientId,
    scopes: extra.authInfo.scopes || [],
  };
  return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
});
```

## Which API should I use?

Short answer: choose `defineTool` for brevity and great type inference; choose `registerAuthenticatedTool` if you prefer explicit overloads and a closer-to-the-metal API.

- Same capabilities
  - `defineTool` is a thin wrapper over `registerAuthenticatedTool`.
  - Both support input (Zod shape), optional output schema, annotations, and scopes.
  - A call to a tool whose scopes the token lacks gets HTTP 403 with `WWW-Authenticate: Bearer error="insufficient_scope", scope="..."`, so clients can step up. This needs the request body parsed (`app.use(express.json())`); without it the call is still refused, as a tool error, but a tool hidden by scope only says it is disabled, without naming the scope. In a batch, one under-scoped call fails the whole request. `tools/list` leaves out the tools the token has no scope for.
- Why `defineTool`
  - Concise, single-object config.
  - Cleaner TypeScript inference for `(args, extra)` when you provide `input`.
- Why `registerAuthenticatedTool`
  - Lower-level, mirrors the underlying MCP `registerTool` shape.
  - Two overloads (with/without input) if you like explicit control.

There isn’t anything you can do with one that you can’t do with the other. Pick the style you prefer.

## Features

MCP 2025‑06‑18 compliant Resource Server.

- Protected Resource Metadata (RFC 9728)
- Authorization Server Metadata (RFC 8414)
- `/mcp` endpoint with bearer token authentication
- Resource Indicator support (RFC 8707)

Optional (Authorization Server)

- `/authorize` endpoint (disabled by default)
- Dynamic Client Registration (disabled by default)
- Token and revocation are provided by Descope

Requests to Descope carry `User-Agent: descope-mcp-express/<version>` and `x-descope-client-name` / `x-descope-client-version` headers, so Descope can see which versions are in use. Nothing else is added.

## OAuth Implementation

Resource Server (always enabled)

- RFC 9728: OAuth 2.0 Protected Resource Metadata
- RFC 8414: OAuth 2.0 Authorization Server Metadata
- RFC 8707: Resource Indicators for OAuth 2.0

Authorization Server (optional)

- RFC 7591: OAuth 2.0 Dynamic Client Registration
- RFC 7009: OAuth 2.0 Token Revocation (served by Descope)

All OAuth schemas use Zod for runtime validation.

## Advanced Usage

### Legacy Authorization Server Mode (not recommended)

By default, this SDK runs as a Resource Server only. That’s the recommended path and aligns with the MCP 2025‑06‑18 spec. The features below are for legacy compatibility and testing. Enabling them exposes additional endpoints (/authorize, /register). Consider the added surface area before turning them on.

Requirements

- DESCOPE_PROJECT_ID and SERVER_URL
- DESCOPE_MANAGEMENT_KEY (required only when enabling Authorization Server features)

Example .env

```bash
DESCOPE_MCP_SERVER_WELL_KNOWN_URL=https://api.descope.com/v1/apps/agentic/<project>/<server>/.well-known/openid-configuration
SERVER_URL=http://localhost:3000/mcp
```

Configuration examples

Non-confidential client (no `client_secret` returned)

```typescript
import { DescopeMcpProvider } from "@descope/mcp-express";

const provider = new DescopeMcpProvider({
  projectId: process.env.DESCOPE_PROJECT_ID,
  serverUrl: process.env.SERVER_URL,
  authorizationServerOptions: {
    isDisabled: false, // enable Authorization Server mode
    enableAuthorizeEndpoint: true, // expose /authorize
    enableDynamicClientRegistration: true, // optionally expose /register
  },
  // Only needed if you enable dynamic client registration
  dynamicClientRegistrationOptions: {
    authPageUrl: `https://api.descope.com/login/${process.env.DESCOPE_PROJECT_ID}?flow=consent`,
    permissionScopes: [
      { name: "get-schema", description: "Allow getting the SQL schema" },
      { name: "run-query", description: "Allow executing a SQL query", required: false },
    ],
    clientType: "public", // formerly nonConfidentialClient: true (deprecated)
  },
});
```

Confidential client (`client_secret` returned at registration)

```typescript
import { DescopeMcpProvider } from "@descope/mcp-express";

const provider = new DescopeMcpProvider({
  projectId: process.env.DESCOPE_PROJECT_ID,
  serverUrl: process.env.SERVER_URL,
  authorizationServerOptions: {
    isDisabled: false,
    enableAuthorizeEndpoint: true,
    enableDynamicClientRegistration: true,
  },
  dynamicClientRegistrationOptions: {
    authPageUrl: `https://api.descope.com/login/${process.env.DESCOPE_PROJECT_ID}?flow=consent`,
    permissionScopes: [
      { name: "get-schema", description: "Allow getting the SQL schema" },
      { name: "run-query", description: "Allow executing a SQL query", required: false },
    ],
    clientType: "confidential", // Descope issues a client_secret — store it securely
  },
});
```

Notes

- Dynamic Client Registration is a sub-feature of Legacy Authorization Server mode and is disabled by default. Only set `enableDynamicClientRegistration: true` and provide `dynamicClientRegistrationOptions` if you want to expose `/register`.
- The `/register` response includes `client_secret` when Descope returns one (per [RFC 7591](https://www.rfc-editor.org/rfc/rfc7591)). Store it securely — it is only returned at registration time.

### Verify Token Options

```typescript
import { DescopeMcpProvider } from "@descope/mcp-express";

const provider = new DescopeMcpProvider({
  verifyTokenOptions: {
    requiredScopes: ["get-schema", "run-query"],
    // resourceIndicator: "your-resource", // optional
    // audience: "your-audience", // optional, a string or a list; the token must carry at least one
    // allowTokensWithoutResource: false, // optional, see below
  },
});
```

With neither `audience` nor `resourceIndicator` set, a token bound to a resource must be bound to `serverUrl`: if its `aud` (or `resource` claim) holds http(s) URLs, one must have the same origin and a path at or under `serverUrl`'s. Descope adds that URL when the client sends the RFC 8707 `resource` parameter at authorization, and MCP server clients get the MCP server's URL even without it. A token bound to another MCP server or app gets 401 `invalid_token`. Set `SERVER_URL` to the full MCP URL (including `/mcp`) for the tightest binding: an origin-only `SERVER_URL` accepts tokens bound to any path on that origin.

Tokens bound to no resource are accepted: today Descope's `refresh_token` and `client_credentials` grants don't add one, and tokens issued before the client sent `resource` have none. Set `allowTokensWithoutResource: false` to reject them too, once every client of the server gets bound tokens.

If your app's default audience (or a JWT template `aud`) is an http(s) URL outside `serverUrl`, such as `https://api.example.com`, its tokens look bound to another server and get 401. Other audiences, such as `my-api` or `api://x`, don't name a server and count as no resource. Set `verifyTokenOptions.audience` to that value instead, which replaces this check.

## Migrating from an existing MCP server

Already have a plain MCP server using `server.registerTool`? Here’s the simplest path:

1. Put your MCP behind Express

- Add JSON parsing: `app.use(express.json())`.
- Use `descopeMcpAuthRouter((server) => { /* register tools */ }, provider)`.
- The router exposes the required metadata endpoints and wires `POST /mcp` with bearer auth when you provide a registration function.

2. Wrap each existing tool

- Before (plain MCP):

```typescript
server.registerTool("whoami", { description: "Return identity" }, async (_args, _extra) => {
  const data = { ok: true };
  return { content: [{ type: "text", text: JSON.stringify(data) }] };
});
```

- After (defineTool):

```typescript
const whoami = defineTool({
  name: "whoami",
  description: "Return identity",
  handler: async (extra) => {
    const data = { ok: true };
    return { content: [{ type: "text", text: JSON.stringify(data) }] };
  },
});

app.use(
  descopeMcpAuthRouter((server) => {
    whoami(server);
  }, provider),
);
```

- After (registerAuthenticatedTool, without input):

```typescript
const whoami = registerAuthenticatedTool("whoami", { description: "Return identity" }, async (extra) => {
  const data = { ok: true };
  return { content: [{ type: "text", text: JSON.stringify(data) }] };
});
```

3. Remove custom wiring

- You no longer need to manage `StreamableHTTPServerTransport` or your own `/.well-known/*` endpoints. The router handles them.

4. Update handler signatures and return type as needed

- With input: `(args, extra) => CallToolResult`.
- Without input: `(extra) => CallToolResult`.
- Return `CallToolResult` as `{ content: [{ type: "text", text: "..." }] }`.

5. Optional: call external APIs on behalf of the user

- Use `extra.getOutboundToken(appId, scopes?)` to fetch outbound tokens.

If you can’t use the router, the lower-level pieces exist (`descopeMcpBearerAuth` and `createMcpServerHandler` on `POST /mcp`), but the router is the simplest and safest path.

## Upgrading from 1.x

2.0.1 changes what a working 1.6.0 server accepts (2.0.0 is deprecated). Check each item:

- **Only OAuth access tokens are accepted.** Refresh, ID and session tokens, and access-key JWTs, get 401. Send access tokens; machine-to-machine callers use the `client_credentials` grant.
- **Tokens bound to another server get 401.** See [Verify Token Options](#verify-token-options): set `SERVER_URL` to the URL clients connect to, and if your app's default audience is an http(s) URL outside it, set `verifyTokenOptions.audience`. Tokens bound to no resource are still accepted unless `allowTokensWithoutResource` is `false`.
- **Invalid `verifyTokenOptions` throw at startup**, for example an empty `audience` or `resourceIndicator`. They used to fail every request.
- **A tool call missing its scopes gets 403** with `insufficient_scope` instead of 200 with a tool error, and `tools/list` hides tools the token can't call. The 403 needs `app.use(express.json())` before the router.
- **`toolRegistration` also runs once at startup**, on a server with no request, to list the tools' scopes in `scopes_supported`. It should only register tools: other side effects run once more, and tools registered after an `await` are left out of that list.
- **`/.well-known/oauth-authorization-server` is served only when** the local `/authorize` or `/register` endpoint is enabled. Clients find the Descope authorization server in the protected resource metadata.
- **Dependencies:** `@descope/node-sdk` 3, which needs Node `^20.19.0 || >=22.12.0`, and zod 4 (was 3); build `inputSchema` shapes with zod 4.

## Migration from v0.0.x

- `/mcp` now uses `StreamableHTTPServerTransport` from the official MCP SDK.
- Tools are registered via `descopeMcpAuthRouter`.
- Authorization Server endpoints are disabled by default for security.

## Attribution

This SDK adapts code from the Model Context Protocol TypeScript SDK (MIT).

## License

MIT
