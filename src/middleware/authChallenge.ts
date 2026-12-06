// Internal: shared by the bearer auth middleware and the MCP server handler; not re-exported.
import { Response } from "express";
import {
  InsufficientScopeError,
  InvalidRequestError,
  InvalidTokenError,
  OAuthError,
  ServerError,
} from "../errors.js";

function protectedResourceMetadataUrl(
  serverUrl: string | undefined,
): string | undefined {
  return serverUrl
    ? new URL("/.well-known/oauth-protected-resource", serverUrl).href
    : undefined;
}

function bearerChallenge(params: Record<string, string | undefined>): string {
  const fields = Object.entries(params)
    .filter(([, value]) => value)
    .map(([key, value]) => `${key}="${value}"`);
  return `Bearer ${fields.join(", ")}`;
}

// RFC 6750 section 3.1: a request without credentials gets a challenge with no error code.
export function sendMissingTokenChallenge(
  res: Response,
  serverUrl: string,
  requiredScopes: string[] | undefined,
): void {
  res.setHeader(
    "WWW-Authenticate",
    bearerChallenge({
      scope: requiredScopes?.join(" "),
      resource_metadata: protectedResourceMetadataUrl(serverUrl),
    }),
  );
  res
    .status(401)
    .json(
      new InvalidTokenError("Missing Authorization header").toResponseObject(),
    );
}

export function handleAuthError(
  error: unknown,
  res: Response,
  serverUrl: string | undefined,
): void {
  const resourceMetadataUrl = protectedResourceMetadataUrl(serverUrl);

  // Stays a 401, not RFC 6750's 400: MCP clients start authorization on a 401.
  if (error instanceof InvalidRequestError) {
    res.setHeader(
      "WWW-Authenticate",
      bearerChallenge({
        error: error.errorCode,
        error_description: error.message,
        resource_metadata: resourceMetadataUrl,
      }),
    );
    res.status(401).json(error.toResponseObject());
  } else if (error instanceof InvalidTokenError) {
    res.setHeader(
      "WWW-Authenticate",
      bearerChallenge({
        error: error.errorCode,
        error_description: error.message,
        resource_metadata: resourceMetadataUrl,
      }),
    );
    res.status(401).json(error.toResponseObject());
  } else if (error instanceof InsufficientScopeError) {
    res.setHeader(
      "WWW-Authenticate",
      bearerChallenge({
        error: error.errorCode,
        scope: error.scopes?.join(" "),
        error_description: error.message,
        resource_metadata: resourceMetadataUrl,
      }),
    );
    res.status(403).json(error.toResponseObject());
  } else if (error instanceof ServerError) {
    res.status(500).json(error.toResponseObject());
  } else if (error instanceof OAuthError) {
    res.status(400).json(error.toResponseObject());
  } else {
    console.error("Unexpected error authenticating bearer token:", error);
    const serverError = new ServerError("Internal Server Error");
    res.status(500).json(serverError.toResponseObject());
  }
}

// Granted plus required, so a client that replaces its scopes on step-up keeps the ones it holds.
export function stepUpScopes(granted: string[], required: string[]): string[] {
  return [...new Set([...granted, ...required])];
}
