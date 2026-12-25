import type {AppEnv} from './env.ts';
import {digest,equal,token} from './crypto.ts';
import {ConnectError,clientAddress,isLoopback,readClient,redirectAllowed} from './claude-clients.ts';
// Claude's sign-in: an owner approves it with their dashboard session, then Claude
// holds its own tokens. They work only on /mcp; dashboard cookies never do.
const minute=60000,hour=60*minute,day=24*hour;
export const lifetimes={code:5*minute,access:hour,idle:30*day,connection:90*day,refreshRetry:minute};
/** Changing things is a separate permission, so an earlier approval to read never grows. */
export const readScope='dashboard:read',writeScope='dashboard:write';
/** Claude asks for what it wants; asking for nothing means everything the page offers. */
const requestedScope=(value:string|null)=>value===null||value.split(' ').includes(writeScope)?`${readScope} ${writeScope} offline_access`:`${readScope} offline_access`;

export const connectorEnabled=(env:Partial<AppEnv>)=>env.CONNECTOR_ENABLED==='true';
export const connectorAddress=(env:AppEnv)=>env.APP_ORIGIN+'/mcp';
export const resourceMetadata=(env:AppEnv)=>({resource:connectorAddress(env),authorization_servers:[env.APP_ORIGIN],scopes_supported:[readScope,writeScope],bearer_methods_supported:['header'],resource_name:'Rocky Bottom owner dashboard'});
export const serverMetadata=(env:AppEnv)=>({
 issuer:env.APP_ORIGIN,authorization_endpoint:env.APP_ORIGIN+'/oauth/authorize',token_endpoint:env.APP_ORIGIN+'/oauth/token',
 response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token'],code_challenge_methods_supported:['S256'],
 token_endpoint_auth_methods_supported:['none'],scopes_supported:[readScope,writeScope,'offline_access'],
 client_id_metadata_document_supported:true,authorization_response_iss_parameter_supported:true,
});

const codeDigest=(env:AppEnv,value:string)=>digest('claude-code:'+value,env.AUTH_SECRET);
const tokenDigest=(env:AppEnv,value:string)=>digest('claude-token:'+value,env.AUTH_SECRET);
const sameResource=(env:AppEnv,value:string|null)=>value===null||value===connectorAddress(env);

/** Return path after owner sign-in. Only this site's approval page is accepted. */
export function approvalPath(value:unknown,origin:string):string|null {
 if(typeof value!=='string'||value.length>4000||!value.startsWith('/oauth/authorize?'))return null;
 try{const url=new URL(value,origin);return url.origin===origin&&url.pathname==='/oauth/authorize'?url.pathname+url.search:null;}catch{return null;}
}

