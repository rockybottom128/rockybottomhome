import type {APIRoute} from 'astro';
import {runtime} from '../../../server/runtime';
import {configured,body,json} from '../../../server/env';
import {getOwner} from '../../../server/owner-auth';
import {limit,RateLimitError} from '../../../server/rate-limit';
import {ConnectError} from '../../../server/claude-clients';
import {approveConnection,connectorEnabled,readApprovalRequest,removeConnection,ReturnToClient} from '../../../server/claude-connections';
export const prerender=false;
export const POST:APIRoute=async({request})=>{
 const env=runtime();if(!configured(env,request))return json({error:'Owner service is not configured.'},503);
 let input:Record<string,unknown>;
 try{input=await body(request,env,16384);}catch{return json({error:'Invalid request.'},400);}
 const owner=await getOwner(env,request);if(!owner)return json({error:'Active owner sign-in required.'},401);
 try{
  // Removal works even while the connector is switched off.
  if(input.action==='remove'){await removeConnection(env,owner.id,input.id);return json({ok:true});}
  if(input.action!=='approve'||typeof input.request!=='string'||!connectorEnabled(env))return json({error:'Invalid request.'},400);
  await limit(env,'claude-approve:'+owner.id,10,600000);
  return json({location:await approveConnection(env,owner.id,await readApprovalRequest(env,new URLSearchParams(input.request)))});
 }catch(error){
  if(error instanceof ConnectError)return json({error:error.message},400);
  if(error instanceof ReturnToClient)return json({location:error.location});
  if(error instanceof RateLimitError)return json({error:'Too many connection attempts. Wait a few minutes and try again.'},429,{'Retry-After':String(error.retryAfter)});
  return json({error:'Unable to confirm this change. Refresh the page to check before trying again.'},503);
 }
};
