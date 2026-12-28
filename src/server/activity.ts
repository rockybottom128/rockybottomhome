import type { AppEnv } from './env';
import { validatePeriod, wallTime } from '../lib/viewings/availability.ts';
import { timeRange } from '../lib/viewings/calendar.ts';
type ActivityRow = { id:string; created_at:number; actor:string; action:string; subject:string; before_json:string|null; after_json:string|null;booking_start:number|null };
const actions:Record<string,string>={punch_item_added:'Punch list item added',punch_items_added:'Punch list items added',punch_item_renamed:'Punch list item renamed',punch_item_completed:'Punch list item completed',punch_item_reopened:'Punch list item reopened',claude_connected:'Claude connected',claude_removed:'Claude connection removed',email_delivery_reviewed:'Email delivery outcome reviewed',conversation_message:'Website message saved',conversation_resolved:'Conversation resolved',conversation_external:'Conversation continued outside website',allowlist_import:'Visitor email rules imported',allowlist_add:'Visitor email rules entry added',allowlist_update:'Visitor email rules entry changed',allowlist_remove:'Visitor email rules entry removed',booking_message_queued:'Owner message queued',visitor_profile_saved:'Visitor profile saved · validation simulated',booking_requested:'Viewing requested',booking_approved:'Viewing approved',booking_canceled:'Viewing canceled',owner_invited:'Owner invited',owner_reinvited:'Owner reinvited',owner_removed:'Owner access removed',visitor_demo_enabled:'Visitor demo enabled',visitor_demo_disabled:'Visitor demo disabled',visitor_email_verified:'Visitor email verified',visitor_blocked:'Visitor blocked and conversations hidden',visitor_unblocked:'Visitor unblocked',visitor_link_used:'Visitor signed in from an email link',owner_password_reset:'Owner password set or reset'};
function periodDescription(raw:string|null):string {
 if(!raw)return '';
 try{const p=validatePeriod(JSON.parse(raw));return `${p.kind==='available'?'Available':'Blocked'} · ${p.local_day??(p.weekday===-1?'Every day':`Every ${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][p.weekday!]}`)} · ${timeRange(wallTime(p.start_minute),wallTime(p.end_minute))}`;}
 catch{return 'Period details unavailable';}
}
export async function readActivity(env:AppEnv) {
 const rows=await env.DB.prepare(`SELECT * FROM (
  SELECT 'calendar-' || c.revision AS id,c.created_at,COALESCE(o.email_normalized,'Owner') AS actor,'calendar_' || c.action AS action,'' AS subject,c.before_json,c.after_json,NULL AS booking_start
  FROM calendar_audit c LEFT JOIN owner_accounts o ON o.id=c.actor_id
  UNION ALL
  SELECT 'allowlist-' || l.revision,l.created_at,COALESCE(o.email_normalized,'System'),'allowlist_' || l.action,
   CASE WHEN l.action='import' THEN 'Initial settings imported once' ELSE CASE WHEN COALESCE(json_extract(l.after_json,'$.policy'),json_extract(l.before_json,'$.policy'))='block' THEN 'Block · ' WHEN COALESCE(json_extract(l.after_json,'$.policy'),json_extract(l.before_json,'$.policy'))='allow' THEN 'Allow · ' ELSE '' END || COALESCE(json_extract(l.before_json,'$.value'),'') || CASE WHEN l.action='update' THEN ' → ' ELSE '' END || COALESCE(json_extract(l.after_json,'$.value'),'') END,NULL,NULL,NULL
  FROM visitor_allowlist_audit l LEFT JOIN owner_accounts o ON o.id=l.actor_id
  UNION ALL
  SELECT 'conversation-' || e.id,e.created_at,e.actor_label,'conversation_' || e.kind,v.email_normalized,NULL,NULL,NULL
  FROM conversation_entries e JOIN conversation_threads t ON t.id=e.thread_id JOIN visitors v ON v.id=t.visitor_id
  UNION ALL
  SELECT a.id,a.created_at,COALESCE(o.email_normalized,v.email_normalized,CASE WHEN a.actor_id IN ('setup','local-operator') THEN 'Account setup' ELSE 'System' END) AS actor,a.action,CASE WHEN a.action LIKE 'punch!_%' ESCAPE '!' THEN COALESCE(punch.label,json_array_length(punch_batch.payload) || CASE json_array_length(punch_batch.payload) WHEN 1 THEN ' item' ELSE ' items' END,'') ELSE COALESCE(target.email_normalized,visitor.email_normalized,booking_visitor.email_normalized,'') END AS subject,NULL AS before_json,NULL AS after_json,booking.starts_at AS booking_start
  FROM audit_events a LEFT JOIN owner_accounts o ON o.id=a.actor_id LEFT JOIN visitors v ON v.id=a.actor_id
  LEFT JOIN owner_accounts target ON target.id=a.subject_id LEFT JOIN visitors visitor ON visitor.id=a.subject_id LEFT JOIN bookings booking ON booking.id=a.subject_id LEFT JOIN visitors booking_visitor ON booking_visitor.id=booking.visitor_id
  LEFT JOIN punch_tasks punch ON a.action LIKE 'punch!_item!_%' ESCAPE '!' AND punch.id=a.subject_id LEFT JOIN punch_batches punch_batch ON a.action='punch_items_added' AND punch_batch.id=a.subject_id
 ) ORDER BY created_at DESC,id DESC LIMIT 50`).all<ActivityRow>();
 return rows.results.map(r=>({id:r.id,createdAt:r.created_at,actor:r.actor,
  title:r.action.startsWith('calendar_')?({calendar_add:'Calendar period added',calendar_update:'Calendar period updated',calendar_remove:'Calendar period removed'}[r.action]??'Calendar changed'):(actions[r.action]??'Recorded account activity'),
  detail:r.action==='calendar_update'?`${periodDescription(r.before_json)} → ${periodDescription(r.after_json)}`:r.action.startsWith('calendar_')?periodDescription(r.after_json??r.before_json):r.subject+(r.booking_start?' · '+new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',dateStyle:'medium',timeStyle:'short'}).format(r.booking_start)+' Eastern':''),
 }));
}
