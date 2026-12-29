import type {APIRoute} from 'astro';
import {runtime} from '../../../server/runtime';
import {configured,body,json} from '../../../server/env';
import {getVisitor} from '../../../server/visitor-auth';
import {visitorDemoEnabled} from '../../../server/settings';
import {visitorBookings,requestBooking,changeBooking,BookingConflict} from '../../../server/bookings';
import {deliverBookingEmail,deliveredLocally,receivedEmailKey} from '../../../server/booking-mail';
import {sendMail} from '../../../server/mail';
export const prerender=false;
const handle:APIRoute=async({request})=>{
 const env=runtime();if(!configured(env,request))return json({error:'Booking service unavailable.'},503);
 try{
  const input=request.method==='POST'?await body(request,env):null;
  if(!await visitorDemoEnabled(env))return json({error:'Visitor booking is currently paused.'},403);
  const visitor=await getVisitor(env,request);if(!visitor)return json({error:'Email verification required.'},401);
  if(!input)return json({bookings:await visitorBookings(env,visitor.id)});
  const deliver=async(emailId:string)=>{
   let emailStatus='unknown',localTest=false;
   try{emailStatus=await deliverBookingEmail(env,emailId,(to,subject,text,key)=>sendMail(env,to,subject,text,'booking',key));}catch{}
   if(emailStatus==='sent')try{localTest=await deliveredLocally(env,emailId);}catch{/* Label only; the delivery status above stands. */}
   return {emailStatus,localTest};
  };
  if(input.action==='request'){
   const result=await requestBooking(env,visitor.id,input);
   if(result.status!=='requested')return json(result);
   // The request is saved whatever happens to its email. A retry finds the same email, and one already sent is not sent again.
   let emailId:string|undefined;
   try{emailId=(await env.DB.prepare('SELECT id FROM email_outbox WHERE deduplication_key=?').bind(receivedEmailKey(result.id)).first<{id:string}>())?.id;}catch{}
   return json({...result,...(emailId?await deliver(emailId):{emailStatus:'unknown',localTest:false})});
  }
  if(input.action==='cancel'){
   const result=await changeBooking(env,{visitorId:visitor.id},input);
   return json({id:result.id,status:result.status,...await deliver(result.emailId)});
  }
  return json({error:'Invalid booking action.'},400);
 }catch(error){
  if(error instanceof BookingConflict)return json({error:error.message},409);
  if(error instanceof Error&&/^(Invalid |Enter |Choose |Save your |Confirm |Request too large)/.test(error.message))return json({error:error.message},400);
  return json({error:'Unable to confirm this action. Reload your requests before retrying.'},503);
 }
};
export const GET=handle;
export const POST=handle;
