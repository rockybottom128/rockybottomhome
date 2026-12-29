import type {AppEnv} from './env';
export type BookingEmail={id:string;booking_id:string;booking_revision:number;kind:string;status:string;payload_json:string;created_at:number;attempted_at:number|null;sent_at:number|null;provider_message_id:string|null;recovery_outcome:string|null;conversation:number;awaiting_visitor:number};
export class MessageConflict extends Error {}
/** The first email about a request is keyed to revision 1; each later change is keyed to the revision it makes. */
export const receivedEmailKey=(bookingId:string)=>`booking:${bookingId}:1`;
export function bookingEmailText(status:string,start:number,end:number,reason:string,origin:string,client=''){
 const date=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',dateStyle:'full',timeStyle:'short'});
 const time=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',timeStyle:'short'});
 const who=client?`\nClient: ${client.replace(/\s+/g,' ')}`:'';
 if(status==='requested')return `We got your Rocky Bottom viewing request.\n\n${date.format(start)}–${time.format(end)} Eastern Time.${who}\n\nIt is not approved yet. We will email you once an owner reviews it.\n\nView current status after email verification: ${origin}/viewings/status/`;
 return `Your Rocky Bottom viewing is ${status}.\n\n${date.format(start)}–${time.format(end)} Eastern Time.${who}\n${reason?`\nCancellation reason: ${reason}\n`:''}\n${status==='canceled'?'You may choose another available time when visitor booking is enabled.':'Identity and agent validation are simulated. No entry or access code is provided.'}\n\nView current status after email verification: ${origin}/viewings/status/`;
}
export async function queueOwnerMessage(env:AppEnv,ownerId:string,input:Record<string,unknown>){
 const {id,revision,request_key}=input,message=typeof input.message==='string'?input.message.trim():'';
 if(typeof id!=='string'||id.length>64||!Number.isSafeInteger(revision)||Number(revision)<1||typeof request_key!=='string'||!/^[a-f0-9-]{36}$/.test(request_key)||message.length<5||message.length>2000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(message))throw Error('Enter a message (5–2000 characters).');
 const dedup=`message:${ownerId}:${request_key}`,mailId=crypto.randomUUID(),now=Date.now();
 const previous=await env.DB.prepare('SELECT id,booking_id,payload_json FROM email_outbox WHERE deduplication_key=?').bind(dedup).first<{id:string;booking_id:string;payload_json:string}>();
 if(previous){if(previous.booking_id!==id||JSON.parse(previous.payload_json).message!==message)throw new MessageConflict('This message changed after submission. Reload before sending another.');return previous.id;}
 const b=await env.DB.prepare('SELECT starts_at,ends_at FROM bookings WHERE id=?').bind(id).first<{starts_at:number;ends_at:number}>();
 if(!b)throw new MessageConflict('This request is no longer available.');
 const date=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',dateStyle:'full',timeStyle:'short'}).format(b.starts_at);
 const payload=JSON.stringify({subject:'Message about your Rocky Bottom viewing',message,text:`An owner sent a message about your viewing on ${date} Eastern Time.\n\n${message}\n\nView current status after email verification: ${env.APP_ORIGIN}/viewings/status/\nNo entry or access code is provided.`});
 const result=await env.DB.batch([
  env.DB.prepare(`INSERT INTO email_outbox(id,booking_id,booking_revision,kind,deduplication_key,due_at,status,payload_json,created_at,actor_id)
   SELECT ?,id,revision,'followup',?,?,'pending',?,?,? FROM bookings WHERE id=? AND revision=? AND status IN ('requested','approved') AND starts_at>?
   AND EXISTS(SELECT 1 FROM owner_accounts WHERE id=? AND status='active') AND NOT EXISTS(SELECT 1 FROM email_outbox WHERE deduplication_key=?)`).bind(mailId,dedup,now,payload,now,ownerId,id,revision,now,ownerId,dedup),
  env.DB.prepare(`INSERT INTO audit_events(id,actor_id,action,subject_id,created_at) SELECT ?,?,'booking_message_queued',?,? WHERE EXISTS(SELECT 1 FROM email_outbox WHERE id=?)`).bind(crypto.randomUUID(),ownerId,id,now,mailId),
 ]);
 if(result[0].meta.changes!==1){
  const replay=await env.DB.prepare('SELECT id,booking_id,payload_json FROM email_outbox WHERE deduplication_key=?').bind(dedup).first<{id:string;booking_id:string;payload_json:string}>();
  if(replay&&replay.booking_id===id&&JSON.parse(replay.payload_json).message===message)return replay.id;
  throw new MessageConflict('The request changed or is no longer upcoming. Reload before sending.');
 }
 return mailId;
}
type Sender=(to:string,subject:string,text:string,key:string)=>Promise<string>;
/** Emails about website messages, which do not depend on the state of a booking. */
export const conversationMail="email_outbox.deduplication_key LIKE 'conversation:%'";
/** The visitor has not answered since, and the thread is still open. */
export const awaitingVisitor=`EXISTS(SELECT 1 FROM conversation_entries n JOIN conversation_threads t ON t.id=n.thread_id WHERE n.id=substr(email_outbox.deduplication_key,14) AND t.status='waiting_visitor')`;
/** The email still matches its conversation, or its booking when the visit has not passed. Binds the current time twice.
 * A confirmation for a booking still 'requested' is the request received email, which no later revision matches. */
