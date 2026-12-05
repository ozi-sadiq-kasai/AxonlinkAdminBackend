import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
process.env.NODE_ENV = 'test';
const { default: app } = await import('../src/app.js');
const { prisma } = await import('../src/prisma.js');
const { config } = await import('../src/config.js');

// Request-size boundary for the Health Resources proxy. The Admin body limit is express.json({ limit: "100kb" }) and the
// App's content limit is 80 KiB of serialised content (bytes). A valid App payload can be larger than the Admin accepts:
// the worst case is tested as a documented todo so the incompatibility is reported, not hidden.

const ARTICLE = '7f3c1a52-9d1e-4b8a-9c3e-2a6f0b1d4e55';
const ADMIN_LIMIT = 100 * 1024;
const CONTENT_LIMIT = 80 * 1024;
const realFetch = globalThis.fetch;

function harness(t) {
  const calls = [];
  const oldFind = prisma.adminUser.findUnique;
  const oldAudit = prisma.adminAuditLog.create;
  prisma.adminUser.findUnique = async ({ where }) => ({ id: where.id, role: 'ADMIN', status: 'ACTIVE' });
  prisma.adminAuditLog.create = async ({ data }) => data;
  globalThis.fetch = async (url, options) => {
    calls.push({ path: new URL(url).pathname, body: options.body });
    return { ok: true, status: 200, json: async () => ({ draftVersionNumber: 2, contentChecksum: 'abc' }) };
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
  const token = jwt.sign({ type: 'admin-access' }, config.accessSecret, {
    subject: 'admin-1', issuer: 'axonlink-admin-api', audience: 'axonlink-admin-frontend', expiresIn: '1m',
  });
  async function put(body) {
    await ready;
    const text = JSON.stringify(body);
    const response = await realFetch(`http://127.0.0.1:${server.address().port}/api/app/health-resources/${ARTICLE}/draft`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: text,
    });
    return { status: response.status, bytes: Buffer.byteLength(text, 'utf8') };
  }
  return { put, calls };
}

// Paragraph blocks of 1500-character runs, filled until the serialised content is just under the target size.
function contentOfBytes(target) {
  const blocks = [];
  const run = 'x'.repeat(1500);
  let content = { schemaVersion: 1, blocks };
  while (Buffer.byteLength(JSON.stringify({ schemaVersion: 1, blocks: [...blocks, { type: 'paragraph', runs: [{ text: run }] }] }), 'utf8') <= target) {
    blocks.push({ type: 'paragraph', runs: [{ text: run }] });
  }
  const remainder = target - Buffer.byteLength(JSON.stringify({ schemaVersion: 1, blocks }), 'utf8') - 40;
  if (remainder > 60) blocks.push({ type: 'paragraph', runs: [{ text: 'y'.repeat(remainder - 60) }] });
  content = { schemaVersion: 1, blocks };
  return content;
}

const envelope = (overrides = {}) => ({
  expectedVersion: 1, slug: 'walking-basics', title: 'Walking basics', category: 'Activity', introduction: 'Start small.',
  authorName: 'Dr Example', coverMediaId: null, videoMediaId: null, videoThumbnailMediaId: null,
  references: [{ text: 'Guideline', url: 'https://example.invalid/guideline' }], ...overrides,
});

test('a representative article is accepted and forwarded', async (t) => {
  const h = harness(t);
  const result = await h.put(envelope({ content: { schemaVersion: 1, blocks: [{ type: 'heading', level: 2, text: 'Start' }] } }));
  assert.equal(result.status, 200);
  assert.equal(h.calls.length, 1);
});

test('content at the 80 KiB limit with a typical envelope fits under the 100 KiB Admin limit', async (t) => {
  const h = harness(t);
  const content = contentOfBytes(CONTENT_LIMIT);
  assert.ok(Buffer.byteLength(JSON.stringify(content), 'utf8') <= CONTENT_LIMIT, 'fixture respects the App content limit');
  const result = await h.put(envelope({ content }));
  t.diagnostic(`typical envelope with 80 KiB content: request body ${result.bytes} bytes (limit ${ADMIN_LIMIT})`);
  assert.equal(result.status, 200);
  assert.equal(h.calls.length, 1);
});

test('a request above the 100 KiB Admin limit is refused before reaching the App', async (t) => {
  const h = harness(t);
  const content = contentOfBytes(CONTENT_LIMIT);
  const padded = envelope({ content, introduction: 'z'.repeat(40 * 1024) });
  const result = await h.put(padded);
  t.diagnostic(`padded request body ${result.bytes} bytes`);
  assert.equal(result.status, 413);
  assert.equal(h.calls.length, 0, 'an oversized body is never forwarded');
});

// Known incompatibility (reported, not fixed in B5): the App accepts up to 80 KiB content plus up to 30 references of
// 400 + 500 characters, and a 600-character introduction. That combination can exceed the Admin's 100 KiB limit.
test('the worst valid App payload (80 KiB content, 30 maximum references) is accepted by the Admin proxy', { todo: 'Admin express limit (100kb) is below the App worst case; decision required before B6/release' }, async (t) => {
  const h = harness(t);
  const references = Array.from({ length: 30 }, (_, index) => ({
    text: `Reference ${index} ${'r'.repeat(386)}`,
    url: `https://example.invalid/${String(index).padStart(2, '0')}/${'u'.repeat(472)}`,
  }));
  const result = await h.put(envelope({ content: contentOfBytes(CONTENT_LIMIT), references, introduction: 'i'.repeat(600), title: 't'.repeat(140) }));
  t.diagnostic(`worst valid App payload: request body ${result.bytes} bytes (Admin limit ${ADMIN_LIMIT})`);
  assert.equal(result.status, 200);
});
