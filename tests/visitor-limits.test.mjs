import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers/d1.mjs';
import {changeConversation,conversationCount,conversationHistory,conversationInbox,writableVisitor} from '../src/server/conversations.ts';
import {setVisitorBlocked,blockedVisitors} from '../src/server/visitor-blocks.ts';
import {allowedVisitorEmail} from '../src/server/visitor-allowlist.ts';
import {deliverBookingEmail,readBookingEmail} from '../src/server/booking-mail.ts';
import {outstandingBookingEmails} from '../src/server/owner-dashboard.ts';
import {recoveryList} from '../src/server/email-recovery.ts';
import {ownerCalendar} from '../src/server/owner-calendar.ts';
import {changeCalendar} from '../src/server/availability.ts';
import {saveProfile} from '../src/server/visitor-profile.ts';
import {changeBooking,requestBooking,requestRefusal} from '../src/server/bookings.ts';
import {dayKey,plusDays} from '../src/lib/viewings/calendar.ts';
const owner={role:'owner',id:'o'},ann={role:'visitor',id:'ann'},bob={role:'visitor',id:'bob'},day=86400000,uuid=()=>crypto.randomUUID();
function setup(t){
 const f=fixture();t.after(()=>f.db.close());f.env.APP_ORIGIN='http://localhost';
 f.db.exec(`INSERT INTO owner_accounts(id,email_normalized,status,created_at) VALUES ('o','one@example.com','active',1);
  INSERT INTO visitors(id,email_normalized,email_verified_at,created_at) VALUES ('ann','ann@example.com',1,1),('bob','bob@example.com',1,1);
  INSERT INTO availability_slots VALUES ('s',1,2,'owner_coordinated',1); UPDATE site_settings SET value='on'`);
 f.book=(visitor,status='approved')=>f.db.prepare("INSERT INTO bookings(id,visitor_id,slot_id,starts_at,ends_at,mode,source,status,created_at) VALUES (?,?,'s',?,?,'owner_coordinated','public',?,1)").run('b-'+visitor,visitor,Date.now()+day,Date.now()+day+3600000,status);
 return f;
}
const ask=(body='Is there a garage?')=>({action:'create',subject:'A question',body,request_key:uuid()});
const say=(id,revision,action='reply')=>({action,thread_id:id,revision,body:'More',request_key:uuid()});
test('before booking: one conversation and three messages, then a reply opens three more',async t=>{
 const {env,book}=setup(t);
 let inbox=await conversationInbox(env,ann);assert.deepEqual(inbox.visitors.map(v=>v.id),['ann']);assert.match(inbox.allowance.note,/3 more messages before an owner replies/);
 const input=ask(),{id}=await changeConversation(env,ann,input);
 await assert.rejects(changeConversation(env,ann,ask()),/continue in the conversation you already have/);
 await changeConversation(env,ann,say(id,1));await changeConversation(env,ann,say(id,2));
 await assert.rejects(changeConversation(env,ann,say(id,3)),/sent 3 messages\. Please wait for an owner to reply/);
 inbox=await conversationInbox(env,ann);assert.equal(inbox.allowance.reply,false);assert.equal(inbox.visitors.length,0);
 assert.equal((await changeConversation(env,ann,input)).id,id,'A saved send can still be retried');
 await changeConversation(env,owner,say(id,3,'resolved'));
 await assert.rejects(changeConversation(env,ann,say(id,4)),/Please wait for an owner/,'Closing without a reply is not a reply');
 await new Promise(r=>setTimeout(r,5));
 await changeConversation(env,owner,say(id,4));await new Promise(r=>setTimeout(r,5));
 for(let revision=5;revision<8;revision++)await changeConversation(env,ann,say(id,revision));
 await assert.rejects(changeConversation(env,ann,say(id,8)),/Please wait for an owner/);
 book('ann','requested');
 await changeConversation(env,ann,say(id,8));await changeConversation(env,ann,ask());
 assert.equal((await conversationInbox(env,ann)).allowance.note,'');
});
test('the limits hold inside the transaction when sends race',async t=>{
 const {db,env}=setup(t),{id}=await changeConversation(env,ann,ask());await changeConversation(env,ann,say(id,1));
 const race=await Promise.allSettled([changeConversation(env,ann,ask()),changeConversation(env,ann,say(id,2)),changeConversation(env,ann,say(id,2)),changeConversation(env,ann,say(id,3))]);
 assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM conversation_entries').get().n,3);assert.equal(db.prepare('SELECT COUNT(*) n FROM conversation_threads').get().n,1);
});
test('a visitor with a viewing can send 20 messages in 24 hours; owners are not limited',async t=>{
 const {env,book}=setup(t),now=Date.now();book('ann');
 const {id}=await changeConversation(env,ann,ask(),now);
 for(let revision=1;revision<20;revision++)await changeConversation(env,ann,say(id,revision),now);
 await assert.rejects(changeConversation(env,ann,say(id,20),now),/sent 20 messages in the last 24 hours/);
 await assert.rejects(changeConversation(env,ann,ask(),now),/sent 20 messages/);
 for(let revision=20;revision<45;revision++)await changeConversation(env,owner,say(id,revision),now);
 await assert.rejects(changeConversation(env,ann,say(id,45),now+day-1),/sent 20 messages/);
 await changeConversation(env,ann,say(id,45),now+day);
});
test('25 new questions a day across the site; blocked visitors and visitors with a viewing do not count',async t=>{
 const {db,env,book}=setup(t),now=Date.now();
 for(let i=0;i<25;i++){db.prepare('INSERT INTO visitors(id,email_normalized,email_verified_at,created_at) VALUES (?,?,1,1)').run('p'+i,`p${i}@example.com`);await changeConversation(env,{role:'visitor',id:'p'+i},ask(),now);}
 await assert.rejects(changeConversation(env,ann,ask(),now),/many new questions today/);
 assert.equal((await conversationInbox(env,ann,new URLSearchParams(),now)).allowance.start,false);
 book('bob');await changeConversation(env,bob,ask(),now);
 await setVisitorBlocked(env,'o','p0',true);await changeConversation(env,ann,ask(),now);
});
test('a reply before booking is emailed, and an unsent one is visible and can be sent',async t=>{
 const {env}=setup(t),{id}=await changeConversation(env,ann,ask()),{emailId}=await changeConversation(env,owner,say(id,1));
 assert.equal((await ownerCalendar(env,new URLSearchParams())).attention,1);
 const [waiting]=await outstandingBookingEmails(env);assert.equal(waiting.email_normalized,'ann@example.com');assert.equal(waiting.starts_at,null);assert.equal(waiting.can_send,1);
 const saved=await readBookingEmail(env,emailId);assert.equal(saved.recipient,'ann@example.com');assert.equal(saved.is_current,1);
 assert.equal(await deliverBookingEmail(env,emailId,async to=>{assert.equal(to,'ann@example.com');throw Object.assign(Error('timeout'),{uncertain:true});}),'uncertain');
 assert.equal((await recoveryList(env,'o')).items[0].recipient,'ann@example.com');
});
test('block and hide wins over Allow rules, deletes nothing and can be undone',async t=>{
 const {db,env,book}=setup(t);env.VISITOR_EMAIL_DOMAINS='example.com';env.VISITOR_EMAIL_ADDRESSES='ann@example.com';book('ann');
 const {id}=await changeConversation(env,ann,ask()),{emailId}=await changeConversation(env,owner,say(id,1));await changeConversation(env,bob,ask());
 await assert.rejects(setVisitorBlocked(env,'stranger','ann',true));assert.equal(await allowedVisitorEmail(env,'ann@example.com'),true);
 for(let i=0;i<2;i++)await setVisitorBlocked(env,'o','ann',true);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM audit_events WHERE action='visitor_blocked'").get().n,1);
 assert.equal(await allowedVisitorEmail(env,'ann@example.com'),false);assert.equal(await allowedVisitorEmail(env,'bob@example.com'),true);
 assert.deepEqual((await blockedVisitors(env)).map(v=>v.id),['ann']);
 const inbox=await conversationInbox(env,owner);assert.deepEqual(inbox.threads.map(t=>t.visitor_id),['bob']);assert.equal(inbox.attention,1);assert.equal(await conversationCount(env),1);
 assert.equal(await writableVisitor(env,'ann'),null);assert.equal(db.prepare('SELECT status FROM email_outbox WHERE id=?').get(emailId).status,'canceled');
 await assert.rejects(changeConversation(env,ann,say(id,2)));await assert.rejects(changeConversation(env,owner,say(id,2)),/blocked/);
 assert.equal(db.prepare('SELECT status FROM bookings').get().status,'approved');
 await setVisitorBlocked(env,'o','ann',false);
 assert.equal(await allowedVisitorEmail(env,'ann@example.com'),true);assert.equal((await conversationHistory(env,owner,id)).entries.length,2);assert.equal((await conversationInbox(env,owner)).threads.length,2);
});
const agent={role:'agent',display_name:'Peggy',licensed_name:'Peggy',jurisdiction:'SC',license_number:'TEST',brokerage:'Example',revision:0};
const when=plusDays(dayKey(),1),request=(time,extra={})=>({action:'request',day:when,time,request_key:uuid(),agent_attending:true,client_name:'Maya Chen',...extra});
async function open(env){await changeCalendar(env,'o',{action:'add',revision:0,period:{kind:'available',local_day:null,weekday:-1,start_minute:540,end_minute:1200}});}
test('agents hold up to three viewings, each for a named client; buyers hold one',async t=>{
 const {db,env}=setup(t);await open(env);await saveProfile(env,'ann',agent);await saveProfile(env,'bob',{...agent,role:'buyer'});
 await assert.rejects(requestBooking(env,'ann',request('09:00',{client_name:' '})),/Enter your client/);
 const first=request('09:00'),booked=await requestBooking(env,'ann',first);
 assert.equal((await requestBooking(env,'ann',first)).id,booked.id);await assert.rejects(requestBooking(env,'ann',{...first,client_name:'Someone else'}),/another selection/);
 const race=await Promise.allSettled(['10:00','11:00','12:00'].map(time=>requestBooking(env,'ann',request(time,{client_name:'Client '+time}))));
 for(const time of ['13:00','14:00'])await requestBooking(env,'ann',request(time)).catch(()=>{});
 assert.ok(race.some(r=>r.status==='fulfilled'));assert.equal(db.prepare("SELECT COUNT(*) n FROM bookings WHERE visitor_id='ann'").get().n,3);
 await assert.rejects(requestBooking(env,'ann',request('15:00')),/3 upcoming requests/);
 assert.equal((await ownerCalendar(env,new URLSearchParams({month:when.slice(0,7),day:when}))).bookings.find(b=>b.id===booked.id).client_name,'Maya Chen');
 await requestBooking(env,'bob',request('16:00',{client_name:'Ignored'}));assert.equal(db.prepare("SELECT client_name FROM bookings WHERE visitor_id='bob'").get().client_name,'');
 await assert.rejects(requestBooking(env,'bob',request('17:00')),/an upcoming request/);
});
test('canceling and requesting again stops after three a day; an owner declining does not count',async t=>{
 const {db,env}=setup(t);await open(env);await saveProfile(env,'bob',{...agent,role:'buyer'});
 const cancel=(id,actor)=>changeBooking(env,actor,{id,revision:1,action:'cancel',reason:'Changed my mind'});
 await cancel((await requestBooking(env,'bob',request('09:00'))).id,{ownerId:'o'});
 for(let i=0;i<3;i++)await cancel((await requestBooking(env,'bob',request('09:00'))).id,{visitorId:'bob'});
 await assert.rejects(requestBooking(env,'bob',request('09:00')),/requested 3 viewings in the last 24 hours/);
 db.prepare('UPDATE bookings SET created_at=?').run(Date.now()-day);assert.equal(await requestRefusal(env,'bob'),'');
});
test('a block that lands while a request, cancellation or profile is being saved still wins',async t=>{
 const {db,env}=setup(t);await open(env);await saveProfile(env,'ann',agent);
 const booked=await requestBooking(env,'ann',request('09:00')),batch=env.DB.batch;
 const cancel={id:booked.id,revision:1,action:'cancel',reason:'Changed my mind'};
 // Block just before the write commits, after every earlier check has passed.
 const blockedMidway=async write=>{
  db.exec("UPDATE visitors SET blocked_at=NULL WHERE id='ann'");let reached=false;
  env.DB.batch=async statements=>{reached=true;db.exec("UPDATE visitors SET blocked_at=1 WHERE id='ann'");return batch(statements);};
  try{await assert.rejects(write());}finally{env.DB.batch=batch;}
  assert.ok(reached,'The write itself was refused, not an earlier check');
 };
 const state=()=>JSON.stringify(['bookings','availability_slots','visitor_intake_profiles','email_outbox','booking_cancellations','audit_events'].map(table=>db.prepare(`SELECT * FROM ${table}`).all()));
 const before=state();
 await blockedMidway(()=>requestBooking(env,'ann',request('10:00')));
 await blockedMidway(()=>changeBooking(env,{visitorId:'ann'},cancel));
 await blockedMidway(()=>saveProfile(env,'ann',{...agent,revision:1,display_name:'Changed'}));
 assert.equal(state(),before);
 assert.equal((await changeBooking(env,{ownerId:'o'},cancel)).status,'canceled','An owner can still cancel a blocked visitor’s viewing');
});
