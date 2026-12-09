import { jest } from "@jest/globals";
import request from "supertest";
import express from "express";
import { descopeMcpBearerAuth } from "./bearerAuth.js";
import { DescopeMcpProvider } from "../provider.js";

// Mock the DescopeMcpProvider
const mockProvider = {
  serverUrl: "https://mcp-server.example.com",
  descope: {
    validateSession: jest.fn(),
  },
  options: {
    verifyTokenOptions: {
      audience: "test-audience",
      requiredScopes: ["openid"],
    },
  },
} as unknown as DescopeMcpProvider;

describe("descopeMcpBearerAuth", () => {
  let app: express.Application;

  beforeEach(() => {
    app = express();
    app.use(descopeMcpBearerAuth(mockProvider));
    app.get("/protected", (req, res) => {
      res.json({ message: "success" });
    });
    jest.clearAllMocks();
  });

  it("should send a challenge without an error code when the token is missing", async () => {
    const response = await request(app).get("/protected").expect(401);

    expect(response.headers["www-authenticate"]).toBe(
      'Bearer scope="openid", resource_metadata="https://mcp-server.example.com/.well-known/oauth-protected-resource"',
    );
  });

  it("should include resource_metadata in WWW-Authenticate header on invalid token format", async () => {
    const response = await request(app)
      .get("/protected")
      .set("Authorization", "Bearer a b")
      .expect(401);

    const wwwAuth = response.headers["www-authenticate"];
    expect(wwwAuth).toContain('error="invalid_request"');
    expect(wwwAuth).toContain(
      'resource_metadata="https://mcp-server.example.com/.well-known/oauth-protected-resource"',
    );
  });

  it("should include resource_metadata in WWW-Authenticate header on insufficient scope", async () => {
    // Mock successful token validation but insufficient scopes
    (mockProvider.descope.validateSession as jest.Mock).mockResolvedValue({
      jwt: "valid-token",
      token: {
        aud: "test-audience",
        scope: "openid", // Missing required scope
        azp: "client-id",
        token_type: "access_token",
        exp: Date.now() + 3600000,
      },
    });

    const modifiedProvider = {
      ...mockProvider,
      options: {
        verifyTokenOptions: {
          audience: "test-audience",
          requiredScopes: ["openid", "admin"], // Require admin scope
        },
      },
    } as unknown as DescopeMcpProvider;

    const testApp = express();
    testApp.use(descopeMcpBearerAuth(modifiedProvider));
    testApp.get("/protected", (req, res) => {
      res.json({ message: "success" });
    });

    const response = await request(testApp)
      .get("/protected")
      .set("Authorization", "Bearer valid-token")
      .expect(403);

    const wwwAuth = response.headers["www-authenticate"];
    expect(wwwAuth).toContain('error="insufficient_scope"');
    expect(wwwAuth).toContain('scope="openid admin"');
    expect(wwwAuth).toContain(
      'resource_metadata="https://mcp-server.example.com/.well-known/oauth-protected-resource"',
    );
  });

  it("should succeed with valid token and sufficient scopes", async () => {
    // Mock successful token validation
    (mockProvider.descope.validateSession as jest.Mock).mockResolvedValue({
      jwt: "valid-token",
      token: {
        aud: "test-audience",
        scope: "openid profile",
        azp: "client-id",
        token_type: "access_token",
        exp: Date.now() + 3600000,
      },
    });

    const response = await request(app)
      .get("/protected")
      .set("Authorization", "Bearer valid-token")
      .expect(200);

    expect(response.body).toEqual({ message: "success" });
  });

  it("should validate resource indicator when configured", async () => {
    // Mock successful token validation with resource claim
    (mockProvider.descope.validateSession as jest.Mock).mockResolvedValue({
      jwt: "valid-token",
      token: {
        aud: "test-audience",
        scope: "openid",
        azp: "client-id",
        token_type: "access_token",
        exp: Date.now() + 3600000,
        resource: "https://different-server.com", // Wrong resource
      },
    });

    const modifiedProvider = {
      ...mockProvider,
      options: {
        verifyTokenOptions: {
          audience: "test-audience",
          requiredScopes: ["openid"],
          resourceIndicator: "https://mcp-server.example.com",
        },
      },
    } as unknown as DescopeMcpProvider;

    const testApp = express();
    testApp.use(descopeMcpBearerAuth(modifiedProvider));
    testApp.get("/protected", (req, res) => {
      res.json({ message: "success" });
    });

    const response = await request(testApp)
      .get("/protected")
      .set("Authorization", "Bearer valid-token")
      .expect(401);

    const wwwAuth = response.headers["www-authenticate"];
    expect(wwwAuth).toContain('error="invalid_token"');
    expect(wwwAuth).toContain("Invalid token resource");
  });

  it.each(["Basic abc", "token"])(
    "answers another scheme %j like a missing header, with no error code",
    async (header) => {
      const response = await request(app)
        .get("/protected")
        .set("Authorization", header)
        .expect(401);

      expect(response.headers["www-authenticate"]).not.toContain("error=");
      expect(mockProvider.descope.validateSession).not.toHaveBeenCalled();
    },
  );

  it.each(["Bearer", "Bearer ", "Bearer a b", "Bearer  token"])(
    "rejects the malformed Authorization header %j with invalid_request",
    async (header) => {
      const response = await request(app)
        .get("/protected")
        .set("Authorization", header)
        .expect(401);

      expect(response.headers["www-authenticate"]).toContain(
        'error="invalid_request"',
      );
      expect(mockProvider.descope.validateSession).not.toHaveBeenCalled();
    },
  );

  it("does not echo the granted scopes on a 403", async () => {
    (mockProvider.descope.validateSession as jest.Mock).mockResolvedValue({
      jwt: "valid-token",
      token: {
        aud: "test-audience",
        scope: "profile",
        azp: "client-id",
        token_type: "access_token",
        exp: Date.now() + 3600000,
      },
    });

    const response = await request(app)
      .get("/protected")
      .set("Authorization", "Bearer valid-token")
      .expect(403);

    expect(response.headers["www-authenticate"]).toContain(
      'error_description="Missing required scopes: openid"',
    );
    expect(JSON.stringify(response.body)).not.toContain("profile");
  });

  describe("resource indicator", () => {
    function appWithResourceIndicator() {
      const provider = {
        ...mockProvider,
        options: {
          verifyTokenOptions: {
            resourceIndicator: "https://mcp-server.example.com/mcp",
          },
        },
      } as unknown as DescopeMcpProvider;
      const testApp = express();
      testApp.use(descopeMcpBearerAuth(provider));
      testApp.get("/protected", (req, res) => {
        res.json({ message: "success" });
      });
      return testApp;
    }

    function tokenWith(claims: Record<string, unknown>) {
      (mockProvider.descope.validateSession as jest.Mock).mockResolvedValue({
        jwt: "valid-token",
        token: {
          azp: "client-id",
          token_type: "access_token",
          exp: Date.now() + 3600000,
          ...claims,
        },
      });
    }

    it("accepts a Descope token whose aud carries the resource", async () => {
      tokenWith({
        aud: ["client-id", "project-id", "https://mcp-server.example.com/mcp"],
      });
      await request(appWithResourceIndicator())
        .get("/protected")
        .set("Authorization", "Bearer valid-token")
        .expect(200);
    });

    it("rejects a token whose aud and resource lack the resource", async () => {
      tokenWith({ aud: ["client-id", "project-id"] });
      const response = await request(appWithResourceIndicator())
        .get("/protected")
        .set("Authorization", "Bearer valid-token")
        .expect(401);
      expect(response.headers["www-authenticate"]).toContain(
        "Invalid token resource",
      );
    });
  });

  describe("token kind", () => {
    const tokenKinds: [string, Record<string, unknown>][] = [
      ["project session token", { aud: "test-audience", drn: "DS" }],
      ["project refresh token", { aud: "test-audience", drn: "DSR" }],
      [
        "inbound app refresh token",
        { aud: "test-audience", azp: "client-id", token_type: "refresh_token" },
      ],
      [
        "inbound app id token",
        { aud: "test-audience", azp: "client-id", token_type: "id_token" },
      ],
      [
        "FAPI2 id token without token_type",
        { aud: "test-audience", azp: "client-id" },
      ],
    ];

    it.each(tokenKinds)("rejects a %s with 401", async (_kind, claims) => {
      (mockProvider.descope.validateSession as jest.Mock).mockResolvedValue({
        jwt: "valid-token",
        token: { scope: "openid", exp: Date.now() + 3600000, ...claims },
      });

      const response = await request(app)
        .get("/protected")
        .set("Authorization", "Bearer valid-token")
        .expect(401);

      expect(response.headers["www-authenticate"]).toContain(
        'error="invalid_token"',
      );
    });

    it("rejects an access token without azp with 401, not 500", async () => {
      (mockProvider.descope.validateSession as jest.Mock).mockResolvedValue({
        jwt: "valid-token",
        token: {
          aud: "test-audience",
          scope: "openid",
          token_type: "access_token",
          exp: Date.now() + 3600000,
        },
      });

      await request(app)
        .get("/protected")
        .set("Authorization", "Bearer valid-token")
        .expect(401);
    });
  });

  describe("audience list", () => {
    function appWithAudience(audience: string[]) {
      const provider = {
        ...mockProvider,
        options: { verifyTokenOptions: { audience } },
      } as unknown as DescopeMcpProvider;
      const testApp = express();
      testApp.use(descopeMcpBearerAuth(provider));
      testApp.get("/protected", (req, res) => {
        res.json({ message: "success" });
      });
      return testApp;
    }

    beforeEach(() => {
      (mockProvider.descope.validateSession as jest.Mock).mockResolvedValue({
        jwt: "valid-token",
        token: {
          aud: [
            "client-id",
            "project-id",
            "https://mcp-server.example.com/mcp",
          ],
          azp: "client-id",
          token_type: "access_token",
          exp: Date.now() + 3600000,
        },
      });
    });

    it("accepts a token carrying one of the listed audiences", async () => {
      await request(appWithAudience(["https://mcp-server.example.com/mcp"]))
        .get("/protected")
        .set("Authorization", "Bearer valid-token")
        .expect(200);
    });

    it("rejects a token carrying none of the listed audiences", async () => {
      await request(appWithAudience(["https://other-server.example.com/mcp"]))
        .get("/protected")
        .set("Authorization", "Bearer valid-token")
        .expect(401);
    });
  });

  it.each([
    ["https://mcp-server.example.com", "https://mcp-server.example.com/", 200],
    ["https://mcp-server.example.com/", "https://mcp-server.example.com", 200],
    ["my-resource", "my-resource", 200],
    ["my-resource", "my-resource/", 401],
  ])(
    "resourceIndicator %s, token resource %s -> %i",
    async (resourceIndicator, resource, status) => {
      (mockProvider.descope.validateSession as jest.Mock).mockResolvedValue({
        jwt: "valid-token",
        token: {
          azp: "client-id",
          token_type: "access_token",
          exp: Date.now() + 3600000,
          aud: ["client-id", resource],
        },
      });
      const testApp = express();
      testApp.use(
        descopeMcpBearerAuth({
          ...mockProvider,
          options: { verifyTokenOptions: { resourceIndicator } },
        } as unknown as DescopeMcpProvider),
      );
      testApp.get("/protected", (req, res) => {
        res.json({ message: "success" });
      });
      await request(testApp)
        .get("/protected")
        .set("Authorization", "Bearer valid-token")
        .expect(status);
    },
  );

  it("escapes the token's scopes in the challenge", async () => {
    (mockProvider.descope.validateSession as jest.Mock).mockResolvedValue({
      jwt: "valid-token",
      token: {
        aud: "test-audience",
        scope: 'a"b c\\d e\nf',
        azp: "client-id",
        token_type: "access_token",
        exp: Date.now() + 3600000,
      },
    });
    const testApp = express();
    testApp.use(
      descopeMcpBearerAuth({
        ...mockProvider,
        options: { verifyTokenOptions: { requiredScopes: ["openid"] } },
      } as unknown as DescopeMcpProvider),
    );
    testApp.get("/protected", (req, res) => {
      res.json({ message: "success" });
    });
    const response = await request(testApp)
      .get("/protected")
      .set("Authorization", "Bearer valid-token")
      .expect(403);
    expect(response.headers["www-authenticate"]).toContain(
      'scope="a\\"b c\\\\d ef openid"',
    );
  });

  describe("default audience (no audience or resourceIndicator set)", () => {
    function providerFor(
      serverUrl: string,
      verifyTokenOptions: Record<string, unknown> = {},
    ) {
      return {
        ...mockProvider,
        serverUrl,
        options: { verifyTokenOptions },
      } as unknown as DescopeMcpProvider;
    }

    function appFor(provider: DescopeMcpProvider) {
      const testApp = express();
      testApp.use(descopeMcpBearerAuth(provider));
      testApp.get("/protected", (req, res) => {
        res.json({ message: "success" });
      });
      return testApp;
    }

    function callWith(provider: DescopeMcpProvider, claims: object) {
      (mockProvider.descope.validateSession as jest.Mock).mockResolvedValue({
        jwt: "valid-token",
        token: {
          azp: "client-id",
          token_type: "access_token",
          exp: Date.now() + 3600000,
          ...claims,
        },
      });
      return request(appFor(provider))
        .get("/protected")
        .set("Authorization", "Bearer valid-token");
    }

    const mcpUrl = "https://mcp-server.example.com/mcp";
    const origin = "https://mcp-server.example.com";

    it.each([
      [mcpUrl, ["client-id", "project-id", mcpUrl], 200],
      [mcpUrl, ["client-id", "project-id", `${mcpUrl}/`], 200],
      [mcpUrl, ["client-id", "project-id", `${mcpUrl}-other`], 401],
      [mcpUrl, ["client-id", "project-id", origin], 401],
      [
        mcpUrl,
        ["client-id", "project-id", "https://other-mcp.example/mcp"],
        401,
      ],
      [mcpUrl, ["client-id", "project-id"], 200],
      [origin, ["client-id", "project-id", `${origin}/`], 200],
      [origin, ["client-id", "project-id", mcpUrl], 200],
      [`${mcpUrl}/`, ["client-id", "project-id", mcpUrl], 200],
      [mcpUrl, ["client-id", "project-id", "my-api"], 200],
      [mcpUrl, ["client-id", "project-id", "api://x"], 200],
      [mcpUrl, ["client-id", "project-id", "app:prod"], 200],
      [mcpUrl, ["client-id", "project-id", "localhost:3000"], 200],
    ])("serverUrl %s, aud %j -> %i", async (serverUrl, aud, status) => {
      await callWith(providerFor(serverUrl), { aud }).expect(status);
    });

    it("accepts a resource claim bound to serverUrl", async () => {
      await callWith(providerFor(mcpUrl), {
        aud: "other-issuer-audience",
        resource: mcpUrl,
      }).expect(200);
    });

    it("rejects with the server URL in the challenge", async () => {
      const response = await callWith(providerFor(mcpUrl), {
        aud: ["client-id", "project-id", "https://other-mcp.example/mcp"],
      }).expect(401);
      expect(response.headers["www-authenticate"]).toContain(
        `error_description="Token audience does not include ${mcpUrl}"`,
      );
    });

    it("accepts a token whose only URL in aud is its URL client id", async () => {
      await callWith(providerFor(mcpUrl), {
        azp: "https://client.example/metadata.json",
        aud: ["https://client.example/metadata.json", "project-id"],
      }).expect(200);
    });

    describe("with allowTokensWithoutResource: false", () => {
      const strict = { allowTokensWithoutResource: false };

      it.each([[["client-id", "project-id"]], [["client-id", "api://x"]]])(
        "rejects a token bound to no server, aud %j",
        async (aud) => {
          await callWith(providerFor(mcpUrl, strict), { aud }).expect(401);
        },
      );

      it("accepts a token bound to serverUrl", async () => {
        await callWith(providerFor(mcpUrl, strict), {
          aud: ["client-id", "project-id", mcpUrl],
        }).expect(200);
      });
    });

    it("is skipped when audience is set", async () => {
      await callWith(providerFor(mcpUrl, { audience: "project-id" }), {
        aud: ["client-id", "project-id"],
      }).expect(200);
    });

    it("is skipped when resourceIndicator is set", async () => {
      await callWith(
        providerFor(mcpUrl, { resourceIndicator: "https://other.example" }),
        { aud: ["client-id", "project-id", "https://other.example"] },
      ).expect(200);
    });

    it("warns once per provider", async () => {
      const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
      const provider = providerFor(mcpUrl);
      const otherServer = ["client-id", "project-id", "https://other.example"];
      await callWith(provider, { aud: otherServer }).expect(401);
      await callWith(provider, { aud: otherServer }).expect(401);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain("SERVER_URL");
      warn.mockRestore();
    });
  });
});
