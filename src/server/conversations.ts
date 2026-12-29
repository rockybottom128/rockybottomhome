import type {AppEnv} from './env';
import {visitorLimits} from '../lib/viewings/limits.ts';
export type MessageActor={role:'owner'|'visitor';id:string};
export class ConversationConflict extends Error {}
export type ConversationThread={id:string;visitor_id:string;booking_id:string|null;subject:string;status:string;revision:number;created_at:number;updated_at:number};
const ownerGuard="EXISTS(SELECT 1 FROM owner_accounts WHERE id=? AND status='active')";
const visitorGuard='EXISTS(SELECT 1 FROM visitors WHERE id=? AND email_verified_at IS NOT NULL AND blocked_at IS NULL)';
const gracePeriod=30*86400000,day=86400000;
const eligible="EXISTS(SELECT 1 FROM bookings WHERE visitor_id=v.id AND status IN ('requested','approved') AND ends_at>?)";
// What one visitor has used of the message limits. Binds the start of the day, the start of the grace period and the visitor.
// "waiting" counts their messages since an owner last wrote or took the conversation elsewhere. Closing without a reply does not reset it.
const usage=`(SELECT v.id,v.email_normalized,
 EXISTS(SELECT 1 FROM bookings WHERE visitor_id=v.id AND status IN ('requested','approved') AND ends_at>c.grace) booked,
 (SELECT COUNT(*) FROM conversation_entries WHERE actor_role='visitor' AND actor_id=v.id AND created_at>c.day) today,
 (SELECT COUNT(*) FROM conversation_entries WHERE actor_role='visitor' AND actor_id=v.id AND created_at>COALESCE((SELECT MAX(e.created_at) FROM conversation_entries e JOIN conversation_threads t ON t.id=e.thread_id WHERE t.visitor_id=v.id AND e.actor_role='owner' AND e.kind IN ('message','external')),0)) waiting,
 EXISTS(SELECT 1 FROM conversation_threads WHERE visitor_id=v.id AND status IN ('needs_owner','waiting_visitor')) open,
 (SELECT COUNT(*) FROM conversation_threads t JOIN visitors w ON w.id=t.visitor_id WHERE t.creator_role='visitor' AND t.created_at>c.day AND w.blocked_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM bookings WHERE visitor_id=w.id AND status IN ('requested','approved') AND ends_at>c.grace)) questions
 FROM visitors v,(SELECT ? AS day,? AS grace) c WHERE v.id=?)`;
