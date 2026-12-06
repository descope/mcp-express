import { RequestHandler } from "express";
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
      if (!authHeader) {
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
      (claim) => claim && hasExpectedAudience(claim, resourceIndicator),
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

function hasExpectedAudience(
  tokenAudience: string | string[],
  expected: string | string[],
): boolean {
  const tokenAudiences = [tokenAudience].flat();
  return [expected].flat().some((aud) => tokenAudiences.includes(aud));
}
