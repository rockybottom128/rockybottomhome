import type {APIRoute} from 'astro';
import {runtime} from '../../../server/runtime';
import {configured,json} from '../../../server/env';
import {connectorEnabled,resourceMetadata} from '../../../server/claude-connections';
export const prerender=false;
// Claude asks for the address-specific document first, then the general one.
export const GET:APIRoute=async({request,params})=>{
 const env=runtime();if(!configured(env,request)||!connectorEnabled(env)||![undefined,'mcp'].includes(params.path))return json({error:'Not found.'},404);
 return json(resourceMetadata(env));
};
