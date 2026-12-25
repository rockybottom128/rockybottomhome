import {json,noStore,type AppEnv} from './env.ts';
import {limit,RateLimitError} from './rate-limit.ts';
import {connectedOwner,readScope,writeScope,type ConnectedOwner} from './claude-connections.ts';
import {readArguments,refusalText,type Tool} from './claude-tool-kit.ts';
import {instructions,mayUse,toolList,tools} from './claude-tools.ts';
import {ChangeUnclear} from './claude-changes.ts';
// The MCP endpoint: plain JSON answers to POST, with no session and no streaming.
// 2026-07-28 describes itself on every request; earlier versions start with initialize.
const modern='2026-07-28',legacy=['2025-11-25','2025-06-18'],supported=[modern,...legacy];
const serverInfo={name:'rocky-bottom-owner-dashboard',title:'Rocky Bottom owner dashboard',version:'1.1.0'};
const versionKey='io.modelcontextprotocol/protocolVersion';
const maxBytes=65536;
type Id=string|number|null;
type Message={id?:Id;method:string;params:Record<string,unknown>};
const failure=(id:Id,code:number,message:string,status=200,data?:unknown)=>json({jsonrpc:'2.0',id,error:{code,message,...(data===undefined?{}:{data})}},status);
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);

async function readText(request:Request){
 const reader=request.body?.getReader();if(!reader)return '';
 const decoder=new TextDecoder();let text='',length=0;
 while(true){
  const {done,value}=await reader.read();if(done)return text+decoder.decode();
  length+=value.length;if(length>maxBytes){void reader.cancel().catch(()=>{});return null;}
  text+=decoder.decode(value,{stream:true});
 }
}
function headerText(value:string|null){
 const encoded=value===null?null:/^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/.exec(value);
 if(!encoded)return value;
 try{return new TextDecoder().decode(Uint8Array.from(atob(encoded[1]),c=>c.charCodeAt(0)));}catch{return null;}
}
async function callTool(env:AppEnv,owner:ConnectedOwner,tool:Tool,params:Record<string,unknown>){
 const result=(value:string,isError=false)=>({content:[{type:'text',text:value}],isError});
 try{return result(JSON.stringify(await tool.run({env,owner},readArguments(tool,params.arguments))));}
 catch(error){
  const refusal=refusalText(error);
  if(refusal!==null)return result(refusal,true);
  // Name the tool and error type only: messages could carry visitor details.
  const cause=error instanceof ChangeUnclear?error.cause:error;
  console.error('Claude tool failed',tool.name,cause instanceof Error?cause.name:'unknown');
  return result(error instanceof ChangeUnclear?error.message:'Something went wrong on the server. Try again, or use the dashboard.',true);
 }
}
const challenge=(env:AppEnv,error:string)=>({'WWW-Authenticate':`Bearer ${error?`error="${error}", `:''}resource_metadata="${env.APP_ORIGIN}/.well-known/oauth-protected-resource/mcp", scope="${readScope} ${writeScope}"`});
export async function handleMcp(env:AppEnv,request:Request):Promise<Response> {
 if(request.method!=='POST')return new Response(null,{status:405,headers:{...noStore,Allow:'POST'}});
 const origin=request.headers.get('origin');
 if(origin!==null&&origin!==env.APP_ORIGIN&&origin!=='https://claude.ai')return failure(null,-32600,'Origin not allowed',403);
 const owner=await connectedOwner(env,request);
 if(!owner||!owner.scopes.includes(readScope)){
  return json({error:'invalid_token',error_description:'Connect Claude to the owner dashboard first.'},401,challenge(env,request.headers.has('authorization')?'invalid_token':''));
 }
 try{await limit(env,'claude-mcp:'+owner.connectionId,120,60000);}
 catch(error){
  if(!(error instanceof RateLimitError))throw error;
  return json({jsonrpc:'2.0',id:null,error:{code:-32000,message:'Too many requests. Wait a minute and try again.'}},429,{'Retry-After':String(error.retryAfter)});
 }
 const text=await readText(request);
 if(text===null)return failure(null,-32600,'Request too large',413);
 let parsed:unknown;try{parsed=JSON.parse(text);}catch{return failure(null,-32700,'Parse error',400);}
 if(!object(parsed)||parsed.jsonrpc!=='2.0'||typeof parsed.method!=='string'||(parsed.params!==undefined&&!object(parsed.params))||(parsed.id!==undefined&&typeof parsed.id!=='string'&&typeof parsed.id!=='number'))return failure(null,-32600,'Invalid request',400);
 // Notifications need no answer, and none of them changes anything here.
 if(parsed.id===undefined)return new Response(null,{status:202,headers:noStore});
 return answer(env,owner,request.headers,{id:parsed.id as Id,method:parsed.method,params:(parsed.params??{}) as Record<string,unknown>});
}
async function answer(env:AppEnv,owner:ConnectedOwner,headers:Headers,{id=null,method,params}:Message){
 const header=headers.get('mcp-protocol-version'),meta=object(params._meta)?params._meta[versionKey]:undefined;
 const requested=meta??header;
 if(requested!==null&&requested!==undefined&&!supported.includes(String(requested)))return failure(id,-32022,'Unsupported protocol version',400,{supported,requested});
 const isModern=requested===modern;
 if(isModern){
  const mismatch=header!==modern||meta!==modern?'MCP-Protocol-Version':headers.get('mcp-method')!==method?'Mcp-Method':method==='tools/call'&&headerText(headers.get('mcp-name'))!==params.name?'Mcp-Name':null;
  if(mismatch)return failure(id,-32020,`Header mismatch: ${mismatch} is missing or does not match the request body`,400);
 }
 const success=(result:Record<string,unknown>,cache=false)=>json({jsonrpc:'2.0',id,result:isModern?{...result,resultType:'complete',...(cache?{ttlMs:300000,cacheScope:'private'}:{}),_meta:{'io.modelcontextprotocol/serverInfo':serverInfo}}:result});
 if(isModern&&method==='server/discover')return success({supportedVersions:supported,capabilities:{tools:{}},instructions:instructions(owner)},true);
 if(!isModern&&method==='initialize'){
  const version=legacy.includes(String(params.protocolVersion))?params.protocolVersion:legacy[0];
  return success({protocolVersion:version,capabilities:{tools:{}},serverInfo,instructions:instructions(owner)});
 }
 if(!isModern&&method==='ping')return success({});
 if(method==='tools/list')return success({tools:toolList(owner)},true);
 if(method==='tools/call'){
  const tool=tools.find(t=>t.name===params.name);
  if(!tool)return failure(id,-32602,'Unknown tool',isModern?400:200);
  // The standard way to ask Claude to have the owner approve more.
  if(!mayUse(owner,tool))return json({jsonrpc:'2.0',id,error:{code:-32000,message:'This connection can only read. The owner needs to connect Claude again and approve changes.'}},403,challenge(env,'insufficient_scope'));
  return success(await callTool(env,owner,tool,params));
 }
 return failure(id,-32601,'Method not found',isModern?404:200);
}
