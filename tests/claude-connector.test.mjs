// Play the part of Claude against the real approval, token and MCP routes with D1
// rules. Only the Workers context, session lookup and Claude's description are replaced.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import {createHash,randomBytes} from 'node:crypto';
import {globSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {fixture} from './helpers/d1.mjs';
import {dayKey,plusDays} from '../src/lib/viewings/calendar.ts';
import {uniqueInstant} from '../src/lib/viewings/availability.ts';
const dir=mkdtempSync(join(tmpdir(),'rb-claude-'));
let state,connections,clients,tokenRoute,mcpRoute,ownerRoute;
try{
 for(const file of globSync('src/{server,lib,pages/api/owner,pages/oauth}/**/*.ts').concat('src/pages/mcp.ts')){
  const source=readFileSync(file,'utf8').replace(/from '(\.[^']+)'/g,(_,path)=>`from '${path.replace(/\.ts$/,'')}.mjs'`),out=join(dir,file.replace(/\.ts$/,'.mjs'));
  mkdirSync(dirname(out),{recursive:true});
  writeFileSync(out,ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText);
 }
 writeFileSync(join(dir,'state.mjs'),'export const state={};');
 writeFileSync(join(dir,'src/server/runtime.mjs'),"import {state} from '../../state.mjs'; export const runtime=()=>state.env; export const waitUntil=()=>{};");
 writeFileSync(join(dir,'src/server/owner-auth.mjs'),"import {state} from '../../state.mjs'; export const getOwner=async()=>state.owner;");
 const load=path=>import(pathToFileURL(join(dir,path)).href);
 ({state}=await load('state.mjs'));connections=await load('src/server/claude-connections.mjs');clients=await load('src/server/claude-clients.mjs');
 tokenRoute=await load('src/pages/oauth/token.mjs');mcpRoute=await load('src/pages/mcp.mjs');ownerRoute=await load('src/pages/api/owner/claude-connections.mjs');
}finally{rmSync(dir,{recursive:true,force:true});}
const origin='https://fixture.example.com',clientId='https://claude.ai/oauth/fixture-client',redirect='https://claude.ai/api/mcp/auth_callback',hour=3600000,day=24*hour;
const description={client_id:clientId,client_name:'Claude',redirect_uris:[redirect,'http://localhost/callback','http://127.0.0.1/callback']};
let published=description;
let mailbox=null,mailStatus=200;
globalThis.fetch=async (url,init)=>{
 if(mailbox&&url==='https://api.resend.com/emails'){mailbox.push(JSON.parse(init.body));return new Response(JSON.stringify({id:'receipt-'+mailbox.length}),{status:mailStatus});}
 assert.equal(url,clientId,'Only the client description may be fetched');return new Response(JSON.stringify(published));
};
function setup(){
 const f=fixture();published=description;mailbox=null;mailStatus=200;
 Object.assign(f.env,{APP_ORIGIN:origin,AUTH_ENABLED:'true',CONNECTOR_ENABLED:'true',AUTH_SECRET:'a'.repeat(40),OTP_SECRET:'b'.repeat(40),MAIL_MODE:'resend'});
 f.db.exec("INSERT INTO owner_accounts VALUES ('a','a@example.com','auth-a','active',1),('b','b@example.com','auth-b','active',2);INSERT INTO visitors(id,email_normalized,email_verified_at,created_at) VALUES ('v','visitor@example.com',1,1)");
 f.db.exec("INSERT INTO auth_user(id,name,email,created_at,updated_at) VALUES ('auth-a','Owner','a@example.com',0,0);INSERT INTO auth_account(id,account_id,provider_id,user_id,password,created_at,updated_at) VALUES ('p','auth-a','credential','auth-a','old',0,0)");
 Object.assign(state,{env:f.env,owner:{id:'a',email_normalized:'a@example.com'}});
 return f;
}
const count=(db,table)=>db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n;
const pkce=()=>{const verifier=randomBytes(32).toString('base64url');return {verifier,challenge:createHash('sha256').update(verifier).digest('base64url')};};
const query=(challenge,extra={})=>new URLSearchParams({response_type:'code',client_id:clientId,redirect_uri:redirect,code_challenge:challenge,code_challenge_method:'S256',state:'opaque state',resource:origin+'/mcp',...extra});
async function owner(input,from=origin){
 const response=await ownerRoute.POST({request:new Request(origin+'/api/owner/claude-connections',{method:'POST',headers:{origin:from,'content-type':'application/json'},body:JSON.stringify(input)})});
 return {...await response.json(),status:response.status};
}
async function exchange(values,type='application/x-www-form-urlencoded'){
 const response=await tokenRoute.POST({request:new Request(origin+'/oauth/token',{method:'POST',headers:{'content-type':type},body:new URLSearchParams({client_id:clientId,...values}).toString()})});
 return {...await response.json(),status:response.status};
}
async function approve(extra={}){
 const {verifier,challenge}=pkce(),saved=await owner({action:'approve',request:'?'+query(challenge,extra)});
 assert.equal(saved.status,200,saved.error);const back=new URL(saved.location);
 return {back,form:{grant_type:'authorization_code',code:back.searchParams.get('code'),code_verifier:verifier,redirect_uri:extra.redirect_uri??redirect}};
}
async function connect(extra){const {form}=await approve(extra);const tokens=await exchange(form);assert.equal(tokens.status,200);return tokens;}
const renew=value=>exchange({grant_type:'refresh_token',refresh_token:value});
async function mcp(token,message,headers={},method='POST'){
 const response=await mcpRoute.ALL({request:new Request(origin+'/mcp',{method,headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{}),...headers},...(method==='POST'?{body:typeof message==='string'?message:JSON.stringify({jsonrpc:'2.0',id:1,...message})}:{})})});
 const text=await response.text();return {status:response.status,headers:response.headers,...(text?JSON.parse(text):{})};
}
async function tool(token,name,args){
 const {result}=await mcp(token,{method:'tools/call',params:{name,arguments:args}});
 return {isError:result.isError,text:result.content[0].text,...(result.isError?{}:JSON.parse(result.content[0].text))};
}

