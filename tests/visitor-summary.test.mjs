import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers/d1.mjs';
import {visitorSummaries} from '../src/server/visitor-summary.ts';
const hour=3600000,now=1800000000000;
function setup(t){
 const f=fixture();t.after(()=>f.db.close());
 f.db.exec(`INSERT INTO owner_accounts(id,email_normalized,status,created_at) VALUES ('o','one@example.com','active',1);
  INSERT INTO visitors(id,email_normalized,email_verified_at,created_at) VALUES ('ann','ann@example.com',1,1),('bob','bob@example.com',1,1),('cat','cat@example.com',1,1),('dan','dan@example.com',NULL,1),('eve','eve@example.com',1,1);
  INSERT INTO visitor_intake_profiles(visitor_id,role,display_name,validation_status,revision,updated_at) VALUES ('bob','agent','Bob Agent','simulated_pass',1,1);
  INSERT INTO availability_slots VALUES ('s',1,2,'owner_coordinated',1)`);
 let n=0;
 f.book=(visitor,starts,status,{client='',created=10,canceledBy}={})=>{
  const id='b'+(++n);
  f.db.prepare("INSERT INTO bookings(id,visitor_id,slot_id,starts_at,ends_at,mode,source,status,created_at,client_name,revision) VALUES (?,?,'s',?,?,'owner_coordinated','public',?,?,?,?)").run(id,visitor,starts,starts+hour,status,created,client,canceledBy?2:1);
  if(canceledBy)f.db.prepare("INSERT INTO booking_cancellations VALUES (?,2,?,'No longer needed',1,?)").run(id,canceledBy,created+1);
  return id;
 };
 f.thread=(id,visitor,status='needs_owner')=>f.db.prepare("INSERT INTO conversation_threads(id,visitor_id,subject,status,created_at,updated_at,creator_role,creator_id,request_key) VALUES (?,?,'Topic',?,1,1,'visitor',?,?)").run(id,visitor,status,visitor,id);
 f.say=(thread,role,actor,at,kind='message')=>{++n;f.db.prepare("INSERT INTO conversation_entries VALUES (?,?,?,?,'label',?,'Hello',?,?,?,'sig')").run('e'+n,thread,role,actor,kind,at,n,'k'+n);};
 return f;
}
test('nobody is counted until a verified visitor writes or requests a showing',async t=>{
 const f=setup(t);
 assert.deepEqual(await visitorSummaries(f.env,now),{total:0,visitors:[]});
 // An owner starting a conversation is not the visitor doing something.
 f.thread('t-eve','eve','waiting_visitor');f.say('t-eve','owner','o',50);
 // An unverified email is not counted, whatever is saved against it.
 f.thread('t-dan','dan');f.say('t-dan','visitor','dan',60);
 assert.equal((await visitorSummaries(f.env,now)).total,0);
});
test('the list counts messages, replies and every showing, most recent person first',async t=>{
 const f=setup(t);
 f.thread('t-ann','ann');f.say('t-ann','visitor','ann',100);f.say('t-ann','owner','o',110);f.say('t-ann','visitor','ann',120);f.say('t-ann','visitor','ann',130,'resolved');
 f.thread('t-ann2','ann','waiting_visitor');f.say('t-ann2','owner','o',90);
 f.book('bob',now+24*hour,'requested',{client:'The Fergusons',created:200});
 f.book('bob',now+48*hour,'approved',{created:150});
 f.book('bob',now-48*hour,'canceled',{created:20,canceledBy:'bob'});
 f.book('bob',now-72*hour,'canceled',{created:20,canceledBy:'o'});
 f.book('cat',now-24*hour,'requested',{created:5});
 const {total,visitors}=await visitorSummaries(f.env,now);
 assert.equal(total,3);
 assert.deepEqual(visitors.map(v=>v.id),['bob','ann','cat']);
 const [bob,ann,cat]=visitors;
 assert.deepEqual([ann.messages,ann.replies,ann.needs_reply,ann.pending,ann.showings.length,ann.display_name,ann.last_activity],[2,2,true,0,0,'',130]);
 assert.deepEqual([bob.messages,bob.replies,bob.needs_reply,bob.pending,bob.display_name,bob.role,bob.blocked],[0,0,false,1,'Bob Agent','agent',false]);
 assert.deepEqual(bob.showings.map(s=>[s.status,s.canceled_by,s.client_name]),[['approved',null,''],['requested',null,'The Fergusons'],['canceled','visitor',''],['canceled','owner','']]);
 // A request whose time has passed is no longer waiting for approval, but still counts as a showing.
 assert.deepEqual([cat.pending,cat.showings.length],[0,1]);
});
test('blocking or canceling never lowers the total',async t=>{
 const f=setup(t);
 f.thread('t-ann','ann');f.say('t-ann','visitor','ann',100);
 f.book('cat',now+24*hour,'canceled',{canceledBy:'cat'});
 f.db.exec("UPDATE visitors SET blocked_at=5 WHERE id='ann'");
 const {total,visitors}=await visitorSummaries(f.env,now);
 assert.equal(total,2);
 const ann=visitors.find(v=>v.id==='ann');
 assert.deepEqual([ann.blocked,ann.needs_reply,ann.messages],[true,false,1]);
});
