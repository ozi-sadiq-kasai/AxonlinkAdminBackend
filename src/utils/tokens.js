import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { config } from "../config.js";

export const hashToken = (value) => crypto.createHash("sha256").update(String(value)).digest("hex");
export const randomToken = () => crypto.randomBytes(32).toString("base64url");
export const randomResetCode = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");

export function signAccessToken(user, sessionId) {
  return jwt.sign({ sub: user.id, sid: sessionId, role: user.role, type: "admin-access" }, config.accessSecret, {
    expiresIn: config.accessTtl,
    issuer: "axonlink-admin-api",
    audience: "axonlink-admin-frontend",
  });
}

// The refresh token expires with its session. Rotation passes the original session's expiry, so the 30-day limit holds.
export function signRefreshToken(user, sessionId, expiresAt = new Date(Date.now() + config.refreshDays * 24 * 60 * 60 * 1000)) {
  return jwt.sign({ sub: user.id, sid: sessionId, type: "admin-refresh" }, config.refreshSecret, {
    expiresIn: Math.max(1, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000)),
    issuer: "axonlink-admin-api",
    audience: "axonlink-admin-frontend",
  });
}

export function verifyRefreshToken(token) {
  return jwt.verify(token, config.refreshSecret, {
    issuer: "axonlink-admin-api",
    audience: "axonlink-admin-frontend",
  });
}

export function signPasswordResetToken(user, resetCodeId) {
  return jwt.sign({ sub: user.id, rid: resetCodeId, type: "admin-password-reset" }, config.resetSecret, {
    expiresIn: "10m",
    issuer: "axonlink-admin-api",
    audience: "axonlink-admin-frontend",
  });
}

export function verifyPasswordResetToken(token) {
  return jwt.verify(token, config.resetSecret, {
    issuer: "axonlink-admin-api",
    audience: "axonlink-admin-frontend",
  });
}
