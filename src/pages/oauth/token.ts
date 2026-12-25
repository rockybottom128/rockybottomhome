import type {APIRoute} from 'astro';
import {runtime} from '../../server/runtime';
import {configured,json} from '../../server/env';
import {limit,RateLimitError} from '../../server/rate-limit';
import {connectorEnabled,exchangeToken,TokenError} from '../../server/claude-connections';
export const prerender=false;
/** Claude's server posts a form here, with no browser, cookie or Origin header. */
export const POST:APIRoute=async({request})=>{
 const env=runtime();if(!configured(env,request)||!connectorEnabled(env))return json({error:'Not found.'},404);
 try{
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/x-www-form-urlencoded')||Number(request.headers.get('content-length')??0)>8192)throw new TokenError('invalid_request');
  await limit(env,'claude-token-ip:'+(request.headers.get('cf-connecting-ip')??'local'),60,60000);
  const form=await request.text();if(form.length>8192)throw new TokenError('invalid_request');
  return json(await exchangeToken(env,new URLSearchParams(form)),200,{Pragma:'no-cache'});
 }catch(error){
  if(error instanceof TokenError)return json({error:error.code},400);
  if(error instanceof RateLimitError)return json({error:'temporarily_unavailable'},429,{'Retry-After':String(error.retryAfter)});
  console.error('Claude token request failed',error instanceof Error?error.name:'unknown');
  return json({error:'server_error'},500);
 }
};
