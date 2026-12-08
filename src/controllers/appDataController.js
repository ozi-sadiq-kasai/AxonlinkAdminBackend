import { audit } from "../services/authService.js";
import { appBackendRequest } from "../services/appBackendService.js";

export async function listAppPatients(req, res, next) {
  try {
    const query = new URLSearchParams({ page: String(req.query.page || 1), limit: String(req.query.limit || 20) });
    if (req.query.search) query.set("search", String(req.query.search));
    const payload = await appBackendRequest(req.admin, `/patients?${query}`);
    res.json(payload);
  } catch (error) { next(error); }
}

export async function getAppPatient(req, res, next) {
  try {
    const payload = await appBackendRequest(req.admin, `/patients/${encodeURIComponent(req.params.patientId)}`);
    await audit(req, "APP_PATIENT_PROFILE_VIEWED", { patientId: req.params.patientId });
    res.json(payload);
  } catch (error) { next(error); }
}

const CLINICIAN_CLASSIFICATIONS = ["SPECIALIST", "GENERALIST", "ALLIED_MEDICAL_OFFICER"];

export async function listAppSpecialists(req, res, next) {
  try {
    const query = new URLSearchParams({ page: String(req.query.page || 1), limit: String(req.query.limit || 20) });
    if (req.query.search) query.set("search", String(req.query.search));
    // Classification is validated here and again by the clinical service; absent means no filter.
    if (req.query.classification !== undefined) {
      const classification = String(req.query.classification);
      if (!CLINICIAN_CLASSIFICATIONS.includes(classification)) {
        return res.status(400).json({ message: "Choose a valid clinician classification: SPECIALIST, GENERALIST or ALLIED_MEDICAL_OFFICER." });
      }
      query.set("classification", classification);
    }
    res.json(await appBackendRequest(req.admin, `/specialists?${query}`));
  } catch (error) { next(error); }
}

export async function getAppSpecialist(req, res, next) {
  try {
    const payload = await appBackendRequest(req.admin, `/specialists/${encodeURIComponent(req.params.clinicianId)}`);
    const { config } = await import('../config.js');
    const localUrl = value => value?.startsWith('/api/assets?') ? new URL(value, config.appApiUrl).href : value;
    for (const document of Object.values(payload.documents || {})) document.url = localUrl(document.url);
    for (const document of payload.employmentDocuments || []) document.url = localUrl(document.url);
    for (const event of payload.verificationHistory || []) event.documentUrl = localUrl(event.documentUrl);
    await audit(req, "APP_SPECIALIST_PROFILE_VIEWED", { clinicianId: req.params.clinicianId });
    res.json(payload);
  } catch (error) { next(error); }
}

export async function reviewAppSpecialistDocument(req, res, next) {
  try {
    const { action, note, expectedVersion } = req.body || {};
    const payload = await appBackendRequest(req.admin, `/specialists/${encodeURIComponent(req.params.clinicianId)}/documents/${encodeURIComponent(req.params.documentType)}/review`, { method: "POST", body: { action, note, expectedVersion } });
    await audit(req, "APP_SPECIALIST_DOCUMENT_REVIEWED", { clinicianId: req.params.clinicianId, documentType: req.params.documentType, action: req.body.action }, req.params.clinicianId);
    res.json(payload);
  } catch (error) { next(error); }
}

export async function listAppFacilities(req, res, next) {
  try { const query = new URLSearchParams({ page: String(req.query.page || 1), limit: String(req.query.limit || 20) }); if (req.query.search) query.set("search", String(req.query.search)); res.json(await appBackendRequest(req.admin, `/facilities?${query}`)); } catch (error) { next(error); }
}

export async function getAppFacility(req, res, next) {
  try { const payload = await appBackendRequest(req.admin, `/facilities/${encodeURIComponent(req.params.facilityId)}`); await audit(req, "APP_FACILITY_PROFILE_VIEWED", { facilityId: req.params.facilityId }); res.json(payload); } catch (error) { next(error); }
}

export async function reviewAppFacilityDocument(req, res, next) {
  try { const payload = await appBackendRequest(req.admin, `/facilities/${encodeURIComponent(req.params.facilityId)}/documents/${encodeURIComponent(req.params.affiliationId)}/review`, { method: "POST", body: req.body }); await audit(req, "APP_FACILITY_DOCUMENT_REVIEWED", { facilityId: req.params.facilityId, affiliationId: req.params.affiliationId, action: req.body.action }); res.json(payload); } catch (error) { next(error); }
}

export async function reviewAppFacility(req, res, next) {
  try { const payload = await appBackendRequest(req.admin, `/facilities/${encodeURIComponent(req.params.facilityId)}/review`, { method: "POST", body: req.body }); await audit(req, "APP_FACILITY_REVIEWED", { facilityId: req.params.facilityId, action: req.body.action }); res.json(payload); } catch (error) { next(error); }
}

