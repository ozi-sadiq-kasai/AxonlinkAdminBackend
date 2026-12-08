import crypto from "node:crypto";
import bcrypt from "bcrypt";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { hashToken, signAccessToken, signRefreshToken } from "../utils/tokens.js";
import { publicAdmin } from "../utils/validation.js";

export function refreshCookieOptions(maxAgeMs = config.refreshDays * 24 * 60 * 60 * 1000) {
  return {
    httpOnly: true,
    secure: config.nodeEnv === "production",
    sameSite: config.nodeEnv === "production" ? "none" : "lax",
    maxAge: Math.max(0, maxAgeMs),
    path: "/api/auth",
  };
}

// expiresAt defaults to 30 days from now. Refresh rotation passes the original session's expiresAt, so renewal never extends
// the absolute lifetime. lastUsedAt starts at creation, which is itself legitimate authenticated activity.
export async function createAuthenticatedSession(user, req, { expiresAt = new Date(Date.now() + config.refreshDays * 24 * 60 * 60 * 1000) } = {}) {
  const sessionId = crypto.randomUUID();
  const refreshToken = signRefreshToken(user, sessionId, expiresAt);

  await prisma.adminSession.create({
    data: {
      id: sessionId,
      userId: user.id,
      tokenHash: hashToken(refreshToken),
      expiresAt,
      lastUsedAt: new Date(),
      userAgent: req.get("user-agent")?.slice(0, 500),
      ipAddress: req.ip,
    },
  });

  return {
    refreshToken,
    expiresAt,
    payload: { accessToken: signAccessToken(user, sessionId), admin: publicAdmin(user) },
  };
}

export async function audit(req, action, metadata = undefined, targetId = undefined) {
  await prisma.adminAuditLog.create({
    data: {
      adminId: req.admin?.id,
      action,
      targetType: targetId ? "AdminUser" : undefined,
      targetId,
      metadata,
      ipAddress: req.ip,
      userAgent: req.get("user-agent")?.slice(0, 500),
    },
  }).catch(() => {});
}

export function secureEqual(left, right) {
  const first = Buffer.from(String(left || ""));
  const second = Buffer.from(String(right || ""));
  return first.length === second.length && crypto.timingSafeEqual(first, second);
}

export async function hashPassword(password) {
  return bcrypt.hash(password, 12);
}
