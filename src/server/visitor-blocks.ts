import type {AppEnv} from './env';
import {ConversationConflict} from './conversations.ts';
import {conversationMail,mailVisitor} from './booking-mail.ts';
// Blocks one person, whatever the email rules say. An email rule cannot do this
// for one address on an allowed domain, because Allow rules win over Block rules.
export async function blockedVisitors(env:AppEnv){
 return (await env.DB.prepare('SELECT id,email_normalized FROM visitors WHERE blocked_at IS NOT NULL ORDER BY blocked_at DESC,id LIMIT 200').all<{id:string;email_normalized:string}>()).results;
}
/** Nothing is deleted: unblocking brings the conversations back. Viewing requests are kept either way. */
export async function setVisitorBlocked(env:AppEnv,ownerId:string,visitorId:unknown,blocked:boolean,now=Date.now()){
 if(typeof visitorId!=='string'||!visitorId||visitorId.length>64)throw Error('Invalid visitor.');
 const event=crypto.randomUUID(),recorded='EXISTS(SELECT 1 FROM audit_events WHERE id=?)';
 await env.DB.batch([
  env.DB.prepare(`INSERT INTO audit_events(id,actor_id,action,subject_id,created_at) SELECT ?,?,?,id,? FROM visitors WHERE id=? AND blocked_at IS ${blocked?'':'NOT '}NULL AND EXISTS(SELECT 1 FROM owner_accounts WHERE id=? AND status='active')`).bind(event,ownerId,blocked?'visitor_blocked':'visitor_unblocked',now,visitorId,ownerId),
  env.DB.prepare(`UPDATE visitors SET blocked_at=? WHERE id=? AND ${recorded}`).bind(blocked?now:null,visitorId,event),
  ...(blocked?[env.DB.prepare(`UPDATE email_outbox SET status='canceled' WHERE ${mailVisitor}=? AND status IN ('pending','failed') AND ${conversationMail} AND ${recorded}`).bind(visitorId,event)]:[]),
 ]);
 const saved=await env.DB.prepare("SELECT blocked_at FROM visitors WHERE id=? AND EXISTS(SELECT 1 FROM owner_accounts WHERE id=? AND status='active')").bind(visitorId,ownerId).first<{blocked_at:number|null}>();
 if(!saved||(saved.blocked_at!==null)!==blocked)throw new ConversationConflict('This visitor or your access changed. Refresh messages before trying again.');
 return {id:visitorId,blocked};
}
