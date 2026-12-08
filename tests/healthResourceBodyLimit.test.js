import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { config as adminConfig } from '../src/config.js';
process.env.NODE_ENV = 'test';
const { default: app } = await import('../src/app.js');
const { prisma } = await import('../src/prisma.js');
const { installFixtureAdminSessions } = await import('./support/fixtureAdminSession.js');
installFixtureAdminSessions(prisma);
const { config } = await import('../src/config.js');

// Request-size boundaries for the Health Resources proxy.
//   - Article create and draft update accept bodies up to 128 KiB (131,072 bytes).
//   - Every other Admin route keeps the global 100 KiB limit (102,400 bytes).
//   - The App's valid content limit is 80 KiB of content (bytes); the largest valid article is about 110 KB in total.

const ARTICLE = '7f3c1a52-9d1e-4b8a-9c3e-2a6f0b1d4e55';
const ARTICLE_LIMIT = 128 * 1024;
const GLOBAL_LIMIT = 100 * 1024;
const CONTENT_LIMIT = 80 * 1024;
const realFetch = globalThis.fetch;

function harness(t, role = 'ADMIN') {
  const calls = [];
  const oldFind = prisma.adminUser.findUnique;
  const oldAudit = prisma.adminAuditLog.create;
  prisma.adminUser.findUnique = async ({ where }) => ({ id: where.id, role, status: 'ACTIVE' });
  prisma.adminAuditLog.create = async ({ data }) => data;
  globalThis.fetch = async (url, options) => {
    calls.push({ path: new URL(url).pathname, method: options.method });
    return { ok: true, status: 200, json: async () => ({ id: ARTICLE, version: 2, draftVersionNumber: 2, contentChecksum: 'abc' }) };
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
  const token = jwt.sign({ type: 'admin-access', sid: 'fixture-session-admin-1' }, config.accessSecret, {
    subject: 'admin-1', issuer: 'axonlink-admin-api', audience: 'axonlink-admin-frontend', expiresIn: '1m',
  });
  // Sends the body as exact UTF-8 JSON so the byte count the proxy sees is known.
  async function send(method, path, body) {
    await ready;
    const text = JSON.stringify(body);
    const response = await realFetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'x-axonlink-proxy-secret': adminConfig.proxySecret, 'Content-Type': 'application/json' },
      body: text,
    });
    return { status: response.status, bytes: Buffer.byteLength(text, 'utf8') };
  }
  return { send, calls, draft: (body) => send('PUT', `/api/app/health-resources/${ARTICLE}/draft`, body), create: (body) => send('POST', '/api/app/health-resources', body) };
}

// Paragraph blocks of 1500-character runs, filled until the serialised content is just under the target size.
function contentOfBytes(target) {
  const blocks = [];
  const run = 'x'.repeat(1500);
  const size = (list) => Buffer.byteLength(JSON.stringify({ schemaVersion: 1, blocks: list }), 'utf8');
  while (size([...blocks, { type: 'paragraph', runs: [{ text: run }] }]) <= target) blocks.push({ type: 'paragraph', runs: [{ text: run }] });
  const remainder = target - size(blocks) - 60;
  if (remainder > 0) blocks.push({ type: 'paragraph', runs: [{ text: 'y'.repeat(remainder) }] });
  return { schemaVersion: 1, blocks };
}

const envelope = (overrides = {}) => ({
  expectedVersion: 1, slug: 'walking-basics', title: 'Walking basics', category: 'Activity', introduction: 'Start small.',
  authorName: 'Dr Example', coverMediaId: null, videoMediaId: null, videoThumbnailMediaId: null,
  references: [{ text: 'Guideline', url: 'https://example.invalid/guideline' }], ...overrides,
});

