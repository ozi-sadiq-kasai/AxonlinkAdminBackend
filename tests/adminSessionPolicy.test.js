import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import jwt from "jsonwebtoken";
import { config } from "../src/config.js";
import { prisma } from "../src/prisma.js";
import { isSessionUsable, shouldRecordActivity, SESSION_INACTIVITY_MS, SESSION_ACTIVITY_WRITE_INTERVAL_MS } from "../src/services/adminSessionPolicy.js";
import { requireAdmin } from "../src/middleware/security.js";
import { refresh } from "../src/controllers/authController.js";
import { signAccessToken, hashToken, signRefreshToken } from "../src/utils/tokens.js";
import { parseCookies } from "../src/utils/cookies.js";

const DAY = 24 * 60 * 60 * 1000;
// The real clock: the middleware and controllers read the current time, so fixtures are built relative to it.
const NOW = new Date();
const ago = (ms) => new Date(NOW.getTime() - ms);
const later = (ms) => new Date(NOW.getTime() + ms);

// Stubs replace Prisma methods for the duration of one test and are restored afterwards.
function stub(t, target, key, implementation) {
  const original = target[key];
  target[key] = implementation;
  t.after(() => { target[key] = original; });
}

function response() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    cookies: [],
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    cookie(name, value, options) { this.cookies.push({ name, value, options }); return this; },
    clearCookie() { return this; },
    end() { return this; },
  };
}

const admin = { id: "admin-1", email: "admin@example.test", role: "SUPER_ADMIN", status: "ACTIVE" };

function session(overrides = {}) {
  return {
    id: "session-1",
    userId: admin.id,
    tokenHash: "unused",
    expiresAt: later(10 * DAY),
    revokedAt: null,
    lastUsedAt: ago(60 * 1000),
    createdAt: ago(60 * 1000),
    user: admin,
    ...overrides,
  };
}

test("a fresh, unrevoked session within both limits is usable", () => {
  assert.equal(isSessionUsable(session(), NOW), true);
});

test("revoked sessions are never usable", () => {
  assert.equal(isSessionUsable(session({ revokedAt: ago(1000) }), NOW), false);
});

test("sessions past the 30-day absolute expiry are never usable, even when recently active", () => {
  assert.equal(isSessionUsable(session({ expiresAt: ago(1000), lastUsedAt: NOW }), NOW), false);
});

test("the 24-hour inactivity limit is enforced at its boundary", () => {
  assert.equal(isSessionUsable(session({ lastUsedAt: ago(SESSION_INACTIVITY_MS - 1000) }), NOW), true);
  assert.equal(isSessionUsable(session({ lastUsedAt: ago(SESSION_INACTIVITY_MS) }), NOW), false);
  assert.equal(isSessionUsable(session({ lastUsedAt: ago(SESSION_INACTIVITY_MS + DAY) }), NOW), false);
});

test("a session created before lastUsedAt existed is judged by createdAt, so the migration never extends it", () => {
  assert.equal(isSessionUsable(session({ lastUsedAt: null, createdAt: ago(SESSION_INACTIVITY_MS + 1000) }), NOW), false);
  assert.equal(isSessionUsable(session({ lastUsedAt: null, createdAt: ago(1000) }), NOW), true);
});

test("activity is recorded at most once per write interval", () => {
  assert.equal(shouldRecordActivity(session({ lastUsedAt: ago(SESSION_ACTIVITY_WRITE_INTERVAL_MS - 1000) }), NOW), false);
  assert.equal(shouldRecordActivity(session({ lastUsedAt: ago(SESSION_ACTIVITY_WRITE_INTERVAL_MS) }), NOW), true);
});

test("a protected request with a valid session is accepted and records activity only when the interval has passed", async (t) => {
  const updates = [];
  stub(t, prisma.adminSession, "findUnique", async () => session({ lastUsedAt: ago(SESSION_ACTIVITY_WRITE_INTERVAL_MS + 1000) }));
  stub(t, prisma.adminSession, "update", async (args) => { updates.push(args); return {}; });
  stub(t, prisma.adminUser, "findUnique", async () => admin);
  const token = signAccessToken(admin, "session-1");
  const req = { headers: { authorization: `Bearer ${token}` } };
  const res = response();
  let nextCalled = false;
  await requireAdmin(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].where.id, "session-1");
});

test("an access token whose session has gone inactive is rejected, even before the token expires", async (t) => {
  stub(t, prisma.adminSession, "findUnique", async () => session({ lastUsedAt: ago(SESSION_INACTIVITY_MS + 1000) }));
  stub(t, prisma.adminUser, "findUnique", async () => admin);
  const token = signAccessToken(admin, "session-1");
  const res = response();
  await requireAdmin({ headers: { authorization: `Bearer ${token}` } }, res, () => assert.fail("must not reach the route"));
  assert.equal(res.statusCode, 401);
});

test("a revoked session cannot be used with a still-valid access token", async (t) => {
  stub(t, prisma.adminSession, "findUnique", async () => session({ revokedAt: ago(1000) }));
  stub(t, prisma.adminUser, "findUnique", async () => admin);
  const token = signAccessToken(admin, "session-1");
  const res = response();
  await requireAdmin({ headers: { authorization: `Bearer ${token}` } }, res, () => assert.fail("must not reach the route"));
  assert.equal(res.statusCode, 401);
});

