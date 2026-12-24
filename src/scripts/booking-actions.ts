// A successful action reloads the page, so carry a one-time confirmation
// through the reload and show it on the booking it belongs to.
const flashKey='rb-booking-flash';
const confirmations:Record<string,string>={approve:'Request approved. An approval email to the visitor has been queued.',cancel:'Request canceled. The held time is released and a cancellation email has been queued.','send-email':'Email send requested. Check the booking email history below.',message:'Message sent.'};
try{
 const saved=JSON.parse(sessionStorage.getItem(flashKey)??'null') as {id?:string;text?:string}|null;sessionStorage.removeItem(flashKey);
 if(saved?.id&&saved.text){
  const row=[...document.querySelectorAll<HTMLElement>('.booking-row')].find(r=>r.dataset.booking===saved.id);
  const flash=row?.querySelector<HTMLElement>('.booking-flash');
  if(flash){flash.textContent=saved.text;flash.hidden=false;flash.scrollIntoView({block:'center'});flash.focus({preventScroll:true});}
 }
}catch{/* Storage can be unavailable; the saved status on the page is still correct. */}
for(const form of document.querySelectorAll<HTMLFormElement>('.booking-action-form')){
 form.addEventListener('submit',async e=>{
  e.preventDefault();if(form.dataset.busy==='true')return;form.dataset.busy='true';
  const button=form.querySelector<HTMLButtonElement>('button')!,result=form.querySelector<HTMLElement>('.booking-result')!;button.disabled=true;button.setAttribute('aria-busy','true');result.classList.remove('error');result.textContent=form.dataset.action==='message'||form.dataset.action==='send-email'?'Sending…':'Saving and sending email…';
  const data=new FormData(form);
  form.dataset.requestKey??=crypto.randomUUID();
  try{
   const r=await fetch(`/api/${form.dataset.owner==='true'?'owner':'visitor'}/bookings`,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:form.dataset.bookingId,revision:Number(form.dataset.revision),action:form.dataset.action,reason:data.get('reason'),message:data.get('message'),request_key:form.dataset.requestKey,email_id:form.dataset.emailId,acknowledge_simulation:data.get('acknowledge')==='on'})});
   const response=await r.json() as {error?:string};if(!r.ok)throw Error(response.error||'Unable to confirm the change. Reload before retrying.');
   const id=form.dataset.bookingId??form.closest<HTMLElement>('.booking-row')?.dataset.booking;
   try{if(id)sessionStorage.setItem(flashKey,JSON.stringify({id,text:confirmations[form.dataset.action??'']??'Saved.'}));}catch{/* ignore */}
   location.reload();
  }catch(error){result.textContent=(error as Error).message;result.classList.add('error');button.disabled=false;button.removeAttribute('aria-busy');form.dataset.busy='false';}
 });
}
