import { Router } from "express";
import { requireAdmin, requireRole } from "../middleware/security.js";
import {
  archiveHealthResource,
  createHealthResource,
  createHealthResourceMedia,
  finaliseHealthResourceMedia,
  verifyHealthResourceMedia,
  getHealthResource,
  getHealthResourceRevision,
  getHealthResourceVersion,
  listHealthResourceRevisions,
  listHealthResourceVersions,
  listHealthResources,
  previewHealthResource,
  publishHealthResource,
  reorderHealthResource,
  saveHealthResourceDraft,
  unpublishHealthResource,
} from "../controllers/healthResourceController.js";

// Reading includes drafts and audit history: SUPER_ADMIN, ADMIN and AUDITOR. Drafting: SUPER_ADMIN and ADMIN.
// Publication, unpublication and archiving change what patients see: SUPER_ADMIN only. SUPPORT has no access.
const READ = requireRole("SUPER_ADMIN", "ADMIN", "AUDITOR");
const DRAFT = requireRole("SUPER_ADMIN", "ADMIN");
const PUBLISH = requireRole("SUPER_ADMIN");

const router = Router();
router.use(requireAdmin);
router.get("/", READ, listHealthResources);
router.post("/", DRAFT, createHealthResource);
router.post("/media", DRAFT, createHealthResourceMedia);
router.post("/media/:mediaId/verify", DRAFT, verifyHealthResourceMedia);
router.post("/media/:mediaId/finalise", DRAFT, finaliseHealthResourceMedia);
router.get("/:articleId", READ, getHealthResource);
router.get("/:articleId/preview", READ, previewHealthResource);
router.put("/:articleId/draft", DRAFT, saveHealthResourceDraft);
router.post("/:articleId/order", DRAFT, reorderHealthResource);
router.post("/:articleId/publish", PUBLISH, publishHealthResource);
router.post("/:articleId/unpublish", PUBLISH, unpublishHealthResource);
router.post("/:articleId/archive", PUBLISH, archiveHealthResource);
router.get("/:articleId/versions", READ, listHealthResourceVersions);
router.get("/:articleId/versions/:versionNumber", READ, getHealthResourceVersion);
router.get("/:articleId/revisions", READ, listHealthResourceRevisions);
router.get("/:articleId/revisions/:revisionId", READ, getHealthResourceRevision);
export default router;
