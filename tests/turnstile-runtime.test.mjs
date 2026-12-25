import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {Miniflare,Response,convertV4MiniflareOptions} from 'miniflare';

// Node accepts fetch options that the deployed Workers runtime refuses, so this
// check runs in workerd with the production compatibility settings. Only
// Cloudflare's answer is faked; no request leaves the machine.
test('visitor challenge reaches the provider from the production Workers runtime',async t=>{
  const config=JSON.parse(readFileSync(new URL('../wrangler.production.json',import.meta.url),'utf8'));
  const source=name=>({type:'ESModule',path:name+'.ts',contents:ts.transpileModule(readFileSync(new URL(`../src/server/${name}.ts`,import.meta.url),'utf8'),
    {compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText});
  const worker=`import {verifyVisitorChallenge} from './turnstile.ts';
    export default {async fetch(request,env){
      const DB={prepare:()=>({bind:()=>({first:async()=>({key:'claimed'})})})};
      try{await verifyVisitorChallenge({...env,DB},'fictional-proof','192.0.2.1');return new Response('verified');}
      catch(error){return new Response(error.message,{status:error.status??500});}
    }};`;
  let provider;const calls=[];
  const mf=new Miniflare(convertV4MiniflareOptions({
    modules:[{type:'ESModule',path:'worker.mjs',contents:worker},source('turnstile'),source('crypto')],
    compatibilityDate:config.compatibility_date,compatibilityFlags:config.compatibility_flags,
    bindings:{APP_ORIGIN:config.vars.APP_ORIGIN,TURNSTILE_SITE_KEY:'fictional-site-key-for-unit-tests',TURNSTILE_SECRET_KEY:'fictional-secret-key-for-unit-tests',OTP_SECRET:'fictional-otp-secret-for-unit-tests'},
    outboundService:async request=>{calls.push(request.url);return provider();},
  }));
  t.after(()=>mf.dispose());
  const verify=()=>mf.dispatchFetch('http://localhost/');

  provider=()=>Response.json({success:true,hostname:new URL(config.vars.APP_ORIGIN).hostname,action:'visitor_email',challenge_ts:new Date().toISOString()});
  const accepted=await verify();
  assert.equal(await accepted.text(),'verified');
  assert.deepEqual(calls,['https://challenges.cloudflare.com/turnstile/v0/siteverify']);

  // The secret must not follow a redirect, and a redirect is not a pass.
  calls.length=0;provider=()=>new Response(null,{status:307,headers:{location:'https://redirected.example/'}});
  const redirected=await verify();
  assert.equal(redirected.status,503);await redirected.text();
  assert.equal(calls.length,1);
});
