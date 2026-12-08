export const requiredInProduction = [
  "DATABASE_URL",
  "ACCESS_TOKEN_SECRET",
  "REFRESH_TOKEN_SECRET",
  "RESET_TOKEN_SECRET",
  "CORS_ALLOWED_ORIGINS",
  "ADMIN_FRONTEND_URL",
  "AXONLINK_APP_API_URL",
  "AXONLINK_SERVICE_SECRET",
  "ADMIN_PROXY_SECRET",
];

export const DEVELOPMENT_PROXY_SECRET = "development-admin-proxy-secret-change-me";
const MIN_PROXY_SECRET_LENGTH = 32;

// Transition control for the browser-facing API gate. "enforce" (the default, and the only value production should keep)
// rejects every /api request that lacks the server-to-server proxy secret. "observe" lets such requests through while the
// previously deployed frontend, which calls this API directly, is replaced. Any other value falls back to "enforce".
export function parseProxyAuthMode(value) {
  return String(value || "").trim().toLowerCase() === "observe" ? "observe" : "enforce";
}

export function inspectConfiguration(environment = process.env) {
  const missing = requiredInProduction.filter((name) => !environment[name]?.trim());
  const provider = (environment.EMAIL_PROVIDER || "smtp").trim().toLowerCase();
  const emailVariables = provider === "resend"
    ? ["RESEND_API_KEY", "EMAIL_FROM"]
    : ["SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD"];
  if (!["resend", "smtp"].includes(provider)) missing.push("EMAIL_PROVIDER (use resend or smtp)");
  missing.push(...emailVariables.filter((name) => !environment[name]?.trim()));
  return missing;
}

export function assertConfiguration() {
  if (process.env.NODE_ENV !== "production") return;

  const missing = inspectConfiguration(process.env);
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
  }
  const proxySecret = process.env.ADMIN_PROXY_SECRET.trim();
  if (proxySecret === DEVELOPMENT_PROXY_SECRET || proxySecret.length < MIN_PROXY_SECRET_LENGTH) {
    throw new Error(`ADMIN_PROXY_SECRET must be a unique value of at least ${MIN_PROXY_SECRET_LENGTH} characters.`);
  }
}

export function parseTrustProxyHops(value) {
  if (value === undefined || value === "") return 1;
  const hops = Number(value);
  return Number.isInteger(hops) && hops >= 0 && hops <= 5 ? hops : 1;
}

export const config = {
  nodeEnv: process.env.NODE_ENV || "development",
  port: Number(process.env.PORT || 5040),
  // Trusted reverse-proxy hops in front of this API. Development runs behind the console's same-origin proxy, so it is set to 2
  // (proxy and platform edge); otherwise every administrator would share one client address for rate limits. Invalid values use 1.
  trustProxyHops: parseTrustProxyHops(process.env.TRUST_PROXY_HOPS),
  allowedOrigins: (process.env.CORS_ALLOWED_ORIGINS || "http://localhost:5173")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  accessSecret: process.env.ACCESS_TOKEN_SECRET || "development-access-token-secret-change-me",
  refreshSecret: process.env.REFRESH_TOKEN_SECRET || "development-refresh-token-secret-change-me",
  resetSecret: process.env.RESET_TOKEN_SECRET || "development-reset-token-secret-change-me",
  accessTtl: process.env.ACCESS_TOKEN_TTL || "15m",
  refreshDays: Number(process.env.REFRESH_TOKEN_DAYS || 30),
  resetCodeMinutes: Number(process.env.RESET_CODE_MINUTES || 10),
  bootstrapSecret: process.env.ADMIN_BOOTSTRAP_SECRET || "",
  frontendUrl: (process.env.ADMIN_FRONTEND_URL || "http://localhost:5173").replace(/\/$/, ""),
  appApiUrl: (process.env.AXONLINK_APP_API_URL || "http://localhost:5030").replace(/\/$/, ""),
  appServiceSecret: process.env.AXONLINK_SERVICE_SECRET || (process.env.NODE_ENV === "production" ? "" : "development-admin-service-secret-change-me"),
  // Server-to-server secret shared only with the admin console's Vercel proxy (and the local Vite proxy). Never a VITE_ value.
  proxySecret: (process.env.ADMIN_PROXY_SECRET || "").trim() || (process.env.NODE_ENV === "production" ? "" : DEVELOPMENT_PROXY_SECRET),
  proxyAuthMode: parseProxyAuthMode(process.env.ADMIN_PROXY_AUTH_MODE),
};
