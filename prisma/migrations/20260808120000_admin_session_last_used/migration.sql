-- Session inactivity tracking. Nullable and additive: existing rows keep NULL, and the application treats NULL as createdAt,
-- so no existing session is extended by this migration.
ALTER TABLE "AdminSession" ADD COLUMN "lastUsedAt" TIMESTAMP(3);