export type ApprovalRequest={clientId:string;clientName:string;clientHost:string;redirectUri:string;returnHost:string;loopback:boolean;challenge:string;state:string|null;scope:string};
/** A request from a genuine client that cannot proceed; the client is told why. */
export class ReturnToClient extends Error {
 constructor(public location:string){super('This sign-in request is not supported.');}
}
export function clientReturn(env:AppEnv,request:Pick<ApprovalRequest,'redirectUri'|'state'>,values:Record<string,string>){
 const url=new URL(request.redirectUri);
 for(const [key,value] of Object.entries(values))url.searchParams.set(key,value);
 if(request.state!==null)url.searchParams.set('state',request.state);
 url.searchParams.set('iss',env.APP_ORIGIN);
 return url.href;
}
export async function readApprovalRequest(env:AppEnv,params:URLSearchParams,fetcher:typeof fetch=fetch):Promise<ApprovalRequest> {
 for(const key of new Set(params.keys()))if(params.getAll(key).length>1)throw new ConnectError('This sign-in request is not valid.');
 const client=await readClient(env,params.get('client_id'),fetcher),redirectUri=params.get('redirect_uri'),state=params.get('state');
 if(!redirectAllowed(client,redirectUri))throw new ConnectError('This sign-in request would return to an address Claude has not declared.');
 if(state!==null&&state.length>2048)throw new ConnectError('This sign-in request is not valid.');
 const back=new URL(redirectUri),challenge=params.get('code_challenge')??'';
 const request={clientId:client.id,clientName:client.name,clientHost:new URL(client.id).hostname,redirectUri,returnHost:back.hostname,loopback:isLoopback(back),challenge,state,scope:requestedScope(params.get('scope'))};
 const refuse=(error:string)=>new ReturnToClient(clientReturn(env,request,{error}));
 if(params.get('response_type')!=='code')throw refuse('unsupported_response_type');
 if(params.get('code_challenge_method')!=='S256'||!/^[\w-]{43}$/.test(challenge))throw refuse('invalid_request');
 if(!sameResource(env,params.get('resource')))throw refuse('invalid_target');
 return request;
}
/** Save the owner's approval and return the address that hands Claude its one-use code. */
export async function approveConnection(env:AppEnv,ownerId:string,request:ApprovalRequest,now=Date.now()){
 const code=token();
 const saved=await env.DB.prepare(`INSERT INTO claude_codes(code_digest,owner_id,client_id,client_name,redirect_uri,challenge,scope,expires_at)
  SELECT ?,id,?,?,?,?,?,? FROM owner_accounts WHERE id=? AND status='active'`).bind(await codeDigest(env,code),request.clientId,request.clientName,request.redirectUri,request.challenge,request.scope,now+lifetimes.code,ownerId).run();
 if(saved.meta.changes!==1)throw new ConnectError('Your owner access changed. Sign in again.');
 return clientReturn(env,request,{code});
}

/** Standard OAuth error for the token endpoint. */
export class TokenError extends Error {
 constructor(public code:'invalid_request'|'invalid_grant'|'invalid_client'|'invalid_target'|'unsupported_grant_type'){super(code);}
}
async function challengeOf(verifier:string){
 const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier)));
 return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
const newToken=(kind:'access'|'refresh')=>`rbh_${kind}_${token()}`;
/** Statements that add a token pair to a connection, only if it still exists in the same transaction. */
async function tokenPair(env:AppEnv,connectionId:string,now:number){
 const access=newToken('access'),refresh=newToken('refresh');
 const insert=async(value:string,kind:string,life:number)=>env.DB.prepare(`INSERT INTO claude_tokens(token_digest,connection_id,kind,created_at,expires_at)
  SELECT ?,id,?,?,MIN(?,expires_at) FROM claude_connections WHERE id=? AND expires_at>?`).bind(await tokenDigest(env,value),kind,now,now+life,connectionId,now);
 return {access,refresh,statements:[await insert(access,'access',lifetimes.access),await insert(refresh,'refresh',lifetimes.idle)]};
}
const reply=(pair:{access:string;refresh:string},scope:string,connectionEnds:number,now:number)=>({
 access_token:pair.access,token_type:'Bearer',expires_in:Math.floor(Math.min(lifetimes.access,connectionEnds-now)/1000),refresh_token:pair.refresh,scope,
});
/** Expired rows are worthless, so clear them whenever a token is issued. */
const cleanup=(env:AppEnv,now:number)=>[
 env.DB.prepare('DELETE FROM claude_codes WHERE expires_at<=?').bind(now-day),
 env.DB.prepare('DELETE FROM claude_tokens WHERE expires_at<=?').bind(now),
 env.DB.prepare("DELETE FROM claude_connections WHERE expires_at<=? OR NOT EXISTS(SELECT 1 FROM claude_tokens t WHERE t.connection_id=claude_connections.id AND t.kind='refresh')").bind(now),
];
const endConnection=(env:AppEnv,id:string)=>env.DB.prepare('DELETE FROM claude_connections WHERE id=?').bind(id).run();

