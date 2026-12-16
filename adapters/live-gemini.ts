import {createScheduler} from '../optimizers/scheduler.ts';
import type {Factory} from '../core/registry.ts';

export const geminiRule={
  assetBase:'https://gemini.gstatic.com/',scheduler:'Rvf:4742:233',update:'awf:4750:77',
  draft:'Object.next:4752:202',callers:['2762595136'],callback:'()=>{a.oa=void 0;Mvf(a)}'
};
export function geminiTimer(stack:string,fn:string) {
  if(fn!=='()=>{a.oa=void 0;Mvf(a)}')return false;
  const frames=stack.split('\n');
  const index=frames.findIndex(f=>f.includes('at Rvf (https://gemini.gstatic.com/') && f.endsWith(':4742:233)'));
  if(index<0)return 'assets';
  const src=frames[index]!.split('(')[1]!.slice(0,-10);
  let hash=2166136261;
  for(const c of new URL(src).pathname)hash=Math.imul(hash^c.charCodeAt(0),16777619)>>>0;
  if(hash!==2762595136)return 'assets';
  return frames[index+1]?.endsWith('at awf ('+src+':4750:77)') &&
    frames[index+2]?.endsWith('at Object.next ('+src+':4752:202)') ? true : 'scheduler';
}
export const createLiveGemini:Factory=(stats,hooks,now)=>{
  let owner:string|undefined;
  const runtime=createScheduler(stats,hooks,now,{
    route:location.href,matchTimer:geminiTimer,nativeMs:300,delayMs:900,webKey:key=>{
    if(typeof key!=='string'||!/^gemini_chat_drafts_\d+$/.test(key))return false;
    owner??=key;
    if(key!==owner){runtime.pause('reset');return false;}
    return true;
  }});
  return runtime;
};
