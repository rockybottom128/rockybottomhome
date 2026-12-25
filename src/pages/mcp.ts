import type {APIRoute} from 'astro';
import {runtime} from '../server/runtime';
import {configured,json} from '../server/env';
import {connectorEnabled} from '../server/claude-connections';
import {handleMcp} from '../server/claude-mcp';
export const prerender=false;
export const ALL:APIRoute=async({request})=>{
 const env=runtime();if(!configured(env,request)||!connectorEnabled(env))return json({error:'Not found.'},404);
 try{return await handleMcp(env,request);}
 catch(error){console.error('Claude request failed',error instanceof Error?error.name:'unknown');return json({jsonrpc:'2.0',id:null,error:{code:-32603,message:'Something went wrong on the server.'}},500);}
};
