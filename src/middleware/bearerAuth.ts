import { RequestHandler } from "express";
import { checkResourceAllowed } from "@modelcontextprotocol/sdk/shared/auth-utils.js";
import {
  InsufficientScopeError,
  InvalidRequestError,
  InvalidTokenError,
} from "../errors.js";
import {
  handleAuthError,
  sendMissingTokenChallenge,
  stepUpScopes,
} from "./authChallenge.js";
import { AuthInfo, AuthInfoSchema } from "../schemas/auth.js";
import { DescopeMcpProvider } from "../provider.js";

declare module "express-serve-static-core" {
  interface Request {
    /**
     * Information about the validated access token, if the `requireBearerAuth` middleware was used.
     */
    auth?: AuthInfo;
  }
}

/**
 * Middleware that requires a valid Bearer token in the Authorization header.
 *
 * This will validate the token with the auth provider and add the resulting auth info to the request object.
 * The middleware performs several validations:
 * - Presence and format of Authorization header
 * - Required scopes (if specified)
 * - Token audience (if specified)
 */
export function descopeMcpBearerAuth(
  provider?: DescopeMcpProvider,
): RequestHandler {
  const authProvider = provider || new DescopeMcpProvider();

  return async (req, res, next) => {
    try {
      const authHeader = req.headers.authorization;
      // RFC 6750 section 3.1: another scheme (Basic, ...) counts as no credentials.
      if (!authHeader || !/^Bearer(\s|$)/i.test(authHeader)) {
        sendMissingTokenChallenge(
          res,
          authProvider.serverUrl,
          authProvider.options.verifyTokenOptions?.requiredScopes,
        );
        return;
      }

      const token = authHeader.match(/^Bearer ([^\s]+)$/i)?.[1];
      if (!token) {
        throw new InvalidRequestError(
          "Invalid Authorization header format, expected 'Bearer TOKEN'",
        );
      }

      const authInfo = await verifyAccessToken(token, authProvider);

      req.auth = authInfo;
      next();
    } catch (error) {
      handleAuthError(error, res, authProvider.serverUrl);
    }
  };
}

async function verifyAccessToken(
  token: string,
  provider: DescopeMcpProvider,
): Promise<AuthInfo> {
  // First validate the token with Descope
  const authInfo = await provider.descope.validateSession(token).catch(() => {
    throw new InvalidTokenError("Failed to validate token");
  });

  // Session, refresh and id tokens are signed by the same project keys, so validateSession accepts them too.
  if (authInfo.token.token_type !== "access_token") {
    throw new InvalidTokenError("Token is not an access token");
  }

  if (!hasExplicitAudienceCheck(provider)) {
    assertTokenIsForThisServer(authInfo.token, provider);
  }

  // Validate audience if specified
  const audience = provider.options.verifyTokenOptions?.audience;
  if (audience?.length) {
    const tokenAudience = authInfo.token.aud;
    if (!tokenAudience) {
      throw new InvalidTokenError("Token missing audience claim");
    }

    if (!hasExpectedAudience(tokenAudience as string | string[], audience)) {
      throw new InvalidTokenError(
        `Invalid token audience. Expected: ${[audience].flat().join(", ")}`,
      );
    }
  }

  // Extract scopes from token
  const scope = authInfo.token.scope as string | undefined;
  const scopes = scope ? scope.split(" ").filter(Boolean) : [];

  // Validate required scopes if specified
  const requiredScopes = provider.options.verifyTokenOptions?.requiredScopes;
  if (requiredScopes?.length) {
    const missingScopes = requiredScopes.filter(
      (scope) => !scopes.includes(scope),
    );
    if (missingScopes.length > 0) {
      throw new InsufficientScopeError(
        `Missing required scopes: ${missingScopes.join(", ")}`,
        undefined,
        stepUpScopes(scopes, requiredScopes),
      );
    }
  }

  // Validate resource indicator if specified (RFC 8707)
  const resourceIndicator =
    provider.options.verifyTokenOptions?.resourceIndicator;
  if (resourceIndicator) {
    const tokenResource = authInfo.token.resource as
      | string
      | string[]
      | undefined;
    // Descope binds the RFC 8707 resource into aud, other issuers into a resource claim.
    const tokenAudience = authInfo.token.aud as string | string[] | undefined;
    if (!tokenResource && !tokenAudience) {
      throw new InvalidTokenError("Token missing resource claim");
    }

    const hasValidResource = [tokenResource, tokenAudience].some(
      (claim) => claim && hasExpectedResource(claim, resourceIndicator),
    );

    if (!hasValidResource) {
      throw new InvalidTokenError(
        `Invalid token resource. Expected: ${resourceIndicator}`,
      );
    }
  }

  const clientId = authInfo.token.azp as string;

  const parsed = AuthInfoSchema.safeParse({
    token: authInfo.jwt,
    clientId,
    scopes,
    expiresAt: authInfo.token.exp,
  });
  if (!parsed.success) {
    throw new InvalidTokenError("Token is missing required claims");
  }
  return parsed.data;
}

