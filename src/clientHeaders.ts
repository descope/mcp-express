// scripts/stamp-version.js replaces this with the released version when npm packs the package.
export const VERSION: string = "0.0.0-dev";

// Sent on every request to Descope, so Descope can tell which projects run which mcp-express version.
// Cloudflare logs keep the User-Agent; x-descope-client-* follows the Terraform provider and descopecli.
export const DESCOPE_CLIENT_HEADERS = {
  "x-descope-client-name": "mcp-express",
  "x-descope-client-version": VERSION,
  "user-agent": `descope-mcp-express/${VERSION}`,
};
