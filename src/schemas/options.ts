import { z } from "zod";

/**
 * Base scope definition with common properties.
 */
export const ScopeSchema = z.object({
  /** Name of the scope */
  name: z.string(),

  /** Optional description of the scope */
  description: z.string().optional(),

  /** Whether this scope is required */
  required: z.boolean().optional(),
});

/**
 * Scope definition for attribute access.
 */
export const AttributeScopeSchema = ScopeSchema.extend({
  /** List of attributes that can be accessed */
  attributes: z.array(z.string()),
});

/**
 * Scope definition for permission access.
 */
export const PermissionScopeSchema = ScopeSchema.extend({
  /** List of roles that can be accessed */
  roles: z.array(z.string()).optional(),
});

/**
 * Options for verifying access tokens.
 */
export const VerifyTokenOptionsSchema = z.object({
  /** Scopes to verify against the token */
  requiredScopes: z.array(z.string()).optional(),

  /** Audience(s) to verify against the token; the token must carry at least one of them */
  audience: z
    .union([z.string().min(1), z.array(z.string().min(1)).min(1)])
    .optional(),

  /** Key to use for token verification */
  key: z.union([z.any(), z.string()]).optional(),

  /** Resource indicator to validate according to RFC 8707 */
  resourceIndicator: z.string().min(1).optional(),

  /**
   * With neither `audience` nor `resourceIndicator` set, a token must be bound to `serverUrl` (RFC 8707).
   * Set to true to also accept tokens bound to no resource, from clients that send none.
   */
  allowTokensWithoutResource: z.boolean().optional(),
});

/**
 * Configuration for dynamic client registration functionality.
 */
export const DynamicClientRegistrationOptionsSchema = z.object({
  /** Whether dynamic client registration is enabled */
  isDisabled: z.boolean().optional(),

  /** URL for the authentication flow */
  authPageUrl: z.string().optional(),

  /** Scopes for attribute access */
  attributeScopes: z.array(AttributeScopeSchema).optional(),

  /** Scopes for permission access */
  permissionScopes: z.array(PermissionScopeSchema).optional(),

  /** Logo for the client */
  logo: z.string().optional(),

  /** @deprecated use clientType: "public" instead */
  nonConfidentialClient: z.boolean().optional(),

  /** The client type (e.g. "public", "confidential") */
  clientType: z.string().optional(),
});

/**
 * Configuration for OAuth 2.0 Authorization Server functionality.
 */
export const AuthorizationServerOptionsSchema = z.object({
  /** Whether the Authorization Server endpoints are disabled (default: true) */
  isDisabled: z.boolean().optional().default(true),

  /** Whether to enable the /authorize endpoint */
  enableAuthorizeEndpoint: z.boolean().optional(),

  /** Whether to enable dynamic client registration */
  enableDynamicClientRegistration: z.boolean().optional(),
});

/**
 * Configuration options for the Descope MCP SDK.
 */
export const DescopeMcpProviderOptionsSchema = z.object({
  /**
   * Descope project ID. Optional when `descopeMcpServerWellKnownUrl` or
   * `descopeMcpServerIssuer` uses a supported path (for example `/v1/apps/agentic/<projectId>/...`),
   * in which case the project ID is derived from that URL.
   */
  projectId: z.string().optional(),

  /** The Descope management key for administrative operations */
  managementKey: z.string().optional(),

  /** Descope endpoints are usually hosted on a different subdomain or domain
   * versus the MCP Server itself. This MCP Server URL allows us to
   * handle Dynamic Client Registration on a local server path.
   *  **/
  serverUrl: z.string().optional(),

  /** The Descope base URL for project-based endpoint construction */
  baseUrl: z.string().optional(),

  /**
   * Inbound / MCP issuer URL. Path must be `/v1/apps/<projectId>` or
   * `/v1/apps/agentic/<projectId>/<mcpServerId>/...` (only supported issuer shapes).
   */
  descopeMcpServerIssuer: z.string().optional(),

  /**
   * MCP discovery URL ending in `/.well-known/openid-configuration`. After stripping that suffix,
   * the issuer path must be `/v1/apps/<projectId>` or `/v1/apps/agentic/<projectId>/<mcpServerId>/...`.
   */
  descopeMcpServerWellKnownUrl: z.string().optional(),

  /** Options for dynamic client registration */
  dynamicClientRegistrationOptions:
    DynamicClientRegistrationOptionsSchema.optional(),

  /** Options for Authorization Server endpoints */
  authorizationServerOptions: AuthorizationServerOptionsSchema.optional(),

  /** Options for token verification */
  verifyTokenOptions: VerifyTokenOptionsSchema.optional(),

  /** Human readable documentation */
  serviceDocumentationUrl: z.string().optional(),
});

export type Scope = z.infer<typeof ScopeSchema>;
export type AttributeScope = z.infer<typeof AttributeScopeSchema>;
export type PermissionScope = z.infer<typeof PermissionScopeSchema>;
export type VerifyTokenOptions = z.infer<typeof VerifyTokenOptionsSchema>;
export type DynamicClientRegistrationOptions = z.infer<
  typeof DynamicClientRegistrationOptionsSchema
>;
export type AuthorizationServerOptions = z.infer<
  typeof AuthorizationServerOptionsSchema
>;
export type DescopeMcpProviderOptions = z.infer<
  typeof DescopeMcpProviderOptionsSchema
>;