function hasExplicitAudienceCheck(provider: DescopeMcpProvider): boolean {
  const options = provider.options.verifyTokenOptions;
  return Boolean(options?.audience?.length || options?.resourceIndicator);
}

const providersWarnedAboutAudience = new WeakSet<DescopeMcpProvider>();

// Descope sets aud to [clientId, projectId] plus the RFC 8707 resource the client sent; other issuers use a resource claim.
function assertTokenIsForThisServer(
  token: Record<string, unknown>,
  provider: DescopeMcpProvider,
): void {
  const boundResources = [token.aud, token.resource]
    .flat()
    .filter(
      (entry): entry is string =>
        typeof entry === "string" && entry !== token.azp && isHttpUrl(entry),
    );
  if (boundResources.some((entry) => isUnderServerUrl(entry, provider))) {
    return;
  }
  // Default on: Descope's refresh_token and client_credentials grants don't bind a resource yet.
  if (
    !boundResources.length &&
    provider.options.verifyTokenOptions?.allowTokensWithoutResource !== false
  ) {
    return;
  }

  if (!providersWarnedAboutAudience.has(provider)) {
    providersWarnedAboutAudience.add(provider);
    console.warn(
      `Rejected a token not bound to ${provider.serverUrl}. ` +
        "Check that SERVER_URL is the URL clients connect to and send as the resource parameter.",
    );
  }
  throw new InvalidTokenError(
    `Token audience does not include ${provider.serverUrl}`,
  );
}

// URL.parse is missing before Node 22.1, and engines allow 20.19.
function parseUrl(value: string): URL | undefined {
  return URL.canParse(value) ? new URL(value) : undefined;
}

// MCP server URLs are http(s); other audiences (my-api, api://x, app:prod) don't name a server.
function isHttpUrl(value: string): boolean {
  const protocol = parseUrl(value)?.protocol;
  return protocol === "http:" || protocol === "https:";
}

// Same rule the MCP SDK client uses to match a resource to its server: same origin, path at or under serverUrl's.
function isUnderServerUrl(
  resource: string,
  provider: DescopeMcpProvider,
): boolean {
  try {
    return checkResourceAllowed({
      requestedResource: resource,
      configuredResource: provider.serverUrl.replace(/\/$/, ""),
    });
  } catch {
    return false;
  }
}

// The MCP SDK client sends new URL(resource).href, which adds a slash to an origin-only URL.
function hasExpectedResource(
  tokenResource: string | string[],
  expected: string,
): boolean {
  const normalize = (value: string) => parseUrl(value)?.href ?? value;
  return [tokenResource]
    .flat()
    .some((entry) => normalize(entry) === normalize(expected));
}

function hasExpectedAudience(
  tokenAudience: string | string[],
  expected: string | string[],
): boolean {
  const tokenAudiences = [tokenAudience].flat();
  return [expected].flat().some((aud) => tokenAudiences.includes(aud));
}
