import {chatRows} from './build-data.ts';
import {createDraftRuntime} from './chatgpt-runtime.ts';
import {draftUrl,matchDraft} from './chatgpt.ts';
import type {Factory} from '../core/registry.ts';

const base='https://chatgpt.com/cdn/assets/startup-v2/optimized/assets/';
function rule(timer:string,draft:string,col:number,first:number,other:string,nested:boolean,
  scheduler=':349:37366',update=':349:37181',writer=':24:8683') {
  const script=base+'878089.'+timer+'.js';
  const source=base+'264022.'+draft+'.js:13:';
  return {assetBase:base,scheduler:script+scheduler,update:script+update,
    draft:source+col,callers:[source+first,base+'405789.'+other],
    callback:'()=>{k(e,o)}',writer:script+writer,nested};
}
export const liveRules=chatRows.map(row=>rule(...row));
export const currentDraft=liveRules[0]!;

// A document can only run one reviewed build. Each caller may schedule once
// per native edit event. Keep event identity weak, never keep the edit text.
export function draftLanes(rules=liveRules) {
  let pinned:typeof currentDraft|undefined;
  // The reviewed ProseMirror dispatch is nested inside the first caller's
  // trusted input. Never treat a standalone custom event as an edit.
  let outer:WeakRef<Event>|undefined;
  const edits=new WeakMap<Event,number>();
  function match(stack:string,fn:string,event=window.event){
    let rule:typeof currentDraft|undefined, lane=-1;
    const result=matchDraft(stack,fn,rules,undefined,(r,i)=>{rule=r as typeof currentDraft;lane=i});
    if(result!==true)return result;
    if(lane===1 && rule?.nested && event?.type==='prosemirrorDispatchTransaction'){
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
  }
  match.writer=()=>pinned!.writer;
  return match;
}

// This build performs asynchronous read-modify-write. Only the matching
// success handler can satisfy liveness. Do not classify it as a direct receipt.
export function activity(writer:()=>string) {
  // Only a fully drained group satisfies liveness. No FIFO attribution.
  let outstanding=0, reserved=0;
  const observed=new WeakSet<IDBRequest>();
  const transactions=new WeakSet<IDBTransaction>();
  return {
    idle:()=>!outstanding,
    invoke(call:()=>unknown,run:number,fail:()=>void) {
      if(outstanding>=16){fail();call();return;}
      outstanding++;
      call();
    },
    observe(request:IDBRequest) {
      const tx=request.transaction;
      if(reserved>=outstanding || !tx || transactions.has(tx))return;
      const event=window.event;
      if(event?.isTrusted && event.type==='success' && event.target instanceof IDBRequest &&
        event.target.transaction===tx &&
        new Error().stack?.includes(writer())){
        transactions.add(tx);
        observed.add(request);
        reserved++;
      }
    },
    take(request:IDBRequest) {
      if(!observed.delete(request))return;
      reserved--;
      if(!--outstanding)return {observed:true as const};
    }
  };
}

export const createLiveChat:Factory=(stats,hooks,now)=>{
  const lanes=draftLanes();
  const links=activity(lanes.writer);
  const runtime=createDraftRuntime(stats,hooks,now,draftUrl,
    lanes,undefined,links,hooks.gate?.maximum);
  // Only a drained adaptive session can contribute to aggregate comparisons.
  // Never treat asynchronous liveness as a receipt for an individual edit.
  const gate: (typeof hooks.gate & {samples?:number}) | undefined=hooks.gate;
  return {...runtime,comparable:()=>gate?.samples===stats.pilot.writes && !stats.pilot.pending && links.idle()};
};
