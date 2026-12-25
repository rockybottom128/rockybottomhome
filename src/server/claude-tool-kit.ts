import type {AppEnv} from './env.ts';
import type {ConnectedOwner} from './claude-connections.ts';
import {ConversationConflict} from './conversations.ts';
import {PunchError} from './punch-list.ts';
import {PunchSetupRequired} from './punch-schema.ts';
import {RecoveryConflict,RecoveryValidation} from './email-recovery.ts';
import {CalendarConflict} from './availability.ts';
import {BookingConflict} from './bookings.ts';
import {AllowlistConflict} from './visitor-allowlist.ts';
import {RateLimitError} from './rate-limit.ts';
// Shared by the tools that read and the tools that change things.
export type Args=Record<string,string|boolean|number|string[]|Record<string,unknown>|undefined>;
export type Context={env:AppEnv;owner:ConnectedOwner};
export type Field={type:'string'|'boolean'|'integer'|'array'|'object';description:string;enum?:string[];maxLength?:number;items?:{type:'string';maxLength:number};maxItems?:number};
/** changes: needs the permission to change things. */
export type Tool={name:string;title:string;description:string;changes?:{destructive?:boolean;outside?:boolean;preview?:boolean};fields:Record<string,Field>;required?:string[];run:(context:Context,args:Args)=>Promise<Record<string,unknown>>};
/** A refusal Claude can act on. Its text is sent to Claude. */
export class ToolError extends Error {}

export const text=(description:string,options?:string[],maxLength?:number):Field=>({type:'string',description,...(options?{enum:options}:{}),...(maxLength?{maxLength}:{})});
export const flag=(description:string):Field=>({type:'boolean',description});
const clock=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',weekday:'short',year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
export const eastern=(time:number|null|undefined)=>typeof time==='number'?clock.format(time)+' Eastern':null;
export const actor=(owner:ConnectedOwner)=>({role:'owner' as const,id:owner.ownerId});
export const weekdays=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const emailState:Record<string,string>={sent:'accepted by the email service, inbox delivery not confirmed',pending:'not sent yet',failed:'not sent',sending:'sending or outcome unknown',uncertain:'outcome unknown',canceled:'superseded'};
export const describeEmail=(status:string)=>emailState[status]??status;
/** License details stay in the dashboard; only these profile fields reach Claude. */
export function visitor(email:string,snapshot:string|null){
 let profile:Record<string,unknown>={};
 try{profile=JSON.parse(snapshot??'{}')??{};}catch{/* Older requests have no saved profile. */}
 return {email,name:profile.display_name||null,role:profile.role||null,brokerage:profile.brokerage||null};
}

/** Refusals written for people. They mean nothing was changed. Anything else is unexpected and stays vague. */
const refusals=[ToolError,ConversationConflict,PunchError,PunchSetupRequired,RecoveryConflict,RecoveryValidation,CalendarConflict,BookingConflict,AllowlistConflict,RateLimitError];
export function refusalText(error:unknown):string|null {
 if(!(error instanceof Error))return null;
 if(refusals.some(type=>error instanceof type))return error.message;
 return error.constructor===Error&&/^(Enter |Choose |Use quarter-hour |Remove the entry |That domain |Invalid (message|conversation|subject|visitor|retry|period|calendar|booking|allowlist|email)\b)/.test(error.message)?error.message:null;
}

/** Check arguments against the tool's own fields. Some clients send every value as text. */
export function readArguments(tool:Pick<Tool,'fields'|'required'>,input:unknown):Args {
 if(input===undefined||input===null)input={};
 if(typeof input!=='object'||Array.isArray(input))throw new ToolError('Arguments must be an object.');
 const args:Args={},names=Object.keys(tool.fields);
 for(const [name,raw] of Object.entries(input as Record<string,unknown>)){
  if(!Object.hasOwn(tool.fields,name))throw new ToolError(names.length?`Unknown argument. This tool takes: ${names.join(', ')}.`:'This tool takes no arguments.');
  if(raw===null)continue;
  const field=tool.fields[name];
  let value:unknown=raw;
  if(field.type==='boolean'&&(raw==='true'||raw==='false'))value=raw==='true';
  if(field.type==='integer'&&typeof raw==='string'&&/^\d{1,9}$/.test(raw))value=Number(raw);
  if(field.type==='object'&&typeof raw==='string')try{value=JSON.parse(raw);}catch{/* Refused below. */}
  if(field.type==='object'){
   if(!value||typeof value!=='object'||Array.isArray(value))throw new ToolError(`${name} must be an object.`);
   args[name]=value as Record<string,unknown>;continue;
  }
  if(field.type==='array'){
   if(!Array.isArray(value))value=[value];
   const list=value as unknown[];
   if(!list.length||list.length>(field.maxItems??25)||list.some(v=>typeof v!=='string'||!v.trim()||v.length>(field.items?.maxLength??600)))throw new ToolError(`${name} must be a list of 1 to ${field.maxItems??25} texts, each up to ${field.items?.maxLength??600} characters.`);
   args[name]=list as string[];continue;
  }
  if(field.type==='integer'?!Number.isSafeInteger(value):typeof value!==field.type)throw new ToolError(`${name} must be ${field.type==='integer'?'a whole number':field.type==='boolean'?'true or false':'text'}.`);
  if(typeof value==='string'&&(!value||value.length>(field.maxLength??600)))throw new ToolError(`${name} is empty or longer than ${field.maxLength??600} characters.`);
  if(field.enum&&!field.enum.includes(String(value)))throw new ToolError(`${name} must be one of: ${field.enum.join(', ')}.`);
  args[name]=value as string|boolean|number;
 }
 for(const name of tool.required??[])if(args[name]===undefined)throw new ToolError(`${name} is required.`);
 return args;
}
