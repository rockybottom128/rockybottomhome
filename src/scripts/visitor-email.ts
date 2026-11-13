import {post,field,message,busy} from './auth-request';
import {visitorChallenge} from './visitor-challenge';
const challenge=visitorChallenge(document.getElementById('visitor-challenge'));
let email='',resendAt=0,sending=false;
async function send(){
  if(sending)return;
  const challengeToken=challenge.take();sending=true;
  try{
    await post('/api/visitor/send',{email,challengeToken});resendAt=Date.now()+60000;
    document.getElementById('live-email-form')!.hidden=true;document.getElementById('live-code-form')!.hidden=false;
    field('live-code').value='';field('live-code').focus();
    message('live-email-result','Check your email for the latest code. It expires in ten minutes.');
  }finally{sending=false;challenge.reset();}
}
document.getElementById('live-email-form')!.addEventListener('submit',e=>{e.preventDefault();if(sending)return;email=field('live-email').value.trim().toLowerCase();void busy(document.querySelector<HTMLButtonElement>('#live-email-form button')!,send,'live-email-result');});
document.getElementById('live-resend')!.addEventListener('click',e=>{if(Date.now()<resendAt){message('live-email-result',`Please wait ${Math.ceil((resendAt-Date.now())/1000)} seconds before resending.`);return;}void busy(e.currentTarget as HTMLButtonElement,send,'live-email-result');});
document.getElementById('live-change')!.addEventListener('click',()=>{if(sending)return;document.getElementById('live-code-form')!.hidden=true;document.getElementById('live-email-form')!.hidden=false;field('live-email').focus();});
document.getElementById('live-code-form')!.addEventListener('submit',e=>{e.preventDefault();void busy(document.querySelector<HTMLButtonElement>('#live-code-form button[type=submit]')!,async()=>{await post('/api/visitor/verify',{email,code:field('live-code').value});location.assign('/viewings/status/?source='+ (document.getElementById('visitor-email-app')!.dataset.source==='mls'?'mls':'public'));},'live-email-result');});
document.getElementById('visitor-signout')!.addEventListener('click',e=>void busy(e.currentTarget as HTMLButtonElement,async()=>{await post('/api/visitor/sign-out',{});location.assign('/viewings/');},'live-email-result'));
