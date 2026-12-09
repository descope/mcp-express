import { createServer, IncomingHttpHeaders } from "node:http";
import { AddressInfo } from "node:net";
import {
  DescopeMcpProvider,
  isSupportedDescopeIssuerPath,
  parseDescopeProjectIdFromIssuerPath,
  readEnv,
} from "./provider.js";
import { getOutboundToken } from "./utils/outboundToken.js";

describe("parseDescopeProjectIdFromIssuerPath", () => {
  it("parses agentic MCP issuer path", () => {
    const issuerPath = "/v1/apps/agentic/px/s";
    expect(parseDescopeProjectIdFromIssuerPath(issuerPath)).toBe("px");
  });

  it("parses legacy inbound issuer path", () => {
    const issuerPath = "/v1/apps/test-project";
    expect(parseDescopeProjectIdFromIssuerPath(issuerPath)).toBe(
      "test-project",
    );
  });

  it("returns undefined for unsupported paths", () => {
    const issuerPath = "/v1/mcp/issuer/x";
    expect(parseDescopeProjectIdFromIssuerPath(issuerPath)).toBeUndefined();
  });

  it("detects supported issuer paths", () => {
    expect(isSupportedDescopeIssuerPath("/v1/apps/myproject")).toBe(true);
    expect(
      isSupportedDescopeIssuerPath("/v1/apps/agentic/proj/srv/extra"),
    ).toBe(true);
    expect(isSupportedDescopeIssuerPath("/v1/apps/agentic/proj")).toBe(false);
    expect(isSupportedDescopeIssuerPath("/v1/apps/agentic/proj/srv")).toBe(
      true,
    );
    expect(isSupportedDescopeIssuerPath("/v1/apps/foo/bar")).toBe(false);
    expect(isSupportedDescopeIssuerPath("/v1/mcp/issuer/x")).toBe(false);
  });
});