export async function getAppActivities(req, res, next) {
  try { const query = new URLSearchParams({ page: String(req.query.page || 1), limit: String(req.query.limit || 20), tab: String(req.query.tab || "APPOINTMENT") }); res.json(await appBackendRequest(req.admin, `/activities?${query}`)); } catch (error) { next(error); }
}
export async function getAppReports(req,res,next){try{res.json(await appBackendRequest(req.admin,"/reports"));}catch(error){next(error)}}

export async function getAppActivityAppointment(req, res, next) {
  try { const payload = await appBackendRequest(req.admin, `/activities/appointments/${encodeURIComponent(req.params.appointmentId)}`); await audit(req, "APP_APPOINTMENT_VIEWED", { appointmentId: req.params.appointmentId }); res.json(payload); } catch (error) { next(error); }
}

export async function endAppActivityConsultation(req, res, next) {
  try { const payload = await appBackendRequest(req.admin, `/activities/appointments/${encodeURIComponent(req.params.appointmentId)}/end`, { method: "POST", body: req.body }); await audit(req, "APP_CONSULTATION_ENDED", { appointmentId: req.params.appointmentId }, req.params.appointmentId); res.json(payload); } catch (error) { next(error); }
}

export async function getAppReferrals(req, res, next) {
  try { const query = new URLSearchParams({ page: String(req.query.page || 1), limit: String(req.query.limit || 20) }); res.json(await appBackendRequest(req.admin, `/referrals?${query}`)); } catch (error) { next(error); }
}

export async function getAppReferral(req, res, next) {
  try { const payload = await appBackendRequest(req.admin, `/referrals/${encodeURIComponent(req.params.referralId)}`); await audit(req, "APP_REFERRAL_VIEWED", { referralId: req.params.referralId }); res.json(payload); } catch (error) { next(error); }
}

export async function grantAppPatientRecordAccess(req, res, next) {
  try {
    const payload = await appBackendRequest(req.admin, `/patients/${encodeURIComponent(req.params.patientId)}/access-grants/${encodeURIComponent(req.params.grantId)}/grant`, { method: "POST", body: req.body });
    await audit(req, "APP_RECORD_ACCESS_GRANTED", { patientId: req.params.patientId, grantId: req.params.grantId, reason: req.body.reason }, req.params.patientId);
    res.json(payload);
  } catch (error) { next(error); }
}

export async function denyAppPatientRecordAccess(req, res, next) {
  try {
    const payload = await appBackendRequest(req.admin, `/patients/${encodeURIComponent(req.params.patientId)}/access-grants/${encodeURIComponent(req.params.grantId)}/deny`, { method: "POST", body: req.body });
    await audit(req, "APP_RECORD_ACCESS_DENIED", { patientId: req.params.patientId, grantId: req.params.grantId }, req.params.patientId);
    res.json(payload);
  } catch (error) { next(error); }
}

export async function revokeAppPatientRecordAccess(req, res, next) {
  try {
    const payload = await appBackendRequest(req.admin, `/patients/${encodeURIComponent(req.params.patientId)}/access-grants/${encodeURIComponent(req.params.grantId)}/revoke`, { method: "POST", body: req.body });
    await audit(req, "APP_RECORD_ACCESS_REVOKED", { patientId: req.params.patientId, grantId: req.params.grantId, reason: req.body.reason }, req.params.patientId);
    res.json(payload);
  } catch (error) { next(error); }
}

export async function suspendAppUser(req, res, next) {
  try {
    const payload = await appBackendRequest(req.admin, `/users/${encodeURIComponent(req.params.userId)}/suspensions`, { method: "POST", body: req.body });
    await audit(req, "APP_USER_SUSPENDED", { userId: req.params.userId, reason: req.body.reason }, req.params.userId);
    res.json(payload);
  } catch (error) { next(error); }
}

export async function liftAppUserSuspension(req, res, next) {
  try {
    const payload = await appBackendRequest(req.admin, `/users/${encodeURIComponent(req.params.userId)}/suspension`, { method: "DELETE" });
    await audit(req, "APP_USER_SUSPENSION_LIFTED", { userId: req.params.userId }, req.params.userId);
    res.json(payload);
  } catch (error) { next(error); }
}

export async function resetAppUserAccess(req, res, next) {
  try {
    const payload = await appBackendRequest(req.admin, `/users/${encodeURIComponent(req.params.userId)}/reset-access`, { method: "POST" });
    await audit(req, "APP_USER_ACCESS_RESET", { userId: req.params.userId }, req.params.userId);
    res.json(payload);
  } catch (error) { next(error); }
}

export async function getAppDashboard(req, res, next) {
  try {
    const data = await appBackendRequest(req.admin, "/dashboard", { timeoutMs: 20000 });
    if (!data || !Array.isArray(data.overview)) throw Object.assign(new Error("Dashboard data is unavailable."), { statusCode: 502 });
    res.setHeader("Cache-Control", "no-store");
    res.json(data);
  } catch (error) { next(error); }
}

