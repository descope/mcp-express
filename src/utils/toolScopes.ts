// Internal: the scopes each tool registered on a server requires; not re-exported from the package.

const TOOL_SCOPES = Symbol("mcp.toolScopes");

interface ServerWithToolScopes {
  [TOOL_SCOPES]?: Map<string, string[]>;
}

/**
 * Records the scopes a tool requires on the server it was registered on
 */
export function recordToolScopes(
  server: object,
  toolName: string,
  scopes: string[],
): void {
  if (!scopes.length) return;
  const target = server as ServerWithToolScopes;
  target[TOOL_SCOPES] ??= new Map();
  target[TOOL_SCOPES].set(toolName, scopes);
}

/**
 * Gets the scopes each tool registered on a server instance requires
 */
export function getToolScopes(
  server: object,
): Map<string, string[]> | undefined {
  return (server as ServerWithToolScopes)[TOOL_SCOPES];
}
