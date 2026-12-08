// Administrator session policy. The absolute lifetime (30 days) is carried by AdminSession.expiresAt and is never
// extended by refresh rotation. The inactivity limit (24 hours) is measured from the last legitimate authenticated
// activity, recorded in AdminSession.lastUsedAt. Sessions created before lastUsedAt existed fall back to createdAt, so
// the migration never extends an existing session.

export const SESSION_INACTIVITY_MS = 24 * 60 * 60 * 1000;

// lastUsedAt is written at most once per interval, so each protected request does not cause a database write.
export const SESSION_ACTIVITY_WRITE_INTERVAL_MS = 5 * 60 * 1000;

export function lastActivityAt(session) {
  return new Date(session.lastUsedAt ?? session.createdAt);
}

export function isSessionUsable(session, now = new Date()) {
  if (!session || session.revokedAt) return false;
  if (new Date(session.expiresAt) <= now) return false;
  return now.getTime() - lastActivityAt(session).getTime() < SESSION_INACTIVITY_MS;
}

export function shouldRecordActivity(session, now = new Date()) {
  return now.getTime() - lastActivityAt(session).getTime() >= SESSION_ACTIVITY_WRITE_INTERVAL_MS;
}
