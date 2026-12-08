import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
process.env.NODE_ENV = 'test';
const { default: app } = await import('../src/app.js');
const { prisma } = await import('../src/prisma.js');
const { installFixtureAdminSessions } = await import('./support/fixtureAdminSession.js');
installFixtureAdminSessions(prisma);
const { config } = await import('../src/config.js');
const healthResourceController = await import('../src/controllers/healthResourceController.js');

const ARTICLE = '7f3c1a52-9d1e-4b8a-9c3e-2a6f0b1d4e55';
const REVISION = '1b2c3d4e-5f60-4718-9a2b-3c4d5e6f7a8b';
const realFetch = globalThis.fetch;

function harness(t, { role = 'SUPER_ADMIN', appResponder } = {}) {
  const calls = [];
  const audits = [];
  const oldFind = prisma.adminUser.findUnique;
  const oldAudit = prisma.adminAuditLog.create;
  prisma.adminUser.findUnique = async ({ where }) => ({ id: where.id, role, status: 'ACTIVE' });
  prisma.adminAuditLog.create = async ({ data }) => { audits.push(data); return data; };
  globalThis.fetch = async (url, options) => {
    const parsed = new URL(url);
    const body = options.body ? JSON.parse(options.body) : undefined;
    const claims = jwt.verify(options.headers.Authorization.slice(7), config.appServiceSecret);
    calls.push({ path: parsed.pathname + parsed.search, method: options.method, body, claims });
    return appResponder ? appResponder(parsed, options.method, body) : { ok: true, status: 200, json: async () => ({}) };
  };
  let server;
  const ready = (async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
  })();
  t.after(async () => {
    globalThis.fetch = realFetch;
    prisma.adminUser.findUnique = oldFind;
    prisma.adminAuditLog.create = oldAudit;
    await new Promise((resolve) => server?.close(resolve));
  });
  const tokenFor = (subject = 'admin-1') => jwt.sign({ type: 'admin-access', sid: 'fixture-session-' + subject }, config.accessSecret, {
    subject, issuer: 'axonlink-admin-api', audience: 'axonlink-admin-frontend', expiresIn: '1m',
  });
  async function request(method, path, body, { token = tokenFor() } = {}) {
    await ready;
    const response = await realFetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'x-axonlink-proxy-secret': config.proxySecret, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, headers: response.headers, data: await response.json().catch(() => null) };
  }
  return { request, calls, audits };
}

const ok = (payload) => ({ ok: true, status: 200, json: async () => payload });
const fail = (status, payload) => ({ ok: false, status, json: async () => payload });
const draftBody = { expectedVersion: 1, slug: 'walking', title: 'How walking helps', content: { schemaVersion: 1, blocks: [] }, references: [] };

test('unauthenticated requests are refused and never reach the app backend', async (t) => {
  const h = harness(t);
  assert.equal((await h.request('GET', '/api/app/health-resources', undefined, { token: null })).status, 401);
  assert.equal(h.calls.length, 0);
});

test('the role matrix: SUPPORT has no access; AUDITOR reads only; ADMIN drafts but cannot publish; SUPER_ADMIN publishes', async (t) => {
  const support = harness(t, { role: 'SUPPORT', appResponder: () => ok({ items: [] }) });
  assert.equal((await support.request('GET', '/api/app/health-resources')).status, 403);
  assert.equal(support.calls.length, 0);

  const auditor = harness(t, { role: 'AUDITOR', appResponder: () => ok({ items: [], total: 0 }) });
  assert.equal((await auditor.request('GET', '/api/app/health-resources')).status, 200);
  assert.equal((await auditor.request('POST', '/api/app/health-resources', { ...draftBody })).status, 403);
  assert.equal((await auditor.request('POST', `/api/app/health-resources/${ARTICLE}/publish`, { expectedVersion: 1 })).status, 403);
  assert.equal(auditor.calls.length, 1, 'only the permitted read was forwarded');

  const admin = harness(t, { role: 'ADMIN', appResponder: () => ok({ draftVersionNumber: 1, contentChecksum: 'abc' }) });
  assert.equal((await admin.request('PUT', `/api/app/health-resources/${ARTICLE}/draft`, draftBody)).status, 200);
  assert.equal((await admin.request('POST', `/api/app/health-resources/${ARTICLE}/publish`, { expectedVersion: 1 })).status, 403);
  assert.equal((await admin.request('POST', `/api/app/health-resources/${ARTICLE}/unpublish`, { expectedVersion: 1 })).status, 403);
  assert.equal((await admin.request('POST', `/api/app/health-resources/${ARTICLE}/archive`, { expectedVersion: 1 })).status, 403);
  assert.deepEqual(admin.calls.map((c) => c.path), [`/internal/admin/v1/health-resources/${ARTICLE}/draft`], 'publication calls were never forwarded');
});