type CodeRow={client_id:string;client_name:string;redirect_uri:string;challenge:string;scope:string;expires_at:number;connection_id:string|null};
async function redeemCode(env:AppEnv,params:URLSearchParams,clientId:string,now:number){
 const code=params.get('code'),verifier=params.get('code_verifier');
 if(!code||!verifier)throw new TokenError('invalid_request');
 const key=await codeDigest(env,code);
 const row=await env.DB.prepare('SELECT client_id,client_name,redirect_uri,challenge,scope,expires_at,connection_id FROM claude_codes WHERE code_digest=?').bind(key).first<CodeRow>();
 if(!row||row.client_id!==clientId||row.redirect_uri!==params.get('redirect_uri')||!/^[\w.~-]{43,128}$/.test(verifier)||!equal(await challengeOf(verifier),row.challenge))throw new TokenError('invalid_grant');
 // A replayed code means it leaked, so end the connection it created.
 if(row.connection_id){await endConnection(env,row.connection_id);throw new TokenError('invalid_grant');}
 if(row.expires_at<=now)throw new TokenError('invalid_grant');
 const id=crypto.randomUUID(),ends=now+lifetimes.connection,pair=await tokenPair(env,id,now);
 // One transaction claims the code and creates the connection; a racing copy creates nothing.
 const results=await env.DB.batch([
  env.DB.prepare(`INSERT INTO claude_connections(id,owner_id,client_id,client_name,scope,created_at,expires_at)
   SELECT ?,c.owner_id,c.client_id,c.client_name,c.scope,?,? FROM claude_codes c JOIN owner_accounts o ON o.id=c.owner_id WHERE c.code_digest=? AND c.connection_id IS NULL AND o.status='active'`).bind(id,now,ends,key),
  env.DB.prepare('UPDATE claude_codes SET connection_id=? WHERE code_digest=? AND EXISTS(SELECT 1 FROM claude_connections WHERE id=?)').bind(id,key,id),
  ...pair.statements,
  env.DB.prepare("INSERT INTO audit_events(id,actor_id,action,subject_id,created_at) SELECT ?,owner_id,'claude_connected',owner_id,? FROM claude_connections WHERE id=?").bind(crypto.randomUUID(),now,id),
  ...cleanup(env,now),
 ]);
 if(results[0].meta.changes!==1)throw new TokenError('invalid_grant');
 return reply(pair,row.scope,ends,now);
}
async function refresh(env:AppEnv,params:URLSearchParams,clientId:string,now:number){
 const value=params.get('refresh_token');
 if(!value)throw new TokenError('invalid_request');
 const key=await tokenDigest(env,value);
 const row=await env.DB.prepare(`SELECT t.connection_id,t.expires_at,t.used_at,c.client_id,c.scope,c.expires_at ends FROM claude_tokens t JOIN claude_connections c ON c.id=t.connection_id JOIN owner_accounts o ON o.id=c.owner_id
  WHERE t.token_digest=? AND t.kind='refresh' AND o.status='active'`).bind(key).first<{connection_id:string;expires_at:number;used_at:number|null;client_id:string;scope:string;ends:number}>();
 if(!row||row.client_id!==clientId||row.expires_at<=now||row.ends<=now)throw new TokenError('invalid_grant');
 // Claude may repeat a renewal whose answer was lost. After that short window, a
 // second use means someone else holds the token, so end the whole connection.
 if(row.used_at!==null&&row.used_at<now-lifetimes.refreshRetry){await endConnection(env,row.connection_id);throw new TokenError('invalid_grant');}
 const pair=await tokenPair(env,row.connection_id,now);
 const results=await env.DB.batch([
  env.DB.prepare('UPDATE claude_tokens SET used_at=COALESCE(used_at,?) WHERE token_digest=?').bind(now,key),
  ...pair.statements,...cleanup(env,now),
 ]);
 // Removal can win a race with renewal; then no token was saved.
 if(results[2].meta.changes!==1)throw new TokenError('invalid_grant');
 return reply(pair,row.scope,row.ends,now);
}
export async function exchangeToken(env:AppEnv,params:URLSearchParams,now=Date.now()){
 for(const key of new Set(params.keys()))if(params.getAll(key).length>1)throw new TokenError('invalid_request');
 const type=params.get('grant_type');
 if(!type)throw new TokenError('invalid_request');
 if(type!=='authorization_code'&&type!=='refresh_token')throw new TokenError('unsupported_grant_type');
 let clientId:string;try{clientId=clientAddress(env,params.get('client_id')).href;}catch{throw new TokenError('invalid_client');}
 if(!sameResource(env,params.get('resource')))throw new TokenError('invalid_target');
 return type==='authorization_code'?redeemCode(env,params,clientId,now):refresh(env,params,clientId,now);
}

