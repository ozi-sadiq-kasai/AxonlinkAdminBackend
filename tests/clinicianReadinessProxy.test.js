import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { config } from '../src/config.js';
import { appBackendRequest } from '../src/services/appBackendService.js';

// The Admin backend forwards the clinician detail, including profileReadiness, without recalculating or reshaping it.
// Loopback upstream only: it returns a fixed readiness object and records the path the Admin backend requested.
const READINESS = {
  classification: 'SPECIALIST',
  profileCompletion: { percentage: 78, completedCount: 7, totalCount: 9, incompleteCount: 2, isComplete: false, missingFields: [{ key: 'state', label: 'State' }] },
  clinicalWorkflow: { eligible: false, reasons: [{ code: 'PROFILE_INCOMPLETE', message: 'Compulsory profile information missing: Address.' }] },
  explore: { eligible: false, reasons: [] },
  booking: { eligible: false, status: 'NOT_ELIGIBLE', reasons: [], bookableSlots: { evaluated: false, count: 0 } },
};

async function withUpstream(run) {
  const originalUrl = config.appApiUrl;
  const seen = [];
  const app = express();
  app.get('/internal/admin/v1/specialists/:id', (req, res) => { seen.push(req.params.id); res.json({ specialist: { id: req.params.id }, profileReadiness: READINESS }); });
  app.get('/internal/admin/v1/allied-medical-officers/:id', (req, res) => { seen.push(req.params.id); res.json({ clinician: { id: req.params.id }, profileReadiness: { ...READINESS, classification: 'ALLIED_MEDICAL_OFFICER' } }); });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  config.appApiUrl = `http://127.0.0.1:${server.address().port}`;
  try { return await run(seen); } finally {
    config.appApiUrl = originalUrl;
    await new Promise(resolve => server.close(resolve));
  }
}

const admin = { id: 'fixture-admin', role: 'SUPER_ADMIN' };

test('the specialist detail forwards profileReadiness exactly as the clinical service returns it', async () => {
  await withUpstream(async seen => {
    const payload = await appBackendRequest(admin, '/specialists/clinician-1');
    assert.deepEqual(payload.profileReadiness, READINESS);
    assert.deepEqual(seen, ['clinician-1']);
  });
});

test('the Medical Officer and Specialist detail share the specialist route, so readiness is forwarded for both', async () => {
  await withUpstream(async seen => {
    const payload = await appBackendRequest(admin, '/specialists/clinician-2');
    assert.equal(payload.profileReadiness.classification, 'SPECIALIST');
    assert.equal(seen.length, 1);
  });
});

test('the Allied detail forwards profileReadiness unchanged', async () => {
  await withUpstream(async () => {
    const payload = await appBackendRequest(admin, '/allied-medical-officers/allied-1');
    assert.equal(payload.profileReadiness.classification, 'ALLIED_MEDICAL_OFFICER');
    assert.deepEqual(payload.profileReadiness.booking, READINESS.booking);
  });
});
