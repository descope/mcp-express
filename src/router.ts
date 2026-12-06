import express, { RequestHandler } from "express";
import { authorizationHandler } from "./handlers/authorize.js";
import {
  LocalAuthorizationServerEndpoints,
  metadataHandler,
} from "./handlers/metadata.js";
import { registrationHandler } from "./handlers/register.js";
import { protectedResourceHandler } from "./handlers/protectedResource.js";
import { createMcpServerHandler } from "./handlers/mcpServer.js";
import { DescopeMcpProvider } from "./provider.js";
import { descopeMcpBearerAuth } from "./middleware/bearerAuth.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

/**
 * Creates an MCP-compliant router with OAuth 2.0 Resource Server capabilities.
 *
 * By default, this router provides:
 * - Protected Resource Metadata (RFC 8705) - ALWAYS enabled
 * - Authorization Server Metadata (RFC 8414) - only when /authorize or /register is enabled
 * - MCP server endpoint (/mcp) - ALWAYS enabled with authentication
 * - Authorization Server endpoints (/authorize, /register) - DISABLED by default
 *
 * Most MCP servers should operate as Resource Servers, not Authorization Servers.
 * To enable Authorization Server functionality, set authorizationServerOptions.isDisabled = false.
 *
 * This router MUST be installed at the application root, like so:
 *
 *  const app = express();
 *  app.use(descopeMcpAuthRouter(...));
 */
export function descopeMcpAuthRouter(
  toolRegistration?: (server: McpServer) => void,
  provider?: DescopeMcpProvider,
): RequestHandler {
  const authProvider = provider || new DescopeMcpProvider();

  const router = express.Router();

  const localEndpoints = localAuthorizationServerEndpoints(authProvider);
  // Clients use the Descope issuer from the protected resource metadata, so this
  // document is only served when it advertises endpoints this router mounts.
  if (localEndpoints.authorize || localEndpoints.register) {
    router.use(
      "/.well-known/oauth-authorization-server",
      metadataHandler(authProvider, localEndpoints),
    );
  }

  const protectedResourceMetadata = protectedResourceHandler(authProvider);
  router.use(
    "/.well-known/oauth-protected-resource",
    protectedResourceMetadata,
  );
  // RFC 9728 section 3.1: the metadata also lives at the well-known path suffixed with the resource path.
  const resourcePath = new URL(authProvider.serverUrl).pathname.replace(
    /\/+$/,
    "",
  );
  if (resourcePath) {
    router.use(
      `/.well-known/oauth-protected-resource${resourcePath}`,
      protectedResourceMetadata,
    );
  }

  // MCP server endpoint - bearer auth always enabled, server handler only when tools are registered
  if (toolRegistration) {
    router.post(
      "/mcp",
      descopeMcpBearerAuth(authProvider),
      createMcpServerHandler(
        {
          name: "descope-mcp-server",
          version: "1.0.0",
        },
        toolRegistration,
        authProvider.options,
      ),
    );
  } else {
    router.use("/mcp", descopeMcpBearerAuth(authProvider));
  }

  if (localEndpoints.authorize) {
    // OAuth 2.1 scope handling - see README for details
    router.use("/authorize", authorizationHandler(authProvider));
  }

  if (localEndpoints.register) {
    router.use("/register", registrationHandler(authProvider));
  }

  return router;
}

// Authorization Server endpoints are disabled by default; enable them only if explicitly configured.
function localAuthorizationServerEndpoints(
  provider: DescopeMcpProvider,
): LocalAuthorizationServerEndpoints {
  const authServerOptions = provider.options.authorizationServerOptions;
  const isAuthServerEnabled = authServerOptions?.isDisabled === false;
  return {
    authorize:
      isAuthServerEnabled &&
      authServerOptions?.enableAuthorizeEndpoint !== false,
    register:
      isAuthServerEnabled &&
      authServerOptions?.enableDynamicClientRegistration !== false &&
      !provider.options.dynamicClientRegistrationOptions?.isDisabled,
  };
}