export type ConnectedOwner={connectionId:string;clientName:string;ownerId:string;email:string;scopes:string[]};
/** The active owner behind a request's access token. Cookies are never considered. */
export async function connectedOwner(env:AppEnv,request:Request,now=Date.now()):Promise<ConnectedOwner|null> {
 const value=/^Bearer (rbh_access_[a-f0-9]{64})$/i.exec(request.headers.get('authorization')??'')?.[1];
 if(!value)return null;
 const row=await env.DB.prepare(`SELECT c.id,c.client_name,c.scope,c.last_used_at,o.id owner_id,o.email_normalized FROM claude_tokens t JOIN claude_connections c ON c.id=t.connection_id JOIN owner_accounts o ON o.id=c.owner_id
  WHERE t.token_digest=? AND t.kind='access' AND t.expires_at>? AND c.expires_at>? AND o.status='active'`).bind(await tokenDigest(env,value),now,now).first<{id:string;client_name:string;scope:string;last_used_at:number|null;owner_id:string;email_normalized:string}>();
 if(!row)return null;
 if((row.last_used_at??0)<now-minute)await env.DB.prepare('UPDATE claude_connections SET last_used_at=? WHERE id=?').bind(now,row.id).run();
 return {connectionId:row.id,clientName:row.client_name,ownerId:row.owner_id,email:row.email_normalized,scopes:row.scope.split(' ')};
}

export type ClaudeConnection={id:string;scope:string;client_name:string;client_id:string;created_at:number;last_used_at:number|null;expires_at:number;email_normalized:string};
/** All owners share the dashboard, so each can see and remove every connection. */
export async function listConnections(env:AppEnv,now=Date.now()){
 return (await env.DB.prepare(`SELECT c.id,c.scope,c.client_name,c.client_id,c.created_at,c.last_used_at,c.expires_at,o.email_normalized FROM claude_connections c JOIN owner_accounts o ON o.id=c.owner_id
  WHERE c.expires_at>? AND EXISTS(SELECT 1 FROM claude_tokens t WHERE t.connection_id=c.id AND t.kind='refresh' AND t.expires_at>?) ORDER BY c.created_at DESC`).bind(now,now).all<ClaudeConnection>()).results;
}
export async function removeConnection(env:AppEnv,ownerId:string,id:unknown,now=Date.now()){
 if(typeof id!=='string'||!/^[-a-f0-9]{36}$/.test(id))throw new ConnectError('Invalid connection.');
 const results=await env.DB.batch([
  env.DB.prepare("INSERT INTO audit_events(id,actor_id,action,subject_id,created_at) SELECT ?,?,'claude_removed',owner_id,? FROM claude_connections WHERE id=? AND EXISTS(SELECT 1 FROM owner_accounts WHERE id=? AND status='active')").bind(crypto.randomUUID(),ownerId,now,id,ownerId),
  env.DB.prepare("DELETE FROM claude_connections WHERE id=? AND EXISTS(SELECT 1 FROM owner_accounts WHERE id=? AND status='active')").bind(id,ownerId),
 ]);
 if(results[1].meta.changes===0)throw new ConnectError('This connection has already ended. Refresh the page.');
}
