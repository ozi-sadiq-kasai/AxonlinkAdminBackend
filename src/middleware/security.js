import cors from "cors";
import rateLimit from "express-rate-limit";
import jwt from "jsonwebtoken";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { isSessionUsable, shouldRecordActivity } from "../services/adminSessionPolicy.js";

export const corsMiddleware = cors({
  origin(origin, callback) {
    if (!origin || config.allowedOrigins.includes(origin)) return callback(null, true);
    const error = new Error("Origin not allowed by CORS.");
    error.statusCode = 403;
    return callback(error);
  },
  credentials: true,
  methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Authorization", "Content-Type", "X-Admin-Bootstrap-Secret"],
});

export function securityHeaders(_req, res, next) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "camera=(), geolocation=(), microphone=()");
  next();
}

const unrestricted = (_req, _res, next) => next();

// Keep local development friction-free. Production still limits authentication
// traffic to protect administrator accounts from automated guessing attacks.
export const authLimiter = config.nodeEnv === "production"
  ? rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false })
  : unrestricted;
// Session renewal is not a sign-in attempt: every page load and token renewal calls it. It has its own generous limit so
// normal use cannot exhaust the sign-in limit above (which exists to slow password guessing).
export const refreshLimiter = config.nodeEnv === "production"
  ? rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: true, legacyHeaders: false })
  : unrestricted;
export const resetLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false });

export async function requireAdmin(req, res, next) {
  try {
    const token = req.headers.authorization?.startsWith("Bearer ")
      ? req.headers.authorization.slice(7)
      : "";
    if (!token) return res.status(401).json({ message: "Authentication required." });

    const payload = jwt.verify(token, config.accessSecret, {
      issuer: "axonlink-admin-api",
      audience: "axonlink-admin-frontend",
    });
    if (payload.type !== "admin-access" || !payload.sid) return res.status(401).json({ message: "Invalid access token." });

    // The access token is only as valid as its session: a revoked, expired or inactive session stops working at once.
    const session = await prisma.adminSession.findUnique({ where: { id: payload.sid } });
    const now = new Date();
    if (!session || session.userId !== payload.sub || !isSessionUsable(session, now)) {
      return res.status(401).json({ message: "Your session has expired. Please sign in again." });
    }

    const admin = await prisma.adminUser.findUnique({ where: { id: payload.sub } });
    if (!admin || admin.status !== "ACTIVE") return res.status(401).json({ message: "Admin account is unavailable." });
    req.admin = admin;

    // Activity is recorded at most once per interval. Only authenticated requests count, never the token refresh alone.
    if (shouldRecordActivity(session, now)) {
      prisma.adminSession.update({ where: { id: session.id }, data: { lastUsedAt: now } }).catch(() => {});
    }
    next();
  } catch (error) {
    return res.status(401).json({ message: "Invalid or expired access token." });
  }
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.admin || !roles.includes(req.admin.role)) return res.status(403).json({ message: "Insufficient permission." });
    next();
  };
}
