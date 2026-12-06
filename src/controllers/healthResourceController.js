import { audit } from "../services/authService.js";
import { appBackendRequest } from "../services/appBackendService.js";

// Health Resources are stored only in the Axonlink app backend (the clinical database). This controller is an
// authorised proxy: it validates the envelope, forwards to the app's internal API, and records an audit event for each
// successful administrative action. Content validation is performed by the app backend, which is the source of truth.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BLOCKS = 120;
const MEDIA_REFERENCE_FIELDS = ["coverMediaId", "videoMediaId", "videoThumbnailMediaId", "documentMediaId"];
const CONTENT_TYPES = ["WRITTEN", "PDF"];

const badRequest = (message, errors = [message]) => Object.assign(new Error(message), { statusCode: 400, details: errors });

export function assertArticleId(value) {
  if (typeof value !== "string" || !UUID.test(value)) throw badRequest("The article identifier is not valid.");
  return value;
}

export function assertExpectedVersion(body) {
  const value = body?.expectedVersion;
  if (!Number.isInteger(value) || value < 1) throw badRequest("expectedVersion is required and must be a positive integer.");
  return value;
}

// Structural checks before forwarding. Anything rejected here never reaches the app backend.
export function validateArticleEnvelope(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw badRequest("The request body must be an object.");
  const errors = [];
  for (const field of MEDIA_REFERENCE_FIELDS) {
    if (body[field] !== undefined && body[field] !== null && (typeof body[field] !== "string" || !UUID.test(body[field]))) {
      errors.push(`${field} must be a valid media identifier.`);
    }
  }
  if (body.contentType !== undefined && body.contentType !== null && !CONTENT_TYPES.includes(body.contentType)) {
    errors.push("contentType must be WRITTEN or PDF.");
  }
  if (body.content !== undefined && (!body.content || typeof body.content !== "object" || !Array.isArray(body.content.blocks))) {
    errors.push("content must contain a blocks list.");
  } else if (body.content?.blocks && body.content.blocks.length > MAX_BLOCKS) {
    errors.push(`content may contain at most ${MAX_BLOCKS} blocks.`);
  }
  if (errors.length) throw badRequest("The article is not valid.", errors);
  return body;
}

const query = (input) => {
  const params = new URLSearchParams();
  for (const key of ["status", "page", "limit"]) {
    if (input[key] !== undefined && input[key] !== "") params.set(key, String(input[key]));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
};

// Converts app errors into the response shape editors need: the message plus any validation list.
const send = (handler) => async (req, res, next) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json(await handler(req, res));
  } catch (error) {
    if (error.statusCode && error.details) {
      return res.status(error.statusCode).json({ message: error.message, errors: error.details });
    }
    next(error);
  }
};

const app = (req, path, options) => appBackendRequest(req.admin, `/health-resources${path}`, options);

export const listHealthResources = send((req) => app(req, query(req.query)));

export const createHealthResource = send(async (req) => {
  validateArticleEnvelope(req.body);
  const result = await app(req, "", { method: "POST", body: req.body });
  await audit(req, "HEALTH_RESOURCE_CREATED", { articleId: result.id, slug: result.slug, version: result.version });
  return result;
});

export const getHealthResource = send((req) => app(req, `/${assertArticleId(req.params.articleId)}`));

export const previewHealthResource = send(async (req) => {
  const articleId = assertArticleId(req.params.articleId);
  const article = await app(req, `/${articleId}`);
  const source = article.draft ? "draft" : article.published ? "published" : null;
  await audit(req, "HEALTH_RESOURCE_PREVIEWED", { articleId, source, version: article.version });
  // mediaUrls: short-lived read URLs from the app backend, keyed by mediaId, used only to render this preview.
  return {
    articleId,
    source,
    version: article.version,
    article: source === "draft" ? article.draft : article.published,
    mediaUrls: article.mediaUrls || {},
    preview: true,
  };
});

export const saveHealthResourceDraft = send(async (req) => {
  const articleId = assertArticleId(req.params.articleId);
  validateArticleEnvelope(req.body);
  const expectedVersion = assertExpectedVersion(req.body);
  const result = await app(req, `/${articleId}/draft`, { method: "PUT", body: req.body });
  await audit(req, "HEALTH_RESOURCE_DRAFT_SAVED", { articleId, expectedVersion, draftVersionNumber: result.draftVersionNumber, contentChecksum: result.contentChecksum });
  return result;
});

const lifecycleAction = (name, action) => send(async (req) => {
  const articleId = assertArticleId(req.params.articleId);
  const expectedVersion = assertExpectedVersion(req.body);
  const result = await app(req, `/${articleId}/${action}`, { method: "POST", body: { expectedVersion } });
  await audit(req, name, { articleId, expectedVersion, ...result });
  return result;
});

export const publishHealthResource = lifecycleAction("HEALTH_RESOURCE_PUBLISHED", "publish");
export const unpublishHealthResource = lifecycleAction("HEALTH_RESOURCE_UNPUBLISHED", "unpublish");
export const archiveHealthResource = lifecycleAction("HEALTH_RESOURCE_ARCHIVED", "archive");

export const reorderHealthResource = send(async (req) => {
  const articleId = assertArticleId(req.params.articleId);
  const expectedVersion = assertExpectedVersion(req.body);
  const displayOrder = req.body.displayOrder;
  if (!Number.isInteger(displayOrder) || displayOrder < 0 || displayOrder > 10000) throw badRequest("displayOrder must be an integer from 0 to 10000.");
  const result = await app(req, `/${articleId}/order`, { method: "POST", body: { expectedVersion, displayOrder } });
  await audit(req, "HEALTH_RESOURCE_REORDERED", { articleId, expectedVersion, displayOrder });
  return result;
});

export const createHealthResourceMedia = send(async (req) => {
  const result = await app(req, "/media", { method: "POST", body: { kind: req.body?.kind, contentType: req.body?.contentType, bytes: req.body?.bytes } });
  await audit(req, "HEALTH_RESOURCE_MEDIA_INTENT_CREATED", { mediaId: result.mediaId, kind: req.body?.kind, bytes: req.body?.bytes });
  return result;
});

export const verifyHealthResourceMedia = send(async (req) => {
  const mediaId = assertArticleId(req.params.mediaId);
  const result = await app(req, `/media/${mediaId}/verify`, { method: "POST" });
  await audit(req, "HEALTH_RESOURCE_MEDIA_VERIFIED", { mediaId, status: result.status });
  return result;
});

export const finaliseHealthResourceMedia = send(async (req) => {
  const mediaId = assertArticleId(req.params.mediaId);
  const result = await app(req, `/media/${mediaId}/finalise`, { method: "POST" });
  await audit(req, "HEALTH_RESOURCE_MEDIA_FINALISED", { mediaId, finalised: result.finalised });
  return result;
});

export const listHealthResourceVersions = send((req) => app(req, `/${assertArticleId(req.params.articleId)}/versions`));
export const getHealthResourceVersion = send((req) => app(req, `/${assertArticleId(req.params.articleId)}/versions/${Number(req.params.versionNumber)}`));
export const listHealthResourceRevisions = send((req) => app(req, `/${assertArticleId(req.params.articleId)}/revisions${query(req.query)}`));

export const getHealthResourceRevision = send(async (req) => {
  const articleId = assertArticleId(req.params.articleId);
  const revisionId = assertArticleId(req.params.revisionId);
  const result = await app(req, `/${articleId}/revisions/${revisionId}`);
  await audit(req, "HEALTH_RESOURCE_REVISION_VIEWED", { articleId, revisionId, versionNumber: result.versionNumber });
  return result;
});
