import type {AppEnv} from './env.ts';
import {readJson} from './env.ts';
/** A problem the owner sees on the approval page. Nobody is redirected anywhere. */
export class ConnectError extends Error {}
export type ClaudeClient={id:string;name:string;redirectUris:string[]};
const loopback=['localhost','127.0.0.1','[::1]'];
export const isLoopback=(url:URL)=>url.protocol==='http:'&&loopback.includes(url.hostname);
/** Fictional clients need BOTH a loopback site address and fake mail, as the visitor challenge does. */
const localTest=(env:AppEnv)=>env.MAIL_MODE==='test'&&isLoopback(new URL(env.APP_ORIGIN));

/** Claude identifies itself with the address of a description published on claude.ai. */
export function clientAddress(env:AppEnv,value:unknown):URL {
 let url:URL;
 try{if(typeof value!=='string'||value.length>300)throw Error();url=new URL(value);}catch{throw new ConnectError('This sign-in request did not come from Claude.');}
 const trusted=url.origin==='https://claude.ai'||(localTest(env)&&isLoopback(url));
 // Require the canonical spelling, so the stored ID and the fetched address match.
 if(!trusted||url.href!==value||url.username||url.password||url.search||url.hash||url.pathname==='/')throw new ConnectError('This sign-in request did not come from Claude.');
 return url;
}
export async function readClient(env:AppEnv,id:unknown,fetcher:typeof fetch=fetch):Promise<ClaudeClient> {
 const url=clientAddress(env,id);
 let document:Record<string,unknown>;
 try{
  const response=await fetcher(url.href,{headers:{accept:'application/json'},redirect:'manual',signal:AbortSignal.timeout(5000)});
  if(response.status!==200)throw Error();
  document=await readJson(response,32768);
 }catch{throw new ConnectError('Claude’s published description could not be read. Try connecting again in a few minutes.');}
 const redirectUris=document.redirect_uris;
 if(document.client_id!==url.href||!Array.isArray(redirectUris)||!redirectUris.every(uri=>typeof uri==='string'))throw new ConnectError('Claude’s published description is not valid.');
 const name=typeof document.client_name==='string'?document.client_name.replace(/[\u0000-\u001f\u007f-\u009f]/g,' ').trim().slice(0,80):'';
 return {id:url.href,name:name||'Claude',redirectUris};
}
/** Exact match, except that a loopback address may use any port (RFC 8252 section 7.3). */
export function redirectAllowed(client:ClaudeClient,value:unknown):value is string {
 if(typeof value!=='string'||value.length>500)return false;
 let url:URL;try{url=new URL(value);}catch{return false;}
 if(url.hash||url.username||url.password)return false;
 if(url.protocol==='https:')return client.redirectUris.includes(value);
 if(!isLoopback(url))return false;
 const withoutPort=(u:URL)=>u.protocol+u.hostname+u.pathname+u.search;
 return client.redirectUris.some(uri=>{try{const declared=new URL(uri);return isLoopback(declared)&&withoutPort(declared)===withoutPort(url);}catch{return false;}});
}
