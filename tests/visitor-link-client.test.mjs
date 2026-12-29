import {test} from 'node:test';
import assert from 'node:assert/strict';
import {FakeElement,runScript,settle} from './helpers/browser-script.mjs';
test('an email link is used only on a click, then opens messages or explains itself',async t=>{
 const elements={},get=id=>elements[id]??=new FakeElement(),calls=[];let error,code;
 const restore=await runScript(['src/scripts/visitor-link.ts','src/scripts/auth-request.ts'],{
  document:{getElementById:get},location:{hash:'#abc',replace(url){calls.push(url);}},
  fetch:async(url,init)=>{calls.push([url,JSON.parse(init.body)]);return {ok:!error,json:async()=>error?{error,code}:{}};},
 });t.after(restore);
 const click=async()=>{get('open-messages').dispatchEvent(new Event('click'));await settle();};
 assert.deepEqual(calls,[],'Opening the page uses nothing');
 error='This link has expired or was already used.';await click();
 assert.match(get('link-result').textContent,/already used/);assert.equal(calls.length,1);assert.equal(get('open-messages').disabled,false);
 assert.notEqual(get('link-ready').hidden,true,'Another failure leaves the page as it was');
 error='This link has expired or was already used.';code='link_rejected';await click();
 assert.equal(get('link-ready').hidden,true,'A refused link no longer says that no code is needed');assert.doesNotMatch(get('link-intro').textContent,/verified/);assert.match(get('link-result').textContent,/already used/);
 error=undefined;await click();
 assert.deepEqual(calls.slice(2),[['/api/visitor/link',{token:'abc'}],'/viewings/messages/']);
});
