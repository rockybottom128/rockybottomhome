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
globalThis.fetch=async url=>{assert.equal(url,clientId,'Only the client description may be fetched');return new Response(JSON.stringify(published));};
function setup(){
 const f=fixture();published=description;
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
async function connect(){const {form}=await approve();const tokens=await exchange(form);assert.equal(tokens.status,200);return tokens;}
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
  assert.equal(tokens.status,200);assert.equal(tokens.token_type,'Bearer');assert.equal(tokens.expires_in,3600);assert.equal(tokens.scope,'dashboard:read offline_access');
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
test('all 11 tools are read-only, answer, and never return license details',async()=>{
 const {db}=setup();try{
  const {access_token:token}=await connect(),date=plusDays(dayKey(),1),start=uniqueInstant(date,600);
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
