import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source=ts.transpileModule(readFileSync('src/scripts/visitor-challenge.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {visitorChallenge}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
test('client consumes proof once, resets after attempts, clears expiry/errors, and loads nothing for signed-in visitors',()=>{
 const oldWindow=globalThis.window,oldDocument=globalThis.document;
 const status={textContent:''},retry={hidden:true,addEventListener(event,callback){this.callback=callback}},widget={};
 let options,script,resets=0,loads=0;
 globalThis.window={turnstile:{render(element,o){assert.equal(element,widget);options=o;return 'widget-id'},reset(id){assert.equal(id,'widget-id');resets++}}};
 globalThis.document={createElement(){return {}},head:{appendChild(s){script=s;loads++;s.onload()}}};
 const root={dataset:{mode:'managed',siteKey:'public-key'},querySelector(selector){return selector.includes('status')?status:selector.includes('retry')?retry:widget}};
 try{
  const absent=visitorChallenge(null);assert.equal(loads,0);assert.throws(()=>absent.take());
  const client=visitorChallenge(root);assert.equal(loads,1);assert.equal(script.src,'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit');assert.equal(options.action,'visitor_email');assert.equal(options.size,'compact');assert.equal(options.sitekey,'public-key');
  assert.throws(()=>client.take());options.callback('proof');assert.equal(client.take(),'proof');assert.throws(()=>client.take());
  options.callback('second');client.reset();assert.equal(resets,1);assert.throws(()=>client.take());
  for(const event of ['expired-callback','timeout-callback','error-callback']){options.callback('proof');options[event]();assert.throws(()=>client.take());assert.equal(retry.hidden,false);}
  retry.callback();assert.equal(resets,2);
  const local=visitorChallenge({...root,dataset:{mode:'local-test'}});assert.equal(loads,1);assert.match(local.take(),/^local-test:/);assert.notEqual(local.take(),local.take());
 }finally{globalThis.window=oldWindow;globalThis.document=oldDocument;}
});
