// Visitor list on the owner dashboard: a collapsible card (like the punch list),
// and one summary shown beside the names, or under the chosen name on a phone.
const openKey='rb-visitors-open';
const content=document.getElementById('visitors-content')!,toggle=document.getElementById('visitors-toggle')!,label=document.getElementById('visitors-toggle-label')!;
function show(open:boolean){
 try{sessionStorage.setItem(openKey,open?'1':'0');}catch{/* optional */}
 content.hidden=!open;toggle.setAttribute('aria-checked',String(open));toggle.setAttribute('aria-expanded',String(open));
 label.textContent=open?'Hide visitors':'Show visitors';
}
toggle.addEventListener('click',()=>show(content.hidden));
// The Visitors tile and the Jump to menu both link here, so open the card for them.
const reveal=()=>{if(location.hash==='#visitors')show(true);};
window.addEventListener('hashchange',reveal);
document.querySelectorAll<HTMLAnchorElement>('a[href="#visitors"]').forEach(a=>a.addEventListener('click',()=>show(true)));
try{if(sessionStorage.getItem(openKey)==='1')show(true);}catch{/* optional */}
reveal();

const detail=document.querySelector<HTMLElement>('[data-visitor-detail]'),hint=document.querySelector<HTMLElement>('[data-visitor-prompt]');
const buttons=[...document.querySelectorAll<HTMLButtonElement>('[data-visitor-button]')];
const wide=matchMedia('(min-width:801px)');
let chosen:HTMLButtonElement|null=null;
const panelOf=(button:HTMLButtonElement)=>document.getElementById(button.getAttribute('aria-controls')!)!;
/** Put the chosen summary where this screen shows it: beside the list, or under the name. */
function place(){
 for(const button of buttons){
  const panel=panelOf(button),on=button===chosen;
  button.setAttribute('aria-expanded',String(on));panel.hidden=!on;
  const home=on&&wide.matches&&detail?detail:button.parentElement!;
  if(panel.parentElement!==home)home.appendChild(panel);
 }
 if(hint)hint.hidden=!!chosen;
}
// Choosing the open name again closes it, which matters most on a phone.
buttons.forEach(button=>button.addEventListener('click',()=>{chosen=chosen===button?null:button;place();}));
wide.addEventListener('change',place);

// "Open their conversations" asks the Messages inbox for that exact visitor. The inbox
// closes whatever was open first, so a reply cannot go to the person viewed before.
document.querySelectorAll<HTMLAnchorElement>('[data-visitor-messages]').forEach(link=>link.addEventListener('click',()=>{
 document.querySelector('[data-messages]')?.dispatchEvent(new CustomEvent('rb-open-visitor',{detail:{id:link.dataset.visitorId,email:link.dataset.visitorMessages}}));
}));