test('the admin list forwards status, page and limit and rejects nothing that the app should decide', async (t) => {
  const h = harness(t, { appResponder: () => ok({ items: [], page: 2, limit: 5, total: 0 }) });
  const response = await h.request('GET', '/api/app/health-resources?status=DRAFT&page=2&limit=5&unknown=x');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(h.calls[0].path, '/internal/admin/v1/health-resources?status=DRAFT&page=2&limit=5');
});

test('every forwarded call carries a short-lived service token naming the acting administrator and role', async (t) => {
  const h = harness(t, { role: 'SUPER_ADMIN', appResponder: () => ok({ items: [] }) });
  await h.request('GET', '/api/app/health-resources', undefined, { token: jwtFor('reviewer-7') });
  const claims = h.calls[0].claims;
  assert.equal(claims.type, 'admin-service');
  assert.equal(claims.adminId, 'reviewer-7');
  assert.equal(claims.adminRole, 'SUPER_ADMIN');
});

function jwtFor(subject) {
  return jwt.sign({ type: 'admin-access', sid: 'fixture-session-' + subject }, config.accessSecret, {
    subject, issuer: 'axonlink-admin-api', audience: 'axonlink-admin-frontend', expiresIn: '1m',
  });
}

test('malformed requests are rejected before reaching the app backend', async (t) => {
  const h = harness(t, { appResponder: () => ok({}) });
  assert.equal((await h.request('GET', '/api/app/health-resources/not-a-uuid')).status, 400);
  assert.equal((await h.request('PUT', `/api/app/health-resources/${ARTICLE}/draft`, { title: 'no version' })).status, 400);
  assert.equal((await h.request('POST', `/api/app/health-resources/${ARTICLE}/publish`, { expectedVersion: 0 })).status, 400);
  const badMedia = await h.request('PUT', `/api/app/health-resources/${ARTICLE}/draft`, { ...draftBody, coverMediaId: '../../etc' });
  assert.equal(badMedia.status, 400);
  assert.match(badMedia.data.errors[0], /coverMediaId/);
  const tooMany = await h.request('PUT', `/api/app/health-resources/${ARTICLE}/draft`, { ...draftBody, content: { schemaVersion: 1, blocks: Array.from({ length: 121 }, () => ({})) } });
  assert.equal(tooMany.status, 400);
  assert.equal(h.calls.length, 0);
  assert.equal(h.audits.length, 0);
});

test('app validation errors reach the editor with their list; nothing is audited as a success', async (t) => {
  const h = harness(t, {
    appResponder: () => fail(400, { message: 'The article is not valid.', errors: ['A cover image is required before publication.'] }),
  });
  const response = await h.request('POST', `/api/app/health-resources/${ARTICLE}/publish`, { expectedVersion: 3 });
  assert.equal(response.status, 400);
  assert.deepEqual(response.data.errors, ['A cover image is required before publication.']);
  assert.equal(h.audits.length, 0);
});

test('a repeated publication request is refused by the app and records no second publication event', async (t) => {
  let publications = 0;
  const h = harness(t, {
    appResponder: () => {
      publications += 1;
      return publications === 1
        ? ok({ version: 4, publishedVersionNumber: 2 })
        : fail(409, { message: 'There are no unpublished changes to publish.' });
    },
  });
  const first = await h.request('POST', `/api/app/health-resources/${ARTICLE}/publish`, { expectedVersion: 3 });
  const second = await h.request('POST', `/api/app/health-resources/${ARTICLE}/publish`, { expectedVersion: 3 });
  assert.equal(first.status, 200);
  assert.equal(second.status, 409);
  const published = h.audits.filter((a) => a.action === 'HEALTH_RESOURCE_PUBLISHED');
  assert.equal(published.length, 1, 'exactly one audited publication');
  assert.equal(published[0].metadata.publishedVersionNumber, 2);
});

test('draft saves, lifecycle changes and reorders are audited with the article and version', async (t) => {
  const h = harness(t, { appResponder: (url, method) => ok(method === 'PUT' ? { draftVersionNumber: 2, contentChecksum: 'c1' } : { version: 5 }) });
  await h.request('PUT', `/api/app/health-resources/${ARTICLE}/draft`, draftBody);
  await h.request('POST', `/api/app/health-resources/${ARTICLE}/unpublish`, { expectedVersion: 4 });
  await h.request('POST', `/api/app/health-resources/${ARTICLE}/order`, { expectedVersion: 5, displayOrder: 2 });
  const actions = h.audits.map((a) => a.action);
  assert.deepEqual(actions, ['HEALTH_RESOURCE_DRAFT_SAVED', 'HEALTH_RESOURCE_UNPUBLISHED', 'HEALTH_RESOURCE_REORDERED']);
  assert.equal(h.audits[0].adminId, 'admin-1');
  assert.equal(h.audits[0].metadata.articleId, ARTICLE);
  assert.equal(h.audits[0].metadata.contentChecksum, 'c1');
});

