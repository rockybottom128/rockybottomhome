// Exercise the real owner HTTP handlers, shared actions, D1 rules and rate limits.
// Replace only the Workers context and session lookup; mail stays in local test mode.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import {fixture} from './helpers/d1.mjs';
import {globSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {dayKey,plusDays} from '../src/lib/viewings/calendar.ts';
import {uniqueInstant} from '../src/lib/viewings/availability.ts';
const dir=mkdtempSync(join(tmpdir(),'rb-owner-actions-')),routes={};
let state,dashboard;
try{
 for(const file of globSync('src/{server,lib,pages/api/owner}/**/*.ts')){
  const source=readFileSync(file,'utf8').replace(/from '(\.[^']+)'/g,(_,path)=>`from '${path.replace(/\.ts$/,'')}.mjs'`),out=join(dir,file.replace(/\.ts$/,'.mjs'));
  mkdirSync(dirname(out),{recursive:true});
  writeFileSync(out,ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText);
 }
 writeFileSync(join(dir,'state.mjs'),'export const state={};');
 writeFileSync(join(dir,'src/server/runtime.mjs'),"import {state} from '../../state.mjs'; export const runtime=()=>state.env; export const waitUntil=()=>{};");
 writeFileSync(join(dir,'src/server/owner-auth.mjs'),"import {state} from '../../state.mjs'; export const getOwner=async()=>state.owner;");
 const load=path=>import(pathToFileURL(join(dir,path)).href);
 ({state}=await load('state.mjs'));dashboard=await load('src/server/owner-dashboard.mjs');
 for(const name of ['bookings','punch-list','punch-reports','messages','email-recovery'])routes[name]=await load(`src/pages/api/owner/${name}.mjs`);
}finally{rmSync(dir,{recursive:true,force:true});}
const origin='http://127.0.0.1:4325',day=plusDays(dayKey(),1),uuid=()=>crypto.randomUUID();
function setup(){
 const f=fixture();
 Object.assign(f.env,{APP_ORIGIN:origin,AUTH_ENABLED:'true',AUTH_SECRET:'a'.repeat(40),OTP_SECRET:'b'.repeat(40),MAIL_MODE:'test',MAIL_ALLOWED_RECIPIENTS:'visitor@example.com'});
 f.db.exec("INSERT INTO owner_accounts VALUES ('a','a@example.com','auth-a','active',1),('b','b@example.com','auth-b','active',2),('gone','gone@example.com','auth-c','removed',3);INSERT INTO visitors(id,email_normalized,email_verified_at,created_at) VALUES ('v','visitor@example.com',1,1)");
 Object.assign(state,{env:f.env,owner:{id:'a',email_normalized:'a@example.com'}});
 return f;
}
function booking(db,id='booking',hour=10){
 const start=uniqueInstant(day,hour*60);
 db.prepare("INSERT INTO availability_slots(id,starts_at,ends_at,mode,enabled) VALUES (?,?,?,'owner_coordinated',1)").run('slot-'+id,start,start+3600000);
 db.prepare("INSERT INTO bookings(id,visitor_id,slot_id,starts_at,ends_at,mode,source,referral_verified,agent_attending,status,revision,created_at,validation_status) VALUES (?,'v',?,?,?,'owner_coordinated','public',0,0,'requested',1,1,'simulated_pass')").run(id,'slot-'+id,start,start+3600000);
}
async function call(name,input,query=''){
 const url=new URL(`${origin}/api/owner/${name}${query}`);
 const request=new Request(url,input?{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(input)}:{});
 const response=await routes[name][input?'POST':'GET']({request,url});
 return {...await response.json(),status:response.status};
}
const count=(db,table)=>db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n;
const spend=async(max,run)=>{for(let i=0;i<max;i++)assert.notEqual((await run()).status,429);assert.equal((await run()).status,429);};