const stillCurrent=`payload_json IS NOT NULL AND created_at IS NOT NULL
  AND CASE WHEN ${conversationMail} THEN ${awaitingVisitor} ELSE EXISTS(SELECT 1 FROM bookings b WHERE b.id=email_outbox.booking_id AND b.revision=email_outbox.booking_revision
   AND ((email_outbox.kind='confirmation' AND (b.status='canceled' OR (b.status IN ('requested','approved') AND b.starts_at>?)))
    OR (email_outbox.kind='followup' AND b.status IN ('requested','approved') AND b.starts_at>?))) END`;
/** The person a website message is for, or else the visitor of the booking. */
export const mailVisitor='COALESCE(email_outbox.visitor_id,(SELECT visitor_id FROM bookings WHERE id=email_outbox.booking_id))';
/** What a retry would send, to whom, and whether it can still be sent. */
export async function readBookingEmail(env:AppEnv,id:string,now=Date.now()){
 return env.DB.prepare(`SELECT status,kind,booking_id,booking_revision,payload_json,(${stillCurrent}) AS is_current,(SELECT v.email_normalized FROM visitors v WHERE v.id=${mailVisitor} AND v.email_verified_at IS NOT NULL) AS recipient FROM email_outbox WHERE id=?`).bind(now,now,id).first<{status:string;kind:string;booking_id:string|null;booking_revision:number|null;payload_json:string|null;is_current:number;recipient:string|null}>();
}
/** Claim before sending. Never retry an attempted send whose acceptance is unknown. */
export async function deliverBookingEmail(env:AppEnv,id:string,send:Sender){
 const claimed=await env.DB.prepare(`UPDATE email_outbox SET status='sending',attempted_at=? WHERE id=? AND status IN ('pending','failed') AND ${stillCurrent}
  RETURNING *`).bind(Date.now(),id,Date.now(),Date.now()).first<BookingEmail & {deduplication_key:string}>();
 if(!claimed)return (await env.DB.prepare('SELECT status FROM email_outbox WHERE id=?').bind(id).first<{status:string}>())?.status??'unavailable';
 let receipt:string;
 try{
  const visitor=await env.DB.prepare(`SELECT v.email_normalized FROM email_outbox JOIN visitors v ON v.id=${mailVisitor} WHERE email_outbox.id=? AND v.email_verified_at IS NOT NULL`).bind(id).first<{email_normalized:string}>();
  if(!visitor)throw Error('Verified recipient unavailable');
  const payload=JSON.parse(claimed.payload_json) as {subject:string;text:string};
  receipt=await send(visitor.email_normalized,payload.subject,payload.text,claimed.deduplication_key);
 }catch(error){
  const status=error&&typeof error==='object'&&'uncertain' in error?'uncertain':'failed';
  const saved=await env.DB.prepare("UPDATE email_outbox SET status=? WHERE id=? AND status='sending' AND recovery_revision=0 AND attempted_at=?").bind(status,id,claimed.attempted_at).run();
  return saved.meta.changes===1?status:(await env.DB.prepare('SELECT status FROM email_outbox WHERE id=?').bind(id).first<{status:string}>())?.status??'unavailable';
 }
 // A database failure after provider acceptance leaves 'sending', never a retryable failure.
 const saved=await env.DB.prepare("UPDATE email_outbox SET status='sent',provider_message_id=?,sent_at=? WHERE id=? AND status='sending' AND recovery_revision=0 AND attempted_at=?").bind(receipt,Date.now(),id,claimed.attempted_at).run();
 return saved.meta.changes===1?'sent':(await env.DB.prepare('SELECT status FROM email_outbox WHERE id=?').bind(id).first<{status:string}>())?.status??'unavailable';
}
/** Local test delivery saves a row instead of contacting a provider; its receipt says so. */
export async function deliveredLocally(env:AppEnv,id:string){
 return (await env.DB.prepare("SELECT provider_message_id FROM email_outbox WHERE id=? AND status='sent'").bind(id).first<{provider_message_id:string|null}>())?.provider_message_id==='local-test';
}
export async function bookingEmails(env:AppEnv,bookingIds:string[]){
 const emails:BookingEmail[]=[];
 for(let i=0;i<bookingIds.length;i+=90){
  const ids=bookingIds.slice(i,i+90);
  emails.push(...(await env.DB.prepare(`SELECT id,booking_id,booking_revision,kind,status,payload_json,created_at,attempted_at,sent_at,provider_message_id,recovery_outcome,${conversationMail} AS conversation,${awaitingVisitor} AS awaiting_visitor FROM email_outbox WHERE booking_id IN (${ids.map(()=>'?').join(',')}) AND created_at IS NOT NULL ORDER BY created_at DESC`).bind(...ids).all<BookingEmail>()).results);
 }
 return emails.sort((a,b)=>b.created_at-a.created_at);
}