describe("DescopeMcpProvider", () => {
  describe("constructor", () => {
    const clientHeaders = {
      "x-descope-client-name": "mcp-express",
      "x-descope-client-version": "0.0.0-dev",
      "user-agent": "descope-mcp-express/0.0.0-dev",
      "x-descope-sdk-name": "nodejs",
    };

    // Runs `call` against a local stand-in for the Descope API and returns the first request's headers.
    async function headersSentToDescope(
      call: (baseUrl: string) => Promise<unknown>,
    ): Promise<IncomingHttpHeaders | undefined> {
      let received: IncomingHttpHeaders | undefined;
      const descopeApi = createServer((req, res) => {
        received ??= req.headers;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ keys: [] }));
      });
      await new Promise<void>((resolve) => descopeApi.listen(0, resolve));
      try {
        const { port } = descopeApi.address() as AddressInfo;
        await call(`http://127.0.0.1:${port}`).catch(() => undefined);
      } finally {
        descopeApi.close();
      }
      return received;
    }

    const encode = (part: object) =>
      Buffer.from(JSON.stringify(part)).toString("base64url");
    // A token whose kid isn't cached makes node-sdk fetch the project's keys.
    const token = `${encode({ alg: "RS256", kid: "k1" })}.${encode({ sub: "u" })}.sig`;

    it("identifies mcp-express on its requests to Descope", async () => {
      const received = await headersSentToDescope((baseUrl) =>
        new DescopeMcpProvider({
          projectId: "test-project",
          serverUrl: "https://test.example.com",
          baseUrl,
        }).descope.validateSession(token),
      );

      expect(received).toMatchObject(clientHeaders);
    });

    it("identifies mcp-express on outbound token requests", async () => {
      const received = await headersSentToDescope((baseUrl) =>
        getOutboundToken(
          "app",
          { token, clientId: "c", scopes: [] },
          { projectId: "test-project", baseUrl },
        ),
      );

      expect(received).toMatchObject({
        ...clientHeaders,
        authorization: `Bearer test-project:${token}`,
      });
    });

    it("should initialize with required parameters", () => {
      const provider = new DescopeMcpProvider({
        projectId: "test-project",
        managementKey: "test-key",
        serverUrl: "https://test.example.com",
      });

      expect(provider.projectId).toBe("test-project");
      expect(provider.managementKey).toBe("test-key");
      expect(provider.serverUrl).toBe("https://test.example.com");
      expect(provider.baseUrl).toBe("https://api.descope.com"); // default value
    });

    it("should throw when project ID cannot be resolved", () => {
      expect(
        () =>
          new DescopeMcpProvider({
            managementKey: "test-key",
            serverUrl: "https://test.example.com",
          }),
      ).toThrow(
        "Set DESCOPE_PROJECT_ID, or provide DESCOPE_MCP_SERVER_WELL_KNOWN_URL",
      );
    });

    it("should derive project ID and base URL from well-known URL only", () => {
      const provider = new DescopeMcpProvider({
        serverUrl: "https://test.example.com",
        descopeMcpServerWellKnownUrl:
          "https://api.descope.org/v1/apps/agentic/proj-from-url/mcp-id/.well-known/openid-configuration",
      });

      expect(provider.projectId).toBe("proj-from-url");
      expect(provider.baseUrl).toBe("https://api.descope.org");
    });

    it("should derive project ID and base URL from issuer URL only", () => {
      const provider = new DescopeMcpProvider({
        serverUrl: "https://test.example.com",
        descopeMcpServerIssuer:
          "https://api.descope.org/v1/apps/agentic/proj-from-issuer/mcp-id",
      });

      expect(provider.projectId).toBe("proj-from-issuer");
      expect(provider.baseUrl).toBe("https://api.descope.org");
    });

    it("should prefer explicit baseUrl over discovery origin", () => {
      const provider = new DescopeMcpProvider({
        serverUrl: "https://test.example.com",
        baseUrl: "https://custom.descope.com",
        descopeMcpServerWellKnownUrl:
          "https://api.descope.org/v1/apps/agentic/proj-x/mcp/.well-known/openid-configuration",
      });

      expect(provider.projectId).toBe("proj-x");
      expect(provider.baseUrl).toBe("https://custom.descope.com");
    });

    it("should prefer explicit projectId over derived", () => {
      const provider = new DescopeMcpProvider({
        projectId: "explicit-project",
        serverUrl: "https://test.example.com",
        descopeMcpServerWellKnownUrl:
          "https://api.descope.org/v1/apps/agentic/from-url/mcp/.well-known/openid-configuration",
      });

      expect(provider.projectId).toBe("explicit-project");
    });

    it("should not require managementKey by default", () => {
      expect(
        () =>
          new DescopeMcpProvider({
            projectId: "test-project",
            serverUrl: "https://test.example.com",
          }),
      ).not.toThrow();
    });

    it("should require managementKey when Authorization Server is enabled", () => {
      expect(
        () =>
          new DescopeMcpProvider({
            projectId: "test-project",
            serverUrl: "https://test.example.com",
            authorizationServerOptions: {
              isDisabled: false,
            },
          }),
      ).toThrow(
        "DESCOPE_MANAGEMENT_KEY is required when Authorization Server features are enabled.",
      );
    });

    it.each([[[]], [""], [[""]]])(
      "should reject an empty verifyTokenOptions.audience %j",
      (audience) => {
        expect(
          () =>
            new DescopeMcpProvider({
              projectId: "test-project",
              serverUrl: "https://test.example.com",
              verifyTokenOptions: { audience } as never,
            }),
        ).toThrow("Invalid verifyTokenOptions: audience");
      },
    );

    it("should reject an empty verifyTokenOptions.resourceIndicator", () => {
      expect(
        () =>
          new DescopeMcpProvider({
            projectId: "test-project",
            serverUrl: "https://test.example.com",
            verifyTokenOptions: { resourceIndicator: "" },
          }),
      ).toThrow("Invalid verifyTokenOptions: resourceIndicator");
    });

    it("should accept verifyTokenOptions.audience as a string or a list", () => {
      for (const audience of ["https://a", ["https://a", "https://b"]]) {
        expect(
          () =>
            new DescopeMcpProvider({
              projectId: "test-project",
              serverUrl: "https://test.example.com",
              verifyTokenOptions: { audience },
            }),
        ).not.toThrow();
      }
    });

    it("should throw error when serverUrl is missing", () => {
      expect(
        () =>
          new DescopeMcpProvider({
            projectId: "test-project",
            managementKey: "test-key",
          }),
      ).toThrow("SERVER_URL is not set.");
    });

    it("should use custom baseUrl when provided", () => {
      const provider = new DescopeMcpProvider({
        projectId: "test-project",
        managementKey: "test-key",
        serverUrl: "https://test.example.com",
        baseUrl: "https://custom.descope.com",
      });

      expect(provider.baseUrl).toBe("https://custom.descope.com");
    });

    it("should advertise legacy OAuth metadata issuer when only project + baseUrl are used", () => {
      const p = new DescopeMcpProvider({
        projectId: "test-project",
        managementKey: "test-key",
        serverUrl: "https://test.example.com",
      });
      expect(p.oauthMetadataIssuer).toBe(
        "https://api.descope.com/test-project",
      );
    });

    it("should advertise resolved issuer when MCP well-known URL is configured", () => {
      const p = new DescopeMcpProvider({
        serverUrl: "https://test.example.com",
        descopeMcpServerWellKnownUrl:
          "https://api.descope.org/v1/apps/agentic/p1/m1/.well-known/openid-configuration",
      });
      expect(p.oauthMetadataIssuer).toBe(
        "https://api.descope.org/v1/apps/agentic/p1/m1",
      );
    });
  });

  describe("OAuth endpoints", () => {
    let provider: DescopeMcpProvider;

    beforeEach(() => {
      provider = new DescopeMcpProvider({
        projectId: "test-project",
        managementKey: "test-key",
        serverUrl: "https://test.example.com",
      });
    });

    it("should initialize all required endpoints", () => {
      const endpoints = provider.descopeOAuthEndpoints;

      expect(endpoints.issuer.toString()).toBe(
        "https://api.descope.com/v1/apps/test-project",
      );
      expect(endpoints.authorization.toString()).toBe(
        "https://api.descope.com/oauth2/v1/apps/authorize",
      );
      expect(endpoints.token.toString()).toBe(
        "https://api.descope.com/oauth2/v1/apps/token",
      );
      expect(endpoints.revocation.toString()).toBe(
        "https://api.descope.com/oauth2/v1/apps/revoke",
      );
    });

    it("should allow localhost URLs", () => {
      const localProvider = new DescopeMcpProvider({
        projectId: "test-project",
        managementKey: "test-key",
        serverUrl: "http://localhost:3000",
      });

      // Should not throw an error
      expect(() => localProvider.descopeOAuthEndpoints).not.toThrow();
    });

    it("should use DESCOPE_MCP_SERVER_ISSUER when provided", () => {
      const issuerProvider = new DescopeMcpProvider({
        projectId: "test-project",
        managementKey: "test-key",
        serverUrl: "https://test.example.com",
        descopeMcpServerIssuer:
          "https://api.descope.com/v1/apps/agentic/test-project/mcp-id",
      });

      expect(issuerProvider.descopeOAuthEndpoints.issuer.toString()).toBe(
        "https://api.descope.com/v1/apps/agentic/test-project/mcp-id",
      );
    });

    it("should reject unsupported DESCOPE_MCP_SERVER_ISSUER paths", () => {
      expect(
        () =>
          new DescopeMcpProvider({
            serverUrl: "https://test.example.com",
            descopeMcpServerIssuer:
              "https://api.descope.com/v1/mcp/issuer/not-supported",
          }),
      ).toThrow("DESCOPE_MCP_SERVER_ISSUER:");
    });

    it("should derive issuer from DESCOPE_MCP_SERVER_WELL_KNOWN_URL when provided", () => {
      const wellKnownProvider = new DescopeMcpProvider({
        projectId: "test-project",
        managementKey: "test-key",
        serverUrl: "https://test.example.com",
        descopeMcpServerWellKnownUrl:
          "https://api.descope.com/v1/apps/agentic/project/mcp/.well-known/openid-configuration",
      });

      expect(wellKnownProvider.descopeOAuthEndpoints.issuer.toString()).toBe(
        "https://api.descope.com/v1/apps/agentic/project/mcp",
      );
    });

    it("should throw when DESCOPE_MCP_SERVER_WELL_KNOWN_URL is not an OpenID config URL", () => {
      expect(
        () =>
          new DescopeMcpProvider({
            serverUrl: "https://test.example.com",
            descopeMcpServerWellKnownUrl:
              "https://api.descope.com/v1/apps/agentic/example",
          }),
      ).toThrow(
        "DESCOPE_MCP_SERVER_WELL_KNOWN_URL must end with '/.well-known/openid-configuration'.",
      );
    });

    it("should reject incomplete agentic path in DESCOPE_MCP_SERVER_WELL_KNOWN_URL", () => {
      expect(
        () =>
          new DescopeMcpProvider({
            serverUrl: "https://test.example.com",
            descopeMcpServerWellKnownUrl:
              "https://api.descope.com/v1/apps/agentic/only-proj/.well-known/openid-configuration",
          }),
      ).toThrow("DESCOPE_MCP_SERVER_WELL_KNOWN_URL:");
    });
  });

  describe("dynamic client registration options", () => {
    it("should use default attribute scopes when not provided", () => {
      const provider = new DescopeMcpProvider({
        projectId: "test-project",
        managementKey: "test-key",
        serverUrl: "https://test.example.com",
      });

      const options = provider.options;
      expect(options.dynamicClientRegistrationOptions?.attributeScopes).toEqual(
        [
          {
            name: "profile",
            description: "Access to basic profile information",
            required: true,
            attributes: ["login id", "display name", "picture"],
          },
        ],
      );
    });

    it("should use custom attribute scopes when provided", () => {
      const customScopes = [
        {
          name: "custom",
          description: "Custom scope",
          required: false,
          attributes: ["custom1", "custom2"],
        },
      ];

      const provider = new DescopeMcpProvider({
        projectId: "test-project",
        managementKey: "test-key",
        serverUrl: "https://test.example.com",
        dynamicClientRegistrationOptions: {
          attributeScopes: customScopes,
        },
      });

      const options = provider.options;
      expect(options.dynamicClientRegistrationOptions?.attributeScopes).toEqual(
        customScopes,
      );
    });
  });

  describe("readEnv", () => {
    const originalEnv = process.env;

    beforeEach(() => {
      process.env = { ...originalEnv };
    });

    afterEach(() => {
      process.env = originalEnv;
    });

    it("should read environment variables", () => {
      process.env.TEST_VAR = "test-value";
      expect(readEnv("TEST_VAR")).toBe("test-value");
    });

    it("should return undefined for non-existent variables", () => {
      expect(readEnv("NON_EXISTENT")).toBeUndefined();
    });

    it("should trim whitespace from values", () => {
      process.env.TEST_VAR = "  test-value  ";
      expect(readEnv("TEST_VAR")).toBe("test-value");
    });
  });
});
