import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bookingConfirmation} from '../src/lib/booking-confirmation.ts';
import {deliveredLocally} from '../src/server/booking-mail.ts';
import {FakeElement,runScript,settle} from './helpers/browser-script.mjs';
const files=['src/scripts/booking-actions.ts','src/lib/booking-confirmation.ts'];
const outcomes={sent:/accepted.*Inbox delivery is not confirmed/,pending:/has not been sent yet/,failed:/was not sent.*Retry email/,sending:/still sending, or its outcome is unknown\. Do not resend/,uncertain:/not known whether.*Do not resend.*Review uncertain emails/,canceled:/later change and was not sent/,unavailable:/could not be confirmed/,unknown:/could not be confirmed/};
test('owner confirmations report the saved change and each email outcome separately',()=>{
 for(const [action,lead] of [['approve',/^Request approved\. .*approval email/],['cancel',/^Request canceled\. The held time is released\. .*cancellation email/]]){
  for(const [emailStatus,expected] of Object.entries(outcomes)){
   const {text,kind}=bookingConfirmation(action,true,{emailStatus});
   assert.match(text,lead);assert.match(text,expected);assert.equal(kind,emailStatus==='sent'?'success':'warning',emailStatus);
   assert.doesNotMatch(text,/queued\.|has been (sent|delivered)/);
  }
 }
 assert.match(bookingConfirmation('approve',true,{}).text,/could not be confirmed/);
 assert.match(bookingConfirmation('send-email',true,{emailStatus:'failed'}).text,/^The email was not sent/);
});
test('visitor confirmations never point to owner-only tools',()=>{
 for(const emailStatus of Object.keys(outcomes)){
  const {text,kind}=bookingConfirmation('cancel',false,{emailStatus});
  assert.match(text,/^Request canceled\./);assert.doesNotMatch(text,/provider|history|settings|Review uncertain|resend/);
  assert.equal(kind,emailStatus==='sent'?'success':'warning');
  if(emailStatus!=='sent')assert.match(text,/do not need to repeat/);
 }
});
test('local test mail is labeled only for a saved local receipt',async()=>{
 for(const owner of [true,false])assert.match(bookingConfirmation('approve',owner,{emailStatus:'sent',localTest:true}).text,/Test mode: .*No email was sent/);
 assert.doesNotMatch(bookingConfirmation('approve',true,{emailStatus:'uncertain',localTest:true}).text,/Test mode/);
 for(const [receipt,expected] of [['local-test',true],['provider-id',false],[null,false]])assert.equal(await deliveredLocally({DB:{prepare:()=>({bind:()=>({first:async()=>receipt===null?null:{provider_message_id:receipt}})})}},'mail'),expected);
});
function page(ids){
 const store=new Map(),calls=[];let reloads=0;
 const build=()=>{
  const rows=ids.map(id=>{const row=new FakeElement();row.dataset.booking=id;row.querySelector('.booking-flash').hidden=true;row.querySelector('.booking-flash').classList.add('success');return row;});
  const forms=ids.map((id,i)=>{const form=new FakeElement();form.dataset={bookingId:id,revision:'1',action:'approve',owner:'true'};form.found['.booking-row']=rows[i];return form;});
  return {rows,forms};
 };
 return {store,calls,build,get reloads(){return reloads;},async load(view,respond){
  return runScript(files,{
   sessionStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>{store.set(k,v);},removeItem:k=>{store.delete(k);}},
   document:{querySelectorAll:s=>s==='.booking-row'?view.rows:view.forms},location:{reload(){reloads++;}},
   FormData:class{get(name){return name==='acknowledge'?'on':null;}},
   fetch:async(url,init)=>{calls.push({url,body:JSON.parse(init.body)});return respond();},
  });
 }};
}
for(const [emailStatus,kind] of [['sent','success'],['failed','warning'],['uncertain','warning'],[undefined,'warning']])test(`confirmation for ${emailStatus??'a missing status'} survives reload on its own booking, once, with one request`,async()=>{
 const p=page(['one','two']),first=p.build();
 let restore=await p.load(first,()=>Response.json({id:'two',status:'approved',emailStatus}));
 try{
  first.forms[1].dispatchEvent(new Event('submit'));first.forms[1].dispatchEvent(new Event('submit'));await settle();
 }finally{restore();}
 assert.equal(p.calls.length,1);assert.equal(p.calls[0].body.id,'two');assert.equal(p.reloads,1);
 const second=p.build();(await p.load(second,()=>assert.fail('Reload must not send anything')))();
 const [one,two]=second.rows.map(r=>r.querySelector('.booking-flash'));
 assert.equal(one.hidden,true);assert.equal(two.hidden,false);assert.equal(two.textContent,bookingConfirmation('approve',true,{emailStatus}).text);
 assert.equal(two.classList.contains('success'),kind==='success');assert.equal(two.classList.contains('warning'),kind==='warning');
 const third=p.build();(await p.load(third,()=>assert.fail()))();assert.equal(third.rows[1].querySelector('.booking-flash').hidden,true);
 assert.equal(p.calls.length,1);
});
test('a refused change shows its error, keeps no confirmation, and reuses its request key',async()=>{
 const p=page(['one']),view=p.build(),form=view.forms[0];
 const restore=await p.load(view,()=>Response.json({error:'The request changed.'},{status:409}));
 try{
  form.dispatchEvent(new Event('submit'));await settle();
  const result=form.querySelector('.booking-result');assert.equal(result.textContent,'The request changed.');assert.ok(result.classList.contains('error'));
  assert.equal(p.reloads,0);assert.equal(p.store.size,0);assert.equal(form.querySelector('button').disabled,false);
  form.dispatchEvent(new Event('submit'));await settle();assert.equal(p.calls[0].body.request_key,p.calls[1].body.request_key);
 }finally{restore();}
});
