import {test} from 'node:test';
import assert from 'node:assert/strict';
import {FakeElement,runScript,settle} from './helpers/browser-script.mjs';
const files=['src/scripts/punch-list.ts','src/lib/report-delivery.ts','src/lib/email-recovery.ts','src/scripts/auth-request.ts'];
const list={items:[],hasMore:false,openCount:0,bulkAvailable:true,reportsAvailable:true,deliveryMode:'test'};
async function page(bulk){
 const elements={},get=id=>elements[id]??=new FakeElement(),posts=[];
 const server={list:()=>Response.json(list),post:()=>Response.json({ok:true})};
 const restore=await runScript(files,{
  document:{getElementById:get,createElement:()=>new FakeElement(),querySelectorAll:()=>[]},
  window:new EventTarget(),location:{hash:''},sessionStorage:{getItem:()=>null,setItem(){}},
  fetch:async(url,init)=>{if(init?.method!=='POST')return server.list();posts.push(JSON.parse(init.body));return server.post();},
 });
 await settle();
 get('punch-bulk').checked=bulk;const entry=get(bulk?'punch-labels':'punch-label');
 return {get,posts,server,restore,entry,feedback:get('punch-create-result'),async add(text){if(text!==undefined)entry.value=text;get('punch-create').dispatchEvent(new Event('submit'));await settle();},async click(id){get(id).dispatchEvent(new Event('click'));await settle();}};
}
const unavailable=()=>Response.json({error:'Unavailable.'},{status:503});
for(const [name,bulk,text,saved] of [['single item',false,'Fix gate','Item saved.'],['bulk',true,'Fix gate\nPaint door','Items saved.']]){
 test(`${name}: saved but failed refresh says so, clears the entry, and resolves on refresh without resubmitting`,async()=>{
  for(const failure of [unavailable,()=>{throw TypeError('Failed to fetch');}]){
   const p=await page(bulk);try{
    p.server.list=failure;await p.add(text);
    assert.equal(p.posts.length,1);assert.equal(p.posts[0].action,bulk?'bulk-create':'create');
    assert.ok(p.feedback.textContent.startsWith(saved));assert.match(p.feedback.textContent,/could not refresh\. Select Refresh list.*Do not add it again/);
    assert.equal(p.feedback.classList.contains('success'),false);assert.equal(p.entry.value,'');assert.match(p.get('punch-result').textContent,/^Saved, but the list could not refresh/);
    await p.click('punch-refresh');assert.match(p.feedback.textContent,/could not refresh/,'A second failed refresh keeps the warning');
    p.server.list=()=>Response.json(list);await p.click('punch-refresh');
    assert.equal(p.feedback.textContent,saved);assert.ok(p.feedback.classList.contains('success'));assert.equal(p.posts.length,1);
    await p.add('Next');assert.notEqual(p.posts[1].id,p.posts[0].id,'New items get a new submission identifier');
   }finally{p.restore();}
  }
 });
 test(`${name}: success and failed submission both replace Saving…`,async()=>{
  const p=await page(bulk);try{
   p.server.post=()=>{assert.equal(p.feedback.textContent,'Saving…');return unavailable();};await p.add(text);
   assert.equal(p.feedback.textContent,'Unavailable. Your entry is still in the box.');assert.equal(p.entry.value,text);
   p.server.post=()=>{throw TypeError('Failed to fetch');};await p.add();
   assert.match(p.feedback.textContent,/Your entry is still in the box/);assert.equal(p.entry.value,text);
   p.server.post=()=>Response.json({ok:true});await p.add();
   assert.equal(p.feedback.textContent,saved);assert.ok(p.feedback.classList.contains('success'));assert.equal(p.entry.value,'');
   assert.equal(new Set(p.posts.map(x=>x.id)).size,1,'Retries of one entry keep one submission identifier');
  }finally{p.restore();}
 });
}
test('duplicate warnings keep the lines and need an explicit second choice',async()=>{
 const p=await page(true);try{
  p.get('punch-duplicate-choice').hidden=true;p.server.post=()=>Response.json({error:'Duplicate names.',code:'PUNCH_DUPLICATES'},{status:409});
  await p.add('Gate\nGate');assert.equal(p.get('punch-duplicate-choice').hidden,false);assert.equal(p.entry.value,'Gate\nGate');assert.equal(p.posts[0].allowDuplicates,false);
  assert.match(p.feedback.textContent,/^Duplicate names\. Your entry/);
  p.get('punch-allow-duplicates').checked=true;p.server.post=()=>Response.json({ok:true});p.server.list=unavailable;await p.add();
  assert.equal(p.posts[1].allowDuplicates,true);assert.equal(p.posts[1].id,p.posts[0].id);assert.equal(p.get('punch-allow-duplicates').checked,false);assert.match(p.feedback.textContent,/^Items saved\. The list could not refresh/);
 }finally{p.restore();}
});
