import assert from "node:assert/strict";
import test from "node:test";

// Session renewal must not share the sign-in limiter: every reload renews the session, and renewals must not lock an
// administrator out of the console. The limiters are production limiters, so the module is loaded in production mode
// (each test file runs in its own process).
process.env.NODE_ENV = "production";
const { default: authRoutes } = await import("../src/routes/authRoutes.js");
const { authLimiter, refreshLimiter } = await import("../src/middleware/security.js");

const handlersFor = (path) => {
  const layer = authRoutes.stack.find((entry) => entry.route?.path === path);
  assert.ok(layer, `route ${path} exists`);
  return layer.route.stack.map((entry) => entry.handle);
};

test("production refresh uses its own, separate limiter", () => {
  assert.notEqual(refreshLimiter, authLimiter);
  assert.ok(handlersFor("/refresh").includes(refreshLimiter));
  assert.ok(!handlersFor("/refresh").includes(authLimiter));
});

test("production sign-in and signup keep the sign-in limiter", () => {
  assert.ok(handlersFor("/login").includes(authLimiter));
  assert.ok(handlersFor("/signup").includes(authLimiter));
});