test('an approved sign-in gives Claude its own token, stored only as a digest',async()=>{
 const {db}=setup();try{
  const {back,form}=await approve();
  assert.equal(back.origin+back.pathname,redirect);assert.equal(back.searchParams.get('state'),'opaque state');assert.equal(back.searchParams.get('iss'),origin);
  const tokens=await exchange(form);
  assert.equal(tokens.status,200);assert.equal(tokens.token_type,'Bearer');assert.equal(tokens.expires_in,3600);assert.equal(tokens.scope,'dashboard:read dashboard:write offline_access');
  const stored=JSON.stringify([db.prepare('SELECT * FROM claude_codes').all(),db.prepare('SELECT * FROM claude_tokens').all(),db.prepare('SELECT * FROM claude_connections').all()]);
  for(const secret of [form.code,tokens.access_token,tokens.refresh_token])assert.ok(!stored.includes(secret));
  assert.equal((await tool(tokens.access_token,'get_overview')).signed_in_as,'a@example.com');
  assert.equal((await mcp(tokens.refresh_token,{method:'ping'})).status,401,'A renewal token is not an access token');
  assert.deepEqual(db.prepare('SELECT action,actor_id FROM audit_events').all().map(r=>({...r})),[{action:'claude_connected',actor_id:'a'}]);
 }finally{db.close();}
});
test('approval needs an active owner, this site’s own page and a genuine Claude client',async()=>{
 const {db,env}=setup();try{
  const {challenge}=pkce(),request='?'+query(challenge);
  assert.equal((await owner({action:'approve',request},'https://attacker.example')).status,400);
  for(const extra of [{client_id:'https://attacker.example/client'},{client_id:'https://claude.ai.attacker.example/c'},{client_id:'https://user@claude.ai/oauth/fixture-client'},{client_id:'http://127.0.0.1:4326/client'},{redirect_uri:'https://attacker.example/cb'},{redirect_uri:redirect+'?x=1'},{redirect_uri:'http://claude.ai/api/mcp/auth_callback'},{redirect_uri:'http://localhost:9999/other'}]){
   const refused=await owner({action:'approve',request:'?'+query(challenge,extra)});assert.equal(refused.status,400,JSON.stringify(extra));assert.equal(refused.location,undefined);
  }
  assert.equal((await owner({action:'approve',request:request+'&redirect_uri=https://attacker.example'})).status,400,'Repeated parameters are refused');
  db.exec('DELETE FROM request_limits');
  for(const [extra,error] of [[{response_type:'token'},'unsupported_response_type'],[{code_challenge_method:'plain'},'invalid_request'],[{resource:'https://other.example/mcp'},'invalid_target']])
   assert.equal(new URL((await owner({action:'approve',request:'?'+query(challenge,extra)})).location).searchParams.get('error'),error);
  published={...description,client_id:'https://claude.ai/other'};assert.equal((await owner({action:'approve',request})).status,400);published=description;
  state.owner=null;assert.equal((await owner({action:'approve',request})).status,401);
  state.owner={id:'a'};db.exec("UPDATE owner_accounts SET status='removed' WHERE id='a'");assert.equal((await owner({action:'approve',request})).status,400);
  assert.equal(count(db,'claude_codes'),0);
  // Fictional clients exist only for loopback sites with fake mail.
  assert.throws(()=>clients.clientAddress({...env,MAIL_MODE:'test'},'http://127.0.0.1:4326/client'));
  assert.throws(()=>clients.clientAddress({...env,APP_ORIGIN:'http://127.0.0.1:4325'},'http://127.0.0.1:4326/client'));
 }finally{db.close();}
});
test('Claude Code may return to a loopback address on any port',async()=>{
 const {db}=setup();try{
  for(const uri of ['http://localhost:3118/callback','http://127.0.0.1:50123/callback']){const {back,form}=await approve({redirect_uri:uri});assert.equal(back.origin+back.pathname,uri);assert.equal((await exchange(form)).status,200);}
 }finally{db.close();}
});
test('sign-in codes are short-lived, bound to their request and usable once',async()=>{
 const {db}=setup();try{
  const {form}=await approve();
  for(const wrong of [{code_verifier:pkce().verifier},{redirect_uri:'http://localhost/callback'},{code:'unknown'},{client_id:'https://claude.ai/oauth/other'}])assert.equal((await exchange({...form,...wrong})).error,'invalid_grant');
  assert.equal((await exchange({...form,client_id:'https://attacker.example/c'})).error,'invalid_client');
  assert.equal((await exchange({...form,resource:'https://other.example'})).error,'invalid_target');
  assert.equal((await exchange({...form,grant_type:'password'})).error,'unsupported_grant_type');
  assert.equal((await exchange(form,'application/json')).status,400);
  const tokens=await exchange(form);assert.equal(tokens.status,200);
  assert.equal((await exchange(form)).error,'invalid_grant');
  assert.equal((await mcp(tokens.access_token,{method:'ping'})).status,401,'A replayed code ends the connection it created');
  const late=await approve();db.exec('UPDATE claude_codes SET expires_at=1 WHERE connection_id IS NULL');
  assert.equal((await exchange(late.form)).error,'invalid_grant');
  const race=await approve(),both=await Promise.all([exchange(race.form),exchange(race.form)]);
  assert.ok(both.filter(r=>r.status===200).length<=1);
 }finally{db.close();}
});
test('renewal replaces both tokens, tolerates a prompt retry and ends a connection on reuse',async()=>{
 const {db}=setup();try{
  const first=await connect(),second=await renew(first.refresh_token);
  assert.equal(second.status,200);assert.notEqual(second.refresh_token,first.refresh_token);
  assert.equal((await mcp(second.access_token,{method:'ping'})).status,200);
  const retried=await renew(first.refresh_token);assert.equal(retried.status,200,'An answer lost in transit can be requested again');
  db.exec('UPDATE claude_tokens SET used_at=used_at-120000 WHERE used_at IS NOT NULL');
  assert.equal((await renew(first.refresh_token)).error,'invalid_grant');
  for(const token of [second,retried]){assert.equal((await mcp(token.access_token,{method:'ping'})).status,401);assert.equal((await renew(token.refresh_token)).error,'invalid_grant');}
 }finally{db.close();}
});
test('access lasts an hour, 30 idle days and 90 days in total',async()=>{
 const {db,env}=setup();try{
  const tokens=await connect(),now=Date.now(),request=token=>new Request(origin+'/mcp',{headers:{authorization:'Bearer '+token}});
  assert.ok(await connections.connectedOwner(env,request(tokens.access_token),now+hour-5000));
  assert.equal(await connections.connectedOwner(env,request(tokens.access_token),now+hour+5000),null);
  const form=value=>new URLSearchParams({grant_type:'refresh_token',client_id:clientId,refresh_token:value});
  let current=tokens;
  for(const days of [29,58,87])current=await connections.exchangeToken(env,form(current.refresh_token),now+days*day);
  assert.equal((await connections.listConnections(env,now+87*day)).length,1);
  await assert.rejects(connections.exchangeToken(env,form(current.refresh_token),now+90*day+5000),{code:'invalid_grant'});
  assert.equal((await connections.listConnections(env,now+90*day+5000)).length,0);
  const idle=await connect();await assert.rejects(connections.exchangeToken(env,form(idle.refresh_token),now+30*day+60000),{code:'invalid_grant'});
 }finally{db.close();}
});
test('removal, a password change and losing owner access each end Claude’s access at once',async()=>{
 const {db}=setup();try{
  const ended=async(tokens,why)=>{assert.equal((await mcp(tokens.access_token,{method:'ping'})).status,401,why);assert.equal((await renew(tokens.refresh_token)).error,'invalid_grant',why);};
  let tokens=await connect();const id=db.prepare('SELECT id FROM claude_connections').get().id;
  state.owner={id:'b'};assert.equal((await owner({action:'remove',id},'https://attacker.example')).status,400);
  assert.equal((await owner({action:'remove',id})).status,200,'Any owner can remove a connection');await ended(tokens,'removed');
  assert.equal((await owner({action:'remove',id})).status,400);assert.equal(count(db,'claude_tokens'),0);
  state.owner={id:'a'};tokens=await connect();const pending=await approve();db.exec("UPDATE auth_account SET password='new' WHERE user_id='auth-a'");await ended(tokens,'password');
  assert.equal((await exchange(pending.form)).error,'invalid_grant','A waiting approval ends too');
  tokens=await connect();db.exec("UPDATE owner_accounts SET status='removed' WHERE id='a'");await ended(tokens,'owner removed');
  db.exec("UPDATE owner_accounts SET status='active' WHERE id='a'");await ended(tokens,'restoring an owner does not restore Claude');
 }finally{db.close();}
});
test('the switch hides everything, and /mcp accepts nothing but a current Claude token',async()=>{
 const {db,env}=setup();try{
  const tokens=await connect(),ping={method:'ping'};
  const anonymous=await mcp('',ping,{cookie:'rb-owner.session_token=valid'});
  assert.equal(anonymous.status,401);assert.match(anonymous.headers.get('www-authenticate'),new RegExp(`resource_metadata="${origin}/\\.well-known/oauth-protected-resource/mcp"`));
  assert.equal((await mcp(tokens.access_token,ping,{origin:'https://attacker.example'})).status,403);
  assert.equal((await mcp(tokens.access_token,ping,{},'GET')).status,405);
  env.CONNECTOR_ENABLED='false';
  assert.equal((await mcp(tokens.access_token,ping)).status,404);assert.equal((await renew(tokens.refresh_token)).status,404);
  assert.equal((await owner({action:'approve',request:'?'+query(pkce().challenge)})).status,400);
  assert.equal((await owner({action:'remove',id:db.prepare('SELECT id FROM claude_connections').get().id})).status,200);
  assert.deepEqual(connections.resourceMetadata(env).resource,origin+'/mcp');
  const metadata=connections.serverMetadata(env);assert.equal(metadata.client_id_metadata_document_supported,true);assert.ok(metadata.token_endpoint_auth_methods_supported.includes('none'));assert.equal(metadata.registration_endpoint,undefined);
 }finally{db.close();}
});
test('older and current MCP versions are both answered',async()=>{
 const {db}=setup();try{
  const {access_token:token}=await connect();
  const hello=await mcp(token,{method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{}}});
  assert.equal(hello.result.protocolVersion,'2025-06-18');assert.match(hello.result.instructions,/get_overview/);
  assert.equal((await mcp(token,{method:'initialize',params:{protocolVersion:'2024-11-05'}})).result.protocolVersion,'2025-11-25');
  assert.equal((await mcp(token,'{"jsonrpc":"2.0","method":"notifications/initialized"}')).status,202);
  assert.equal((await mcp(token,{method:'resources/list'})).error.code,-32601);
  assert.equal((await mcp(token,'{')).error.code,-32700);assert.equal((await mcp(token,'[]')).status,400);
  assert.equal((await mcp(token,'"'+'x'.repeat(70000)+'"')).status,413);
  const modern=(method,params={},headers={})=>mcp(token,{method,params:{...params,_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28'}}},{'mcp-protocol-version':'2026-07-28','mcp-method':method,...headers});
  const found=await modern('server/discover');assert.equal(found.result.resultType,'complete');assert.ok(found.result.supportedVersions.includes('2026-07-28'));
  const list=await modern('tools/list');assert.equal(list.result.cacheScope,'private');assert.equal(typeof list.result.ttlMs,'number');
  assert.equal((await modern('tools/call',{name:'list_owners'},{'mcp-name':'list_owners'})).result.isError,false);
  const mismatch=await modern('tools/call',{name:'list_owners'},{'mcp-name':'get_activity'});assert.equal(mismatch.status,400);assert.equal(mismatch.error.code,-32020);
  const removed=await modern('ping');assert.equal(removed.status,404);assert.equal(removed.error.code,-32601);
  const unknown=await mcp(token,{method:'tools/list'},{'mcp-protocol-version':'1900-01-01'});assert.equal(unknown.status,400);assert.equal(unknown.error.code,-32022);assert.ok(unknown.error.data.supported.includes('2026-07-28'));
 }finally{db.close();}
});
test('a connection that only reads has 11 tools, which answer, and never return license details',async()=>{
 const {db}=setup();try{
  const {access_token:token,scope}=await connect({scope:'dashboard:read offline_access'}),date=plusDays(dayKey(),1),start=uniqueInstant(date,600);assert.equal(scope,'dashboard:read offline_access');
  db.prepare("INSERT INTO availability_slots(id,starts_at,ends_at,mode,enabled) VALUES ('s',?,?,'agent_private',1)").run(start,start+hour);
  db.prepare("INSERT INTO bookings(id,visitor_id,slot_id,starts_at,ends_at,mode,source,referral_verified,agent_attending,status,revision,created_at,validation_status,profile_snapshot) VALUES ('r','v','s',?,?,'agent_private','public',0,1,'requested',1,1,'simulated_pass',?)").run(start,start+hour,JSON.stringify({role:'agent',display_name:'Pat Agent',licensed_name:'Patricia SECRETNAME',jurisdiction:'SECRETSTATE',license_number:'SECRET-123',brokerage:'Example Realty'}));
  db.exec("INSERT INTO calendar_periods VALUES ('p','available',NULL,-1,540,1020);INSERT INTO punch_tasks(id,label,creator_id,created_at,updated_at) VALUES ('t','Fix gate','a',1,1);INSERT INTO conversation_threads(id,visitor_id,subject,status,created_at,updated_at,creator_role,creator_id,request_key) VALUES ('c','v','Parking','needs_owner',1,1,'visitor','v','k');INSERT INTO conversation_entries(id,thread_id,actor_role,actor_id,actor_label,kind,body,created_at,thread_revision,request_key,request_signature) VALUES ('e','c','visitor','v','visitor@example.com','message','Where do we park?',1,1,'k','s')");
  const {tools}=(await mcp(token,{method:'tools/list'})).result;
  assert.equal(tools.length,11);
  for(const t of tools){assert.equal(t.annotations.readOnlyHint,true,t.name);assert.equal(t.inputSchema.additionalProperties,false,t.name);}
  const watched=['bookings','punch_tasks','conversation_threads','conversation_entries','calendar_periods','owner_accounts','email_outbox','audit_events','site_settings'];
  const snapshot=()=>JSON.stringify(watched.map(t=>db.prepare('SELECT * FROM '+t).all())),before=snapshot();
  const args={get_conversation:{conversation_id:'c'},list_showings:{day:date},get_availability:{day:date}},all={};
  for(const t of tools){all[t.name]=await tool(token,t.name,args[t.name]);assert.equal(all[t.name].isError,false,t.name+': '+all[t.name].text);assert.doesNotMatch(all[t.name].text,/SECRET/,t.name);}
  assert.equal(snapshot(),before,'Reading changes nothing');
  assert.equal(all.get_overview.showings.pending_review,1);assert.equal(all.get_overview.showings.next_pending_day,date);assert.equal(all.get_overview.conversations_needing_reply,1);
  assert.deepEqual(all.list_showings.showings[0].visitor,{email:'visitor@example.com',name:'Pat Agent',role:'agent',brokerage:'Example Realty'});assert.match(all.list_showings.showings[0].starts,/10:00.AM Eastern$/);
  assert.ok(all.get_availability.open_slots.includes('09:00'));assert.ok(!all.get_availability.open_slots.includes('10:00'));
  assert.equal(all.list_conversations.conversations[0].latest_message,'Where do we park?');assert.equal(all.get_conversation.entries[0].text,'Where do we park?');
  assert.equal(all.list_punch_items.items[0].name,'Fix gate');assert.deepEqual(all.list_owners.owners.map(o=>o.you),[true,false]);
  assert.ok(all.get_activity.activity.some(a=>a.what==='Claude connected'));
  assert.deepEqual((await tool(token,'list_showings',{month:date.slice(0,7)})).days,[{day:date,pending:1,approved:0}]);
 }finally{db.close();}
});
test('wrong arguments are explained and unexpected failures stay vague',async()=>{
 const {db}=setup();const error=console.error;try{
  const {access_token:token}=await connect();
  for(const [name,args,message] of [['list_showings',{day:'2026-02-30'},/real date/],['list_showings',{month:'soon'},/YYYY-MM/],['list_punch_items',{sort:'size'},/one of/],['get_overview',{x:1},/no arguments/],['get_conversation',{},/required/],['get_conversation',{conversation_id:'none'},/unavailable/],['list_conversations',{page:'junk'},/Invalid message page/],['list_email_issues',{delivery_id:'x'},/together/]]){
   const refused=await tool(token,name,args);assert.equal(refused.isError,true,name);assert.match(refused.text,message);
  }
  assert.equal((await tool(token,'list_punch_items',{include_completed:'true',page:'1'})).isError,false,'Values sent as text are understood');
  assert.equal((await mcp(token,{method:'tools/call',params:{name:'delete_everything'}})).error.code,-32602);
  const logged=[];console.error=(...values)=>logged.push(values.join(' '));db.exec('DROP TABLE site_settings');
  const failed=await tool(token,'get_overview');assert.equal(failed.isError,true);assert.match(failed.text,/^Something went wrong/);assert.doesNotMatch(logged.join(),/site_settings/);
 }finally{console.error=error;db.close();}
});
test('owner sign-in returns only to this site’s approval page',()=>{
 const path='/oauth/authorize?client_id=x';assert.equal(connections.approvalPath(path,origin),path);
 for(const value of [null,undefined,'','/owner/dashboard','https://attacker.example/oauth/authorize?x','//attacker.example/oauth/authorize?x','/oauth/authorize/../../owner?x','/oauth/authorize','/oauth/authorize?'+'x'.repeat(5000)])assert.equal(connections.approvalPath(value,origin),null,String(value).slice(0,60));
});

// Changes: a visitor with one pending showing tomorrow at 10:00, on an open calendar.
function setupChanges(){
 const f=setup(),date=plusDays(dayKey(),1),start=uniqueInstant(date,600);mailbox=[];
 Object.assign(f.env,{RESEND_API_KEY:'re_fixture',MAIL_FROM:'bookings@notify.rockybottomhome.com',MAIL_REPLY_TO:'bookings@rockybottomhome.com',VISITOR_EMAIL_DOMAINS:'example.com'});
 f.db.prepare("INSERT INTO availability_slots(id,starts_at,ends_at,mode,enabled) VALUES ('s',?,?,'agent_private',1)").run(start,start+hour);
 f.db.prepare("INSERT INTO bookings(id,visitor_id,slot_id,starts_at,ends_at,mode,source,referral_verified,agent_attending,status,revision,created_at,validation_status,profile_snapshot) VALUES ('r','v','s',?,?,'agent_private','public',0,1,'requested',1,1,'simulated_pass',?)").run(start,start+hour,JSON.stringify({role:'buyer',display_name:'Vic Visitor',license_number:'SECRET-123'}));
 f.db.exec("INSERT INTO calendar_periods VALUES ('p','available',NULL,-1,540,1020);INSERT INTO conversation_threads(id,visitor_id,subject,status,created_at,updated_at,creator_role,creator_id,request_key) VALUES ('c','v','Parking','needs_owner',1,1,'visitor','v','k');INSERT INTO conversation_entries(id,thread_id,actor_role,actor_id,actor_label,kind,body,created_at,thread_revision,request_key,request_signature) VALUES ('e','c','visitor','v','visitor@example.com','message','Where do we park?',1,1,'k','s')");
 return {...f,date};
}
// The preview matches the email except for the sign-in code, which exists only in the email.
const uncoded=text=>text.replace(/#[a-f0-9]{64}/,'#one-time-code-added-when-sent');
const log=db=>db.prepare('SELECT tool,summary,detail,status,owner_id FROM claude_changes ORDER BY rowid').all().map(r=>({...r}));
const refusedWith=async(call,pattern,why)=>{const answer=await call;assert.equal(answer.isError,true,why??answer.text);assert.match(answer.text,pattern,why);};
async function confirm(token,action,details){
 const shown=await tool(token,'preview_action',{action,details});assert.equal(shown.isError,false,shown.text);
 return {shown,done:await tool(token,action,{...details,confirmation:shown.confirmation})};
}

test('an approval to read cannot change anything, and Claude is told how to ask for more',async()=>{
 const {db}=setupChanges();try{
  const {access_token:token}=await connect({scope:'dashboard:read offline_access'});
  for(const name of ['add_punch_items','preview_action','approve_showing']){
   const refused=await mcp(token,{method:'tools/call',params:{name,arguments:{names:['x']}}});
   assert.equal(refused.status,403,name);assert.match(refused.headers.get('www-authenticate'),/error="insufficient_scope".*scope="dashboard:read dashboard:write"/);
  }
  assert.match((await mcp(token,{method:'initialize',params:{}})).result.instructions,/can only read/);
  assert.equal(count(db,'punch_tasks'),0);assert.equal(count(db,'claude_changes'),0);
  const {access_token:full}=await connect(),{tools}=(await mcp(full,{method:'tools/list'})).result;
  assert.equal(tools.length,25);assert.equal(tools.filter(t=>t.annotations.destructiveHint).length,8);
  for(const t of tools.filter(t=>t.inputSchema.properties.confirmation))assert.ok(t.inputSchema.required.includes('confirmation')&&t.annotations.destructiveHint,t.name);
  assert.match((await mcp(full,{method:'initialize',params:{}})).result.instructions,/preview_action/);
 }finally{db.close();}
});
test('undoable changes to the punch list, availability and conversations are made and logged',async()=>{
 const {db,date}=setupChanges();try{
  const {access_token:token}=await connect();
  assert.deepEqual((await tool(token,'add_punch_items',{names:[' Fix gate ','Paint door']})).added,['Fix gate','Paint door']);
  await refusedWith(tool(token,'add_punch_items',{names:['fix GATE']}),/Duplicate/);
  await refusedWith(tool(token,'add_punch_items',{names:Array(26).fill('x')}),/1 to 25/);
  await refusedWith(tool(token,'add_punch_items',{names:['Two\nlines']}),/single line/);
  const item=(await tool(token,'list_punch_items',{sort:'name',direction:'asc'})).items[0],change={item_id:item.item_id};
  const renamed=await tool(token,'update_punch_item',{...change,revision:item.revision,name:'Fix side gate'});assert.equal(renamed.previous_name,'Fix gate');
  await refusedWith(tool(token,'update_punch_item',{...change,revision:item.revision,status:'completed'}),/changed since/);
  await refusedWith(tool(token,'update_punch_item',{...change,revision:2,status:'open'}),/already open/);
  await refusedWith(tool(token,'update_punch_item',{...change,revision:2}),/either name or status/);
  assert.equal((await tool(token,'update_punch_item',{...change,revision:2,status:'completed'})).status,'completed');
  assert.equal((await tool(token,'update_punch_item',{...change,revision:3,status:'open'})).status,'open');
  // The calendar refuses to break the pending showing at 10:00.
  await refusedWith(tool(token,'add_availability',{kind:'blocked',day:date}),/existing request/);
  await refusedWith(tool(token,'add_availability',{kind:'available',day:date}),/start and end/);
  await refusedWith(tool(token,'add_availability',{kind:'blocked',day:date,weekday:'Monday'}),/either day or weekday/);
  await refusedWith(tool(token,'add_availability',{kind:'blocked',day:date,start:'13:05',end:'14:00'}),/quarter-hour/);
  const block=await tool(token,'add_availability',{kind:'blocked',day:date,start:'13:00',end:'15:00'});assert.ok(block.period_id,block.text);
  await refusedWith(tool(token,'add_availability',{kind:'blocked',day:date,start:'13:00',end:'15:00'}),/already on the calendar/);
  assert.ok(!(await tool(token,'get_availability',{day:date})).open_slots.includes('13:00'));
  const moved=await tool(token,'update_availability',{period_id:block.period_id,revision:block.revision,end:'14:00'});assert.match(moved.after,/13:00–14:00/);
  await refusedWith(tool(token,'remove_availability',{period_id:block.period_id,revision:block.revision}),/calendar changed/);
  await refusedWith(tool(token,'remove_availability',{period_id:'p',revision:moved.revision}),/existing request/);
  assert.match((await tool(token,'remove_availability',{period_id:block.period_id,revision:moved.revision})).removed,/Blocked · .* 13:00–14:00/);
  await refusedWith(tool(token,'close_conversation',{conversation_id:'c',revision:9,how:'resolved'}),/newer message/);
  assert.equal((await tool(token,'close_conversation',{conversation_id:'c',revision:1,how:'resolved'})).status,'closed as resolved');
  const entries=log(db);assert.equal(entries.length,8);assert.ok(entries.every(e=>e.status==='done'&&e.owner_id==='a'));
  assert.equal(entries[0].detail,'Fix gate; Paint door');assert.equal(entries[1].detail,'“Fix gate” → “Fix side gate”');
  assert.equal((await tool(token,'get_activity')).claude_changes.length,8);assert.equal(mailbox.length,0);
 }finally{db.close();}
});
test('a confirmation works once, for the same connection, action, details and state, for 10 minutes',async()=>{
 const {db}=setupChanges();try{
  const {access_token:token}=await connect(),{access_token:other}=await connect(),details={request_id:'r',revision:1};
  const preview=async()=>(await tool(token,'preview_action',{action:'approve_showing',details})).confirmation;
  const untouched=()=>{assert.equal(db.prepare('SELECT status FROM bookings').get().status,'requested');assert.equal(count(db,'claude_changes'),0);assert.equal(mailbox.length,0);};
  await refusedWith(tool(token,'approve_showing',details),/confirmation is required/);
  await refusedWith(tool(token,'approve_showing',{...details,confirmation:'yes'}),/not valid/);
  const first=await preview();
  await refusedWith(tool(other,'approve_showing',{...details,confirmation:first}),/not valid/,'another connection');
  await refusedWith(tool(token,'cancel_showing',{...details,reason:'Not today',confirmation:first}),/not valid/,'another action');
  db.exec('UPDATE claude_confirmations SET expires_at=1');await refusedWith(tool(token,'approve_showing',{...details,confirmation:first}),/expired/);
  const cancel=(await tool(token,'preview_action',{action:'cancel_showing',details:{...details,reason:'First reason'}})).confirmation;
  await refusedWith(tool(token,'cancel_showing',{...details,reason:'Other reason',confirmation:cancel}),/differ from the preview/);
  untouched();
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM claude_confirmations').all()).includes(cancel),'Only a digest is stored');
  const good=await preview(),both=await Promise.all([1,2].map(()=>tool(token,'approve_showing',{...details,confirmation:good})));
  assert.equal(both.filter(r=>!r.isError).length,1);await refusedWith(tool(token,'approve_showing',{...details,confirmation:good}),/already used/);
  assert.equal(mailbox.length,1);assert.equal(log(db).length,1);
  const reply={conversation_id:'c',message:'By the barn.'},waiting=(await tool(token,'preview_action',{action:'send_visitor_message',details:reply})).confirmation;
  db.exec("UPDATE conversation_threads SET revision=2 WHERE id='c'");await refusedWith(tool(token,'send_visitor_message',{...reply,confirmation:waiting}),/something changed/,'A newer message needs a new preview');
  assert.equal(count(db,'conversation_entries'),1);
  db.exec('DELETE FROM claude_connections');assert.equal(count(db,'claude_confirmations'),0);assert.equal(log(db).length,1,'The log outlives the connection');
 }finally{db.close();}
});
test('a confirmation never reaches another record, even one whose preview looks the same',async()=>{
 const {db}=setupChanges();try{
  const {access_token:token}=await connect();
  // Twins: same visitor, text, status and revision. Only the IDs differ.
  db.exec("INSERT INTO conversation_threads(id,visitor_id,subject,status,created_at,updated_at,creator_role,creator_id,request_key) VALUES ('c2','v','Parking','needs_owner',1,1,'visitor','v','k2');INSERT INTO conversation_entries(id,thread_id,actor_role,actor_id,actor_label,kind,body,created_at,thread_revision,request_key,request_signature) VALUES ('e2','c2','visitor','v','visitor@example.com','message','Where do we park?',1,1,'k2','s')");
  db.exec("INSERT INTO visitors(id,email_normalized,email_verified_at,created_at) VALUES ('w','second@example.com',1,1);UPDATE bookings SET status='approved'");
  const letter=JSON.stringify({subject:'Fixture',text:'Same words'});
  for(const id of ['m1','m2'])db.prepare("INSERT INTO email_outbox(id,booking_id,booking_revision,kind,deduplication_key,due_at,status,payload_json,created_at) VALUES (?,'r',1,'followup',?,0,'failed',?,1)").run(id,id,letter);
  const items=JSON.stringify([{id:'t',label:'Fix gate',created_at:1,completed_at:null,revision:1,creator_email:'a@example.com',completed_email:null}]);
  for(const id of ['r1','r2']){db.prepare("INSERT INTO punch_reports VALUES (?,'a',1,?,?)").run(id,JSON.stringify({sort:'created',direction:'desc',includeCompleted:'false',timeZone:'America/New_York'}),items);db.prepare("INSERT INTO punch_report_deliveries(id,report_id,recipient,owner_id,include_attribution) VALUES (?,?,'b@example.com','b',1)").run('d-'+id,id);}
  for(const [action,first,second,rest] of [['send_visitor_message',{conversation_id:'c'},{conversation_id:'c2'},{message:'By the barn.'}],['retry_booking_email',{email_id:'m1'},{email_id:'m2'},{}],['send_punch_report',{report_id:'r1'},{report_id:'r2'},{}]]){
   const shown=await Promise.all([first,second].map(target=>tool(token,'preview_action',{action,details:{...target,...rest}})));
   assert.deepEqual(shown[0].preview,shown[1].preview,action+' previews look the same');
   for(const [target,other] of [[first,1],[second,0]])await refusedWith(tool(token,action,{...target,...rest,confirmation:shown[other].confirmation}),/differ from the preview/,action);
  }
  assert.equal(count(db,'conversation_entries'),2);assert.equal(mailbox.length,0);assert.equal(log(db).length,0);
  // The same address on a new account, or a recipient changed after the preview, is also a different target.
  await tool(token,'add_punch_items',{names:['Paint door']});
  const report={owners:['b@example.com']},toOwner=(await tool(token,'preview_action',{action:'send_punch_report',details:report})).confirmation;
  db.exec("UPDATE owner_accounts SET status='removed',email_normalized='old@example.com' WHERE id='b';INSERT INTO owner_accounts VALUES ('b2','b@example.com','auth-b2','active',3)");
  await refusedWith(tool(token,'send_punch_report',{...report,confirmation:toOwner}),/differ from the preview/);assert.equal(mailbox.length,0);
  const pending=(await tool(token,'preview_action',{action:'send_visitor_message',details:{conversation_id:'c',message:'By the barn.'}})).confirmation;
  assert.equal((await tool(token,'send_visitor_message',{message:'By the barn.',conversation_id:'c',confirmation:pending})).sent,true,'The previewed record itself works, in any argument order');
 }finally{db.close();}
});
test('showings are approved and canceled with the email that was previewed',async()=>{
 const {db}=setupChanges();try{
  const {access_token:token}=await connect();
  const approved=await confirm(token,'approve_showing',{request_id:'r',revision:1});
  assert.doesNotMatch(approved.shown.text,/SECRET/);assert.equal(approved.shown.preview.visitor.name,'Vic Visitor');assert.match(approved.shown.preview.warning,/simulated/);
  assert.equal(approved.done.status,'approved');assert.match(approved.done.email,/accepted/);assert.equal(mailbox[0].text,approved.shown.preview.email_text);assert.deepEqual(mailbox[0].to,['visitor@example.com']);
  await refusedWith(tool(token,'preview_action',{action:'approve_showing',details:{request_id:'r',revision:2}}),/approved, not pending/);
  await refusedWith(tool(token,'preview_action',{action:'cancel_showing',details:{request_id:'r',revision:1,reason:'Too late'}}),/changed since/);
  await refusedWith(tool(token,'preview_action',{action:'cancel_showing',details:{request_id:'r',revision:2,reason:'no'}}),/5 to 1000/);
  mailStatus=500;const canceled=await confirm(token,'cancel_showing',{request_id:'r',revision:2,reason:'The road is closed.'});
  assert.equal(canceled.done.status,'canceled');assert.equal(canceled.done.email,'outcome unknown');assert.match(mailbox[1].text,/The road is closed\./);
  const uncertain=db.prepare("SELECT id FROM email_outbox WHERE status='uncertain'").get().id;
  await refusedWith(tool(token,'preview_action',{action:'retry_booking_email',details:{email_id:uncertain}}),/outcome of this email is unknown/);
  mailStatus=200;db.prepare("UPDATE email_outbox SET status='failed' WHERE id=?").run(uncertain);
  const retried=await confirm(token,'retry_booking_email',{email_id:uncertain});assert.match(retried.done.email,/accepted/);assert.equal(mailbox[2].text,retried.shown.preview.email_text);
  await refusedWith(tool(token,'preview_action',{action:'retry_booking_email',details:{email_id:uncertain}}),/does not need sending/);
  assert.deepEqual(log(db).map(e=>e.tool),['approve_showing','cancel_showing','retry_booking_email']);
 }finally{db.close();}
});
test('messages, reports, visitor booking and email rules change only as previewed',async()=>{
 const {db}=setupChanges();try{
  const {access_token:token}=await connect(),preview=(action,details)=>tool(token,'preview_action',{action,details});
  const reply=await confirm(token,'send_visitor_message',{conversation_id:'c',message:'By the barn.'});
  assert.equal(reply.shown.preview.replying_to.text,'Where do we park?');assert.match(reply.shown.preview.what_happens,/emailed this message.*booking is off/);assert.equal(reply.done.sent,true);
  assert.match(reply.done.email,/accepted/);assert.equal(uncoded(mailbox[0].text),reply.shown.preview.email_text);assert.match(mailbox[0].text,/By the barn\..*\/viewings\/link\/#[a-f0-9]{64}\n/s);assert.deepEqual(mailbox[0].to,['visitor@example.com']);
  assert.equal(db.prepare("SELECT status FROM conversation_threads WHERE id='c'").get().status,'waiting_visitor');
  const started=await confirm(token,'send_visitor_message',{visitor_id:'v',subject:'Gate code',message:'We will meet you.'});assert.ok(started.done.conversation_id);assert.equal(uncoded(mailbox[1].text),started.shown.preview.email_text);mailbox=[];
  await refusedWith(preview('send_visitor_message',{visitor_id:'nobody',subject:'Hi',message:'Hi'}),/verified visitor/);
  await refusedWith(preview('send_visitor_message',{conversation_id:'c',subject:'Hi',message:'Hi'}),/conversation_id to reply/);
  await tool(token,'add_punch_items',{names:['Fix gate']});
  await refusedWith(preview('send_punch_report',{owners:['stranger@example.com']}),/not an owner/);
  const report=await confirm(token,'send_punch_report',{owners:['b@example.com']});assert.deepEqual(report.shown.preview.items,[{name:'Fix gate',status:'open'}]);
  assert.match(report.done.recipients[0].email,/accepted/);assert.deepEqual(mailbox.map(m=>m.to),[['b@example.com']]);
  await refusedWith(preview('send_punch_report',{report_id:report.done.report_id}),/Nothing in this report/);
  db.prepare("INSERT INTO punch_report_deliveries(id,report_id,recipient,include_attribution) VALUES ('typed',?,'typed@example.com',0)").run(report.done.report_id);
  await refusedWith(preview('send_punch_report',{report_id:report.done.report_id}),/not an owner/);
  db.exec("DELETE FROM punch_report_deliveries WHERE id='typed';UPDATE punch_report_deliveries SET status='failed'");
  assert.equal((await confirm(token,'send_punch_report',{report_id:report.done.report_id})).done.isError,false);assert.equal(mailbox.length,2);
  assert.equal((await confirm(token,'set_visitor_booking',{state:'on'})).done.visitor_booking,'on');await refusedWith(preview('set_visitor_booking',{state:'on'}),/already on/);
  await refusedWith(preview('change_visitor_access',{change:'add',kind:'domain',value:'x.com'}),/exactly: policy, kind, value/);
  await refusedWith(preview('change_visitor_access',{change:'add',policy:'allow',kind:'domain',value:'example.com'}),/already listed/);
  await refusedWith(preview('change_visitor_access',{change:'add',policy:'allow',kind:'domain',value:'*'}),/Enter a domain/);
  assert.equal((await confirm(token,'change_visitor_access',{change:'add',policy:'block',kind:'email',value:'Pest@Example.com'})).done.saved,'Block email pest@example.com');
  const rule=(await tool(token,'get_visitor_access')).rules.find(r=>r.policy==='block');
  assert.equal((await confirm(token,'change_visitor_access',{change:'edit',rule_id:rule.rule_id,kind:'domain',value:'pest.com'})).done.saved,'Block domain pest.com');
  assert.equal((await confirm(token,'change_visitor_access',{change:'remove',rule_id:rule.rule_id})).done.removed,'Block domain pest.com');
  assert.equal((await confirm(token,'change_visitor_access',{change:'filter',global_filter:'off'})).done.global_filter,'off');
  assert.ok(log(db).every(e=>e.status==='done'));assert.equal(log(db).length,10);
 }finally{db.close();}
});
test('an interrupted change is logged as unclear, and nothing changes without a log entry',async()=>{
 const {db}=setupChanges();const error=console.error,logged=[];console.error=(...values)=>logged.push(values.join(' '));try{
  const {access_token:token}=await connect();
  db.exec("CREATE TRIGGER broken BEFORE INSERT ON punch_tasks BEGIN SELECT RAISE(ABORT,'private detail'); END");
  const failed=await tool(token,'add_punch_items',{names:['Fix gate']});assert.equal(failed.isError,true);assert.match(failed.text,/outcome of this change is unclear/);assert.doesNotMatch(logged.join(),/private detail/);
  assert.equal(log(db)[0].status,'started');assert.match((await tool(token,'get_activity')).claude_changes[0].outcome,/unclear/);
  db.exec("DROP TRIGGER broken;CREATE TRIGGER unlogged BEFORE INSERT ON claude_changes BEGIN SELECT RAISE(ABORT,'no'); END");
  assert.equal((await tool(token,'add_punch_items',{names:['Fix gate']})).isError,true);assert.equal(count(db,'punch_tasks'),0);
  db.exec('DROP TRIGGER unlogged;DELETE FROM request_limits');
  for(let i=0;i<30;i++)await tool(token,'add_punch_items',{names:['Item '+i]});
  await refusedWith(tool(token,'add_punch_items',{names:['One too many']}),/wait/i);
 }finally{console.error=error;db.close();}
});
