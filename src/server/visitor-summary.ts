import type {AppEnv} from './env';
export type VisitorShowing={id:string;starts_at:number;ends_at:number;status:string;client_name:string;canceled_by:'visitor'|'owner'|null};
export type VisitorSummary={id:string;email_normalized:string;display_name:string;role:string;blocked:boolean;messages:number;replies:number;needs_reply:boolean;pending:number;last_activity:number;showings:VisitorShowing[]};
/** How many people the list shows. The total is counted separately and is not limited. */
export const visitorListLimit=200;
// A visitor counts once they have a verified email and have written a message or
// requested a showing. Later cancellations, past dates and blocks do not remove them.
const sentMessage="EXISTS(SELECT 1 FROM conversation_entries e WHERE e.actor_role='visitor' AND e.actor_id=v.id AND e.kind='message')";
const active=`v.email_verified_at IS NOT NULL AND (${sentMessage} OR EXISTS(SELECT 1 FROM bookings b WHERE b.visitor_id=v.id))`;
/**
 * Everyone who did something, most recent first, with their message counts and
 * every showing they requested. One SELECT, so the total and the list share one
 * D1 snapshot. Callers authenticate an active owner first.
 */
export async function visitorSummaries(env:AppEnv,now=Date.now()){
 const rows=(await env.DB.prepare(`SELECT s.*,(SELECT COUNT(*) FROM visitors v WHERE ${active}) AS total FROM (SELECT v.id,v.email_normalized,v.blocked_at,
  COALESCE(p.display_name,'') AS display_name,COALESCE(p.role,'') AS role,
  (SELECT COUNT(*) FROM conversation_entries e WHERE e.actor_role='visitor' AND e.actor_id=v.id AND e.kind='message') AS messages,
  (SELECT COUNT(*) FROM conversation_entries e JOIN conversation_threads t ON t.id=e.thread_id WHERE t.visitor_id=v.id AND e.actor_role='owner' AND e.kind='message') AS replies,
  (SELECT COUNT(*) FROM conversation_threads t WHERE t.visitor_id=v.id AND t.status='needs_owner') AS needs_reply,
  (SELECT COUNT(*) FROM bookings b WHERE b.visitor_id=v.id AND b.status='requested' AND b.ends_at>?) AS pending,
  MAX(COALESCE((SELECT MAX(e.created_at) FROM conversation_entries e WHERE e.actor_role='visitor' AND e.actor_id=v.id),0),
   COALESCE((SELECT MAX(b.created_at) FROM bookings b WHERE b.visitor_id=v.id),0),
   COALESCE((SELECT MAX(c.created_at) FROM booking_cancellations c WHERE c.actor_id=v.id),0)) AS last_activity,
  (SELECT json_group_array(json(item)) FROM (SELECT json_object('id',b.id,'starts_at',b.starts_at,'ends_at',b.ends_at,'status',b.status,'client_name',b.client_name,
   'canceled_by',CASE WHEN b.status!='canceled' THEN NULL WHEN (SELECT c.actor_id FROM booking_cancellations c WHERE c.booking_id=b.id ORDER BY c.booking_revision DESC LIMIT 1)=b.visitor_id THEN 'visitor' ELSE 'owner' END) AS item
   FROM bookings b WHERE b.visitor_id=v.id ORDER BY b.starts_at DESC,b.created_at DESC)) AS showings
  FROM visitors v LEFT JOIN visitor_intake_profiles p ON p.visitor_id=v.id WHERE ${active}) s
  ORDER BY s.last_activity DESC,s.email_normalized LIMIT ${visitorListLimit}`).bind(now).all<Omit<VisitorSummary,'blocked'|'needs_reply'|'showings'>&{blocked_at:number|null;needs_reply:number;showings:string;total:number}>()).results;
 const visitors:VisitorSummary[]=rows.map(({blocked_at,total,showings,needs_reply,...row})=>({...row,blocked:blocked_at!==null,
  // A blocked visitor's conversations are hidden from the inbox, so they are not waiting on a reply.
  needs_reply:blocked_at===null&&needs_reply>0,showings:JSON.parse(showings) as VisitorShowing[]}));
 return {total:rows[0]?.total??0,visitors};
}
