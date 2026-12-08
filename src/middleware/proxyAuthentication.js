import { createHash, timingSafeEqual } from "node:crypto";
import { config } from "../config.js";

// Server-to-server header added by the admin console's Vercel proxy. Browsers never receive the secret and must not send it.
export const PROXY_SECRET_HEADER = "x-axonlink-proxy-secret";

// Headers that describe the client's network path. Only a request that proves it came through the trusted proxy may keep them.
const FORWARDING_HEADERS = ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip"];

const digest = (value) => createHash("sha256").update(String(value), "utf8").digest();

// Compares fixed-length digests so the comparison time does not depend on how much of the secret matches.
export function proxySecretMatches(presented, expected) {
  if (typeof presented !== "string" || !presented || typeof expected !== "string" || !expected) return false;
  return timingSafeEqual(digest(presented), digest(expected));
}

// Gate for everything under /api. The proxy secret supplements administrator authentication: it never replaces the
// access token and role checks in requireAdmin and requireRole.
//   - Valid secret: the request is trusted and keeps its forwarding headers.
//   - Anything else: forwarding headers are removed so rate limits key on the direct peer, and the request is refused
//     (enforce) or allowed with a log line (observe, transition only).
// /api/health stays open for the platform health check. OPTIONS is answered by the CORS middleware before this gate.
export function createProxyGate(settings = () => ({ secret: config.proxySecret, mode: config.proxyAuthMode }), log = console) {
  return function requireProxyAuthentication(req, res, next) {
    if (req.method === "OPTIONS") return next();
    if (req.method === "GET" && req.path === "/health") return next();

    const { secret, mode } = settings();
    if (proxySecretMatches(req.get(PROXY_SECRET_HEADER), secret)) return next();

    for (const header of FORWARDING_HEADERS) delete req.headers[header];

    if (mode === "observe") {
      log.warn(`[admin-api] observe: request without a valid proxy secret accepted (${req.method} ${req.path})`);
      return next();
    }
    return res.status(403).json({ message: "Direct access to the administrator API is not permitted." });
  };
}

export const requireProxyAuthentication = createProxyGate();
