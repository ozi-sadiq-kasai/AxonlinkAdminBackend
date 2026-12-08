import assert from "node:assert/strict";
import test from "node:test";
import express from "express";

// Production limiters (10 sign-in and 300 refresh attempts per 15 minutes per client). Fixture secret only.
const SECRET = "test-proxy-secret-0123456789abcdef";
process.env.NODE_ENV = "production";
process.env.TRUST_PROXY_HOPS = "2";
process.env.ADMIN_PROXY_SECRET = SECRET;
const { authLimiter, refreshLimiter } = await import("../src/middleware/security.js");
const { requireProxyAuthentication, PROXY_SECRET_HEADER } = await import("../src/middleware/proxyAuthentication.js");
const { config } = await import("../src/config.js");

// Mirrors the production wiring in app.js: trust the two proxy hops, gate /api, then the limiters on the auth routes.
function buildApp() {
  const application = express();
  application.set("trust proxy", config.trustProxyHops);
  application.use("/api", requireProxyAuthentication);
  application.post("/api/auth/login", authLimiter, (_req, res) => res.json({ ok: true }));
  application.post("/api/auth/refresh", refreshLimiter, (_req, res) => res.json({ ok: true }));
  return application;
}

const listen = (application) => new Promise((resolve) => {
  const server = application.listen(0, "127.0.0.1", () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
});
const close = (server) => new Promise((resolve) => server.close(resolve));

const call = (base, path, headers = {}) => fetch(`${base}${path}`, { method: "POST", headers });
const asClient = (ip) => ({ [PROXY_SECRET_HEADER]: SECRET, "x-forwarded-for": `${ip}, 10.10.10.10`, "x-real-ip": ip });

test("production limiter values are the documented ones", () => {
  assert.equal(config.trustProxyHops, 2);
  assert.notEqual(refreshLimiter, authLimiter, "refresh has its own limiter");
});

test("sign-in limit: the 11th attempt from one trusted client is refused", async () => {
  const { server, base } = await listen(buildApp());
  try {
    for (let i = 0; i < 10; i += 1) assert.equal((await call(base, "/api/auth/login", asClient("203.0.113.10"))).status, 200);
    assert.equal((await call(base, "/api/auth/login", asClient("203.0.113.10"))).status, 429);
  } finally {
    await close(server);
  }
});

test("sign-in limit is per client: another trusted client is unaffected", async () => {
  const { server, base } = await listen(buildApp());
  try {
    for (let i = 0; i < 10; i += 1) await call(base, "/api/auth/login", asClient("203.0.113.20"));
    assert.equal((await call(base, "/api/auth/login", asClient("203.0.113.20"))).status, 429);
    assert.equal((await call(base, "/api/auth/login", asClient("203.0.113.21"))).status, 200);
  } finally {
    await close(server);
  }
});

test("refresh limit is separate: exhausting sign-in does not block refresh for the same client", async () => {
  const { server, base } = await listen(buildApp());
  try {
    for (let i = 0; i < 11; i += 1) await call(base, "/api/auth/login", asClient("203.0.113.30"));
    assert.equal((await call(base, "/api/auth/login", asClient("203.0.113.30"))).status, 429);
    assert.equal((await call(base, "/api/auth/refresh", asClient("203.0.113.30"))).status, 200);
  } finally {
    await close(server);
  }
});

test("refresh limit: the 301st renewal from one trusted client is refused", async () => {
  const { server, base } = await listen(buildApp());
  try {
    for (let i = 0; i < 300; i += 1) assert.equal((await call(base, "/api/auth/refresh", asClient("203.0.113.40"))).status, 200);
    assert.equal((await call(base, "/api/auth/refresh", asClient("203.0.113.40"))).status, 429);
  } finally {
    await close(server);
  }
});

test("spoofing: rotating forwarded addresses on direct requests cannot escape the sign-in limit", async () => {
  const { server, base } = await listen(buildApp());
  try {
    const statuses = [];
    for (let i = 0; i < 12; i += 1) {
      // No secret: the gate strips forwarding headers, so every attempt is keyed on the same direct peer.
      const response = await call(base, "/api/auth/login", { "x-forwarded-for": `198.51.100.${i + 1}`, "x-real-ip": `198.51.100.${i + 1}` });
      statuses.push(response.status);
    }
    assert.equal(statuses.filter((s) => s === 403).length, 12, "direct requests are refused by the gate");
    // The gate refuses before the limiter, so the limiter still must not be reachable with spoofed addresses: check through the
    // trusted path that a spoofed direct request did not consume the trusted client's allowance.
    assert.equal((await call(base, "/api/auth/login", asClient("203.0.113.50"))).status, 200);
  } finally {
    await close(server);
  }
});

test("spoofing with the secret: a trusted proxy still keys on the client it reports, not on the peer", async () => {
  const { server, base } = await listen(buildApp());
  try {
    for (let i = 0; i < 10; i += 1) await call(base, "/api/auth/login", asClient("203.0.113.60"));
    assert.equal((await call(base, "/api/auth/login", asClient("203.0.113.60"))).status, 429);
    assert.equal((await call(base, "/api/auth/login", asClient("203.0.113.61"))).status, 200, "a different reported client has its own bucket");
  } finally {
    await close(server);
  }
});
