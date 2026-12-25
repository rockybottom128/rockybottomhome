import type {APIRoute} from 'astro';
import {runtime} from '../../server/runtime';
import {configured,json} from '../../server/env';
import {connectorEnabled,serverMetadata} from '../../server/claude-connections';
export const prerender=false;
export const GET:APIRoute=async({request})=>{
 const env=runtime();if(!configured(env,request)||!connectorEnabled(env))return json({error:'Not found.'},404);
 return json(serverMetadata(env));
};
