import express, { RequestHandler } from "express";
import { ProtectedResourceMetadata } from "../schemas/oauth.js";
import cors from "cors";
import { allowedMethods } from "../middleware/allowedMethods.js";
import { DescopeMcpProvider } from "../provider.js";

/**
 * @param toolScopes scopes the server's tools require, added to scopes_supported.
 */
export function protectedResourceHandler(
  provider: DescopeMcpProvider,
  toolScopes: string[] = [],
): RequestHandler {
  const serverUrl = provider.serverUrl;
  // RFC-aligned issuer first; when it differs from Descope's OAuth issuer path (legacy
  // project-only used `.../v1/apps/<projectId>`), include both so clients that pinned
  // the long URL keep working.
  const advertisedIssuer = provider.oauthMetadataIssuer;
  const descopeIssuer = provider.descopeOAuthEndpoints.issuer.href;
  const authorization_servers =
    advertisedIssuer === descopeIssuer
      ? [advertisedIssuer]
      : [advertisedIssuer, descopeIssuer];

  // Build scopes from configured attribute and permission scopes
  const attributeScopes =
    provider.options.dynamicClientRegistrationOptions?.attributeScopes?.map(
      (scope) => scope.name,
    ) ?? [];
  const permissionScopes =
    provider.options.dynamicClientRegistrationOptions?.permissionScopes?.map(
      (scope) => scope.name,
    ) ?? [];
  const scopes_supported = [
    ...new Set([
      "openid",
      ...attributeScopes,
      ...permissionScopes,
      ...toolScopes,
    ]),
  ];

  const metadata: ProtectedResourceMetadata = {
    resource: serverUrl,
    authorization_servers,
    scopes_supported,
    bearer_methods_supported: ["header"],
    resource_documentation: provider.options.serviceDocumentationUrl,
  };

  // Nested router so we can configure middleware and restrict HTTP method
  const router = express.Router();

  // Configure CORS to allow any origin, to make accessible to web-based MCP clients
  router.use(cors());

  router.use(allowedMethods(["GET"]));
  // RFC 9728 section 3.1: also at the well-known URL suffixed with the resource path, which challenges name.
  const resourcePath = new URL(serverUrl).pathname.replace(/\/+$/, "");
  router.get(resourcePath ? ["/", resourcePath] : "/", (_req, res) => {
    res.status(200).json(metadata);
  });

  return router;
}
