import {createDraftRuntime} from './chatgpt-runtime.ts';
import {draftUrl,matchDraft} from './chatgpt.ts';
import type {Factory} from '../core/registry.ts';

const base='https://chatgpt.com/cdn/assets/startup-v2/optimized/assets/';
export const currentDraft={
  assetBase:base,scheduler:base+'878089.1e32d88eec.js:349:37366',
  update:base+'878089.1e32d88eec.js:349:37181',
  draft:base+'264022.ad2cfe04b9.js:13:234849',
  callers:[base+'264022.ad2cfe04b9.js:13:88072',base+'405789.ccc43a98df.js:6:60211'],
  callback:'()=>{k(e,o)}'
};

export const liveRules=[currentDraft,{
  ...currentDraft,
  draft:base+'264022.809bd22e0a.js:13:235182',
  callers:[base+'264022.809bd22e0a.js:13:88405',base+'405789.882e292ae8.js:6:60211'],
}];

// A document can only run one reviewed build. Each caller may schedule once
// per native edit event. Keep event identity weak, never keep the edit text.
export function draftLanes(rules=liveRules) {
  let pinned:typeof currentDraft|undefined;
  // The reviewed ProseMirror dispatch is nested inside the first caller's
  // trusted input. Never treat a standalone custom event as an edit.
  let outer:WeakRef<Event>|undefined;
  const edits=new WeakMap<Event,number>();
  return (stack:string,fn:string,event=window.event)=>{
    let rule:typeof currentDraft|undefined, lane=-1;
    const result=matchDraft(stack,fn,rules,(frame,pos)=>{
      if(!frame?.endsWith('('+pos+')'))return false;
      const found=rules.find(r=>r.callers.includes(pos));
      if(found){rule=found;lane=found.callers.indexOf(pos);}
      return true;
    });
    if(result!==true)return result;
    if(lane===1 && rule===liveRules[1] && event?.type==='prosemirrorDispatchTransaction'){
      event=outer?.deref();
      if(event?.eventPhase!==1 || event.target!==document.activeElement)return false;
    }
    if(!event?.isTrusted || !['beforeinput','input'].includes(event.type))return false;
    if(!rule || lane<0)return 'scheduler';
    if(pinned && pinned!==rule)return 'assets';
    pinned=rule;
    const prior=edits.get(event)??0;
    if(prior & (1<<lane))return 'scheduler';
    if(lane===0 && event.type==='input')outer=new WeakRef(event);
    edits.set(event,prior | (1<<lane));
    return true;
  };
}

// This build performs asynchronous read-modify-write. Only the matching
// success handler can satisfy liveness. Do not classify it as a direct receipt.
export function activity() {
  const queue:number[]=[];
  const observed=new WeakMap<IDBRequest,number>();
  return {
    invoke(call:()=>unknown,run:number,fail:()=>void) {
      if(queue.length>=16){fail();call();return;}
      queue.push(run);
      call();
    },
    observe(request:IDBRequest) {
      if(!queue.length)return;
      const event=window.event;
      if(event?.isTrusted && event.type==='success' && event.target instanceof IDBRequest &&
        event.target.transaction===request.transaction &&
        new Error().stack?.includes(base+'878089.1e32d88eec.js:24:8683'))
        observed.set(request,queue.shift()!);
    },
    take(request:IDBRequest) {const run=observed.get(request);observed.delete(request);return run ? {run,observed:true} : undefined;}
  };
}

export const createLiveChat:Factory=(stats,hooks,now)=>{
  const runtime=createDraftRuntime(stats,hooks,now,draftUrl,
    draftLanes(),undefined,activity());
  return {...runtime,comparable:()=>false};
};
