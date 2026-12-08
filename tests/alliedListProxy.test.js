import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { config } from '../src/config.js';
import { listAppAlliedMedicalOfficers } from '../src/controllers/appDataController.js';

// Loopback upstream only: records the query the Admin backend forwards to the clinical service.
async function withUpstream(run) {
 const originalUrl = config.appApiUrl;
 const seen = [];
 const app = express();
 app.get('/internal/admin/v1/allied-medical-officers', (req, res) => {
  seen.push({ ...req.query });
  res.json({ clinicians: [], overview: {}, pagination: { page: 1, limit: 20, total: 0, pages: 0 } });
 });
 const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
 config.appApiUrl = `http://127.0.0.1:${server.address().port}`;
 try { return await run(seen); } finally {
  config.appApiUrl = originalUrl;
  await new Promise(resolve => server.close(resolve));
 }
}

function call(query) {
 return new Promise(resolve => {
  let status = 200; let body;
  const res = { status(code) { status = code; return this; }, json(value) { body = value; resolve({ status, body }); return this; } };
  listAppAlliedMedicalOfficers({ admin: { id: 'fixture-admin', role: 'SUPER_ADMIN' }, query }, res, error => resolve({ status: 500, body: { error: error.message } }));
 });
}

test('forwards page, limit, search and a valid status unchanged', async () => {
 await withUpstream(async seen => {
  const result = await call({ page: '2', limit: '10', search: 'physio', status: 'APPROVED' });
  assert.equal(result.status, 200);
  assert.deepEqual(seen.at(-1), { page: '2', limit: '10', search: 'physio', status: 'APPROVED' });
 });
});

test('with no parameters the forwarded request is unchanged (backward compatible)', async () => {
 await withUpstream(async seen => {
  await call({});
  assert.deepEqual(seen.at(-1), {});
 });
});

test('an unknown status is rejected before the upstream is contacted', async () => {
 await withUpstream(async seen => {
  const result = await call({ status: 'BOGUS' });
  assert.equal(result.status, 400);
  assert.match(result.body.message, /verification status/);
  assert.equal(seen.length, 0);
 });
});
