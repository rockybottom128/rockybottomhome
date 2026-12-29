import type {AppEnv} from './env.ts';
import {actor,describeEmail,eastern,flag,readArguments,text,ToolError,visitor,weekdays,type Args,type Context,type Field,type Tool} from './claude-tool-kit.ts';
import {confirmedChange,makeChange,offerConfirmation,type Change,type ConfirmedChange} from './claude-changes.ts';
import {conversationAction,ownerBookingAction,punchListAction,punchReportAction} from './owner-actions.ts';
import {changeCalendar,readCalendar} from './availability.ts';
import {bookingEmailText,readBookingEmail} from './booking-mail.ts';
import type {SavedBooking} from './bookings.ts';
import {conversationEmail,conversationHistory,writableVisitor} from './conversations.ts';
import {readPunchList} from './punch-list.ts';
import {reportDeliveryMode} from './punch-reports.ts';
import {currentOwners} from './owner-dashboard.ts';
import {changeAllowlist,readAllowlist,validateAllowlistEntry} from './visitor-allowlist.ts';
import {setVisitorDemo,visitorDemoEnabled} from './settings.ts';
import {validatePeriod,validDay,wallTime,type Period} from '../lib/viewings/availability.ts';
// What Claude can change. A plan checks the request and describes the change
// without making it; the same dashboard functions then make it. Changes that are
// public, reach someone or cannot be undone also need a confirmed preview.
type Definition<C extends Change=Change>={name:string;title:string;description:string;fields:Record<string,Field>;required?:string[];destructive?:boolean;outside?:boolean;plan:(context:Context,args:Args)=>Promise<C>};
const revision:Field={type:'integer',description:'The revision from the latest read, so a newer change is never overwritten.'};
const quote=(value:string)=>`“${value}”`;
const oneOf=(a:unknown,b:unknown)=>(a===undefined)!==(b===undefined);

/* Availability */
const everyDay='Every day';
const periodFields={
 day:text('One date as YYYY-MM-DD, Eastern Time. Give day or weekday, not both.'),
 weekday:text('A weekday that repeats every week, or Every day.',[...weekdays,everyDay]),
 start:text('Start as HH:MM on a 24-hour clock, on a quarter hour, Eastern Time.'),end:text('End as HH:MM, on a quarter hour. 24:00 means midnight at the end of the day.'),
};
function minutes(value:unknown,label:string){
 const match=/^(\d{1,2}):(\d{2})$/.exec(String(value));
 if(!match||Number(match[1])>24||Number(match[2])>59)throw new ToolError(`Give ${label} as HH:MM on a 24-hour clock.`);
 return Number(match[1])*60+Number(match[2]);
}
function when(day:unknown,name:unknown){
 if(!oneOf(day,name))throw new ToolError('Give either day or weekday.');
 if(day!==undefined&&!validDay(day))throw new ToolError('Give day as a real date in the form YYYY-MM-DD.');
 return day!==undefined?{local_day:String(day),weekday:null}:{local_day:null,weekday:name===everyDay?-1:weekdays.indexOf(String(name))};
}
const describePeriod=(p:Omit<Period,'id'>)=>`${p.kind==='available'?'Available':'Blocked'} · ${p.local_day??(p.weekday===-1?everyDay:'Every '+weekdays[p.weekday!])} · ${wallTime(p.start_minute)}–${wallTime(p.end_minute)}`;
const samePeriod=(a:Omit<Period,'id'>,b:Omit<Period,'id'>)=>a.kind===b.kind&&a.local_day===b.local_day&&a.weekday===b.weekday&&a.start_minute===b.start_minute&&a.end_minute===b.end_minute;
async function savedPeriod(env:AppEnv,id:unknown,seen:unknown){
 const calendar=await readCalendar(env),period=calendar.periods.find(p=>p.id===id);
 if(calendar.revision!==seen||!period)throw new ToolError('The calendar changed since it was read. Call get_availability again and use its current revision and period_id.');
 return period;
}

