import express from "express";
import request from "supertest";
import { descopeMcpAuthRouter } from "./router.js";
import { DescopeMcpProvider } from "./provider.js";
import { defineTool } from "./utils.js";
import { jest } from "@jest/globals";

describe("descopeMcpAuthRouter", () => {
  let app: express.Application;
  let provider: DescopeMcpProvider;

  beforeEach(() => {
    app = express();
    provider = new DescopeMcpProvider({
      projectId: "test-project",
      managementKey: "test-key",
      serverUrl: "https://test.example.com",
    });
    app.use(descopeMcpAuthRouter(undefined, provider));
  });

  describe("authorize endpoint", () => {
    it("should be disabled by default", async () => {
      const response = await request(app).get("/authorize").query({
        response_type: "code",
        client_id: "test-client",
        redirect_uri: "https://test.example.com/callback",
        scope: "openid profile",
      });

      expect(response.status).toBe(404); // Not found because disabled by default
    });

    it("should work when explicitly enabled", async () => {
      const enabledApp = express();
      const enabledProvider = new DescopeMcpProvider({
        projectId: "test-project",
        managementKey: "test-key",
        serverUrl: "https://test.example.com",
        authorizationServerOptions: {
          isDisabled: false,
          enableAuthorizeEndpoint: true,
        },
      });
      enabledApp.use(descopeMcpAuthRouter(undefined, enabledProvider));

      const response = await request(enabledApp).get("/authorize").query({
        response_type: "code",
        client_id: "test-client",
        redirect_uri: "https://test.example.com/callback",
        scope: "openid profile",
      });

      expect(response.status).toBe(302); // Should redirect to Descope's authorization page
    });
  });

  describe("metadata endpoints", () => {
    it("should not serve OAuth server metadata by default", async () => {
      const response = await request(app).get(
        "/.well-known/oauth-authorization-server",
      );

      expect(response.status).toBe(404);
    });

    it("should advertise only the mounted Authorization Server endpoints", async () => {
      const cases = [
        { enableAuthorizeEndpoint: false, authorize: false, register: true },
        {
          enableDynamicClientRegistration: false,
          authorize: true,
          register: false,
        },
      ];
      for (const { authorize, register, ...options } of cases) {
        const asApp = express();
        asApp.use(
          descopeMcpAuthRouter(
            undefined,
            new DescopeMcpProvider({
              projectId: "test-project",
              managementKey: "test-key",
              serverUrl: "https://test.example.com",
              authorizationServerOptions: { isDisabled: false, ...options },
            }),
          ),
        );

        const metadata = await request(asApp).get(
          "/.well-known/oauth-authorization-server",
        );
        expect(metadata.body.authorization_endpoint).toBe(
          authorize
            ? "https://test.example.com/authorize"
            : "https://api.descope.com/oauth2/v1/apps/authorize",
        );
        expect("registration_endpoint" in metadata.body).toBe(register);
        expect((await request(asApp).get("/authorize")).status !== 404).toBe(
          authorize,
        );
      }
    });

    it("should return OAuth server metadata when the Authorization Server is enabled", async () => {
      const asApp = express();
      asApp.use(
        descopeMcpAuthRouter(
          undefined,
          new DescopeMcpProvider({
            projectId: "test-project",
            managementKey: "test-key",
            serverUrl: "https://test.example.com",
            authorizationServerOptions: { isDisabled: false },
          }),
        ),
      );
      const response = await request(asApp).get(
        "/.well-known/oauth-authorization-server",
      );

      expect(response.status).toBe(200);
      expect(response.body.issuer).toBe("https://api.descope.com/test-project");
      expect(response.body).toHaveProperty("authorization_endpoint");
      expect(response.body).toHaveProperty("token_endpoint");
      expect(response.body).toHaveProperty("revocation_endpoint");
      expect(response.body).toHaveProperty("scopes_supported");
      expect(response.body).toHaveProperty("response_types_supported");
    });

    it("should return protected resource metadata", async () => {
      const response = await request(app).get(
        "/.well-known/oauth-protected-resource",
      );

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty("resource");
      expect(response.body).toHaveProperty("authorization_servers");
      expect(response.body).toHaveProperty("scopes_supported");
      expect(response.body).toHaveProperty("bearer_methods_supported");
      expect(response.body.resource).toBe("https://test.example.com");
      expect(response.body.authorization_servers).toEqual([
        "https://api.descope.com/test-project",
        "https://api.descope.com/v1/apps/test-project",
      ]);
    });
  });

  describe("tool scopes", () => {
    const scopedTool = defineTool({
      name: "scoped_x",
      scopes: ["x"],
      handler: async () => ({ content: [{ type: "text", text: "ok" }] }),
    });
    const otherScopedTool = defineTool({
      name: "scoped_z",
      scopes: ["z"],
      handler: async () => ({ content: [{ type: "text", text: "ok" }] }),
    });
    const openidTool = defineTool({
      name: "openid_only",
      scopes: ["openid"],
      handler: async () => ({ content: [{ type: "text", text: "ok" }] }),
    });
    const openidAndXTool = defineTool({
      name: "openid_and_x",
      scopes: ["openid", "x"],
      handler: async () => ({ content: [{ type: "text", text: "ok" }] }),
    });

    function appWithToken(scope: string, parseJson = true) {
      const toolProvider = new DescopeMcpProvider({
        projectId: "test-project",
        serverUrl: "https://test.example.com/mcp",
      });
      Object.assign(toolProvider.descope, {
        validateSession: jest.fn(async () => ({
          jwt: "valid-token",
          token: {
            azp: "client-id",
            token_type: "access_token",
            aud: ["client-id", "project-id", "https://test.example.com/mcp"],
            scope,
          },
        })),
      });
      const toolApp = express();
      if (parseJson) toolApp.use(express.json());
      toolApp.use(
        descopeMcpAuthRouter((server) => {
          scopedTool(server);
          otherScopedTool(server);
          openidTool(server);
          openidAndXTool(server);
        }, toolProvider),
      );
      return toolApp;
    }

    function mcp(app: express.Application, body: unknown) {
      return request(app)
        .post("/mcp")
        .set("Authorization", "Bearer valid-token")
        .set("Accept", "application/json, text/event-stream")
        .send(body as object);
    }

    const callScopedTool = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "scoped_x", arguments: {} },
    };

    it("answers 403 with a scope challenge when the token lacks the tool's scope", async () => {
      const response = await mcp(appWithToken("y"), callScopedTool).expect(403);

      const wwwAuth = response.headers["www-authenticate"];
      expect(wwwAuth).toContain('error="insufficient_scope"');
      expect(wwwAuth).toContain('scope="y x"');
      expect(wwwAuth).toContain(
        'resource_metadata="https://test.example.com/.well-known/oauth-protected-resource/mcp"',
      );
    });

    it("answers one 403 with every scope a batch is missing", async () => {
      const response = await mcp(appWithToken("y"), [
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
        callScopedTool,
        {
          ...callScopedTool,
          id: 4,
          params: { name: "scoped_z", arguments: {} },
        },
      ]).expect(403);
      expect(response.headers["www-authenticate"]).toContain('scope="y x z"');
    });

    it("leaves an openid-only tool to its own check, as before", async () => {
      const response = await mcp(appWithToken("y"), {
        ...callScopedTool,
        params: { name: "openid_only", arguments: {} },
      }).expect(200);
      expect(response.text).toContain('"isError":true');
    });

    it("challenges the other scopes of a tool that also needs openid", async () => {
      const response = await mcp(appWithToken("y"), {
        ...callScopedTool,
        params: { name: "openid_and_x", arguments: {} },
      }).expect(403);
      expect(response.headers["www-authenticate"]).toContain('scope="y x"');
    });

    it("does not challenge a notification-shaped tools/call", async () => {
      const response = await mcp(appWithToken("y"), {
        jsonrpc: "2.0",
        method: "tools/call",
        params: { name: "scoped_x", arguments: {} },
      });
      expect(response.status).not.toBe(403);
    });

    it("keeps the tool scope helpers out of the package exports", async () => {
      const pkg = await import("./index.js");
      expect(pkg).not.toHaveProperty("recordToolScopes");
      expect(pkg).not.toHaveProperty("getToolScopes");
    });

    it("runs the tool when the token has its scope", async () => {
      const response = await mcp(appWithToken("x"), callScopedTool).expect(200);
      expect(response.text).not.toContain('"isError":true');
    });

    it("advertises the tool scopes in scopes_supported", async () => {
      const response = await request(appWithToken("y"))
        .get("/.well-known/oauth-protected-resource")
        .expect(200);
      expect(response.body.scopes_supported).toContain("x");
    });

    it("still serves metadata when collecting tool scopes throws", async () => {
      const throwingApp = express();
      throwingApp.use(
        descopeMcpAuthRouter(
          () => {
            throw new Error("needs a request");
          },
          new DescopeMcpProvider({
            projectId: "test-project",
            serverUrl: "https://test.example.com/mcp",
          }),
        ),
      );
      const response = await request(throwingApp)
        .get("/.well-known/oauth-protected-resource")
        .expect(200);
      expect(response.body.scopes_supported).toContain("openid");
    });

    it("survives an async tool registration that rejects at startup", async () => {
      const unhandled = jest.fn();
      process.on("unhandledRejection", unhandled);
      try {
        const asyncApp = express();
        asyncApp.use(
          descopeMcpAuthRouter(
            (async () => {
              throw new Error("needs a request");
            }) as unknown as () => void,
            new DescopeMcpProvider({
              projectId: "test-project",
              serverUrl: "https://test.example.com/mcp",
            }),
          ),
        );
        await new Promise((resolve) => setImmediate(resolve));

        expect(unhandled).not.toHaveBeenCalled();
        await request(asyncApp)
          .get("/.well-known/oauth-protected-resource")
          .expect(200);
      } finally {
        process.off("unhandledRejection", unhandled);
      }
    });

    it("answers 500 when an async tool registration rejects on a request", async () => {
      const unhandled = jest.fn();
      process.on("unhandledRejection", unhandled);
      try {
        const asyncProvider = new DescopeMcpProvider({
          projectId: "test-project",
          serverUrl: "https://test.example.com/mcp",
        });
        Object.assign(asyncProvider.descope, {
          validateSession: jest.fn(async () => ({
            jwt: "valid-token",
            token: {
              azp: "client-id",
              token_type: "access_token",
              aud: ["client-id", "project-id", "https://test.example.com/mcp"],
              scope: "x",
            },
          })),
        });
        const asyncApp = express();
        asyncApp.use(express.json());
        asyncApp.use(
          descopeMcpAuthRouter(
            (async () => {
              throw new Error("registration failed");
            }) as unknown as () => void,
            asyncProvider,
          ),
        );

        await mcp(asyncApp, callScopedTool).expect(500);
        await new Promise((resolve) => setImmediate(resolve));
        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        process.off("unhandledRejection", unhandled);
      }
    });

    it("challenges a tool registered after an await", async () => {
      const asyncProvider = new DescopeMcpProvider({
        projectId: "test-project",
        serverUrl: "https://test.example.com/mcp",
      });
      Object.assign(asyncProvider.descope, {
        validateSession: jest.fn(async () => ({
          jwt: "valid-token",
          token: {
            azp: "client-id",
            token_type: "access_token",
            aud: ["client-id", "project-id", "https://test.example.com/mcp"],
            scope: "y",
          },
        })),
      });
      const asyncApp = express();
      asyncApp.use(express.json());
      asyncApp.use(
        descopeMcpAuthRouter(
          (async (server: Parameters<typeof scopedTool>[0]) => {
            await Promise.resolve();
            scopedTool(server);
          }) as unknown as () => void,
          asyncProvider,
        ),
      );

      await mcp(asyncApp, callScopedTool).expect(403);
    });

    it("warns once when the body is not parsed", async () => {
      const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
      const app = appWithToken("y", false);
      await mcp(app, callScopedTool);
      await mcp(app, callScopedTool);
      expect(
        warn.mock.calls.filter(([message]) =>
          String(message).includes("express.json()"),
        ),
      ).toHaveLength(1);
      warn.mockRestore();
    });

    it.each([
      ["y", "openid_only", true],
      ["y", "openid_and_x", false],
      ["x", "openid_and_x", true],
    ])(
      "with scope %s, tools/list shows %s: %s (openid is not checked)",
      async (scope, tool, listed) => {
        const response = await mcp(appWithToken(scope), {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/list",
        }).expect(200);
        expect(response.text.includes(`"${tool}"`)).toBe(listed);
      },
    );

    it.each([
      ["y", false],
      ["x", true],
    ])(
      "with scope %s, tools/list shows scoped_x: %s",
      async (scope, listed) => {
        const response = await mcp(appWithToken(scope), {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/list",
        }).expect(200);
        expect(response.text.includes("scoped_x")).toBe(listed);
      },
    );
  });

  describe("path-aware protected resource metadata", () => {
    it.each(["https://test.example.com/mcp", "https://test.example.com/mcp/"])(
      "serves the same document at both well-known URLs for %s",
      async (serverUrl) => {
        const mcpApp = express();
        mcpApp.use(
          descopeMcpAuthRouter(
            undefined,
            new DescopeMcpProvider({ projectId: "test-project", serverUrl }),
          ),
        );

        const root = await request(mcpApp)
          .get("/.well-known/oauth-protected-resource")
          .expect(200);
        const pathAware = await request(mcpApp)
          .get("/.well-known/oauth-protected-resource/mcp")
          .expect(200);
        expect(pathAware.body).toEqual(root.body);
      },
    );
  });

  describe("register endpoint", () => {
    it("should be disabled by default", async () => {
      const response = await request(app)
        .post("/register")
        .send({
          client_name: "Test Client",
          redirect_uris: ["https://test.example.com/callback"],
        });

      expect(response.status).toBe(404); // Not found because disabled by default
    });

    it("should work when explicitly enabled", async () => {
      const enabledApp = express();
      const enabledProvider = new DescopeMcpProvider({
        projectId: "test-project",
        managementKey: "test-key",
        serverUrl: "https://test.example.com",
        authorizationServerOptions: {
          isDisabled: false,
          enableDynamicClientRegistration: true,
        },
      });
      enabledApp.use(descopeMcpAuthRouter(undefined, enabledProvider));

      // Note: This test will fail without proper mocking of the Descope API
      // but it tests that the endpoint is accessible when enabled
      const response = await request(enabledApp)
        .post("/register")
        .send({
          client_name: "Test Client",
          redirect_uris: ["https://test.example.com/callback"],
        });

      expect(response.status).not.toBe(404); // Should not be 404 when enabled
    });
  });
});
