import "dotenv/config";
import express from "express";
import { assertConfiguration, config } from "./config.js";
import { corsMiddleware, securityHeaders } from "./middleware/security.js";
import { requireProxyAuthentication } from "./middleware/proxyAuthentication.js";
import authRoutes from "./routes/authRoutes.js";
import adminRoutes from "./routes/adminRoutes.js";
import appDataRoutes from "./routes/appDataRoutes.js";
import systemControlRoutes from "./routes/systemControlRoutes.js";
import communicationRoutes from "./routes/communicationRoutes.js";
import profileRoutes from "./routes/profileRoutes.js";
import deletionRequestRoutes from "./routes/deletionRequestRoutes.js";
import healthResourceRoutes from "./routes/healthResourceRoutes.js";
import { startCommunicationScheduler } from "./services/communicationService.js";

assertConfiguration();

const app = express();
app.set("trust proxy", config.trustProxyHops);
app.use(securityHeaders);
app.use(corsMiddleware);
// Every API route requires the server-to-server proxy secret (the health check excepted). Runs before request bodies are parsed.
app.use("/api", requireProxyAuthentication);
// Request bodies: 100 KiB everywhere, except the two Health Resources routes that carry a whole article (create and
// draft update), which accept up to 128 KiB. Only those two methods and paths receive the larger parser.
const standardJson = express.json({ limit: "100kb" });
const articleJson = express.json({ limit: "128kb" });
const isArticleBodyRoute = (req) => (
  (req.method === "POST" && /^\/api\/app\/health-resources\/?$/.test(req.path))
  || (req.method === "PUT" && /^\/api\/app\/health-resources\/[^/]+\/draft\/?$/.test(req.path))
);
app.use((req, res, next) => (isArticleBodyRoute(req) ? articleJson(req, res, next) : standardJson(req, res, next)));

app.get("/api/health", (_req, res) => res.json({ status: "ok", service: "axonlink-admin-api" }));
app.use("/api/auth", authRoutes);
app.use("/api/admins", adminRoutes);
app.use("/api/app", appDataRoutes);
app.use("/api/app/health-resources", healthResourceRoutes);
app.use("/api/system-control", systemControlRoutes);
app.use("/api/communications", communicationRoutes);
app.use("/api/profile", profileRoutes);
app.use("/api/deletion-requests", deletionRequestRoutes);
app.get("/account-deletion", (_req, res) => {
  const destination = new URL("/account-deletion?scope=ADMIN", config.appApiUrl);
  if (config.nodeEnv === "production" && destination.protocol !== "https:") return res.status(503).send("Account deletion is not configured.");
  res.setHeader("Cache-Control", "no-store");
  res.redirect(302, destination.toString());
});

app.use((_req, res) => res.status(404).json({ message: "Route not found." }));
app.use((error, _req, res, _next) => {
  console.error(error);
  return res.status(error.statusCode || 500).json({ message: error.statusCode ? error.message : "Server error." });
});

if (process.env.NODE_ENV !== "test") {
  startCommunicationScheduler();
  app.listen(config.port, () => console.log(`Axonlink Admin API listening on port ${config.port}`));
}

export default app;