/* Showings */
async function showing(env:AppEnv,id:unknown,seen:unknown){
 const row=await env.DB.prepare('SELECT b.*,v.email_normalized FROM bookings b JOIN visitors v ON v.id=b.visitor_id WHERE b.id=?').bind(id).first<SavedBooking&{email_normalized:string}>();
 if(!row||row.revision!==seen)throw new ToolError('This request changed since it was read, or does not exist. Call list_showings again.');
 return {row,time:`${eastern(row.starts_at)} to ${eastern(row.ends_at)}`,person:visitor(row.email_normalized,row.profile_snapshot)};
}
const emailed=(result:{emailStatus:string;localTest:boolean})=>({email:result.localTest?'saved in local test mode, nothing was delivered':describeEmail(result.emailStatus)});

/* Punch list */
type SavedItem={id:string;label:string;completed_at:number|null;revision:number};
type ReportItem={id:string;label:string;completed_at:number|null;revision:number};
const plural=(n:number,word:string)=>`${n} ${word}${n===1?'':'s'}`;

const direct:Definition[]=[
 {name:'add_punch_items',title:'Add punch-list items',description:'Add 1 to 25 items to the punch list of work on the home. Items cannot be deleted later, only completed. Names that already exist are refused unless allow_duplicates is true.',
  fields:{names:{type:'array',description:'The item names, each one line of up to 120 characters.',items:{type:'string',maxLength:120},maxItems:25},allow_duplicates:flag('true only if the owner wants an item whose name already exists.')},required:['names'],
  plan:async({env,owner},{names,allow_duplicates})=>{
   const labels=(names as string[]).map(name=>name.trim());
   if(labels.some(label=>/[\r\n]/.test(label)))throw new ToolError('Each name must be a single line.');
   return {summary:`Added ${plural(labels.length,'punch-list item')}`,detail:labels.join('; '),
    apply:async key=>{await punchListAction(env,owner.ownerId,{action:'bulk-create',id:key,labels:labels.join('\n'),allowDuplicates:allow_duplicates===true});return {added:labels};}};
  }},
 {name:'update_punch_item',title:'Change a punch-list item',description:'Rename one punch-list item, or mark it completed or open again. Give either name or status.',
  fields:{item_id:text('The item’s ID, from list_punch_items.'),revision,name:text('The new name, one line.',undefined,120),status:text('The new status.',['completed','open'])},required:['item_id','revision'],
  plan:async({env,owner},{item_id,revision,name,status})=>{
   if(!oneOf(name,status))throw new ToolError('Give either name or status, one change at a time.');
   const item=await env.DB.prepare('SELECT id,label,completed_at,revision FROM punch_tasks WHERE id=?').bind(item_id).first<SavedItem>();
   if(!item||item.revision!==revision)throw new ToolError('This item changed since it was read, or does not exist. Call list_punch_items again.');
   if(status!==undefined&&(status==='completed')===(item.completed_at!==null))throw new ToolError(`This item is already ${status}.`);
   const action=name!==undefined?'edit':status==='completed'?'complete':'reopen';
   return {summary:{edit:'Renamed a punch-list item',complete:'Completed a punch-list item',reopen:'Reopened a punch-list item'}[action],detail:name!==undefined?`${quote(item.label)} → ${quote(String(name).trim())}`:quote(item.label),
    apply:async()=>{await punchListAction(env,owner.ownerId,{action,id:item.id,revision:item.revision,label:name});return {item_id:item.id,revision:item.revision+1,name:name===undefined?item.label:String(name).trim(),status:action==='complete'?'completed':action==='reopen'?'open':item.completed_at===null?'open':'completed',...(name===undefined?{}:{previous_name:item.label})};}};
  }},
 {name:'add_availability',title:'Add availability or a block',description:'Add a period when visitors can request showings, or a block when they cannot. Visitors see the result at once. Blocks win over available periods. For a block, leave out start and end to block the whole day. A change that would block a pending or approved showing is refused.',
  fields:{kind:text('available or blocked.',['available','blocked']),...periodFields},required:['kind'],
  plan:async({env,owner},{kind,day,weekday,start,end})=>{
   if((start===undefined)!==(end===undefined)||(start===undefined&&kind!=='blocked'))throw new ToolError('Give both start and end.');
   const period=validatePeriod({kind,...when(day,weekday),start_minute:start===undefined?0:minutes(start,'start'),end_minute:end===undefined?1440:minutes(end,'end')});
   const calendar=await readCalendar(env);
   if(calendar.periods.some(p=>samePeriod(p,period)))throw new ToolError('This exact period is already on the calendar.');
   return {summary:period.kind==='available'?'Added an available period':'Added a block',detail:describePeriod(period),
    apply:async()=>{const saved=await changeCalendar(env,owner.ownerId,{action:'add',revision:calendar.revision,period});return {added:describePeriod(period),period_id:(await readCalendar(env)).periods.find(p=>samePeriod(p,period))?.id??null,revision:saved.revision};}};
  }},
 {name:'update_availability',title:'Change availability or a block',description:'Change the day, times or kind of one period on the availability calendar. Leave out what stays the same. A change that would block a pending or approved showing is refused.',
  fields:{period_id:text('The period’s ID, from get_availability.'),revision:{...revision,description:'The calendar’s revision from the latest get_availability.'},kind:text('available or blocked.',['available','blocked']),...periodFields},required:['period_id','revision'],
  plan:async({env,owner},{period_id,revision,kind,day,weekday,start,end})=>{
   const {id,...before}=await savedPeriod(env,period_id,revision);
   const period=validatePeriod({...before,...(kind===undefined?{}:{kind}),...(day===undefined&&weekday===undefined?{}:when(day,weekday)),...(start===undefined?{}:{start_minute:minutes(start,'start')}),...(end===undefined?{}:{end_minute:minutes(end,'end')})});
   if(samePeriod(before,period))throw new ToolError('That is what the calendar already says. Give what should change.');
   return {summary:'Changed an availability period',detail:`${describePeriod(before)} → ${describePeriod(period)}`,
    apply:async()=>{const saved=await changeCalendar(env,owner.ownerId,{action:'update',revision,id,period});return {period_id:id,before:describePeriod(before),after:describePeriod(period),revision:saved.revision};}};
  }},
 {name:'remove_availability',title:'Remove availability or a block',description:'Remove one period or block from the availability calendar. The answer says what was removed, so it can be added again. Refused if a pending or approved showing depends on it.',destructive:true,
  fields:{period_id:text('The period’s ID, from get_availability.'),revision:{...revision,description:'The calendar’s revision from the latest get_availability.'}},required:['period_id','revision'],
  plan:async({env,owner},{period_id,revision})=>{
   const {id,...period}=await savedPeriod(env,period_id,revision);
   return {summary:'Removed an availability period',detail:describePeriod(period),
    apply:async()=>{const saved=await changeCalendar(env,owner.ownerId,{action:'remove',revision,id});return {removed:describePeriod(period),revision:saved.revision};}};
  }},
 {name:'close_conversation',title:'Close a conversation',description:'Close a website conversation as resolved, or as continued outside the website. Nothing is sent to the visitor. A new message reopens it.',
  fields:{conversation_id:text('The conversation’s ID, from list_conversations.'),revision,how:text('resolved, or external if it continues by phone or email.',['resolved','external'])},required:['conversation_id','revision','how'],
  plan:async({env,owner},{conversation_id,revision,how})=>{
   const {thread}=await conversationHistory(env,actor(owner),String(conversation_id));
   if(thread.revision!==revision)throw new ToolError('This conversation has a newer message or change. Read it again with get_conversation first.');
   return {summary:how==='resolved'?'Closed a conversation as resolved':'Closed a conversation as continued outside the website',detail:quote(thread.subject),
    apply:async key=>{await conversationAction(env,actor(owner),{action:how,thread_id:thread.id,revision,request_key:key});return {conversation_id:thread.id,revision:thread.revision+1,status:how==='resolved'?'closed as resolved':'continued outside the website'};}};
  }},
];

