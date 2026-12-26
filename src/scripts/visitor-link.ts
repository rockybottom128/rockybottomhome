import {post,message,busy} from './auth-request';
// The one-time code is after the # so it never reaches a server log. It is used
// only on a click: mail scanners open links, and must not use it up.
const button=document.getElementById('open-messages') as HTMLButtonElement|null;
button?.addEventListener('click',()=>void busy(button,async()=>{
 message('link-result','');
 await post('/api/visitor/link',{token:location.hash.slice(1)});
 location.replace('/viewings/messages/');
},'link-result'));
