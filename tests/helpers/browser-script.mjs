// Run a browser script against small fakes. Only the DOM features the scripts
// under test use are modeled; the script source itself is unmodified.
import ts from 'typescript';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {pathToFileURL} from 'node:url';
export class FakeElement extends EventTarget{
 constructor(){super();Object.assign(this,{textContent:'',value:'',checked:false,hidden:false,disabled:false,dataset:{},attributes:{},children:[],found:{}});
  const names=new Set();this.classList={add:n=>{names.add(n);},remove:n=>{names.delete(n);},contains:n=>names.has(n),toggle:(n,on=!names.has(n))=>{if(on)names.add(n);else names.delete(n);return on;}};}
 setAttribute(name,value){this.attributes[name]=value;}
 getAttribute(name){return this.attributes[name]??null;}
 removeAttribute(name){delete this.attributes[name];}
 appendChild(child){this.children.push(child);return child;}
 replaceChildren(...children){this.children=children;}
 querySelector(selector){return this.found[selector]??=new FakeElement();}
 querySelectorAll(){return [];}
 closest(selector){return this.found[selector]??null;}
 focus(){this.focused=true;}
 scrollIntoView(){}
}
/** Import a script and its local modules fresh, with the given browser globals. */
export async function runScript(files,globals){
 const dir=mkdtempSync(join(tmpdir(),'rb-script-')),before=new Map();
 for(const [name,value] of Object.entries(globals)){before.set(name,Object.getOwnPropertyDescriptor(globalThis,name));Object.defineProperty(globalThis,name,{value,configurable:true,writable:true});}
 const restore=()=>{for(const [name,descriptor] of before)if(descriptor)Object.defineProperty(globalThis,name,descriptor);else delete globalThis[name];};
 try{
  const out=file=>basename(file).replace(/\.ts$/,'')+'.mjs';
  for(const file of files){
   const source=readFileSync(file,'utf8').replace(/from '(\.[^']+)'/g,(_,path)=>`from './${out(path)}'`);
   writeFileSync(join(dir,out(file)),ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText);
  }
  await import(pathToFileURL(join(dir,out(files[0]))));
 }catch(error){restore();throw error;}finally{rmSync(dir,{recursive:true,force:true});}
 return restore;
}
export const settle=async()=>{for(let i=0;i<5;i++)await new Promise(r=>setImmediate(r));};
