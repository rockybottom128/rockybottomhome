// Exercise the actual route with real validation/rate limiting, but fake mail
// and provider boundaries. No Cloudflare endpoint or real email is contacted.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import {fixture} from './helpers/d1.mjs';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
const dir=mkdtempSync(join(tmpdir(),'rb-antibot-route-'));
for(const name of ['env','rate-limit','crypto','turnstile']){
 const source=readFileSync(`src/server/${name}.ts`,'utf8').replace(/from '(\.\/[^']+)'/g,(_,p)=>"from '"+p.replace(/\.ts$/,'')+".mjs'");
 writeFileSync(join(dir,name+'.mjs'),ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText);
}
writeFileSync(join(dir,'runtime.mjs'),`let env;export function setEnv(value){env=value}export function runtime(){return env}`);
writeFileSync(join(dir,'settings.mjs'),`export async function visitorDemoEnabled(){return true}`);
writeFileSync(join(dir,'visitor-auth.mjs'),`export const calls={send:0,verify:0};export async function sendVisitorCode(){calls.send++}export async function verifyVisitorCode(){calls.verify++;return 'fixture-session'}export async function useSignInLink(){return null}export function visitorCookie(){return 'fixture-cookie'}export async function getVisitor(){return {id:'fixture-visitor'}}`);
const route=readFileSync('src/pages/api/visitor/[action].ts','utf8').replace(/from '\.\.\/\.\.\/\.\.\/server\/([^']+)'/g,(_,name)=>`from './${name}.mjs'`);
writeFileSync(join(dir,'route.mjs'),ts.transpileModule(route,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText);
const {POST}=await import(pathToFileURL(join(dir,'route.mjs')).href);
const {setEnv}=await import(pathToFileURL(join(dir,'runtime.mjs')).href);
const {calls}=await import(pathToFileURL(join(dir,'visitor-auth.mjs')).href);
rmSync(dir,{recursive:true,force:true});

test('route requires a provider-approved proof before mail; outages and replays cannot bypass it',async()=>{
 const {env,db}=fixture();const oldFetch=globalThis.fetch;
 Object.assign(env,{APP_ORIGIN:'https://example.com',AUTH_ENABLED:'true',AUTH_SECRET:'fictional-auth-secret'.repeat(3),OTP_SECRET:'fictional-otp-secret'.repeat(3),MAIL_MODE:'resend'});setEnv(env);
 const request=(action,data={})=>POST({params:{action},request:new Request('https://example.com/api/visitor/'+action,{method:'POST',headers:{origin:env.APP_ORIGIN,'content-type':'application/json'},body:JSON.stringify({email:'visitor@example.com',...data})})});
 let providerCalls=0;
 globalThis.fetch=async()=>{providerCalls++;return Response.json({success:true,hostname:'example.com',action:'visitor_email',challenge_ts:new Date().toISOString()})};
 try{
  assert.equal((await request('send',{challengeToken:'proof'})).status,503);assert.equal(calls.send,0);assert.equal(providerCalls,0);
  Object.assign(env,{TURNSTILE_SITE_KEY:'fictional-site-key-for-unit-tests',TURNSTILE_SECRET_KEY:'fictional-secret-key-for-unit-tests'});
  assert.equal((await request('send',{TURNSTILE_MODE:'local-test'})).status,403);assert.equal(calls.send,0);assert.equal(providerCalls,0);
  const approved=globalThis.fetch;
  globalThis.fetch=async()=>{throw new Error('private provider details')};
  const unavailable=await request('send',{challengeToken:'outage'});assert.equal(unavailable.status,503);assert.doesNotMatch(await unavailable.text(),/private provider/);assert.equal(calls.send,0);
  globalThis.fetch=approved;
  assert.equal((await request('send',{challengeToken:'one-use-proof'})).status,200);assert.equal(calls.send,1);
  assert.equal((await request('send',{challengeToken:'one-use-proof'})).status,403);assert.equal(calls.send,1);
  // An outage/configuration problem never adds a challenge to the other routes.
  delete env.TURNSTILE_SECRET_KEY;const before=providerCalls;
  for(const action of ['verify','demo-access','sign-out'])assert.equal((await request(action,{code:'12345678'})).status,200);
  assert.equal(calls.verify,1);assert.equal(providerCalls,before);
  env.TURNSTILE_SECRET_KEY='fictional-secret-key-for-unit-tests';db.exec('DELETE FROM request_limits');
  for(let i=0;i<20;i++)assert.equal((await request('send')).status,403);
  const throttled=await request('send');assert.equal(throttled.status,429);assert.ok(Number(throttled.headers.get('retry-after'))>0);assert.equal(calls.send,1);assert.equal(providerCalls,before);
 }finally{globalThis.fetch=oldFetch;db.close();}
});
