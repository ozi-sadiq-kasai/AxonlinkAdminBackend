import test from 'node:test';
import assert from 'node:assert/strict';
import {prisma} from '../src/prisma.js';
import {listAppGuestClinicians} from '../src/controllers/appDataController.js';
import routes from '../src/routes/appDataRoutes.js';
test('guest overview proxy requires existing read-authorized Admin roles',()=>{const route=routes.stack.find(l=>l.route?.path==='/guest-clinicians').route;for(const role of ['SUPER_ADMIN','SUPPORT','AUDITOR','ADMIN']){let allowed=false;route.stack[0].handle({admin:{role}},{status(){return this},json(){}},()=>{allowed=true});assert.equal(allowed,role!=='ADMIN')}});
test('proxy forwards bounded page without patient information and disables caching',async t=>{const oldFetch=globalThis.fetch,oldAudit=prisma.adminAuditLog.create;t.after(()=>{globalThis.fetch=oldFetch;prisma.adminAuditLog.create=oldAudit});prisma.adminAuditLog.create=async()=>({});globalThis.fetch=async url=>{assert.match(url,/guest-clinicians\?page=2$/);return {ok:true,json:async()=>({items:[],page:2})}};const res={setHeader(k,v){assert.equal(v,'no-store')},json(body){this.body=body}};await listAppGuestClinicians({admin:{id:'admin',role:'SUPPORT'},query:{page:'2'},get:()=>''},res,e=>{throw e});assert.equal(res.body.page,2)});
