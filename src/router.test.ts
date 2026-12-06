import express from "express";
import request from "supertest";
import { descopeMcpAuthRouter } from "./router.js";
import { DescopeMcpProvider } from "./provider.js";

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
