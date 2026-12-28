import type {AppEnv} from './env';
import {awaitingVisitor} from './booking-mail.ts';
import {dayKey} from '../lib/viewings/calendar.ts';
// Read-only dashboard queries. Callers authenticate an active owner first.
export async function currentOwners(env:AppEnv){
 return (await env.DB.prepare("SELECT id,email_normalized,status FROM owner_accounts WHERE status!='removed' ORDER BY created_at").all<{id:string;email_normalized:string;status:string}>()).results;
}
export async function recentVisitors(env:AppEnv){
 return (await env.DB.prepare('SELECT email_normalized,email_verified_at FROM visitors ORDER BY created_at DESC LIMIT 50').all<{email_normalized:string;email_verified_at:number|null}>()).results;
}
/** can_send: an unsent message email with no booking, so no booking history to send it from. */
export async function outstandingBookingEmails(env:AppEnv){
 return (await env.DB.prepare(`SELECT email_outbox.id,booking_id,email_outbox.status,kind,email_outbox.created_at,b.starts_at,v.email_normalized,(b.id IS NULL AND email_outbox.status IN ('pending','failed') AND ${awaitingVisitor}) AS can_send FROM email_outbox LEFT JOIN bookings b ON b.id=booking_id JOIN visitors v ON v.id=COALESCE(email_outbox.visitor_id,b.visitor_id) WHERE email_outbox.created_at IS NOT NULL AND email_outbox.status IN ('pending','failed','uncertain','sending') AND (recovery_outcome IS NULL OR recovery_outcome='unknown') ORDER BY email_outbox.created_at LIMIT 100`).all<{id:string;booking_id:string|null;status:string;kind:string;created_at:number;starts_at:number|null;email_normalized:string;can_send:number}>()).results;
}
/** Eastern calendar day of the next unfinished showing with this status. */
export async function nextShowingDay(env:AppEnv,status:'requested'|'approved',now=Date.now()){
 const row=await env.DB.prepare('SELECT starts_at FROM bookings WHERE status=? AND ends_at>? ORDER BY starts_at LIMIT 1').bind(status,now).first<{starts_at:number}>();
 return row?dayKey(row.starts_at):null;
}
