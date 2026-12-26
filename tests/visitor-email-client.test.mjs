import {test} from 'node:test';
import assert from 'node:assert/strict';
import {FakeElement,runScript,settle} from './helpers/browser-script.mjs';
const files=['src/scripts/visitor-email.ts','src/scripts/visitor-challenge.ts','src/scripts/auth-request.ts'];
const prompt='Complete the security check to request a code.',resendPrompt='Complete the security check to get a new code.';
async function page(t){
 t.mock.timers.enable({apis:['Date'],now:1_000_000});
 const elements={},get=id=>elements[id]??=new FakeElement(),calls=[],replies=[];
 const box=get('visitor-challenge'),status=box.querySelector('[data-challenge-status]'),emailForm=get('live-email-form'),codeForm=get('live-code-form'),resend=get('live-resend');
 box.dataset={mode:'managed',siteKey:'public-key'};codeForm.hidden=true;get('visitor-email-app').dataset={source:'public'};
 let options,resets=0;
 const restore=await runScript(files,{
  window:{turnstile:{render(_,o){options=o;return 'widget-id';},reset(){resets++;}},setInterval:()=>0},
  document:{getElementById:get,querySelector:s=>get('query:'+s),createElement:()=>({}),head:{appendChild(s){s.onload();}}},
  location:{assign(url){calls.push({url});}},
  fetch:async(url,init)=>{calls.push({url,...JSON.parse(init.body)});const error=replies.shift();return {ok:!error,json:async()=>error?{error}:{}};},
 });
 t.after(restore);
 return {get,calls,replies,box,status,emailForm,codeForm,resend,get resets(){return resets;},
  sends:()=>calls.filter(c=>c.url==='/api/visitor/send').map(c=>c.challengeToken),
  async pass(proof){options.callback(proof);await settle();},
  fail(){options['error-callback']();},
  async fire(element,type){element.dispatchEvent(new Event(type,{cancelable:true}));await settle();},
  async request(){get('live-email').value='Buyer@Example.com';options.callback('first');await this.fire(emailForm,'submit');},
  cooldown(){t.mock.timers.tick(61_000);},
 };
}
test('the security check leaves the page once the code is sent',async t=>{
 const p=await page(t);
 await p.request();
 assert.deepEqual(p.sends(),['first']);assert.equal(p.calls[0].email,'buyer@example.com');
 assert.equal(p.codeForm.hidden,false);assert.equal(p.emailForm.hidden,true);
 assert.equal(p.box.hidden,true);assert.equal(p.resets,0);
});
test('resend shows a fresh check and sends once by itself when it passes',async t=>{
 const p=await page(t);await p.request();
 await p.fire(p.resend,'click');assert.equal(p.box.hidden,true,'cooldown still applies');
 p.cooldown();await p.fire(p.resend,'click');
 assert.equal(p.box.hidden,false);assert.equal(p.status.textContent,resendPrompt);assert.equal(p.resets,1);
 assert.deepEqual(p.sends(),['first'],'nothing is sent before the check passes');
 p.fail();await p.fire(p.box.querySelector('[data-challenge-retry]'),'click');
 assert.equal(p.status.textContent,resendPrompt,'a reloaded check keeps its purpose');
 await p.pass('second');
 assert.deepEqual(p.sends(),['first','second']);assert.equal(p.box.hidden,true);
 await p.pass('refreshed');assert.deepEqual(p.sends(),['first','second'],'a background refresh sends nothing');
});
test('a refused resend explains itself and can be tried again',async t=>{
 const p=await page(t);await p.request();p.cooldown();
 p.replies.push('Please wait before requesting another code.');
 await p.fire(p.resend,'click');await p.pass('second');
 assert.match(p.get('live-code-result').textContent,/Please wait/);assert.equal(p.box.hidden,true);assert.equal(p.resend.disabled,false);
 await p.fire(p.resend,'click');await p.pass('third');
 assert.deepEqual(p.sends(),['first','second','third']);
});
test('changing the email or entering a code abandons a waiting resend',async t=>{
 const p=await page(t);await p.request();p.cooldown();
 await p.fire(p.resend,'click');await p.fire(p.get('live-change'),'click');
 assert.equal(p.emailForm.hidden,false);assert.equal(p.box.hidden,false);assert.equal(p.status.textContent,prompt);
 await p.pass('fresh');assert.deepEqual(p.sends(),['first']);
 await p.fire(p.emailForm,'submit');assert.deepEqual(p.sends(),['first','fresh']);
 p.cooldown();await p.fire(p.resend,'click');await p.fire(p.codeForm,'submit');
 assert.equal(p.box.hidden,true);await p.pass('late');
 assert.deepEqual(p.sends(),['first','fresh']);assert.equal(p.calls.at(-1).url,'/viewings/status/?source=public');
});
test('a visitor who followed a message email lands on their messages',async t=>{
 for(const [next,url] of [['messages','/viewings/messages/'],['https://evil.test','/viewings/status/?source=public']]){
  const p=await page(t);p.get('visitor-email-app').dataset.next=next;await p.request();await p.fire(p.codeForm,'submit');
  assert.equal(p.calls.at(-1).url,url);t.mock.timers.reset();
 }
});
test('a refused first request keeps the email form and starts a new check',async t=>{
 const p=await page(t);p.replies.push('This email is not enabled.');await p.request();
 assert.equal(p.emailForm.hidden,false);assert.equal(p.box.hidden,false);assert.equal(p.status.textContent,prompt);assert.equal(p.resets,1);
 assert.match(p.get('live-email-result').textContent,/not enabled/);
});
