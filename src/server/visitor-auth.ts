import { code, digest, equal, token } from './crypto';
import type { AppEnv } from './env';
import { sendMail, visitorRecipientAllowed } from './mail';
import { limit, RateLimitError } from './rate-limit';
export { limit } from './rate-limit';
export async function sendVisitorCode(env:AppEnv,email:string,ip:string) {
  if(!await visitorRecipientAllowed(env,email))throw new Error('This email is not enabled for visitor testing. Use an approved test address or domain.');
  await limit(env,'send-ip:'+ip,10,3600000);
  const now=Date.now(),generation=token(),otp=code();
  await env.DB.prepare('INSERT INTO visitors(id,email_normalized,created_at,last_verification_requested_at) VALUES (?,?,?,?) ON CONFLICT(email_normalized) DO UPDATE SET last_verification_requested_at=excluded.last_verification_requested_at').bind(crypto.randomUUID(),email,now,now).run();
  const visitor=await env.DB.prepare('SELECT id FROM visitors WHERE email_normalized=?').bind(email).first<{id:string}>();
  if (!visitor) throw new Error('Could not begin verification.');
  const hash=await digest(`${visitor.id}:${generation}:${otp}`,env.OTP_SECRET);
  const reserved=await env.DB.prepare(`INSERT INTO email_challenges(visitor_id,generation,code_digest,expires_at,attempts,consumed_at,last_sent_at,delivery) VALUES (?,?,?,?,0,NULL,?,'pending') ON CONFLICT(visitor_id) DO UPDATE SET generation=excluded.generation,code_digest=excluded.code_digest,expires_at=excluded.expires_at,attempts=0,consumed_at=NULL,last_sent_at=excluded.last_sent_at,delivery='pending' WHERE email_challenges.last_sent_at<=? RETURNING generation`).bind(visitor.id,generation,hash,now+600000,now,now-60000).first();
  if (!reserved) throw new Error('Please wait 60 seconds before requesting another code.');
  try {
    await sendMail(env,email,'Your Rocky Bottom verification code',`Your verification code is ${otp}.\n\nIt expires in 10 minutes. Only the latest code works. If you did not request this, ignore this message.`);
    await env.DB.prepare("UPDATE email_challenges SET delivery='sent' WHERE visitor_id=? AND generation=?").bind(visitor.id,generation).run();
  } catch(error) {
    await env.DB.prepare("UPDATE email_challenges SET delivery='failed' WHERE visitor_id=? AND generation=?").bind(visitor.id,generation).run();
    if(error instanceof RateLimitError) throw error;
    throw new Error('We could not send a code. Please wait a minute and try again.');
  }
}
export async function verifyVisitorCode(env:AppEnv,email:string,entered:string,ip:string):Promise<string|null> {
  await limit(env,'verify-ip:'+ip,30,60000);
  if(!await visitorRecipientAllowed(env,email))return null;
  if (!/^\d{8}$/.test(entered)) return null;
  const now=Date.now();
  const row=await env.DB.prepare(`UPDATE email_challenges SET attempts=attempts+1 WHERE visitor_id=(SELECT id FROM visitors WHERE email_normalized=?) AND attempts<5 AND consumed_at IS NULL AND expires_at>? AND delivery='sent' RETURNING visitor_id,generation,code_digest`).bind(email,now).first<{visitor_id:string;generation:string;code_digest:string}>();
  if (!row || !equal(row.code_digest,await digest(`${row.visitor_id}:${row.generation}:${entered}`,env.OTP_SECRET))) return null;
  const session=token(),sessionHash=await digest(session,env.OTP_SECRET);
  // D1 batch is atomic. Only one session can consume a given generation, even concurrently.
  const results=await env.DB.batch([
    env.DB.prepare(`INSERT INTO visitor_sessions(token_digest,visitor_id,expires_at,challenge_generation) SELECT ?,visitor_id,?,generation FROM email_challenges WHERE visitor_id=? AND generation=? AND consumed_at IS NULL AND expires_at>? AND delivery='sent' ON CONFLICT DO NOTHING`).bind(sessionHash,now+3600000,row.visitor_id,row.generation,now),
    env.DB.prepare('UPDATE email_challenges SET consumed_at=? WHERE visitor_id=? AND generation=? AND EXISTS(SELECT 1 FROM visitor_sessions WHERE token_digest=?)').bind(now,row.visitor_id,row.generation,sessionHash),
    env.DB.prepare('UPDATE visitors SET email_verified_at=? WHERE id=? AND EXISTS(SELECT 1 FROM visitor_sessions WHERE token_digest=?)').bind(now,row.visitor_id,sessionHash),
    env.DB.prepare("INSERT INTO audit_events(id,actor_id,action,subject_id,created_at) SELECT ?,?,'visitor_email_verified',?,? WHERE EXISTS(SELECT 1 FROM visitor_sessions WHERE token_digest=?)").bind(crypto.randomUUID(),row.visitor_id,row.visitor_id,now,sessionHash),
  ]);
  return results[0].meta.changes===1 ? session : null;
}
/** The visitor already controls the address this is emailed to, which is all a verification code proves. */
export async function createSignInLink(env:AppEnv,email:string){
  const value=token(),now=Date.now();
  const saved=await env.DB.prepare('INSERT INTO visitor_sign_in_links(token_digest,visitor_id,created_at,expires_at) SELECT ?,id,?,? FROM visitors WHERE email_normalized=? AND email_verified_at IS NOT NULL').bind(await digest('link:'+value,env.OTP_SECRET),now,now+86400000,email).run();
  if(saved.meta.changes!==1)throw new Error('Verified recipient unavailable');
  return value;
}
/** Trades an unused link for the same one-hour session a code gives. */
export async function useSignInLink(env:AppEnv,value:unknown,ip:string):Promise<string|null> {
  await limit(env,'link-ip:'+ip,30,60000);
  if(typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value))return null;
  const link=await digest('link:'+value,env.OTP_SECRET),now=Date.now();
  const visitor=await env.DB.prepare('SELECT v.email_normalized FROM visitor_sign_in_links l JOIN visitors v ON v.id=l.visitor_id WHERE l.token_digest=? AND l.used_at IS NULL AND l.expires_at>?').bind(link,now).first<{email_normalized:string}>();
  if(!visitor||!await visitorRecipientAllowed(env,visitor.email_normalized))return null;
  const session=token(),sessionHash=await digest(session,env.OTP_SECRET);
  // As with codes, the atomic batch lets only one session use a link, even concurrently.
  const results=await env.DB.batch([
    env.DB.prepare('INSERT INTO visitor_sessions(token_digest,visitor_id,expires_at) SELECT ?,visitor_id,? FROM visitor_sign_in_links WHERE token_digest=? AND used_at IS NULL AND expires_at>?').bind(sessionHash,now+3600000,link,now),
    env.DB.prepare('UPDATE visitor_sign_in_links SET used_at=? WHERE token_digest=? AND EXISTS(SELECT 1 FROM visitor_sessions WHERE token_digest=?)').bind(now,link,sessionHash),
    env.DB.prepare("INSERT INTO audit_events(id,actor_id,action,subject_id,created_at) SELECT ?,visitor_id,'visitor_link_used',visitor_id,? FROM visitor_sessions WHERE token_digest=?").bind(crypto.randomUUID(),now,sessionHash),
  ]);
  return results[0].meta.changes===1?session:null;
}
export function visitorCookie(env:AppEnv,value:string,maxAge=3600) { return `rb-visitor=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${env.APP_ORIGIN.startsWith('https:')?'; Secure':''}`; }
export async function getVisitor(env:AppEnv,request:Request) {
  const value=request.headers.get('cookie')?.split(';').map(s=>s.trim()).find(s=>s.startsWith('rb-visitor='))?.slice(11);
  if (!value || !/^[a-f0-9]{64}$/.test(value)) return null;
  const visitor=await env.DB.prepare('SELECT v.id,v.email_normalized,v.email_verified_at FROM visitors v JOIN visitor_sessions s ON s.visitor_id=v.id WHERE s.token_digest=? AND s.expires_at>? AND s.revoked_at IS NULL').bind(await digest(value,env.OTP_SECRET),Date.now()).first<{id:string;email_normalized:string;email_verified_at:number}>();
  return visitor&&await visitorRecipientAllowed(env,visitor.email_normalized)?visitor:null;
}