test('previewing and reading a revision snapshot are both audited', async (t) => {
  const h = harness(t, {
    appResponder: (url) => {
      if (url.pathname.endsWith('/preview') || url.pathname.endsWith(ARTICLE)) {
        return ok({ id: ARTICLE, version: 3, draft: { title: 'Draft title' }, published: { title: 'Live title' } });
      }
      return ok({ id: REVISION, versionNumber: 2, snapshot: { title: 'Old' } });
    },
  });
  const preview = await h.request('GET', `/api/app/health-resources/${ARTICLE}/preview`);
  assert.equal(preview.status, 200);
  assert.equal(preview.data.source, 'draft');
  assert.equal(preview.data.article.title, 'Draft title');
  const revision = await h.request('GET', `/api/app/health-resources/${ARTICLE}/revisions/${REVISION}`);
  assert.equal(revision.status, 200);
  assert.deepEqual(h.audits.map((a) => a.action), ['HEALTH_RESOURCE_PREVIEWED', 'HEALTH_RESOURCE_REVISION_VIEWED']);
});

test('version and revision history reads are forwarded with their identifiers', async (t) => {
  const h = harness(t, { appResponder: () => ok({ items: [] }) });
  assert.equal((await h.request('GET', `/api/app/health-resources/${ARTICLE}/versions`)).status, 200);
  assert.equal((await h.request('GET', `/api/app/health-resources/${ARTICLE}/versions/2`)).status, 200);
  assert.equal((await h.request('GET', `/api/app/health-resources/${ARTICLE}/revisions?page=1&limit=10`)).status, 200);
  assert.deepEqual(h.calls.map((c) => c.path), [
    `/internal/admin/v1/health-resources/${ARTICLE}/versions`,
    `/internal/admin/v1/health-resources/${ARTICLE}/versions/2`,
    `/internal/admin/v1/health-resources/${ARTICLE}/revisions?page=1&limit=10`,
  ]);
});

test('an unavailable app backend surfaces as a service error without a success audit', async (t) => {
  const h = harness(t, { appResponder: () => { throw new TypeError('connection refused'); } });
  const response = await h.request('POST', `/api/app/health-resources/${ARTICLE}/publish`, { expectedVersion: 3 });
  assert.equal(response.status, 503);
  assert.equal(h.audits.length, 0);
});

// The summary and author credentials are optional. The admin API forwards the article body unchanged, so an article
// saved without them reaches the app backend exactly as the editor sent it, and nothing is invented on the way.
test('a draft saved without a summary or author credentials is forwarded unchanged and audited', async (t) => {
  const body = { expectedVersion: 1, slug: 'no-summary', title: 'Walking without a summary', category: 'Activity', introduction: null, authorName: 'Dr Example', authorCredentials: null, content: { schemaVersion: 1, blocks: [] }, references: [] };
  const h = harness(t, { appResponder: () => ok({ draftVersionNumber: 2, contentChecksum: 'c2' }) });
  const response = await h.request('PUT', `/api/app/health-resources/${ARTICLE}/draft`, body);
  assert.equal(response.status, 200);
  const forwarded = h.calls.find((call) => call.method === 'PUT' && call.path.endsWith('/draft'));
  assert.ok(forwarded, 'the draft reaches the app backend');
  assert.equal(forwarded.body.introduction, null);
  assert.equal(forwarded.body.authorCredentials, null);
  assert.equal(forwarded.body.authorName, 'Dr Example');
  assert.deepEqual(h.audits.map((a) => a.action), ['HEALTH_RESOURCE_DRAFT_SAVED']);
});

test('the envelope check accepts an article with no summary or credentials, and still rejects malformed content', () => {
  const { validateArticleEnvelope } = healthResourceController;
  assert.doesNotThrow(() => validateArticleEnvelope({ title: 'x', introduction: null, authorCredentials: null, content: { schemaVersion: 1, blocks: [] } }));
  assert.doesNotThrow(() => validateArticleEnvelope({ title: 'x' }));
  assert.throws(() => validateArticleEnvelope({ content: { blocks: 'not a list' } }), (error) => error.statusCode === 400 && error.details.some((line) => /content must contain a blocks list/.test(line)));
});
