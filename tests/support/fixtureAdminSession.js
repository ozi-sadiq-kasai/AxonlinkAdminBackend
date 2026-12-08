// Test fixtures only. Each test file runs in its own process, so these stubs never leak between files.
// A fixture access token carries sid = fixtureSessionId(subject). The stub returns an active session owned by that subject,
// which is what requireAdmin now requires before it accepts an access token.
export const fixtureSessionId = (subject) => `fixture-session-${subject}`;

export function installFixtureAdminSessions(prisma) {
  prisma.adminSession.findUnique = async ({ where }) => ({
    id: where.id,
    userId: String(where.id).replace(/^fixture-session-/, ""),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    revokedAt: null,
    lastUsedAt: new Date(),
    createdAt: new Date(),
  });
  prisma.adminSession.update = async () => ({});
}