type Usage={email_normalized:string;booked:number;today:number;waiting:number;open:number;questions:number};
const {messagesPerDay,messagesBeforeReply,newQuestionsPerDay}=visitorLimits;
const mayReply=`u.today<${messagesPerDay} AND (u.booked OR u.waiting<${messagesBeforeReply})`;
const mayStart=`u.today<${messagesPerDay} AND (u.booked OR (u.waiting<${messagesBeforeReply} AND NOT u.open AND u.questions<${newQuestionsPerDay}))`;
/** The same rules as the two conditions above, with the reason to show. */
function allowance(u:Usage){
 const left=messagesPerDay-u.today,beforeReply=messagesBeforeReply-u.waiting;
 const blocked=left<=0?`You have sent ${messagesPerDay} messages in the last 24 hours, which is the limit. Please try again later.`
  :!u.booked&&beforeReply<=0?`You have sent ${messagesBeforeReply} messages. Please wait for an owner to reply before you send more.`:'';
 const noStart=blocked||(u.booked?'':u.open?'Please continue in the conversation you already have. You can start more once you have requested a viewing.':u.questions>=newQuestionsPerDay?'The owners have received many new questions today. Please try again tomorrow.':'');
 const count=Math.min(left,u.booked?left:beforeReply),more=`You can send ${count} more message${count===1?'':'s'}`;
 return {reply:!blocked,start:!noStart,noStart,note:blocked||(!u.booked?`${more} before an owner replies.`:left<=5?`${more} today.`:'')};
}
async function visitorAllowance(env:AppEnv,id:string,now:number){
 const used=await env.DB.prepare(`SELECT * FROM ${usage}`).bind(now-day,now-gracePeriod,id).first<Usage>();
 if(!used)throw new ConversationConflict('Your access changed. Sign in again.');
 return {...allowance(used),email:used.email_normalized};
}
// Deliberately exclude creator identity and retry keys from both public response shapes.
const threadColumns='id,visitor_id,booking_id,subject,status,revision,created_at,updated_at';
/** Stands in for the one-time code in saved and previewed emails. The real code is added only as the email is sent. */
export const linkPlaceholder='#one-time-code-added-when-sent';
/** What a visitor is emailed when an owner writes. Replies to the email are not read, so it always says to answer on the website. */
export function conversationEmail(origin:string,topic:string,message:string){
 return {subject:'New message from Rocky Bottom',text:`An owner of Rocky Bottom sent you a message.\n\nTopic: ${topic.replace(/\s+/g,' ')}\n\n${message}\n\n----------\n\nTo reply, please use the website: ${origin}/viewings/link/${linkPlaceholder}\nThis link signs you in without a code. It works once, within 24 hours of this email. Please do not forward it, because it opens your messages and viewing requests.\n\nYou can also sign in at any time with this email address and a verification code we email you: ${origin}/viewings/messages/\n\nPlease do not reply to this email. Replies are not monitored, so the owners will not see them.`};
}
function actorGuard(actor:MessageActor){return actor.role==='owner'?ownerGuard:visitorGuard;}
async function authorize(env:AppEnv,actor:MessageActor){
 const ok=await env.DB.prepare(`SELECT 1 WHERE ${actorGuard(actor)}`).bind(actor.id).first();
 if(!ok)throw new ConversationConflict('Your access changed. Sign in again.');
}
function string(value:unknown,max:number,label:string){
 if(typeof value!=='string'||!value.trim()||value.trim().length>max)throw Error(`Invalid ${label}.`);
 return value.trim();
}
export async function conversationCount(env:AppEnv){
 return (await env.DB.prepare("SELECT COUNT(*) n FROM conversation_threads t JOIN visitors v ON v.id=t.visitor_id WHERE t.status='needs_owner' AND v.blocked_at IS NULL").first<{n:number}>())?.n??0;
}
function cursor(raw:string|null,type:'thread'|'visitor'){
 if(raw===null)return null;
 try{
  if(raw.length>512)throw Error();
  const value=JSON.parse(raw);
  if(!Array.isArray(value)||value.length!==2||typeof value[1]!=='string'||!value[1]||value[1].length>64)throw Error();
  if(type==='thread'?(!Number.isSafeInteger(value[0])||value[0]<0):(typeof value[0]!=='string'||!value[0]||value[0].length>254))throw Error();
  return value as [string|number,string];
 }catch{throw Error('Invalid message page. Refresh messages.');}
}
export async function conversationInbox(env:AppEnv,actor:MessageActor,params=new URLSearchParams(),now=Date.now()){
 await authorize(env,actor);
 const after=cursor(params.get('after'),'thread'),visitorAfter=cursor(params.get('visitors_after'),'visitor');
 const clauses=actor.role==='visitor'?['t.visitor_id=?']:['v.blocked_at IS NULL'];
 const args:(string|number)[]=actor.role==='visitor'?[actor.id]:[];
 if(after){clauses.push('(t.updated_at<? OR (t.updated_at=? AND t.id>?))');args.push(after[0],after[0],after[1]);}
 const rows=(await env.DB.prepare(`SELECT ${threadColumns.split(',').map(column=>'t.'+column).join(',')},v.email_normalized,
 (SELECT body FROM conversation_entries e WHERE e.thread_id=t.id AND e.kind='message' ORDER BY thread_revision DESC LIMIT 1) preview
 FROM conversation_threads t JOIN visitors v ON v.id=t.visitor_id WHERE ${clauses.join(' AND ')}
 ORDER BY t.updated_at DESC,t.id LIMIT 201`).bind(...args).all<ConversationThread&{email_normalized:string;preview:string}>()).results;
 const own=actor.role==='visitor'?await visitorAllowance(env,actor.id,now):null;
 const visitorArgs:(string|number)[]=[now-gracePeriod];
 if(visitorAfter)visitorArgs.push(visitorAfter[0],visitorAfter[0],visitorAfter[1]);
 const people=own?(own.start?[{id:actor.id,email_normalized:own.email}]:[]):(await env.DB.prepare(`SELECT v.id,v.email_normalized FROM visitors v WHERE v.email_verified_at IS NOT NULL AND v.blocked_at IS NULL AND ${eligible}
 ${visitorAfter?'AND (v.email_normalized>? OR (v.email_normalized=? AND v.id>?))':''}
 ORDER BY v.email_normalized,v.id LIMIT 101`).bind(...visitorArgs).all<{id:string;email_normalized:string}>()).results;
 const threads=rows.slice(0,200),visitors=people.slice(0,100),last=threads.at(-1),lastVisitor=visitors.at(-1);
 const attention=actor.role==='owner'?await conversationCount(env):(await env.DB.prepare("SELECT COUNT(*) n FROM conversation_threads WHERE visitor_id=? AND status='needs_owner'").bind(actor.id).first<{n:number}>())?.n??0;
 return {...(own?{allowance:{reply:own.reply,start:own.start,noStart:own.noStart,note:own.note}}:{}),threads,visitors,attention,next:rows.length>200?JSON.stringify([last!.updated_at,last!.id]):null,visitorsNext:people.length>100?JSON.stringify([lastVisitor!.email_normalized,lastVisitor!.id]):null};
}
export async function conversationHistory(env:AppEnv,actor:MessageActor,id:string,before:string|null=null){
 await authorize(env,actor);
 if(before!==null&&(!/^[1-9][0-9]{0,15}$/.test(before)||!Number.isSafeInteger(Number(before))))throw Error('Invalid message history page.');
 const thread=await env.DB.prepare(`SELECT ${threadColumns} FROM conversation_threads WHERE id=? ${actor.role==='visitor'?'AND visitor_id=?':''}`).bind(...(actor.role==='visitor'?[id,actor.id]:[id])).first<ConversationThread>();
 if(!thread)throw new ConversationConflict('Conversation unavailable. Refresh your messages.');
 const rows=(await env.DB.prepare(`SELECT id,actor_role,actor_label,kind,body,created_at,thread_revision FROM conversation_entries WHERE thread_id=? ${before===null?'':'AND thread_revision<?'} ORDER BY thread_revision DESC LIMIT 101`).bind(id,...(before===null?[]:[Number(before)])).all<{id:string;actor_role:string;actor_label:string;kind:string;body:string;created_at:number;thread_revision:number}>()).results;
 const entries=rows.slice(0,100).reverse();
 return {thread,entries:actor.role==='owner'?entries:entries.map(e=>({...e,actor_label:e.actor_role==='owner'?'Owner':e.actor_label})),before:rows.length>100?String(entries[0].thread_revision):null};
}
/** A verified visitor an owner may start a conversation with, by the same rule the write applies. */
export async function writableVisitor(env:AppEnv,id:string,now=Date.now()){
 return env.DB.prepare(`SELECT v.id,v.email_normalized FROM visitors v WHERE v.id=? AND v.email_verified_at IS NOT NULL AND v.blocked_at IS NULL AND ${eligible}`).bind(id,now-gracePeriod).first<{id:string;email_normalized:string}>();
}
export async function changeConversation(env:AppEnv,actor:MessageActor,input:Record<string,unknown>,now=Date.now()){
 await authorize(env,actor);
 const action=input.action;
 if(!['create','reply','resolved','external'].includes(String(action)))throw Error('Invalid conversation action.');
 if(actor.role==='visitor'&&action!=='create'&&action!=='reply')throw Error('Invalid conversation action.');
 const key=string(input.request_key,36,'retry key');if(!/^[a-f0-9-]{36}$/.test(key))throw Error('Invalid retry key.');
 const text=action==='create'||action==='reply'?string(input.body,2000,'message (1–2000 characters)'):'';
 const subject=action==='create'?string(input.subject,120,'subject'):'';
 const visitorId=action==='create'?(actor.role==='visitor'?actor.id:string(input.visitor_id,64,'visitor')):'';
 const bookingId=action==='create'&&input.booking_id?string(input.booking_id,64,'booking'):null;
 const threadId=action==='create'?'':string(input.thread_id,64,'conversation');
 const revision=action==='create'?0:input.revision;
 if(!Number.isInteger(revision)||Number(revision)<0)throw Error('Invalid conversation revision.');
 const signature=JSON.stringify([action,text,subject,visitorId,bookingId,threadId,revision]);
 const replay=async():Promise<{id:string;emailId?:string}|null>=>{
  const row=await env.DB.prepare("SELECT thread_id,request_signature,(SELECT m.id FROM email_outbox m WHERE m.deduplication_key='conversation:'||e.id) AS email_id FROM conversation_entries e WHERE actor_role=? AND actor_id=? AND request_key=?").bind(actor.role,actor.id,key).first<{thread_id:string;request_signature:string;email_id:string|null}>();
  if(row&&row.request_signature!==signature)throw new ConversationConflict('This send was already used for different content. Refresh before sending again.');
  return row?{id:row.thread_id,...(row.email_id?{emailId:row.email_id}:{})}:null;
 };
 const previous=await replay();if(previous)return previous;
 const id=crypto.randomUUID(),entryId=crypto.randomUUID();
 // All permissions and revision conditions are repeated inside the atomic batch.
 // An entry is inserted only against the viewed revision; its unique ID gates all later updates.
 const label=actor.role==='owner'?"(SELECT email_normalized FROM owner_accounts WHERE id=?)":"(SELECT email_normalized FROM visitors WHERE id=?)";
 const nextStatus=action==='resolved'?'resolved':action==='external'?'external':actor.role==='visitor'?'needs_owner':'waiting_visitor';
 const kind=action==='create'||action==='reply'?'message':String(action);
 // The visitor's email commits with the owner's message, so a saved message always has
 // one to deliver or retry. The outbox files it under one of the visitor's bookings, if any.
 const topic=action==='create'?subject:(await env.DB.prepare('SELECT subject FROM conversation_threads WHERE id=?').bind(threadId).first<{subject:string}>())?.subject??'';
 const emailVisitor=actor.role==='owner'&&kind==='message'?[env.DB.prepare(`INSERT INTO email_outbox(id,booking_id,booking_revision,visitor_id,kind,deduplication_key,due_at,status,payload_json,created_at,actor_id)
  SELECT ?,b.id,b.revision,t.visitor_id,'followup','conversation:'||e.id,?,'pending',?,?,e.actor_id FROM conversation_entries e JOIN conversation_threads t ON t.id=e.thread_id LEFT JOIN bookings b ON b.visitor_id=t.visitor_id
  WHERE e.id=? ORDER BY b.id IS t.booking_id DESC,b.status IN ('requested','approved') DESC,b.starts_at DESC LIMIT 1`).bind(crypto.randomUUID(),now,JSON.stringify(conversationEmail(env.APP_ORIGIN,topic,text)),now,entryId)]:[];
 const used=[now-day,now-gracePeriod,actor.id];
 if(action==='create'){
  await env.DB.batch([
   env.DB.prepare(`INSERT INTO conversation_threads(id,visitor_id,booking_id,subject,status,created_at,updated_at,creator_role,creator_id,request_key)
    SELECT ?,v.id,?,?,?,?,?,?,?,? FROM visitors v WHERE v.id=? AND v.email_verified_at IS NOT NULL AND v.blocked_at IS NULL AND ${actor.role==='visitor'?`EXISTS(SELECT 1 FROM ${usage} u WHERE ${mayStart})`:eligible}
    AND ${actorGuard(actor)} AND (? IS NULL OR EXISTS(SELECT 1 FROM bookings WHERE id=? AND visitor_id=v.id))
    ON CONFLICT(creator_role,creator_id,request_key) DO NOTHING`).bind(id,bookingId,subject,nextStatus,now,now,actor.role,actor.id,key,visitorId,...(actor.role==='visitor'?used:[now-gracePeriod]),actor.id,bookingId,bookingId),
   env.DB.prepare(`INSERT INTO conversation_entries(id,thread_id,actor_role,actor_id,actor_label,kind,body,created_at,thread_revision,request_key,request_signature)
    SELECT ?,id,?,?,${label},'message',?,?,1,?,? FROM conversation_threads WHERE id=?`).bind(entryId,actor.role,actor.id,actor.id,text,now,key,signature,id),
   ...emailVisitor,
  ]);
 }else{
  await env.DB.batch([
   env.DB.prepare(`INSERT INTO conversation_entries(id,thread_id,actor_role,actor_id,actor_label,kind,body,created_at,thread_revision,request_key,request_signature)
    SELECT ?,t.id,?,?,${label},?,?,?,?,?,? FROM conversation_threads t WHERE t.id=? AND t.revision=?
    AND ${actorGuard(actor)} ${actor.role==='visitor'?`AND t.visitor_id=? AND EXISTS(SELECT 1 FROM ${usage} u WHERE ${mayReply})`:'AND EXISTS(SELECT 1 FROM visitors WHERE id=t.visitor_id AND blocked_at IS NULL)'}
    ${kind==='message'?'':"AND t.status NOT IN ('resolved','external')"}
    ON CONFLICT(actor_role,actor_id,request_key) DO NOTHING`).bind(entryId,actor.role,actor.id,actor.id,kind,text,now,Number(revision)+1,key,signature,threadId,revision,actor.id,...(actor.role==='visitor'?[actor.id,...used]:[])),
   env.DB.prepare(`UPDATE conversation_threads SET status=?,revision=revision+1,updated_at=? WHERE id=? AND EXISTS(SELECT 1 FROM conversation_entries WHERE id=?)`).bind(nextStatus,now,threadId,entryId),
   // Once the visitor has answered or the thread is closed, an unsent email is out of date.
   ...(emailVisitor.length?emailVisitor:[env.DB.prepare(`UPDATE email_outbox SET status='canceled' WHERE status IN ('pending','failed') AND deduplication_key IN (SELECT 'conversation:'||id FROM conversation_entries WHERE thread_id=?) AND EXISTS(SELECT 1 FROM conversation_entries WHERE id=?)`).bind(threadId,entryId)]),
  ]);
 }
 const saved=await replay();if(saved)return saved;
 if(actor.role==='visitor'){
  const own=await visitorAllowance(env,actor.id,now);
  if(action==='create'?!own.start:!own.reply)throw new ConversationConflict((action==='create'?own.noStart:own.note)+' Your draft has been kept.');
  if(action==='create')throw new ConversationConflict('This conversation could not be started. Refresh messages before trying again. Your draft has been kept.');
 }else if(action!=='create'&&await env.DB.prepare('SELECT 1 FROM conversation_threads t JOIN visitors v ON v.id=t.visitor_id WHERE t.id=? AND v.blocked_at IS NOT NULL').bind(threadId).first())throw new ConversationConflict('This visitor is blocked. Unblock them before you write or close the conversation.');
 throw new ConversationConflict(action==='create'?'New conversations require a verified visitor with a requested or approved viewing that ends in the future or ended less than 30 days ago. Existing conversations remain available.':'This conversation changed. Refresh its history before replying or resolving it. Your draft has been kept.');
}
