import {createScheduler} from '../optimizers/scheduler.ts';
import type {Factory} from '../core/registry.ts';

export const geminiContract={
  storage:'localStorage',completion:'return',reset:['clear','delete'],
  nativeDelayMs:300,allowedDelaysMs:[600,900],minimumWriteBytes:4096,maximumExtraDelayMs:3000,
  // Synchronous strings normally have known sizes. Require stronger evidence
  // for unknown ones and leave the pressure window sooner.
  pressure:[2400,8,12,6000],
  dependencies:['adapters/preview-route.ts','adapters/live-gemini.ts'],
} as const;
export const geminiRule={
  assetBase:'https://gemini.gstatic.com/',scheduler:'Rvf:4742:233',update:'awf:4750:77',
  draft:'Object.next:4752:202',callers:['2762595136'],callback:'()=>{a.oa=void 0;Mvf(a)}'
};

// The signature contains only a path digest and frame labels. Never keep a script URL.
export function matchGemini(stack:string,fn:string,rule:typeof geminiRule,gecko=false) {
  if(fn!==rule.callback)return false;
  const frames=stack.split('\n').map(f=>f.trim());
  const frame=(label:string,src:string)=>{
    const at=label.indexOf(':');
    return (gecko? '':'at ')+label.slice(0,at)+(gecko?'@':' (')+src+label.slice(at)+(gecko?'':')');
  };
  const prefix=frame(rule.scheduler,'|').split('|')[0]!;
  const suffix=frame(rule.scheduler,'|').split('|')[1]!;
  const index=frames.findIndex(f=>f.startsWith(prefix+rule.assetBase) && f.endsWith(suffix));
  if(index<0)return 'assets';
  const src=frames[index]!.slice(prefix.length,-suffix.length);
  if(!URL.canParse(src))return 'assets';
  const url=new URL(src);
  if(url.origin+'/'!==rule.assetBase || url.href!==src || url.hash)return 'assets';
  let hash=2166136261;
  for(const c of url.pathname)hash=Math.imul(hash^c.charCodeAt(0),16777619)>>>0;
  if(!rule.callers.includes(String(hash)))return 'assets';
  return frames[index+1]===frame(rule.update,src) && frames[index+2]===frame(rule.draft,src)
    ? true : 'scheduler';
}
export function geminiTimer(stack:string,fn:string){
  return matchGemini(stack,fn,geminiRule);
}

export function draftOwner(reset:()=>void){
  let owner:string|undefined;
  return (key:unknown)=>{
    if(typeof key!=='string'||!key.startsWith('gemini_chat_drafts_'))return false;
    if(!/^gemini_chat_drafts_\d{1,32}$/.test(key) || owner && key!==owner){
      reset();
      return false;
    }
    owner=key;
    return true;
  };
}
export function geminiFactory(matchTimer:typeof geminiTimer):Factory{
  return (stats,hooks,now)=>{
    const runtime=createScheduler(stats,hooks,now,{
      route:location.href,matchTimer,nativeMs:geminiContract.nativeDelayMs,
      delayMs:geminiContract.allowedDelaysMs[1],webKey:draftOwner(()=>runtime.pause('reset'))
    });
    return runtime;
  };
}
export const createLiveGemini=geminiFactory(geminiTimer);