export async function listAppClassificationRequests(req, res, next) {
  try {
    const status = String(req.query.status || 'PENDING_REVIEW');
    const payload = await appBackendRequest(req.admin, `/classification-requests?status=${encodeURIComponent(status)}`);
    // App-signed document links must resolve against the app backend, not Admin's origin.
    const { config } = await import('../config.js');
    res.json({ ...payload, requests: payload.requests.map(item => ({ ...item, documentUrl: item.documentUrl?.startsWith('/api/assets?') ? new URL(item.documentUrl, config.appApiUrl).href : null })) });
  } catch (error) { next(error); }
}
export async function reviewAppClassificationRequest(req, res, next) {
  try {
    const { decision, rejectionReason, credentialReviewed, identityReviewed } = req.body || {};
    res.json(await appBackendRequest(req.admin, `/classification-requests/${encodeURIComponent(req.params.id)}/review`, { method: 'POST', body: { decision, rejectionReason, credentialReviewed, identityReviewed } }));
  } catch (error) { next(error); }
}

export async function getAppClassificationRequest(req,res,next) {
  try {
    const payload=await appBackendRequest(req.admin, `/classification-requests/${encodeURIComponent(req.params.id)}`);
    const {config}=await import('../config.js');
    const secureUrl=value=>value?.startsWith('/api/assets?')?new URL(value,config.appApiUrl).href:null;
    const request=payload.request;
    res.json({...payload,request:{...request,documentUrl:secureUrl(request.documentUrl),clinician:{...request.clinician,licenseDocumentUrl:secureUrl(request.clinician.licenseDocumentUrl),degreeDocumentUrl:secureUrl(request.clinician.degreeDocumentUrl)}}});
  }catch(error){next(error);}
}

const ALLIED_LIST_STATUSES = ['NOT_SUBMITTED', 'PENDING_VERIFICATION', 'APPROVED', 'REJECTED'];

// Forwards pagination, search and status to the clinical service. With none of them the request is unchanged,
// so existing callers keep the full list.
export async function listAppAlliedMedicalOfficers(req, res, next) {
  try {
    const params = req.query || {};
    const query = new URLSearchParams();
    for (const key of ['page', 'limit']) if (params[key] !== undefined) query.set(key, String(params[key]));
    if (params.search !== undefined) query.set('search', String(params.search));
    if (params.status !== undefined) {
      const status = String(params.status);
      if (!ALLIED_LIST_STATUSES.includes(status)) {
        return res.status(400).json({ message: 'Choose a valid verification status: NOT_SUBMITTED, PENDING_VERIFICATION, APPROVED or REJECTED.' });
      }
      query.set('status', status);
    }
    const suffix = query.toString() ? `?${query}` : '';
    res.json(await appBackendRequest(req.admin, `/allied-medical-officers${suffix}`));
  } catch (error) { next(error); }
}

export async function getAppAlliedMedicalOfficer(req, res, next) {
  try {
    const payload = await appBackendRequest(req.admin, `/allied-medical-officers/${encodeURIComponent(req.params.clinicianId)}`);
    const { config } = await import('../config.js');
    const localUrl = value => value?.startsWith('/api/assets?') ? new URL(value, config.appApiUrl).href : value;
    if (payload.credential) {
      payload.credential.certificateUrl = localUrl(payload.credential.certificateUrl);
      payload.credential.licenceUrl = localUrl(payload.credential.licenceUrl);
    }
    for (const document of payload.employmentDocuments || []) document.url = localUrl(document.url);
    for (const event of payload.verificationHistory || []) event.documentUrl = localUrl(event.documentUrl);
    await audit(req, 'APP_ALLIED_PROFILE_VIEWED', { clinicianId: req.params.clinicianId });
    res.json(payload);
  } catch (error) { next(error); }
}

export async function reviewAppAlliedMedicalOfficer(req, res, next) {
  try {
    const { action, note, expectedVersion } = req.body || {};
    const payload = await appBackendRequest(req.admin, `/allied-medical-officers/${encodeURIComponent(req.params.clinicianId)}/review`, { method: 'POST', body: { action, note, expectedVersion, documentType: req.body.documentType } });
    await audit(req, 'APP_ALLIED_CREDENTIAL_REVIEWED', { clinicianId: req.params.clinicianId, action }, req.params.clinicianId);
    res.json(payload);
  } catch (error) { next(error); }
}

export async function listAppGuestClinicians(req, res, next) {
  try {
    const page = Number(req.query.page || 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000) return res.status(400).json({message: 'Invalid page.'});
    const payload = await appBackendRequest(req.admin, `/guest-clinicians?page=${page}`);
    await audit(req, 'APP_GUEST_CLINICIANS_VIEWED', {page});
    res.setHeader('Cache-Control', 'no-store');
    res.json(payload);
  } catch (error) { next(error); }
}
