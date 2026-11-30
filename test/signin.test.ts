import { describe, expect, it } from "vitest";
import signin from "../src/signin/index.js";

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
});
