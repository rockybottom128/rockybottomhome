import type { AppEnv } from './env';
import { digest } from './crypto.ts';

export type VisitorChallengeConfig = { mode:'managed'; siteKey:string } | { mode:'local-test' } | null;
export class VisitorChallengeError extends Error {
  status:403|503;
  constructor(status:403|503) {
    super(status===403?'Complete a new security check before requesting a code.':'The security check is temporarily unavailable. Please try again later.');
    this.status=status;
  }
}
const usableKey=(key:string|undefined):key is string=>!!key && /^[\w-]{20,200}$/.test(key) && !/^[123]x0{10}/.test(key) && !key.startsWith('replace-');
// Explicit fixture mode requires BOTH loopback HTTP and fake mail. Remote modes
// never fall back to a bypass, including when a local-test setting is copied.
export function visitorChallengeConfig(env:Partial<AppEnv>):VisitorChallengeConfig {
  let origin:URL;try{origin=new URL(env.APP_ORIGIN??'');}catch{return null;}
  if(env.TURNSTILE_MODE==='local-test')return origin.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(origin.hostname) && env.MAIL_MODE==='test'?{mode:'local-test'}:null;
  if(env.TURNSTILE_MODE && env.TURNSTILE_MODE!=='managed')return null;
  return usableKey(env.TURNSTILE_SITE_KEY)&&usableKey(env.TURNSTILE_SECRET_KEY)?{mode:'managed',siteKey:env.TURNSTILE_SITE_KEY}:null;
}

export async function verifyVisitorChallenge(env:AppEnv,token:unknown,ip:string,fetcher:typeof fetch=fetch):Promise<void> {
  const config=visitorChallengeConfig(env);
  if(!config)throw new VisitorChallengeError(503);
  if(typeof token!=='string'||!token.trim()||token.length>2048)throw new VisitorChallengeError(403);
  if(config.mode==='local-test') {
    if(!/^local-test:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(token))throw new VisitorChallengeError(403);
  } else {
    let result:Record<string,unknown>;
    try {
      const response=await fetcher('https://challenges.cloudflare.com/turnstile/v0/siteverify',{
        method:'POST',headers:{'Content-Type':'application/json'},redirect:'manual',signal:AbortSignal.timeout(5000),
        body:JSON.stringify({secret:env.TURNSTILE_SECRET_KEY,response:token,...(ip!=='local'?{remoteip:ip}:{})}),
      });
      if(!response.ok)throw new Error('Provider unavailable');
      result=await response.json();
      if(!result||typeof result!=='object'||Array.isArray(result))throw new Error('Invalid provider response');
    }catch{throw new VisitorChallengeError(503);}
    if(result.success!==true) {
      const codes=Array.isArray(result['error-codes'])?result['error-codes']:[];
      if(codes.some(code=>['internal-error','missing-input-secret','invalid-input-secret'].includes(String(code))))throw new VisitorChallengeError(503);
      throw new VisitorChallengeError(403);
    }
    const issued=typeof result.challenge_ts==='string'?Date.parse(result.challenge_ts):NaN,now=Date.now();
    if(result.hostname!==new URL(env.APP_ORIGIN).hostname||result.action!=='visitor_email'||!Number.isFinite(issued)||issued<now-300000||issued>now+30000)throw new VisitorChallengeError(403);
  }
  // Siteverify reuse detection is eventually consistent. Atomically claim a
  // hashed token in D1 before any visitor write or mail-budget reservation.
  // Existing expired-record cleanup owns these temporary request_limits rows.
  const now=Date.now(),key=await digest('visitor-challenge:'+token,env.OTP_SECRET);
  const claimed=await env.DB.prepare(`INSERT INTO request_limits(key,count,expires_at) VALUES (?,1,?)
    ON CONFLICT(key) DO UPDATE SET count=1,expires_at=excluded.expires_at WHERE request_limits.expires_at<=?
    RETURNING key`).bind(key,now+600000,now).first();
  if(!claimed)throw new VisitorChallengeError(403);
}