test('approval saves the booking, sends one email and reports its delivery',async()=>{
 const {db}=setup();try{
  booking(db);const input={action:'approve',id:'booking',revision:1};
  assert.equal((await call('bookings',input)).status,400);
  const saved=await call('bookings',{...input,acknowledge_simulation:true});
  assert.equal(saved.status,200);assert.equal(saved.emailStatus,'sent');assert.equal(saved.localTest,true);
  assert.equal(db.prepare('SELECT status FROM bookings').get().status,'approved');assert.equal(count(db,'local_test_mail'),1);
  assert.equal((await call('bookings',{...input,acknowledge_simulation:true})).status,409);
  assert.equal((await call('bookings',{action:'send-email',email_id:saved.emailId})).emailStatus,'sent');
  assert.equal(count(db,'local_test_mail'),1);
  const invalid=await call('bookings',{action:'send-email'});
  assert.equal(invalid.status,400);assert.equal(invalid.error,'Invalid email action.');
 }finally{db.close();}
});
test('a booking change stays saved when its email fails, and the retry sends it',async()=>{
 const {db}=setup();try{
  booking(db);db.exec('UPDATE visitor_allowlist_state SET initialized=1');
  const saved=await call('bookings',{action:'cancel',id:'booking',revision:1,reason:'Weather closure'});
  assert.equal(saved.status,200);assert.equal(saved.emailStatus,'failed');assert.equal(saved.localTest,false);
  assert.equal(db.prepare('SELECT status FROM bookings').get().status,'canceled');
  db.exec("INSERT INTO visitor_allowlist_entries(id,kind,value) VALUES ('allow','email','visitor@example.com')");
  assert.equal((await call('bookings',{action:'send-email',email_id:saved.emailId})).emailStatus,'sent');
 }finally{db.close();}
});
test('punch-list actions keep setup checks, validation and a separate allowance per owner',async()=>{
 const {db}=setup();try{
  const listed=await call('punch-list');
  assert.equal(listed.bulkAvailable,true);assert.equal(listed.reportsAvailable,true);assert.equal(listed.deliveryMode,'test');assert.ok(listed.setupMessage);
  assert.equal((await call('punch-list',{action:'create',id:'one',label:'Fix door'})).status,200);
  const duplicate=await call('punch-list',{action:'bulk-create',id:uuid(),labels:'Fix door'});
  assert.equal(duplicate.status,409);assert.equal(duplicate.code,'PUNCH_DUPLICATES');
  await spend(58,()=>call('punch-list',{action:'unknown'}));
  state.owner={id:'b',email_normalized:'b@example.com'};
  assert.equal((await call('punch-list',{action:'create',id:'two',label:'Paint wall'})).status,200);
  db.exec('DROP TABLE punch_batches');
  const before=count(db,'request_limits'),blocked=await call('punch-list',{action:'bulk-create',id:uuid(),labels:'New'});
  assert.equal(blocked.status,503);assert.equal(blocked.code,'PUNCH_SETUP_REQUIRED');assert.equal(count(db,'request_limits'),before);
 }finally{db.close();}
});
test('reports require the reviewed delivery mode, send once and stay limited',async()=>{
 const {db}=setup();try{
  await call('punch-list',{action:'create',id:'one',label:'Fix door'});
  const id=uuid(),prepared=await call('punch-reports',{action:'prepare',id,owners:['b'],custom:''});
  assert.equal(prepared.status,200);assert.equal(count(db,'local_test_mail'),0);
  assert.equal((await call('punch-reports',{action:'send',id,deliveryMode:'resend'})).status,409);
  assert.equal(count(db,'local_test_mail'),0);
  for(let i=0;i<2;i++)assert.equal((await call('punch-reports',{action:'send',id,deliveryMode:'test'})).recipients[0].status,'sent');
  assert.equal(count(db,'local_test_mail'),1);
  const history=await call('punch-reports');
  assert.equal(history.deliveryMode,'test');assert.equal(history.history.length,1);
  const invalid=await call('punch-reports',{action:'unknown'});
  assert.equal(invalid.status,400);assert.equal(invalid.error,'Invalid report action.');
  await spend(15,()=>call('punch-reports',{action:'unknown'}));
  db.exec('DROP TABLE punch_report_deliveries');
  assert.equal((await call('punch-reports')).status,503);
  assert.equal((await call('punch-reports',{action:'prepare'})).code,'PUNCH_SETUP_REQUIRED');
 }finally{db.close();}
});
test('messages and email reviews keep their own allowances',async()=>{
 const {db}=setup();try{
  booking(db);
  const sent=await call('messages',{action:'create',visitor_id:'v',subject:'Parking',body:'Use the lower drive.',request_key:uuid()});
  assert.equal(sent.status,200);assert.equal(count(db,'conversation_threads'),1);assert.equal(count(db,'local_test_mail'),0);
  await spend(29,()=>call('messages',{action:'unknown'}));
  await spend(30,()=>call('email-recovery',{kind:'unknown'}));
  assert.equal((await call('messages')).threads.length,1);assert.equal((await call('email-recovery')).status,200);
 }finally{db.close();}
});
test('owner actions refuse a request without an active owner',async()=>{
 const {db}=setup();try{
  state.owner=null;
  for(const name of Object.keys(routes))assert.equal((await call(name,{action:'create'})).status,401,name);
  assert.equal(count(db,'request_limits'),0);
 }finally{db.close();}
});
test('dashboard queries omit removed owners and find outstanding mail and the next showing',async()=>{
 const {db,env}=setup();try{
  assert.deepEqual((await dashboard.currentOwners(env)).map(o=>o.id),['a','b']);
  assert.equal((await dashboard.recentVisitors(env))[0].email_normalized,'visitor@example.com');
  assert.equal(await dashboard.nextShowingDay(env,'requested'),null);
  booking(db);
  assert.equal(await dashboard.nextShowingDay(env,'requested'),day);assert.equal(await dashboard.nextShowingDay(env,'approved'),null);
  db.exec('UPDATE visitor_allowlist_state SET initialized=1');
  const {emailId}=await call('bookings',{action:'cancel',id:'booking',revision:1,reason:'Weather closure'});
  assert.deepEqual((await dashboard.outstandingBookingEmails(env)).map(e=>[e.id,e.status]),[[emailId,'failed']]);
  assert.equal(await dashboard.nextShowingDay(env,'requested'),null);
 }finally{db.close();}
});