test("an access token without a session identifier is rejected", async (t) => {
  stub(t, prisma.adminUser, "findUnique", async () => admin);
  const legacy = jwt.sign({ sub: admin.id, role: admin.role, type: "admin-access" }, config.accessSecret, {
    expiresIn: "15m", issuer: "axonlink-admin-api", audience: "axonlink-admin-frontend",
  });
  const res = response();
  await requireAdmin({ headers: { authorization: `Bearer ${legacy}` } }, res, () => assert.fail("must not reach the route"));
  assert.equal(res.statusCode, 401);
});

test("a disabled administrator cannot use a session that is otherwise valid", async (t) => {
  stub(t, prisma.adminSession, "findUnique", async () => session());
  stub(t, prisma.adminUser, "findUnique", async () => ({ ...admin, status: "SUSPENDED" }));
  const token = signAccessToken(admin, "session-1");
  const res = response();
  await requireAdmin({ headers: { authorization: `Bearer ${token}` } }, res, () => assert.fail("must not reach the route"));
  assert.equal(res.statusCode, 401);
});

function refreshRequest({ origin, token }) {
  const headers = { cookie: `axonlink_admin_refresh=${token}` };
  // Callers pass origin explicitly: null means "no Origin header", which must be refused.
  if (origin !== null) headers.origin = origin ?? config.allowedOrigins[0];
  return { headers, get: (name) => headers[name.toLowerCase()], ip: "127.0.0.1" };
}

test("renewal keeps the original absolute expiry and rotates the session", async (t) => {
  const originalExpiry = later(5 * DAY);
  const current = session({ expiresAt: originalExpiry, lastUsedAt: ago(60 * 1000) });
  const token = signRefreshToken(admin, current.id, originalExpiry);
  current.tokenHash = hashToken(token);
  const created = [];
  const revoked = [];
  stub(t, prisma.adminSession, "findUnique", async () => current);
  stub(t, prisma.adminSession, "update", async (args) => { revoked.push(args); return {}; });
  stub(t, prisma.adminSession, "create", async (args) => { created.push(args.data); return args.data; });
  const res = response();
  await refresh(refreshRequest({ token }), res, () => {});
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(created.length, 1);
  assert.equal(new Date(created[0].expiresAt).getTime(), originalExpiry.getTime(), "the absolute expiry is carried forward, not reset");
  assert.equal(revoked[0].data.revokedAt instanceof Date, true, "the previous session is revoked");
  assert.ok(res.cookies[0].options.maxAge <= 5 * DAY + 1000, "the cookie is no longer than the session");
});

test("renewal of a session that has been inactive for 24 hours is refused and the session is revoked", async (t) => {
  const current = session({ lastUsedAt: ago(SESSION_INACTIVITY_MS + 1000) });
  const token = signRefreshToken(admin, current.id, current.expiresAt);
  current.tokenHash = hashToken(token);
  const revoked = [];
  const created = [];
  stub(t, prisma.adminSession, "findUnique", async () => current);
  stub(t, prisma.adminSession, "updateMany", async (args) => { revoked.push(args); return {}; });
  stub(t, prisma.adminSession, "create", async (args) => { created.push(args.data); return args.data; });
  const res = response();
  await refresh(refreshRequest({ token }), res, () => {});
  assert.equal(res.statusCode, 401);
  assert.equal(created.length, 0, "no new session is issued");
  assert.equal(revoked.length, 1, "the inactive session is revoked");
});

test("renewal from an untrusted or missing origin is refused before any session is touched", async (t) => {
  const current = session();
  const token = signRefreshToken(admin, current.id, current.expiresAt);
  let touched = false;
  stub(t, prisma.adminSession, "findUnique", async () => { touched = true; return current; });
  for (const origin of [null, "https://evil.example.test"]) {
    const res = response();
    await refresh(refreshRequest({ origin, token }), res, () => {});
    assert.equal(res.statusCode, 403);
  }
  assert.equal(touched, false);
});

test("the access-token and refresh-token checks use separate secrets, so one cannot stand in for the other", () => {
  const user = admin;
  const access = signAccessToken(user, "session-1");
  assert.throws(() => jwt.verify(access, config.refreshSecret));
  const refreshToken = signRefreshToken(user, "session-1");
  assert.throws(() => jwt.verify(refreshToken, config.accessSecret));
  assert.equal(parseCookies("a=1; axonlink_admin_refresh=abc").axonlink_admin_refresh, "abc");
});

test("the migration adds only the nullable lastUsedAt column and the schema declares it", () => {
  const migration = fs.readFileSync(new URL("../prisma/migrations/20260808120000_admin_session_last_used/migration.sql", import.meta.url), "utf8");
  assert.match(migration, /ALTER TABLE "AdminSession" ADD COLUMN "lastUsedAt" TIMESTAMP\(3\);/);
  assert.doesNotMatch(migration, /NOT NULL|DROP|DEFAULT/i, "existing rows keep NULL and no existing data is rewritten");
  const schema = fs.readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
  assert.match(schema, /lastUsedAt\s+DateTime\?/);
});
