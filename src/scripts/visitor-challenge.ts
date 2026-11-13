type TurnstileAPI={render:(element:HTMLElement,options:Record<string,unknown>)=>string;reset:(id:string)=>void};
const turnstile=()=> (window as unknown as {turnstile?:TurnstileAPI}).turnstile;

export function visitorChallenge(root:HTMLElement|null) {
  let token='',widget:string|undefined;
  const status=root?.querySelector<HTMLElement>('[data-challenge-status]');
  const retry=root?.querySelector<HTMLButtonElement>('[data-challenge-retry]');
  const notice=(text:string,canRetry=false)=>{if(status)status.textContent=text;if(retry)retry.hidden=!canRetry;};
  const clear=()=>{token='';};
  const reset=()=>{
    clear();
    if(widget!==undefined){notice('Complete the security check to request a code.');turnstile()?.reset(widget);}
  };
  if(root?.dataset.mode==='managed') {
    const script=document.createElement('script');
    script.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';script.async=true;
    const timer=setTimeout(()=>notice('Security check could not load. Reload it to try again.',true),15000);
    const failed=()=>{clearTimeout(timer);clear();notice('Security check unavailable. Reload it to try again.',true);};
    script.onerror=failed;
    script.onload=()=>{
      clearTimeout(timer);
      try {
        const api=turnstile();if(!api)throw new Error('Unavailable');
        widget=api.render(root.querySelector<HTMLElement>('[data-challenge-widget]')!,{
          sitekey:root.dataset.siteKey,action:'visitor_email',size:'compact','response-field':false,
          callback:(value:string)=>{token=value;notice('Security check complete. You can request a code.');},
          'expired-callback':()=>{clear();notice('Security check expired. Complete a new check.',true);},
          'timeout-callback':()=>{clear();notice('Security check timed out. Try again.',true);},
          'error-callback':()=>{failed();return true;},
        });
      }catch{failed();}
    };
    retry?.addEventListener('click',()=>{if(widget!==undefined)reset();else location.reload();});
    document.head.appendChild(script);
  }
  return {
    take():string {
      if(root?.dataset.mode==='local-test')return 'local-test:'+crypto.randomUUID();
      if(!token)throw new Error('Complete the security check before requesting a code.');
      const value=token;clear();return value;
    },
    reset,
  };
}
