import type {APIRoute} from 'astro';
import {runtime} from '../../../server/runtime';
import {configured,body,json} from '../../../server/env';
import {getOwner} from '../../../server/owner-auth';
import {PunchError,PunchValidationError} from '../../../server/punch-list';
import {ownerReportHistory,punchReportAction} from '../../../server/owner-actions';
import {RateLimitError} from '../../../server/rate-limit';
import {PunchSetupRequired} from '../../../server/punch-schema';
export const prerender=false;
export const GET:APIRoute=async({request})=>{
 const env=runtime();if(!configured(env,request))return json({error:'Reports unavailable.'},503);
 const owner=await getOwner(env,request);if(!owner)return json({error:'Owner sign-in required.'},401);
 try{return json(await ownerReportHistory(env,owner.id));}catch(e){return json({error:e instanceof PunchSetupRequired?e.message:'Report history unavailable.'},503);}
};
export const POST:APIRoute=async({request})=>{
 const env=runtime();if(!configured(env,request))return json({error:'Reports unavailable.'},503);
 try{
  const input=await body(request,env,16384),owner=await getOwner(env,request);if(!owner)return json({error:'Owner sign-in required.'},401);
  return json(await punchReportAction(env,owner.id,input));
 }catch(e){if(e instanceof PunchSetupRequired)return json({error:e.message,code:'PUNCH_SETUP_REQUIRED'},503);if(e instanceof RateLimitError)return json({error:e.message},429);if(e instanceof PunchValidationError)return json({error:e.message},400);if(e instanceof PunchError)return json({error:e.message},409);if(e instanceof Error&&/^(Invalid |Request too large)/.test(e.message))return json({error:'Invalid request.'},400);return json({error:'Unable to confirm report action. Retry the same report or check history; do not create a duplicate.'},503);}
};
