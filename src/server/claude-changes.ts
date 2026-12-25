import type {AppEnv} from './env.ts';
import type {ConnectedOwner} from './claude-connections.ts';
import {digest,token} from './crypto.ts';
import {limit} from './rate-limit.ts';
import {refusalText,ToolError,type Args} from './claude-tool-kit.ts';
// The log of what Claude changed, and the one-use confirmations that tie a bigger
// action to the exact preview the owner saw.
export const confirmationLife=10*60000;
/** One change, fully checked but not yet made. The same plan produces the preview and the action. */
export type Change={
 /** One line for the log. */
 summary:string;detail?:string;
 /** Make the change. key is a unique ID, stable for one confirmation. */
 apply:(key:string)=>Promise<Record<string,unknown>>;
};
/** A change that needs a yes. The action is refused unless its arguments, target and preview all still match. */
export type ConfirmedChange=Change&{
 /** What the owner sees. It need not name the record, so it never identifies one. */
 show:Record<string,unknown>;
 /** The ID and revision, or current state, of every record this change acts on. */
 target:Record<string,unknown>;
};
/** The change may or may not have happened. */
export class ChangeUnclear extends Error {
 constructor(public cause:unknown){super('The outcome of this change is unclear. Read the current state before trying again.');}
}
/** Log first, then change: an interrupted change leaves an unclear entry, never a missing one. */
export async function makeChange(env:AppEnv,owner:ConnectedOwner,tool:string,change:Change,key:string=crypto.randomUUID()){
 await limit(env,'claude-change:'+owner.ownerId,30,60000);
 const id=crypto.randomUUID();
 await env.DB.prepare('INSERT INTO claude_changes(id,owner_id,connection_id,client_name,tool,summary,detail,created_at) VALUES (?,?,?,?,?,?,?,?)').bind(id,owner.ownerId,owner.connectionId,owner.clientName,tool,change.summary,change.detail??'',Date.now()).run();
 let result:Record<string,unknown>;
 try{result=await change.apply(key);}
 catch(error){
  if(refusalText(error)===null)throw new ChangeUnclear(error);
  await env.DB.prepare('DELETE FROM claude_changes WHERE id=?').bind(id).run();
  throw error;
 }
 try{await env.DB.prepare("UPDATE claude_changes SET status='done' WHERE id=?").bind(id).run();}catch{/* The change itself succeeded; the log keeps it as unclear. */}
 return result;
}

const valueDigest=(env:AppEnv,value:string)=>digest('claude-confirm:'+value,env.AUTH_SECRET);
const contentDigest=(env:AppEnv,tool:string,args:Args,change:ConfirmedChange)=>digest('claude-content:'+JSON.stringify([tool,Object.entries(args).sort(([a],[b])=>a<b?-1:1),change.target,change.show]),env.AUTH_SECRET);
export async function offerConfirmation(env:AppEnv,owner:ConnectedOwner,tool:string,args:Args,change:ConfirmedChange,now=Date.now()){
 const value=token().slice(0,32);
 await env.DB.batch([
  env.DB.prepare('DELETE FROM claude_confirmations WHERE expires_at<=?').bind(now-86400000),
  env.DB.prepare('INSERT INTO claude_confirmations(value_digest,id,connection_id,tool,content_digest,expires_at) VALUES (?,?,?,?,?,?)').bind(await valueDigest(env,value),crypto.randomUUID(),owner.connectionId,tool,await contentDigest(env,tool,args,change),now+confirmationLife),
 ]);
 return value;
}
const previewAgain='Call preview_action again and show the owner the new preview.';
/** Spend a confirmation. plan runs after the cheap checks and must still match what was previewed. */
export async function confirmedChange(env:AppEnv,owner:ConnectedOwner,tool:string,args:Args,value:string,plan:()=>Promise<ConfirmedChange>,now=Date.now()){
 const key=await valueDigest(env,value);
 const row=await env.DB.prepare('SELECT id,content_digest,expires_at,used_at FROM claude_confirmations WHERE value_digest=? AND connection_id=? AND tool=?').bind(key,owner.connectionId,tool).first<{id:string;content_digest:string;expires_at:number;used_at:number|null}>();
 if(!row)throw new ToolError('This confirmation is not valid for this action. '+previewAgain);
 if(row.used_at!==null)throw new ToolError('This confirmation was already used, so the action may already be done. Read the current state before previewing again.');
 if(row.expires_at<=now)throw new ToolError('This confirmation expired after 10 minutes. '+previewAgain);
 const change=await plan();
 if(await contentDigest(env,tool,args,change)!==row.content_digest)throw new ToolError('The details differ from the preview, or something changed since. Nothing was done. '+previewAgain);
 const claimed=await env.DB.prepare('UPDATE claude_confirmations SET used_at=? WHERE value_digest=? AND used_at IS NULL').bind(now,key).run();
 if(claimed.meta.changes!==1)throw new ToolError('This confirmation was already used. Read the current state before previewing again.');
 return makeChange(env,owner,tool,change,row.id);
}

export type ClaudeChange={id:string;tool:string;summary:string;detail:string;status:'started'|'done';created_at:number;client_name:string;email_normalized:string};
export async function readChanges(env:AppEnv,count:number){
 return (await env.DB.prepare('SELECT c.id,c.tool,c.summary,c.detail,c.status,c.created_at,c.client_name,o.email_normalized FROM claude_changes c JOIN owner_accounts o ON o.id=c.owner_id ORDER BY c.created_at DESC,c.id LIMIT ?').bind(count).all<ClaudeChange>()).results;
}
