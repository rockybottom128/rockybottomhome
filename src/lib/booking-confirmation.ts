// The saved booking change and its email are separate outcomes. The booking API
// returns emailStatus after one delivery attempt; describe exactly that result.
export type BookingConfirmation={text:string;kind:'success'|'warning'};
export type BookingEmailResult={emailStatus?:unknown;localTest?:unknown};
const saved:Record<string,string>={approve:'Request approved.',cancel:'Request canceled. The held time is released.',message:'Message saved.'};
const emailNames:Record<string,string>={approve:'approval email',cancel:'cancellation email',message:'message email',request:'confirmation email'};
function ownerEmail(email:string,status:unknown){
 switch(status){
  case 'sent':return `The email service accepted the ${email}. Inbox delivery is not confirmed.`;
  case 'pending':return `The ${email} has not been sent yet. If the booking email history below offers Send queued email, use it to send the email.`;
  case 'failed':return `The ${email} was not sent. Review mail settings or limits, then use Retry email in the booking email history below.`;
  case 'sending':return `The ${email} is still sending, or its outcome is unknown. Do not resend it. Reload to check again, and check the mail provider if this persists.`;
  case 'uncertain':return `It is not known whether the ${email} was sent. Do not resend it. Check the mail provider, then record the result under Review uncertain emails.`;
  case 'canceled':return `The ${email} was replaced by a later change and was not sent.`;
  default:return `The status of the ${email} could not be confirmed. Check the booking email history below before sending anything.`;
 }
}
function visitorEmail(email:string,status:unknown){
 const authoritative='You do not need to repeat this; the status on this page is saved.';
 switch(status){
  case 'sent':return `The email service accepted your ${email}. Inbox delivery is not confirmed.`;
  case 'pending':return `Your ${email} has not been sent yet. ${authoritative}`;
  case 'failed':case 'canceled':return `Your ${email} was not sent. ${authoritative}`;
  default:return `We could not confirm whether your ${email} was sent. ${authoritative}`;
 }
}
export function bookingConfirmation(action:string,owner:boolean,result:BookingEmailResult):BookingConfirmation{
 const email=emailNames[action]??'email',status=result.emailStatus;
 const delivery=status==='sent'&&result.localTest===true?`Test mode: the ${email} was saved in the local test inbox. No email was sent.`:owner?ownerEmail(email,status):visitorEmail(email,status);
 return {text:[saved[action],delivery].filter(Boolean).join(' '),kind:status==='sent'?'success':'warning'};
}
