import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { config } from '../src/config.js';
import { listAppSpecialists } from '../src/controllers/appDataController.js';

// Loopback upstream only: records the query the Admin backend forwards to the clinical service.
async function withUpstream(run) {
 const originalUrl = config.appApiUrl;
 const seen = [];
 const app = express();
 app.get('/internal/admin/v1/specialists', (req, res) => {
  seen.push({ ...req.query });
  res.json({ specialists: [], overview: {}, pagination: { page: 1, limit: 20, total: 0, pages: 0 } });
 });
 const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
 config.appApiUrl = `http://127.0.0.1:${server.address().port}`;
 try {
  return await run(seen);
 } finally {
  config.appApiUrl = originalUrl;
  await new Promise(resolve => server.close(resolve));
 }
}

function call(query) {
 return new Promise(resolve => {
  let status = 200; let body;
  const res = { status(code) { status = code; return this; }, json(value) { body = value; resolve({ status, body, forwarded: true }); return this; } };
  listAppSpecialists({ admin: { id: 'fixture-admin', role: 'SUPER_ADMIN' }, query }, res, error => resolve({ status: 500, body: { error: error.message } }));
 });
}

test('forwards each canonical classification unchanged, with search and pagination intact', async () => {
 await withUpstream(async seen => {
  for (const classification of ['SPECIALIST', 'GENERALIST', 'ALLIED_MEDICAL_OFFICER']) {
   const result = await call({ classification, search: 'ada', page: '2', limit: '10' });
   assert.equal(result.status, 200);
   const last = seen.at(-1);
   assert.equal(last.classification, classification);
   assert.equal(last.search, 'ada');
   assert.equal(last.page, '2');
   assert.equal(last.limit, '10');
  }
 });
});

test('without a classification nothing is added to the forwarded query', async () => {
 await withUpstream(async seen => {
  await call({ search: 'ada' });
  assert.equal(Object.hasOwn(seen.at(-1), 'classification'), false);
 });
});

test('an unknown classification is rejected before the upstream is contacted', async () => {
 await withUpstream(async seen => {
  for (const value of ['specialist', 'NURSE', '', ['SPECIALIST', 'GENERALIST']]) {
   const result = await call({ classification: value });
   assert.equal(result.status, 400, JSON.stringify(value));
   assert.match(result.body.message, /valid clinician classification/);
  }
  assert.equal(seen.length, 0);
 });
});