const confirmed:Definition<ConfirmedChange>[]=[
 {name:'approve_showing',title:'Approve a showing',description:'Approve one pending showing request and email the visitor.',outside:true,
  fields:{request_id:text('The request_id from list_showings.'),revision},required:['request_id','revision'],
  plan:async({env,owner},{request_id,revision})=>{
   const {row,time,person}=await showing(env,request_id,revision);
   if(row.status!=='requested')throw new ToolError(`This request is ${row.status}, not pending.`);
   if(row.starts_at<=Date.now())throw new ToolError('This time has already started, so the request can no longer be approved.');
   if(row.validation_status!=='simulated_pass')throw new ToolError('This request has no completed check. Review it on the website.');
   return {summary:'Approved a showing',detail:`${row.email_normalized} · ${time}`,target:{request:row.id,revision:row.revision},
    show:{what_happens:'The showing is approved and the visitor is emailed.',showing:time,visitor:person,warning:'Identity and agent checks are only simulated. Nobody has verified who this visitor is.',email_text:bookingEmailText('approved',row.starts_at,row.ends_at,'',env.APP_ORIGIN,row.client_name)},
    apply:async()=>({request_id:row.id,status:'approved',...emailed(await ownerBookingAction(env,owner.ownerId,{action:'approve',id:row.id,revision:row.revision,acknowledge_simulation:true}))})};
  }},
 {name:'cancel_showing',title:'Cancel a showing',description:'Cancel one pending or approved showing and email the visitor the reason. This cannot be undone.',outside:true,
  fields:{request_id:text('The request_id from list_showings.'),revision,reason:text('The reason, 5 to 1000 characters on one line. The visitor reads it word for word.',undefined,1000)},required:['request_id','revision','reason'],
  plan:async({env,owner},{request_id,revision,reason})=>{
   const {row,time,person}=await showing(env,request_id,revision),words=String(reason).trim();
   if(words.length<5||/[\u0000-\u001f]/.test(words))throw new ToolError('Give a reason of 5 to 1000 characters on one line.');
   if(!['requested','approved'].includes(row.status)||row.ends_at<=Date.now())throw new ToolError('This showing is already canceled or has passed.');
   return {summary:row.status==='requested'?'Declined a showing request':'Canceled an approved showing',detail:`${row.email_normalized} · ${time} · ${quote(words)}`,target:{request:row.id,revision:row.revision},
    show:{what_happens:'The showing is canceled for good and the visitor is emailed.',showing:time,current_status:row.status==='requested'?'pending':'approved',visitor:person,email_text:bookingEmailText('canceled',row.starts_at,row.ends_at,words,env.APP_ORIGIN,row.client_name)},
    apply:async()=>({request_id:row.id,status:'canceled',...emailed(await ownerBookingAction(env,owner.ownerId,{action:'cancel',id:row.id,revision:row.revision,reason:words}))})};
  }},
 {name:'send_visitor_message',title:'Write to a visitor',description:'Reply in a website conversation, or start one with a visitor. It is saved on the website and emailed to the visitor, with a link to sign in and reply there. It cannot be edited or deleted. Give conversation_id to reply, or visitor_id and subject to start a conversation.',outside:true,
  fields:{conversation_id:text('The conversation to reply in, from list_conversations.'),visitor_id:text('The visitor to start a conversation with, from list_conversations.'),subject:text('Subject of a new conversation.',undefined,120),message:text('The message, up to 2000 characters. The visitor reads it word for word.',undefined,2000)},required:['message'],
  plan:async({env,owner},{conversation_id,visitor_id,subject,message})=>{
   const body=String(message).trim();if(!body)throw new ToolError('Give the message text.');
   if(!oneOf(conversation_id,visitor_id)||oneOf(visitor_id,subject))throw new ToolError('Give conversation_id to reply, or visitor_id and subject to start a conversation.');
   const effect='The visitor is emailed this message, and can read it on the website, from an owner. It cannot be edited or deleted.'+(await visitorDemoEnabled(env)?'':' Visitor booking is off, so the visitor cannot sign in to reply until that is turned on.');
   const letter=(topic:string)=>{const {subject:email_subject,text:email_text}=conversationEmail(env.APP_ORIGIN,topic,body);return {email_subject,email_text};};
   const delivery=(saved:object)=>'emailStatus' in saved?emailed(saved as {emailStatus:string;localTest:boolean}):{email:'not sent'};
   if(conversation_id!==undefined){
    const {thread,entries}=await conversationHistory(env,actor(owner),String(conversation_id));
    const to=(await env.DB.prepare('SELECT email_normalized FROM visitors WHERE id=?').bind(thread.visitor_id).first<{email_normalized:string}>())?.email_normalized??'unknown';
    const last=entries.filter(e=>e.kind==='message').at(-1);
    return {summary:'Replied to a visitor',detail:`${to} · ${quote(thread.subject)}`,target:{conversation:thread.id,revision:thread.revision},
     show:{what_happens:effect,visitor_email:to,subject:thread.subject,replying_to:last?{from:last.actor_role,text:last.body}:null,message:body,...letter(thread.subject),...(['resolved','external'].includes(thread.status)?{note:'This conversation is closed. Replying reopens it.'}:{})},
     apply:async key=>{const saved=await conversationAction(env,actor(owner),{action:'reply',thread_id:thread.id,revision:thread.revision,body,request_key:key});return {conversation_id:thread.id,revision:thread.revision+1,sent:true,...delivery(saved)};}};
   }
   const to=await writableVisitor(env,String(visitor_id)),title=String(subject).trim();
   if(!to)throw new ToolError('A new conversation needs a verified visitor with a current showing, or one that ended less than 30 days ago.');
   if(!title)throw new ToolError('Give a subject.');
   return {summary:'Started a conversation with a visitor',detail:`${to.email_normalized} · ${quote(title)}`,target:{visitor:to.id},
    show:{what_happens:effect,visitor_email:to.email_normalized,subject:title,message:body,...letter(title)},
    apply:async key=>{const saved=await conversationAction(env,actor(owner),{action:'create',visitor_id:to.id,subject:title,body,request_key:key});return {conversation_id:saved.id,sent:true,...delivery(saved)};}};
  }},
 {name:'retry_booking_email',title:'Send an unsent booking email',description:'Send a booking or website-message email that was saved but not sent. An email whose outcome is unknown cannot be sent again from here.',outside:true,
  fields:{email_id:text('The email_id from list_email_issues or list_showings.')},required:['email_id'],
  plan:async({env,owner},{email_id})=>{
   const email=await readBookingEmail(env,String(email_id));
   if(!email)throw new ToolError('There is no booking email with that ID.');
   if(['sending','uncertain'].includes(email.status))throw new ToolError('The outcome of this email is unknown, so it may already have arrived. An owner needs to check it on the website.');
   if(!['pending','failed'].includes(email.status))throw new ToolError(`This email does not need sending: ${describeEmail(email.status)}.`);
   if(!email.is_current||!email.recipient)throw new ToolError('This email is out of date, so it cannot be sent.');
   const {subject,text:words}=JSON.parse(email.payload_json!) as {subject:string;text:string};
   return {summary:'Sent an unsent booking email',detail:`${email.recipient} · ${quote(subject)}`,target:{email:email_id,status:email.status,request:email.booking_id,request_revision:email.booking_revision},
    show:{what_happens:'The visitor is emailed.',to:email.recipient,subject,email_text:words},
    apply:async()=>({email_id,...emailed(await ownerBookingAction(env,owner.ownerId,{action:'send-email',email_id}))})};
  }},
 {name:'send_punch_report',title:'Email a punch-list report',description:'Email the punch list to owners listed in list_owners. Other addresses can be used only on the website. Give owners for a new report, or only report_id to send one that was prepared but not sent.',outside:true,
  fields:{owners:{type:'array',description:'Email addresses of 1 to 10 owners, from list_owners.',items:{type:'string',maxLength:254},maxItems:10},sort:text('What to sort by. Default created.',['created','name','status','completed']),direction:text('Sort direction. Default desc.',['asc','desc']),include_completed:flag('true to include completed items.'),report_id:text('A report from list_punch_reports that was not sent.')},
  plan:async({env,owner},{owners,sort,direction,include_completed,report_id})=>{
   const deliveryMode=reportDeliveryMode(env);
   if(deliveryMode==='unavailable')throw new ToolError('Email is not set up on this site.');
   if(!oneOf(owners,report_id)||(report_id!==undefined&&[sort,direction,include_completed].some(v=>v!==undefined)))throw new ToolError('Give owners for a new report, or only report_id.');
   const send=async(id:string)=>({report_id:id,recipients:((await punchReportAction(env,owner.ownerId,{action:'send',id,deliveryMode})).recipients as {recipient:string;status:string;localTest:number|null}[]).map(r=>({to:r.recipient,...emailed({emailStatus:r.status,localTest:!!r.localTest})}))});
   const names=(items:ReportItem[])=>({item_count:items.length,items:items.slice(0,100).map(i=>({name:i.label,status:i.completed_at===null?'open':'completed'})),...(items.length>100?{note:'Only the first 100 items are shown here. The report has all of them.'}:{})});
   const effect='Each recipient is emailed the list, including which owner added or completed each item.';
   if(report_id!==undefined){
    const report=await env.DB.prepare('SELECT id,items_json FROM punch_reports WHERE id=? AND actor_id=?').bind(report_id,owner.ownerId).first<{id:string;items_json:string}>();
    if(!report)throw new ToolError('Only the owner who prepared a report can send it, or it does not exist.');
    const unsent=(await env.DB.prepare("SELECT id,recipient,owner_id FROM punch_report_deliveries WHERE report_id=? AND status IN ('pending','failed') ORDER BY recipient").bind(report.id).all<{id:string;recipient:string;owner_id:string|null}>()).results;
    if(!unsent.length)throw new ToolError('Nothing in this report is waiting to be sent.');
    if(unsent.some(d=>!d.owner_id))throw new ToolError('This report goes to an address that is not an owner. Send it on the website.');
    const to=unsent.map(d=>d.recipient);
    return {summary:'Emailed a punch-list report',detail:to.join(', '),target:{report:report.id,deliveries:unsent.map(d=>[d.id,d.owner_id])},show:{what_happens:effect,to,...names(JSON.parse(report.items_json) as ReportItem[])},apply:()=>send(report.id)};
   }
   const accounts=await currentOwners(env);
   const chosen=[...new Set((owners as string[]).map(email=>email.trim().toLowerCase()))].map(email=>{const found=accounts.find(o=>o.email_normalized===email);if(!found)throw new ToolError(`${email} is not an owner account. Use addresses from list_owners.`);return found;});
   const options={sort:String(sort??'created'),direction:String(direction??'desc'),includeCompleted:String(include_completed??false)};
   const items=(await readPunchList(env,owner.ownerId,new URLSearchParams(options),true)).items as ReportItem[];
   if(!items.length)throw new ToolError('No items match, so there is nothing to send.');
   const to=chosen.map(o=>o.email_normalized);
   return {summary:'Emailed a punch-list report',detail:`${to.join(', ')} · ${plural(items.length,'item')}`,target:{owners:chosen.map(o=>o.id),options,items:items.map(i=>[i.id,i.revision])},
    show:{what_happens:effect,to,contents:options.includeCompleted==='true'?'open and completed items':'open items only',...names(items)},
    apply:async key=>{await punchReportAction(env,owner.ownerId,{action:'prepare',id:key,owners:chosen.map(o=>o.id),custom:'',...options,timeZone:'America/New_York'});return send(key);}};
  }},
 {name:'set_visitor_booking',title:'Turn visitor booking on or off',description:'Turn visitor verification and booking on the public website on or off.',outside:true,
  fields:{state:text('on or off.',['on','off'])},required:['state'],
  plan:async({env,owner},{state})=>{
   const current=await visitorDemoEnabled(env)?'on':'off';
   if(current===state)throw new ToolError(`Visitor booking is already ${state}.`);
   return {summary:`Turned visitor booking ${state}`,target:{visitor_booking:current},
    show:{what_happens:state==='on'?'Visitors whose email the rules allow can verify their address and request showings on the public website.':'Visitors can no longer verify an email, request or cancel showings, or read messages on the website. Existing showings stay on the calendar.',now:current,after:state},
    apply:async()=>{await setVisitorDemo(env,owner.ownerId,state==='on');return {visitor_booking:state};}};
  }},
 {name:'change_visitor_access',title:'Change visitor email rules',description:'Change who may verify an email address and request showings. add: policy, kind and value. edit: rule_id, kind and value. remove: rule_id. filter: global_filter. Allow rules win over block rules. With the global filter on, addresses with no rule are refused.',outside:true,
  fields:{change:text('What to do.',['add','edit','remove','filter']),rule_id:text('The rule’s ID, from get_visitor_access.'),policy:text('allow or block.',['allow','block']),kind:text('domain for everyone at that domain, or email for one address.',['domain','email']),value:text('The domain, such as example.com, or the email address.',undefined,254),global_filter:text('on or off.',['on','off'])},required:['change'],
  plan:async({env,owner},args)=>{
   const needs:Record<string,string[]>={add:['policy','kind','value'],edit:['rule_id','kind','value'],remove:['rule_id'],filter:['global_filter']},change=String(args.change),wanted=needs[change];
   const given=Object.keys(args).filter(name=>name!=='change');
   if(given.length!==wanted.length||!wanted.every(name=>args[name]!==undefined))throw new ToolError(`To ${change==='filter'?'change the global filter':change+' a rule'}, give exactly: ${wanted.join(', ')}.`);
   const rules=await readAllowlist(env),name=(e:{policy:string;kind:string;value:string})=>`${e.policy==='allow'?'Allow':'Block'} ${e.kind} ${e.value}`;
   const save=async(input:Record<string,unknown>)=>({revision:(await changeAllowlist(env,owner.ownerId,{revision:rules.revision,...input})).revision});
   const order='Allow rules win over block rules.';
   if(change==='filter'){
    const on=args.global_filter==='on';
    if(on===rules.globalFilter)throw new ToolError(`The global filter is already ${args.global_filter}.`);
    return {summary:`Turned the global visitor email filter ${args.global_filter}`,target:{rules_revision:rules.revision},
     show:{what_happens:on?'Only addresses with an allow rule can verify and request showings.':'Anyone without a block rule can verify an email address and request showings.',now:on?'off':'on',after:args.global_filter},
     apply:async()=>({global_filter:args.global_filter,...await save({action:'filter',globalFilter:on})})};
   }
   const before=change==='add'?null:rules.entries.find(e=>e.id===args.rule_id);
   if(before===undefined)throw new ToolError('There is no rule with that ID. Call get_visitor_access again.');
   if(change==='remove')return {summary:'Removed a visitor email rule',detail:name(before!),target:{rule:before!.id,rules_revision:rules.revision},
    show:{what_happens:'This rule is removed. It can be added again.',rule:name(before!),global_filter:rules.globalFilter?'on':'off',note:rules.globalFilter?'With the global filter on, addresses with no rule are refused.':'With the global filter off, addresses with no rule are accepted.'},
    apply:async()=>({removed:name(before!),...await save({action:'remove',id:before!.id})})};
   const entry={...validateAllowlistEntry(args.kind,args.value),policy:before?.policy??String(args.policy)};
   if(rules.entries.some(e=>e.id!==before?.id&&e.policy===entry.policy&&e.kind===entry.kind&&e.value===entry.value))throw new ToolError('That domain or email is already listed.');
   if(before&&before.kind===entry.kind&&before.value===entry.value)throw new ToolError('That is what the rule already says.');
   return {summary:before?'Changed a visitor email rule':'Added a visitor email rule',detail:(before?name(before)+' → ':'')+name(entry),target:{rule:before?.id??null,rules_revision:rules.revision},
    show:{what_happens:entry.policy==='allow'?'Matching visitors can verify an email address and request showings.':'Matching visitors are refused, unless an allow rule also matches.',...(before?{before:name(before)}:{}),after:name(entry),note:order},
    apply:async()=>({saved:name(entry),...await save({action:before?'update':'add',...(before?{id:before.id}:{}),...entry})})};
  }},
];