// The largest valid article: 80 KiB content, 30 references of 400 + 500 characters, a 600-character introduction, a 140-character title.
const maximumValidArticle = () => envelope({
  content: contentOfBytes(CONTENT_LIMIT),
  references: Array.from({ length: 30 }, (_, index) => ({
    text: `Reference ${index} ${'r'.repeat(386)}`,
    url: `https://example.invalid/${String(index).padStart(2, '0')}/${'u'.repeat(472)}`,
  })),
  introduction: 'i'.repeat(600),
  title: 't'.repeat(140),
});

// A body of exactly `bytes` bytes, padded with an unused field so only the size changes.
const bodyOfExactBytes = (bytes) => {
  const base = envelope({ content: { schemaVersion: 1, blocks: [{ type: 'heading', level: 2, text: 'Start' }] } });
  const empty = Buffer.byteLength(JSON.stringify({ ...base, padding: '' }), 'utf8');
  return { ...base, padding: 'p'.repeat(bytes - empty) };
};

test('a representative article is accepted and forwarded', async (t) => {
  const h = harness(t);
  const result = await h.draft(envelope({ content: { schemaVersion: 1, blocks: [{ type: 'heading', level: 2, text: 'Start' }] } }));
  assert.equal(result.status, 200);
  assert.equal(h.calls.length, 1);
});

test('the largest valid article is accepted by draft update and by create', async (t) => {
  const h = harness(t);
  const body = maximumValidArticle();
  const draft = await h.draft(body);
  t.diagnostic(`largest valid article: ${draft.bytes} bytes (article limit ${ARTICLE_LIMIT})`);
  assert.ok(draft.bytes > 110000 && draft.bytes < ARTICLE_LIMIT, 'fixture is the largest valid article');
  assert.equal(draft.status, 200);
  const created = await h.create(body);
  assert.equal(created.status, 200);
  assert.deepEqual(h.calls.map((c) => c.method), ['PUT', 'POST']);
  assert.ok(h.calls[0].path.endsWith(`/health-resources/${ARTICLE}/draft`));
  assert.ok(h.calls[1].path.endsWith('/health-resources'));
});

test('the article routes accept a body of exactly 128 KiB and refuse one byte more', async (t) => {
  const h = harness(t);
  const atLimit = await h.draft(bodyOfExactBytes(ARTICLE_LIMIT));
  assert.equal(atLimit.bytes, ARTICLE_LIMIT);
  assert.equal(atLimit.status, 200);
  const overLimit = await h.draft(bodyOfExactBytes(ARTICLE_LIMIT + 1));
  assert.equal(overLimit.bytes, ARTICLE_LIMIT + 1);
  assert.equal(overLimit.status, 413);
  assert.equal(h.calls.length, 1, 'only the body within the limit was forwarded');
});

test('an oversized article create is refused before reaching the App', async (t) => {
  const h = harness(t);
  const result = await h.create(bodyOfExactBytes(ARTICLE_LIMIT + 1));
  assert.equal(result.status, 413);
  assert.equal(h.calls.length, 0);
});

test('every other Admin route keeps the 100 KiB limit', async (t) => {
  const h = harness(t, 'SUPER_ADMIN'); // publish is SUPER_ADMIN-only
  const publish = await h.send('POST', `/api/app/health-resources/${ARTICLE}/publish`, bodyOfExactBytes(GLOBAL_LIMIT + 1));
  assert.equal(publish.status, 413);
  const publishAtLimit = await h.send('POST', `/api/app/health-resources/${ARTICLE}/publish`, bodyOfExactBytes(GLOBAL_LIMIT));
  assert.equal(publishAtLimit.status, 200);
  assert.equal(h.calls.length, 1);
});

test('an oversized body on a draft-like path that is not an article route is refused', async (t) => {
  const h = harness(t);
  const result = await h.send('PUT', `/api/app/health-resources/${ARTICLE}/draft-extra`, bodyOfExactBytes(GLOBAL_LIMIT + 1));
  assert.equal(result.status, 413);
  assert.equal(h.calls.length, 0);
});
