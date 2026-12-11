import { describe, expect, it } from "vitest";
import signin, { mainOrigin } from "../src/signin/index.js";

const securityHeaders = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "permissions-policy": "geolocation=(), microphone=(), camera=()",
  "cache-control": "private, no-store",
};

describe("sign-in Worker responses", () => {
  it("puts the main site's security headers on configuration and access refusals", async () => {
    const cases = [
      await signin.fetch(new Request("https://signin.example.test"), {}),
      await signin.fetch(new Request("https://signin.example.test"), { ACCESS_AUD: "audience", SIGNIN_SECRET: "a-long-test-secret-that-is-not-a-real-production-secret" }),
    ];
    expect(cases.map((response) => response.status)).toEqual([503, 401]);
    for (const response of cases) for (const [name, value] of Object.entries(securityHeaders)) expect(response.headers.get(name)).toBe(value);
  });

  it("hands passes to the demo by default, to MAIN_ORIGIN when it is a bare https origin, and refuses anything else", async () => {
    expect(mainOrigin({})).toBe("https://clarity-takehome-demo.enpingsu555.workers.dev");
    expect(mainOrigin({ MAIN_ORIGIN: "https://clarity-takehome-preview.example.workers.dev" })).toBe("https://clarity-takehome-preview.example.workers.dev");
    for (const bad of ["http://clarity.example", "https://clarity.example/path", "javascript:alert(1)", "not a url"]) expect(mainOrigin({ MAIN_ORIGIN: bad }), bad).toBeNull();
    const r = await signin.fetch(new Request("https://signin.example.test"), { ACCESS_AUD: "audience", SIGNIN_SECRET: "a-long-test-secret-that-is-not-a-real-production-secret", MAIN_ORIGIN: "http://plain.example" });
    expect(r.status).toBe(503);
  });
});
