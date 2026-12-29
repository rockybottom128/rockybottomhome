import type {AppEnv} from './env';
import {limit} from './rate-limit';
import {sendMail} from './mail';
import {changeBooking} from './bookings';
import {deliverBookingEmail,deliveredLocally,queueOwnerMessage} from './booking-mail';
import {changeConversation,linkPlaceholder,type MessageActor} from './conversations';
import {setVisitorBlocked} from './visitor-blocks';
import {createSignInLink} from './visitor-auth';
import {reviewEmail} from './email-recovery';
import {readPunchList,changePunchList,PunchError,PunchValidationError} from './punch-list';
import {punchCapabilities,requirePunchSetup,punchSetupMessage} from './punch-schema';
import {prepareReport,deliverReport,reportHistory,reportDeliveryMode} from './punch-reports';
// Complete owner operations, including rate limits and email delivery. Callers
// authenticate first and pass the resulting account ID, never one from input.
// Keep these rules here, not in routes, so every caller shares one allowance.
type Input=Record<string,unknown>;

/** Every attempt gets its own code, and only the email itself ever holds it. The owner's words come first, so the last match is ours. */
async function withSignInCode(env:AppEnv,to:string,text:string){
 const at=text.lastIndexOf(linkPlaceholder);
 return at<0?text:text.slice(0,at)+'#'+await createSignInLink(env,to)+text.slice(at+linkPlaceholder.length);
}
/** One delivery attempt. Website messages have their own allowance, so they never use up the one for approvals. */
async function deliverSaved(env:AppEnv,emailId:string){
 let emailStatus='unknown',localTest=false;
 try{emailStatus=await deliverBookingEmail(env,emailId,async(to,subject,text,key)=>key.startsWith('conversation:')?sendMail(env,to,subject,await withSignInCode(env,to,text),'message',key):sendMail(env,to,subject,text,'booking',key));}catch{/* Saved action remains authoritative; the dashboard shows recovery status. */}
 if(emailStatus==='sent')try{localTest=await deliveredLocally(env,emailId);}catch{/* Label only; the delivery status above stands. */}
 return {emailStatus,localTest};
}
export async function ownerBookingAction(env:AppEnv,ownerId:string,input:Input){
 let result:{id?:string;status?:string;emailId:string};
 if(input.action==='message'){
  await limit(env,'booking-message:'+ownerId,10,3600000);
  result={emailId:await queueOwnerMessage(env,ownerId,input)};
 }else if(input.action==='send-email'){
  if(typeof input.email_id!=='string'||input.email_id.length>64)throw Error('Invalid email action.');
  result={emailId:input.email_id};
 }else result=await changeBooking(env,{ownerId},input);
 return {...result,...await deliverSaved(env,result.emailId)};
}

/** Shared by the owner and visitor message routes; each actor has a separate allowance. An owner's message is also emailed to the visitor. */
export async function conversationAction(env:AppEnv,actor:MessageActor,input:Input){
 await limit(env,`conversation:${actor.role}:${actor.id}`,30,60000);
 if(actor.role==='owner'&&(input.action==='block'||input.action==='unblock'))return setVisitorBlocked(env,actor.id,input.visitor_id,input.action==='block');
 const {emailId,...saved}=await changeConversation(env,actor,input);
 return emailId?{...saved,...await deliverSaved(env,emailId)}:saved;
}

export async function emailReviewAction(env:AppEnv,ownerId:string,input:Input){
 await limit(env,'email-review:'+ownerId,30,60000);
 return reviewEmail(env,ownerId,input);
}

export async function ownerPunchList(env:AppEnv,ownerId:string,params:URLSearchParams){
 return {...await readPunchList(env,ownerId,params),...await punchCapabilities(env),setupMessage:punchSetupMessage,deliveryMode:reportDeliveryMode(env)};
}
export async function punchListAction(env:AppEnv,ownerId:string,input:Input){
 if(input.action==='bulk-create')await requirePunchSetup(env,'bulk');
 await limit(env,`punch:${ownerId}`,60,60000);
 return changePunchList(env,ownerId,input);
}

export async function ownerReportHistory(env:AppEnv,ownerId:string){
 await requirePunchSetup(env,'reports');
 return {history:await reportHistory(env,ownerId),deliveryMode:reportDeliveryMode(env)};
}
export async function punchReportAction(env:AppEnv,ownerId:string,input:Input){
 await requirePunchSetup(env,'reports');
 await limit(env,'punch-report:'+ownerId,20,3600000);
 if(input.action==='prepare')return prepareReport(env,ownerId,input);
 if(input.action!=='send')throw new PunchValidationError('Invalid report action.');
 if(input.deliveryMode!==reportDeliveryMode(env))throw new PunchError('Delivery mode changed or was not confirmed. Reload and review the current delivery mode before sending.');
 return deliverReport(env,ownerId,input.id,(to,text,html,key)=>sendMail(env,to,'Rocky Bottom punch list',text,'report',key,html));
}
