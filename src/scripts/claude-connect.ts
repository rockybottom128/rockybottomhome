import {post,busy} from './auth-request';
const button=document.getElementById('connect-claude') as HTMLButtonElement;
button.addEventListener('click',()=>void busy(button,async()=>{
 // The server checks the whole request again before saving the approval.
 const saved=await post('/api/owner/claude-connections',{action:'approve',request:location.search}) as {location?:string};
 if(!saved.location)throw Error('The connection was not confirmed. Try again from Claude.');
 location.assign(saved.location);
},'connect-result'));
