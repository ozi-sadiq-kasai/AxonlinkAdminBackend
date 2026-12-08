import assert from "node:assert/strict";
import test from "node:test";
import express from "express";

// Fixture secret only: never a real value. Set before the app is imported so its configuration reads it.
const SECRET = "test-proxy-secret-0123456789abcdef";
process.env.NODE_ENV = "test";
process.env.ADMIN_PROXY_SECRET = SECRET;
delete process.env.ADMIN_PROXY_AUTH_MODE;
const { proxySecretMatches, createProxyGate, PROXY_SECRET_HEADER } = await import("../src/middleware/proxyAuthentication.js");
const { parseProxyAuthMode } = await import("../src/config.js");
const { default: app } = await import("../src/app.js");

const silent = { warn() {} };
const listen = (application) => new Promise((resolve) => {
  const server = application.listen(0, "127.0.0.1", () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
});
const close = (server) => new Promise((resolve) => server.close(resolve));

test("secret comparison accepts only the exact configured value", () => {
  assert.equal(proxySecretMatches(SECRET, SECRET), true);
  assert.equal(proxySecretMatches(undefined, SECRET), false, "missing header");
  assert.equal(proxySecretMatches("", SECRET), false, "empty header");
  assert.equal(proxySecretMatches(`${SECRET}x`, SECRET), false, "longer value");
  assert.equal(proxySecretMatches(SECRET.slice(1), SECRET), false, "shorter value");
  assert.equal(proxySecretMatches(SECRET, ""), false, "unconfigured secret never matches");
});

test("observe is an explicit transition setting; anything else enforces", () => {
  assert.equal(parseProxyAuthMode("observe"), "observe");
  assert.equal(parseProxyAuthMode(" OBSERVE "), "observe");
  assert.equal(parseProxyAuthMode(undefined), "enforce");
  assert.equal(parseProxyAuthMode("off"), "enforce");
  assert.equal(parseProxyAuthMode("disabled"), "enforce");
});

test("gate: a valid secret passes and keeps forwarding headers", () => {
  const gate = createProxyGate(() => ({ secret: SECRET, mode: "enforce" }), silent);
  const req = { method: "GET", path: "/auth/me", headers: { [PROXY_SECRET_HEADER]: SECRET, "x-forwarded-for": "203.0.113.9" }, get: (n) => req.headers[n] };
  let passed = false;
  gate(req, {}, () => { passed = true; });
  assert.equal(passed, true);
  assert.equal(req.headers["x-forwarded-for"], "203.0.113.9");
});

for (const [label, headers] of [["missing", {}], ["invalid", { [PROXY_SECRET_HEADER]: "wrong-secret-value-000000000000" }]]) {
  test(`gate: ${label} secret is refused in enforce mode and forwarding headers are removed`, () => {
    const gate = createProxyGate(() => ({ secret: SECRET, mode: "enforce" }), silent);
    const req = { method: "POST", path: "/login", headers: { ...headers, "x-forwarded-for": "10.0.0.1", "x-real-ip": "10.0.0.1", forwarded: "for=10.0.0.1" }, get: (n) => req.headers[n] };
    let status; let body; let passed = false;
    const res = { status(code) { status = code; return this; }, json(payload) { body = payload; return this; } };
    gate(req, res, () => { passed = true; });
    assert.equal(passed, false);
    assert.equal(status, 403);
    assert.match(body.message, /not permitted/);
    for (const name of ["x-forwarded-for", "x-real-ip", "forwarded"]) assert.equal(req.headers[name], undefined, `${name} removed`);
  });
}

test("gate: observe mode lets an unauthenticated request through, still without forwarding headers", () => {
  const warnings = [];
  const gate = createProxyGate(() => ({ secret: SECRET, mode: "observe" }), { warn: (line) => warnings.push(line) });
  const req = { method: "GET", path: "/dashboard", headers: { "x-forwarded-for": "10.0.0.2" }, get: (n) => req.headers[n] };
  let passed = false;
  gate(req, {}, () => { passed = true; });
  assert.equal(passed, true);
  assert.equal(req.headers["x-forwarded-for"], undefined);
  assert.equal(warnings.length, 1);
  assert.ok(!warnings[0].includes(SECRET), "the log line never contains the secret");
});

test("gate: an unconfigured secret never authenticates anything", () => {
  const gate = createProxyGate(() => ({ secret: "", mode: "enforce" }), silent);
  const req = { method: "GET", path: "/x", headers: {}, get: () => "" };
  let status;
  gate(req, { status(code) { status = code; return this; }, json() { return this; } }, () => {});
  assert.equal(status, 403);
});

test("gate: OPTIONS preflight and the health check are not gated", () => {
  const gate = createProxyGate(() => ({ secret: SECRET, mode: "enforce" }), silent);
  let passed = 0;
  gate({ method: "OPTIONS", path: "/auth/login", headers: {}, get: () => "" }, {}, () => { passed += 1; });
  gate({ method: "GET", path: "/health", headers: {}, get: () => "" }, {}, () => { passed += 1; });
  assert.equal(passed, 2);
});

test("app wiring: health check is open, every other /api route needs the secret", async () => {
  const { server, base } = await listen(app);
  try {
    assert.equal((await fetch(`${base}/api/health`)).status, 200, "Railway health check unchanged");
    assert.equal((await fetch(`${base}/api/auth/me`)).status, 403, "direct access refused");
    assert.equal((await fetch(`${base}/api/auth/me`, { headers: { [PROXY_SECRET_HEADER]: "wrong" } })).status, 403, "invalid secret refused");
    // With the secret, the request reaches requireAdmin, which then refuses it for lacking an access token (401, not 403).
    assert.equal((await fetch(`${base}/api/auth/me`, { headers: { [PROXY_SECRET_HEADER]: SECRET } })).status, 401, "valid secret reaches the route");
  } finally {
    await close(server);
  }
});

test("app wiring: the public account-deletion redirect outside /api is unchanged", async () => {
  const { server, base } = await listen(app);
  try {
    const response = await fetch(`${base}/account-deletion`, { redirect: "manual" });
    assert.equal(response.status, 302);
    assert.match(response.headers.get("location") || "", /account-deletion\?scope=ADMIN/);
  } finally {
    await close(server);
  }
});

test("app wiring: spoofed forwarding headers on a direct request do not change the client address", async () => {
  // Without the secret the gate strips forwarding headers, so Express sees only the socket peer.
  const probe = express();
  probe.set("trust proxy", 2);
  probe.use("/api", createProxyGate(() => ({ secret: SECRET, mode: "observe" }), silent));
  probe.get("/api/ip", (req, res) => res.json({ ip: req.ip }));
  const { server, base } = await listen(probe);
  try {
    const spoofed = await (await fetch(`${base}/api/ip`, { headers: { "x-forwarded-for": "198.51.100.77", "x-real-ip": "198.51.100.77" } })).json();
    const plain = await (await fetch(`${base}/api/ip`)).json();
    assert.equal(spoofed.ip, plain.ip, "spoofed headers are ignored on direct requests");
    assert.notEqual(spoofed.ip, "198.51.100.77");
  } finally {
    await close(server);
  }
});
