import {post,message,busy} from './auth-request';
// The one-time code is after the # so it never reaches a server log. It is used
// only on a click: mail scanners open links, and must not use it up.
const button=document.getElementById('open-messages') as HTMLButtonElement|null;
button?.addEventListener('click',()=>void busy(button,async()=>{
 message('link-result','');
 try{await post('/api/visitor/link',{token:location.hash.slice(1)});}
 catch(error){
  // A refused link verified nothing, so the page stops saying that it did.
  if((error as {code?:string}).code==='link_rejected'){
   document.getElementById('link-intro')!.textContent='This link can no longer sign you in.';
   document.getElementById('link-ready')!.hidden=true;
  }
  throw error;
 }
 location.replace('/viewings/messages/');
},'link-result'));
