type Thread={id:string;visitor_id:string;email_normalized:string;subject:string;status:string;revision:number;created_at:number;updated_at:number;preview:string;booking_id?:string|null};
type Entry={id:string;actor_role:string;actor_label:string;kind:string;body:string;created_at:number;thread_revision:number};
type Inbox={threads:Thread[];visitors:{id:string;email_normalized:string}[];attention?:number;next?:string|null;visitorsNext?:string|null;allowance?:{reply:boolean;start:boolean;noStart:string;note:string};blocked?:{id:string;email_normalized:string}[]};
type MessageHistory={thread:Thread;entries:Entry[];before?:string|null};
const labels:Record<string,string>={needs_owner:'Needs owner reply',waiting_visitor:'Waiting for visitor',resolved:'Resolved / No reply needed',external:'Continued outside website'};
const date=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',dateStyle:'medium',timeStyle:'short'});
function append(parent:HTMLElement,...children:Node[]){for(const child of children)parent.appendChild(child);}
function el<K extends keyof HTMLElementTagNameMap>(tag:K,text='',cls=''){const e=document.createElement(tag);e.textContent=text;e.className=cls;return e;}
for(const root of document.querySelectorAll<HTMLElement>('[data-messages]')){
 const q=<T=HTMLElement>(s:string)=>root.querySelector(s)! as unknown as T;
 let owner=root.dataset.role==='owner';const demo=root.dataset.demo==='true';
 const notice=q('[data-message-notice]'),list=q('[data-visitors]'),threadList=q('[data-thread-list]'),history=q('[data-history]'),compose=q<HTMLFormElement>('[data-compose]'),recipient=q<HTMLSelectElement>('[data-recipient]'),subject=q<HTMLInputElement>('[data-subject]'),body=q<HTMLTextAreaElement>('[data-body]'),search=q<HTMLInputElement>('[data-search]'),needs=q<HTMLInputElement>('[data-needs]');
 let inbox:Inbox={threads:[],visitors:[]},visitorId='',selected:Thread|null=null,isNew=false,loading=0,mutating=false;
 const drafts=new Map<string,{body:string;subject:string;visitor:string}>();
 const pending=new Map<string,{signature:string;input:Record<string,unknown>}>();
 let savedThreadToRefresh='',inboxGeneration=0,pageBusy=false;
 let historyEntries:Entry[]=[],historyBefore:string|null=null;
 function merge<T extends {id:string}>(old:T[],page:T[]){const rows=new Map(old.map(r=>[r.id,r]));for(const row of page)rows.set(row.id,row);return [...rows.values()];}
 function pageControls(){q<HTMLButtonElement>('[data-more-threads]').hidden=!inbox.next;q<HTMLButtonElement>('[data-more-visitors]').hidden=!inbox.visitorsNext;for(const name of ['threads','visitors'])q<HTMLButtonElement>(`[data-more-${name}]`).disabled=pageBusy||mutating;q('[data-page-notice]').textContent=`${inbox.threads.length} conversations loaded.${inbox.next?' Load more to find older conversations.':''} Filters search loaded conversations only.`;}
 const samples=sampleInbox();
 const endpoint=()=>`/api/${owner?'owner':'visitor'}/messages`;
 function status(text:string,error=false){notice.textContent=text;notice.classList.toggle('error',error);notice.classList.remove('success');}
 function draftKey(){return isNew?'new':selected?.id??'';}
 function remember(){const key=draftKey();if(key)drafts.set(key,{body:body.value,subject:subject.value,visitor:recipient.value});}
 function restore(){const d=drafts.get(draftKey());body.value=d?.body??'';subject.value=d?.subject??'';if(d?.visitor)recipient.value=d.visitor;}
 async function request<T>(path='',input?:Record<string,unknown>):Promise<T>{
  const response=await fetch(endpoint()+path,input?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input)}:{cache:'no-store'});
  const data=await response.json() as {error?:string};if(!response.ok){if(response.status===409&&input)pending.delete(draftKey());throw Error(data.error??'Messages could not be loaded.');}return data as T;
 }
 async function loadInbox(){
  const generation=++inboxGeneration;
  const value=demo?{threads:structuredClone(samples.threads).filter(t=>owner||t.visitor_id==='sample-a'),visitors:samples.visitors.filter(v=>owner||v.id==='sample-a')}:await request<Inbox>();
  if(generation!==inboxGeneration)return;inbox=value;
  recipients();
  q('[data-attention-filter]').hidden=!owner;
  const count=inbox.attention??inbox.threads.filter(t=>t.status==='needs_owner').length;
  document.querySelectorAll('[data-message-count]').forEach(e=>e.textContent=String(count));
  q<HTMLButtonElement>('[data-new]').disabled=!inbox.visitors.length;
  renderList();pageControls();limits();renderBlocked();
 }
 /** Visitors only: what the server will still accept, so nobody writes a message it must refuse. */
 function limits(){
  const a=inbox.allowance,note=q('[data-allowance]');
  note.textContent=a?.note??'';note.hidden=!a?.note;
  q('[data-no-start]').textContent=a?.noStart&&a.noStart!==a.note?a.noStart:'';q('[data-no-start]').hidden=!q('[data-no-start]').textContent;
  if(a&&!mutating)q<HTMLButtonElement>('[data-send]').disabled=!(isNew?a.start:a.reply);
 }
 function renderBlocked(){
  const box=q('[data-blocked]'),people=inbox.blocked??[];box.hidden=!owner||!people.length;
  q('[data-blocked-count]').textContent=String(people.length);
  q('[data-blocked-list]').replaceChildren(...people.map(person=>{
   const li=el('li',person.email_normalized+' '),b=el('button','Unblock','text-button');b.type='button';b.onclick=()=>void setBlocked(person.id,person.email_normalized,false);append(li,b);return li;
  }));
 }
 async function setBlocked(id:string,email:string,blocked:boolean){
  if(mutating||blocked&&!confirm(`Block ${email} and hide their conversations?\n\nThey can no longer sign in, write or request a viewing. Nothing is deleted, and you can unblock them here. Viewings they already requested stay on the calendar until you cancel them.`))return;
  remember();mutating=true;root.querySelectorAll<HTMLButtonElement>('button').forEach(b=>b.disabled=true);status('Saving…');
  let saved=false;
  try{
   await request('',{action:blocked?'block':'unblock',visitor_id:id});saved=true;
   if(blocked){++loading;selected=null;visitorId='';compose.hidden=true;q('[data-close-thread]').hidden=true;history.replaceChildren(el('p','Choose a visitor to read their conversations, or start a new one.','message-empty'));threadList.replaceChildren();root.classList.remove('has-selection');}
   await loadInbox();status(blocked?`${email} is blocked and their conversations are hidden.`:`${email} is unblocked and their conversations are back.`);notice.classList.add('success');
  }catch(e){status(saved?'Saved, but messages could not refresh. Use Refresh messages.':(e as Error).message,true);}
  finally{mutating=false;root.querySelectorAll<HTMLButtonElement>('button').forEach(b=>b.disabled=false);q<HTMLButtonElement>('[data-new]').disabled=!inbox.visitors.length;updateCloseControls();pageControls();}
 }
 function recipients(){
  const previous=recipient.value;recipient.replaceChildren(...inbox.visitors.map(v=>{const o=el('option',v.email_normalized);o.value=v.id;return o;}));
  // Refresh can remove a selected recipient from the loaded page. Require a
  // deliberate choice instead of silently addressing the draft to someone else.
  const option=el('option',previous&&!inbox.visitors.some(v=>v.id===previous)?'Choose a visitor — previous choice is not loaded':'Choose a visitor');option.value='';option.disabled=true;option.selected=true;recipient.insertBefore(option,recipient.firstChild);
  if(inbox.visitors.some(v=>v.id===previous))recipient.value=previous;
  // A visitor can only write as themselves: never ask them to pick their own address.
  const self=!owner&&inbox.visitors.length===1;if(self)recipient.value=inbox.visitors[0].id;
  recipient.closest('label')!.hidden=self;roleCopy();
 }
 function roleCopy(){
  q('[data-back]').textContent=owner?'← Visitor list':'← My conversations';
  q('[data-visibility-hint]').textContent=owner?'Up to 2,000 characters. Your message will be visible to this visitor and all active owners.':'Up to 2,000 characters. Your message will be visible to the owners.';
  search.placeholder=owner?'Email or subject':'Subject';
  q('[data-sidebar]').setAttribute('aria-label',owner?'Visitors and conversations':'Your conversations');
 }
 async function more(which:'threads'|'visitors'){
  if(pageBusy||mutating)return;
  const next=which==='threads'?inbox.next:inbox.visitorsNext;if(!next)return;
  const generation=inboxGeneration;pageBusy=true;pageControls();
  try{
   const page=await request<Inbox>('?'+(which==='threads'?'after':'visitors_after')+'='+encodeURIComponent(next));
   if(generation!==inboxGeneration)return;
   if(which==='threads'){inbox.threads=merge(inbox.threads,page.threads);inbox.next=page.next;renderList();renderThreads();}
   else{inbox.visitors=merge(inbox.visitors,page.visitors);inbox.visitorsNext=page.visitorsNext;recipients();}
  }catch(e){if(generation===inboxGeneration)status((e as Error).message,true);}
  finally{pageBusy=false;pageControls();}
 }
 q('[data-more-threads]').onclick=()=>void more('threads');q('[data-more-visitors]').onclick=()=>void more('visitors');
 function renderList(){
  list.replaceChildren();const text=search.value.trim().toLowerCase();
  const all=inbox.threads.filter(t=>(!owner||!needs.checked||t.status==='needs_owner')&&`${t.email_normalized} ${t.subject}`.toLowerCase().includes(text));
  const groups=new Map<string,Thread[]>();for(const t of all)groups.set(t.visitor_id,[...(groups.get(t.visitor_id)??[]),t]);
  for(const [id,threads]of groups){
   const latest=threads[0],count=inbox.threads.filter(t=>t.visitor_id===id&&t.status==='needs_owner').length;
   const b=el('button','','message-visitor');b.type='button';b.setAttribute('aria-pressed',String(visitorId===id));
   append(b,el('strong',owner?latest.email_normalized:'Your conversations'));
   if(count)append(b,el('span',`${count} ${count===1?'loaded thread needs':'loaded threads need'} owner reply`,'message-badge'));
   append(b,el('small',latest.subject),el('small',latest.preview.slice(0,85)),el('small',date.format(latest.updated_at)+' ET'));
   b.onclick=()=>{if(mutating)return;remember();visitorId=id;void selectThread(threads[0].id);};append(list,b);
  }
  if(!groups.size)append(list,el('p',inbox.threads.length?'No conversations match this filter.':inbox.visitors.length?'No conversations yet. Start a new topic above.':owner?'No eligible viewing for a new conversation. Existing conversations remain available.':'No conversations yet.','hint'));
 }
 function renderThreads(){
  threadList.replaceChildren();if(!visitorId)return;
  const threads=inbox.threads.filter(t=>t.visitor_id===visitorId);
  append(threadList,el('h3',owner?threads[0]?.email_normalized??'Visitor':'Your conversation topics','message-heading-email'));
  for(const t of threads){const b=el('button',t.subject,'message-thread');b.type='button';b.setAttribute('aria-pressed',String(selected?.id===t.id));append(b,el('span',labels[t.status]));b.onclick=()=>{if(mutating)return;remember();void selectThread(t.id);};append(threadList,b);}
 }
 function closed(){return !!selected&&['resolved','external'].includes(selected.status);}
 function updateCloseControls(){
  root.querySelectorAll<HTMLButtonElement>('[data-close-action]').forEach(b=>b.disabled=mutating||closed()||!!body.value.trim());
 }
 function showComposer(newConversation:boolean){
  compose.hidden=false;q('[data-new-fields]').hidden=!newConversation;recipient.disabled=!newConversation;subject.disabled=!newConversation;
  q('[data-reply-help]').hidden=newConversation||!owner;
  q('[data-reply-help]').textContent=closed()?'Sending a reply reopens this thread and changes it to Waiting for visitor.':'Send reply saves your message and changes this thread to Waiting for visitor. No other button is needed.';
  q('[data-composer-label]').textContent=newConversation?'Message':'Your reply';q('[data-send]').textContent=newConversation?'Start conversation':'Send reply';limits();
 }
 async function selectThread(id:string,preserveDraft=true){
  const token=++loading;compose.hidden=true;status('Loading conversation…');
  try{
   const data:MessageHistory=demo?{thread:samples.threads.find(t=>t.id===id)!,entries:samples.entries[id]??[]}:await request<MessageHistory>('?thread='+encodeURIComponent(id));
   if(token!==loading)return;
   selected={...inbox.threads.find(t=>t.id===id),...data.thread};visitorId=selected!.visitor_id;isNew=false;
   root.classList.add('has-selection');renderList();renderThreads();historyEntries=data.entries;historyBefore=data.before??null;renderHistory(historyEntries);showComposer(false);if(preserveDraft)restore();updateCloseControls();status('');
  }catch(e){if(token===loading)status((e as Error).message,true);}
 }
 function renderHistory(entries:Entry[]){
  history.replaceChildren(el('h3',selected!.subject),el('span',labels[selected!.status],'badge'));
  if(selected!.booking_id){const a=el('a','View related showing request');a.href=owner?'/owner/dashboard/#selected-showings':'/viewings/status/';a.className='text-button';append(history,a);}
  if(historyBefore){const older=el('button','Load earlier messages','text-button');older.type='button';older.onclick=async()=>{
   if(mutating)return;const token=loading,id=selected!.id,before=historyBefore;older.disabled=true;
   try{const page=await request<MessageHistory>('?thread='+encodeURIComponent(id)+'&before='+encodeURIComponent(before!));if(token!==loading||selected?.id!==id)return;
    historyEntries=merge(page.entries,historyEntries);historyBefore=page.before??null;renderHistory(historyEntries);updateCloseControls();
   }catch(e){if(token===loading)status((e as Error).message,true);}finally{older.disabled=false;}
  };append(history,older);}
  const ul=el('ol','','message-history');ul.setAttribute('aria-label',historyBefore?'Loaded conversation history':'Full conversation history');
  for(const entry of entries){
   const li=el('li','','message-bubble '+(entry.actor_role==='owner'?'owner':''));
   // Keep owner email private on the visitor side, while distinguishing the author on the owner dashboard.
   const sender=entry.actor_role==='owner'?(owner?`Owner · ${entry.actor_label}`:'Owner'):(owner?entry.actor_label:'You');
   if(entry.kind!=='message'){li.className='message-event';li.textContent=`${sender} · ${labels[entry.kind]} · ${date.format(entry.created_at)} ET`;}
   else{append(li,el('strong',sender),el('p',entry.body),el('small',date.format(entry.created_at)+' ET'));}
   append(ul,li);
  }
  append(history,ul);
  // One thread per visitor: the heading below already names it.
  threadList.hidden=inbox.threads.filter(t=>t.visitor_id===visitorId).length<2;
  const closePanel=q('[data-close-thread]');closePanel.replaceChildren();closePanel.hidden=!owner;
  if(owner){
   append(closePanel,el('h3',closed()?'Thread closed':'Close without sending a reply'),el('p',closed()?'This thread is already closed. A new message will reopen it.':'Use these only when no message needs to be sent. They do not send your draft. Send or clear any draft first.','hint'));
   const actions=el('div','','message-actions');for(const [action,label]of [['resolved','No reply needed — close thread'],['external','Continued outside website']]){
   const b=el('button',label,'button secondary');b.type='button';b.dataset.closeAction=action;b.disabled=closed();b.onclick=()=>void send(action);append(actions,b);
  }append(closePanel,actions);
   if(!demo){const person=selected!,b=el('button','Block and hide this visitor','text-button block-visitor');b.type='button';b.onclick=()=>void setBlocked(person.visitor_id,person.email_normalized,true);append(closePanel,b);}}
 }
 function newConversation(){
  if(mutating)return;q('[data-close-thread]').hidden=true;remember();++loading;selected=null;isNew=true;visitorId='';history.replaceChildren(el('h3','Start a new conversation'));threadList.replaceChildren();threadList.hidden=false;root.classList.add('has-selection');showComposer(true);restore();renderList();status('');subject.focus();
 }
 async function send(action:string){
  if(mutating)return;
  if(['resolved','external'].includes(action)&&(closed()||body.value.trim()))return;
  remember();const beforeKey=draftKey();
  let input:Record<string,unknown>={action,body:body.value};
  if(action==='create'){input.visitor_id=recipient.value;input.subject=subject.value;}else{input.thread_id=selected!.id;input.revision=selected!.revision;}
  const signature=JSON.stringify({...input,revision:undefined});
  const retry=pending.get(beforeKey);
  if(retry?.signature===signature)input=retry.input;
  else{input.request_key=crypto.randomUUID();pending.set(beforeKey,{signature,input});}
  let saved=false;
  mutating=true;root.querySelectorAll<HTMLButtonElement>('button').forEach(b=>b.disabled=true);body.readOnly=true;subject.readOnly=true;recipient.disabled=true;status('Saving…');
  try{
   const result:{id:string;emailStatus?:string;localTest?:boolean}=demo?sampleSend(input):await request('',input);
   saved=true;savedThreadToRefresh=result.id;pending.delete(beforeKey);
   if(action==='create'||action==='reply'){drafts.delete(beforeKey);body.value='';}
   compose.hidden=true;await loadInbox();await selectThread(result.id);savedThreadToRefresh='';status(demo?'Saved in this sample tab only.':savedNotice(result));if(!result.emailStatus||result.emailStatus==='sent')notice.classList.add('success');notice.scrollIntoView({block:'nearest'});
  }catch(e){status(saved?'Saved on the website, but history could not refresh. Use Refresh messages.':(e as Error).message,true);}
  finally{mutating=false;root.querySelectorAll<HTMLButtonElement>('button').forEach(b=>b.disabled=false);body.readOnly=false;subject.readOnly=false;recipient.disabled=!isNew;q<HTMLButtonElement>('[data-new]').disabled=!inbox.visitors.length;updateCloseControls();pageControls();limits();}
 }
 function sampleSend(input:Record<string,unknown>){
  const now=Date.now(),id=input.action==='create'?crypto.randomUUID():String(input.thread_id);let t=samples.threads.find(t=>t.id===id);
  if(!t){const v=samples.visitors.find(v=>v.id===input.visitor_id)!;t={id,visitor_id:v.id,email_normalized:v.email_normalized,subject:String(input.subject),status:'',revision:0,created_at:now,updated_at:now,preview:''};samples.threads.unshift(t);samples.entries[id]=[];}
  if(['resolved','external'].includes(String(input.action))&&['resolved','external'].includes(t.status))return {id};
  t.revision++;t.updated_at=now;t.status=input.action==='resolved'?'resolved':input.action==='external'?'external':owner?'waiting_visitor':'needs_owner';
  const kind=['create','reply'].includes(String(input.action))?'message':String(input.action);if(kind==='message')t.preview=String(input.body);
  samples.entries[id].push({id:crypto.randomUUID(),actor_role:owner?'owner':'visitor',actor_label:owner?'Sample owner':t.email_normalized,kind,body:kind==='message'?String(input.body):'',created_at:now,thread_revision:t.revision});samples.threads.sort((a,b)=>b.updated_at-a.updated_at);return {id};
 }
 compose.addEventListener('submit',e=>{e.preventDefault();void send(isNew?'create':'reply');});
 q('[data-new]').onclick=newConversation;
 q('[data-refresh]').onclick=async()=>{if(mutating)return;remember();status('Refreshing…');try{await loadInbox();if(savedThreadToRefresh||selected){await selectThread(savedThreadToRefresh||selected!.id);savedThreadToRefresh='';}else status('Messages refreshed.');}catch(e){status((e as Error).message,true);}};
 search.oninput=renderList;needs.onchange=renderList;body.addEventListener('input',updateCloseControls);
 q('[data-back]').onclick=()=>{remember();root.classList.remove('has-selection');};
 root.querySelector<HTMLElement>('[data-switch-role]')?.addEventListener('click',async()=>{remember();owner=!owner;q('[data-close-thread]').hidden=true;selected=null;isNew=false;visitorId='';compose.hidden=true;history.replaceChildren();threadList.replaceChildren();root.classList.remove('has-selection');q('[data-switch-role]').textContent=owner?'Switch to visitor view':'Switch to owner view';root.querySelector('h2')!.textContent=owner?'Messages':'My messages';await loadInbox();status(owner?'Sample owner view':'Sample visitor view · alex@example.com');});
 /** Leave no conversation or reply box open, so a message cannot go to a person who is no longer the one in view. Drafts are kept. */
 function deselect(){
  remember();++loading;selected=null;isNew=false;visitorId='';compose.hidden=true;q('[data-close-thread]').hidden=true;
  history.replaceChildren(el('p',owner?'Choose a visitor to read their conversations, or start a new one.':'Choose a conversation, or start a new one.','message-empty'));
  threadList.replaceChildren();root.classList.remove('has-selection');renderList();
 }
 // The Visitors card asks for one person's conversations by visitor ID. The previous
 // conversation is closed first, so it never stays open under another person's name.
 let openRequest=0;
 root.addEventListener('rb-open-visitor',event=>void (async()=>{
  const {id,email}=(event as CustomEvent<{id:string;email:string}>).detail;
  if(mutating){status('Wait for the current save to finish, then try again.',true);return;}
  const request=++openRequest,newest=()=>inbox.threads.find(t=>t.visitor_id===id);
  search.value='';needs.checked=false;deselect();status('Loading conversation…');
  try{
   // The inbox may be older than the Visitors card, so look again before giving up.
   if(!newest())await loadInbox();
   if(request!==openRequest||mutating)return;
   const thread=newest();
   if(thread){visitorId=id;await selectThread(thread.id);return;}
   search.value=email;renderList();status(`No loaded conversation for ${email}.${inbox.next?' Use Load more conversations to find older ones.':''}`);
  }catch(e){if(request===openRequest)status((e as Error).message,true);}
 })());
 void loadInbox().then(()=>status('')).catch(e=>status(e.message,true));
}
/** The saved message and its email are separate outcomes; only an owner's message has an email. */
function savedNotice(result:{emailStatus?:string;localTest?:boolean}){
 if(!result.emailStatus)return 'Saved on the website.';
 if(result.localTest)return 'Saved on the website. Test mode: the email was saved in the local test inbox and not sent.';
 if(result.emailStatus==='sent')return 'Saved on the website. The email service accepted the email to the visitor.';
 if(['failed','pending'].includes(result.emailStatus))return 'Saved on the website, but the email to the visitor was not sent. See Email delivery issues on this page.';
 return 'Saved on the website, but it is not known whether the email to the visitor was sent. See Email delivery issues on this page.';
}
function sampleInbox(){
 const now=Date.now(),visitors=[{id:'sample-a',email_normalized:'alex@example.com'},{id:'sample-b',email_normalized:'jordan@example.com'},{id:'sample-c',email_normalized:'casey@example.com'}];
 const threads:Thread[]=[{id:'sample-1',visitor_id:'sample-a',email_normalized:visitors[0].email_normalized,subject:'A question before our viewing',status:'needs_owner',revision:3,created_at:now-86400000,updated_at:now-120000,preview:'Thank you. May our agent join us as well?'},{id:'sample-2',visitor_id:'sample-b',email_normalized:visitors[1].email_normalized,subject:'Confirming your visit',status:'waiting_visitor',revision:1,created_at:now-3600000,updated_at:now-3600000,preview:'Please let us know if you have any questions before your visit.'},{id:'sample-3',visitor_id:'sample-a',email_normalized:visitors[0].email_normalized,subject:'Following up after our visit',status:'needs_owner',revision:1,created_at:now-7200000,updated_at:now-7200000,preview:'Where should we send our follow-up questions?'}];
 const entries:Record<string,Entry[]>={};for(const t of threads)entries[t.id]=[{id:t.id+'entry',actor_role:t.id==='sample-2'?'owner':'visitor',actor_label:t.id==='sample-2'?'Sample owner':t.email_normalized,kind:'message',body:t.preview,created_at:t.created_at,thread_revision:1}];
 entries['sample-1']=[{id:'a1',actor_role:'visitor',actor_label:visitors[0].email_normalized,kind:'message',body:'We are looking forward to our viewing. Can we use this page for questions?',created_at:now-86400000,thread_revision:1},{id:'a2',actor_role:'owner',actor_label:'Sample owner',kind:'message',body:'Yes, you can keep all your questions here. Any of the owners can reply in this conversation.',created_at:now-82000000,thread_revision:2},{id:'a3',actor_role:'visitor',actor_label:visitors[0].email_normalized,kind:'message',body:threads[0].preview,created_at:now-120000,thread_revision:3}];return {threads,visitors,entries};
}
