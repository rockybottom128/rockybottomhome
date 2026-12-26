import {post,field,message,busy} from './auth-request';
import {visitorChallenge} from './visitor-challenge';
const challenge=visitorChallenge(document.getElementById('visitor-challenge'));
let email='',resendAt=0,sending=false,countdown=0;
const resend=document.getElementById('live-resend') as HTMLButtonElement;
// Show the remaining cooldown on the button instead of an error after a click.
function startCountdown(){
  clearInterval(countdown);
  const tick=()=>{const left=Math.ceil((resendAt-Date.now())/1000);resend.disabled=left>0;resend.textContent=left>0?`Resend code (${left}s)`:'Resend code';if(left<=0)clearInterval(countdown);};
  tick();countdown=window.setInterval(tick,1000);
}
async function send(){
  if(sending)return;
  const challengeToken=challenge.take(),resending=document.getElementById('live-email-form')!.hidden;sending=true;
  try{
    await post('/api/visitor/send',{email,challengeToken});resendAt=Date.now()+60000;
    document.getElementById('live-email-form')!.hidden=true;document.getElementById('live-code-form')!.hidden=false;
    document.getElementById('live-code-sent')!.textContent=`We sent a code to ${email}.`;
    field('live-code').value='';field('live-code').focus();
    message('live-email-result','');message('live-code-result','Check your email for the latest code. It expires in ten minutes.');
    // busy() restores the button after this resolves, so start the countdown afterwards.
    setTimeout(startCountdown,0);
    // Entering the code needs no security check, so keep it out of the way until a resend.
    challenge.close();
  }catch(error){
    if(resending)challenge.close();else challenge.open();
    throw error;
  }finally{sending=false;}
}
document.getElementById('live-email-form')!.addEventListener('submit',e=>{e.preventDefault();if(sending)return;email=field('live-email').value.trim().toLowerCase();void busy(document.querySelector<HTMLButtonElement>('#live-email-form button')!,send,'live-email-result');});
resend.addEventListener('click',()=>{
  if(sending||Date.now()<resendAt)return;
  message('live-code-result','');
  challenge.open('Complete the security check to get a new code.',()=>void busy(resend,send,'live-code-result'));
  document.getElementById('visitor-challenge')?.scrollIntoView({block:'nearest'});
});
document.getElementById('live-change')!.addEventListener('click',()=>{if(sending)return;clearInterval(countdown);document.getElementById('live-code-form')!.hidden=true;document.getElementById('live-email-form')!.hidden=false;message('live-code-result','');challenge.open();field('live-email').focus();});
document.getElementById('live-code-form')!.addEventListener('submit',e=>{e.preventDefault();if(sending)return;challenge.close();void busy(document.querySelector<HTMLButtonElement>('#live-code-form button[type=submit]')!,async()=>{await post('/api/visitor/verify',{email,code:field('live-code').value});const {next,source}=document.getElementById('visitor-email-app')!.dataset;location.assign(next==='messages'?'/viewings/messages/':'/viewings/status/?source='+(source==='mls'?'mls':'public'));},'live-code-result');});
document.getElementById('visitor-signout')!.addEventListener('click',e=>void busy(e.currentTarget as HTMLButtonElement,async()=>{await post('/api/visitor/sign-out',{});location.assign('/viewings/');},'live-account-result'));