const confirmation:Field=text('The confirmation from preview_action for these exact details.');
const preview:Tool={name:'preview_action',title:'Preview a change',description:'First step of every change that is public, reaches someone or cannot be undone. Give the action’s name and the details that action takes, without a confirmation. Nothing is changed or sent. Show the owner what comes back and wait for a clear yes, then call the action with the same details and the confirmation, which works once within 10 minutes.',changes:{preview:true},
 fields:{action:text('The action to preview.',confirmed.map(t=>t.name)),details:{type:'object',description:'The action’s own fields, for example {"request_id":"…","revision":1}.'}},required:['action','details'],
 run:async(context,{action,details})=>{
  const definition=confirmed.find(t=>t.name===action)!;
  const given=readArguments(definition,details),change=await definition.plan(context,given);
  return {action,preview:change.show,confirmation:await offerConfirmation(context.env,context.owner,definition.name,given,change),next_step:'Show this to the owner and ask for a clear yes. Without it, do not call the action.'};
 }};
export const changeTools:Tool[]=[
 ...direct.map(({plan,destructive,outside,...tool}):Tool=>({...tool,changes:{destructive,outside},run:async(context,args)=>makeChange(context.env,context.owner,tool.name,await plan(context,args))})),
 preview,
 ...confirmed.map(({plan,outside,...tool}):Tool=>({...tool,description:tool.description+' Needs a confirmation: call preview_action first, show the owner the preview and wait for a clear yes.',changes:{destructive:true,outside},
  fields:{...tool.fields,confirmation},required:[...(tool.required??[]),'confirmation'],
  run:async(context,{confirmation,...args})=>confirmedChange(context.env,context.owner,tool.name,args,String(confirmation),()=>plan(context,args))})),
];
