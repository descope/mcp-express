import { Request, Response, RequestHandler } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { AuthInfo } from "../schemas/auth.js";
import { DescopeMcpProviderOptions } from "../schemas/options.js";
import {
  attachRequestContext,
  ServerWithContext,
} from "../utils/requestContext.js";
import { getToolScopes } from "../utils/toolScopes.js";
import { InsufficientScopeError } from "../errors.js";
import { handleAuthError, stepUpScopes } from "../middleware/authChallenge.js";

/**
 * MCP server configuration options
 */
export interface McpServerConfig {
  name?: string;
  version?: string;
  capabilities?: Record<string, unknown>;
}

/**
 * Creates an Express request handler that implements the MCP protocol
 * with Descope authentication integration.
 *
 * @param serverConfig - Configuration for the MCP server
 * @param toolRegistration - Function to register tools with the server
 * @param descopeConfig - Configuration for outbound token exchange
 *
 * @example
 * ```typescript
 * const mcpHandler = createMcpServerHandler(
 *   { name: "my-mcp-server", version: "1.0.0" },
 *   (server) => {
 *     const getUserTool = registerAuthenticatedTool({...});
 *     getUserTool(server);
 *   }
 * );
 *
 * app.post("/mcp", descopeMcpBearerAuth(), mcpHandler);
 * ```
 */
export function createMcpServerHandler(
  serverConfig: McpServerConfig = {},
  toolRegistration?: (server: McpServer) => void,
  descopeConfig?: DescopeMcpProviderOptions,
): RequestHandler {
  const config = {
    name: serverConfig.name || "descope-mcp-server",
    version: serverConfig.version || "1.0.0",
    capabilities: serverConfig.capabilities || { logging: {} },
  };

  return async (req: Request, res: Response) => {
    const server = new McpServer(config, { capabilities: config.capabilities });

    // Get auth info from the authenticated request
    const authInfo = (req as Request & { auth?: AuthInfo }).auth;

    // Attach request context to the server for this request lifecycle
    if (authInfo) {
      attachRequestContext(
        server as ServerWithContext,
        authInfo,
        descopeConfig,
      );
    }

    // Register tools if provided
    if (toolRegistration) {
      try {
        // An async registration typechecks as (server) => void; await it so a rejection
        // answers this request instead of crashing the process, and its tools exist below.
        await (toolRegistration(server) as unknown);
      } catch (error) {
        sendInternalError(res, error);
        return;
      }
    }

    if (req.body === undefined) {
      warnOnceAboutUnparsedBody();
    }
    const missingToolScopes =
      authInfo &&
      findMissingToolScopes(req.body, getToolScopes(server), authInfo.scopes);
    if (missingToolScopes) {
      handleAuthError(
        new InsufficientScopeError(
          `Missing required scopes: ${missingToolScopes.join(", ")}`,
          undefined,
          stepUpScopes(authInfo.scopes, missingToolScopes),
        ),
        res,
        descopeConfig?.serverUrl,
      );
      return;
    }

    try {
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });

      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);

      res.on("close", () => {
        transport.close();
        server.close();
      });
    } catch (error) {
      sendInternalError(res, error);
    }
  };
}

let warnedAboutUnparsedBody = false;

function warnOnceAboutUnparsedBody(): void {
  if (warnedAboutUnparsedBody) return;
  warnedAboutUnparsedBody = true;
  console.warn(
    "MCP request body is not parsed, so tool calls missing a scope get a tool error instead of a 403. " +
      "Add app.use(express.json()) before the Descope MCP router.",
  );
}

/**
 * The scopes a tools/call in the request (single or batch) is missing. Checked before the
 * transport runs: once it starts the response it has committed to HTTP 200, so a tool can no
 * longer answer with the 403 that lets clients step up (MCP authorization, insufficient scope).
 */
function findMissingToolScopes(
  body: unknown,
  toolScopes: Map<string, string[]> | undefined,
  grantedScopes: string[],
): string[] | undefined {
  if (!toolScopes) return undefined;
  const missing = new Set<string>();
  for (const message of [body].flat()) {
    const { id, method, params } = (message ?? {}) as {
      id?: unknown;
      method?: unknown;
      params?: { name?: unknown };
    };
    // A notification (no id) never runs a tool.
    if (id === undefined || method !== "tools/call") continue;
    if (typeof params?.name !== "string") continue;
    for (const scope of toolScopes.get(params.name) ?? []) {
      // openid is an OIDC protocol scope that access tokens never carry; the tool's own check still applies.
      if (scope === "openid") continue;
      if (!grantedScopes.includes(scope)) missing.add(scope);
    }
  }
  return missing.size ? [...missing] : undefined;
}

function sendInternalError(res: Response, error: unknown): void {
  console.error("MCP server error:", error);
  res.status(500).json({
    jsonrpc: "2.0",
    error: {
      code: -32603,
      message: "Internal server error",
    },
    id: null,
  });
}
