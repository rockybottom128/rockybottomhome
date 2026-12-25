import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers/d1.mjs';
import {visitorChallengeConfig,verifyVisitorChallenge,VisitorChallengeError} from '../src/server/turnstile.ts';
const keys={TURNSTILE_SITE_KEY:'fictional-site-key-for-unit-tests',TURNSTILE_SECRET_KEY:'fictional-secret-key-for-unit-tests'};
function setup(){const f=fixture();Object.assign(f.env,keys,{APP_ORIGIN:'https://example.com',MAIL_MODE:'resend',OTP_SECRET:'fictional-otp-secret'});return f;}
const valid=()=>({success:true,hostname:'example.com',action:'visitor_email',challenge_ts:new Date().toISOString()});
const rejects=status=>error=>error instanceof VisitorChallengeError&&error.status===status&&!error.message.includes('secret');

test('missing config, dummy keys and remote test mode fail closed; public config never exposes secret',()=>{
 assert.equal(visitorChallengeConfig({}),null);
 for(const override of [{TURNSTILE_SITE_KEY:''},{TURNSTILE_SECRET_KEY:''},{TURNSTILE_MODE:'off'},{TURNSTILE_MODE:'local-test'},{TURNSTILE_SECRET_KEY:'1x0000000000000000000000000000000AA'},{TURNSTILE_SITE_KEY:'1x00000000000000000000AA'}])assert.equal(visitorChallengeConfig({...keys,APP_ORIGIN:'https://example.com',MAIL_MODE:'test',...override}),null);
 assert.deepEqual(visitorChallengeConfig({...keys,APP_ORIGIN:'https://example.com'}),{mode:'managed',siteKey:keys.TURNSTILE_SITE_KEY});
 for(const origin of ['http://localhost:4325','http://127.0.0.1:4325','http://[::1]:4325'])assert.deepEqual(visitorChallengeConfig({APP_ORIGIN:origin,MAIL_MODE:'test',TURNSTILE_MODE:'local-test'}),{mode:'local-test'});
 for(const origin of ['https://localhost','http://localhost.evil.test','http://127.0.0.1.evil.test'])assert.equal(visitorChallengeConfig({APP_ORIGIN:origin,MAIL_MODE:'test',TURNSTILE_MODE:'local-test'}),null);
 assert.equal(visitorChallengeConfig({APP_ORIGIN:'http://localhost',MAIL_MODE:'resend',TURNSTILE_MODE:'local-test'}),null);
});

test('valid proof checks fixed provider contract and is stored only as a digest',async()=>{
 const {env,db}=setup();let calls=0;
 try{
  await verifyVisitorChallenge(env,'private-proof','192.0.2.1',async(url,options)=>{
   calls++;assert.equal(url,'https://challenges.cloudflare.com/turnstile/v0/siteverify');assert.equal(options.method,'POST');assert.equal(options.redirect,'manual');assert.ok(options.signal);
   assert.deepEqual(JSON.parse(options.body),{secret:keys.TURNSTILE_SECRET_KEY,response:'private-proof',remoteip:'192.0.2.1'});
   return Response.json(valid());
  });
  assert.equal(calls,1);const rows=db.prepare('SELECT * FROM request_limits').all();assert.equal(rows.length,1);assert.match(rows[0].key,/^[a-f0-9]{64}$/);assert.equal(rows[0].count,1);assert.ok(rows[0].expires_at>Date.now());
 }finally{db.close();}
});

test('missing, malformed, failed, stale, wrong-action and wrong-host proofs are rejected',async()=>{
 const {env,db}=setup();let calls=0;
 const provider=async()=>{calls++;return Response.json(valid());};
 try{
  for(const token of [undefined,null,123,{},'', '   ','x'.repeat(2049)])await assert.rejects(verifyVisitorChallenge(env,token,'local',provider),rejects(403));
  assert.equal(calls,0);
  await assert.rejects(verifyVisitorChallenge({...env,TURNSTILE_SECRET_KEY:''},'token','local',provider),rejects(503));assert.equal(calls,0);
  for(const patch of [{success:false},{success:'true'},{hostname:'evil.test'},{action:'another_form'},{challenge_ts:undefined},{challenge_ts:'bad'},{challenge_ts:new Date(Date.now()-301000).toISOString()},{challenge_ts:new Date(Date.now()+60000).toISOString()}])await assert.rejects(verifyVisitorChallenge(env,'token','local',async()=>Response.json({...valid(),...patch})),rejects(403));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM request_limits').get().n,0);
 }finally{db.close();}
});

test('provider outages, invalid JSON and secret misconfiguration return safe unavailable errors',async()=>{
 const {env,db}=setup();
 try{
  for(const provider of [async()=>{throw new Error('sensitive secret/network error')},async()=>new Response('',{status:503}),async()=>new Response('not-json'),async()=>Response.json(null),async()=>Response.json({success:false,'error-codes':['invalid-input-secret']}),async()=>Response.json({success:false,'error-codes':['internal-error']})])await assert.rejects(verifyVisitorChallenge(env,'token','local',provider),rejects(503));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM request_limits').get().n,0);
 }finally{db.close();}
});

test('concurrent provider-approved replays allow exactly one request; local fixture has the same guard',async()=>{
 for(const local of [false,true]){
  const {env,db}=setup();if(local)Object.assign(env,{APP_ORIGIN:'http://127.0.0.1:4325',MAIL_MODE:'test',TURNSTILE_MODE:'local-test'});
  const token=local?'local-test:'+crypto.randomUUID():'duplicate-provider-token';let calls=0;
  const provider=async()=>{calls++;return Response.json(valid());};
  try{
   const results=await Promise.allSettled([verifyVisitorChallenge(env,token,'local',provider),verifyVisitorChallenge(env,token,'local',provider)]);
   assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.ok(results.some(x=>x.status==='rejected'&&rejects(403)(x.reason)));
   assert.equal(calls,local?0:2);
   if(local)await assert.rejects(verifyVisitorChallenge(env,'not-a-local-proof','local',provider),rejects(403));
  }finally{db.close();}
 }
});
