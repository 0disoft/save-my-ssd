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
export const currentDraft=rule('1e32d88eec','ad2cfe04b9',234849,88072,'ccc43a98df.js:6:60211',false);
export const liveRules=[currentDraft,
  rule('1e32d88eec','809bd22e0a',235182,88405,'882e292ae8.js:6:60211',true),
  rule('e29f8cac30','3e6264009c',234535,86752,'62ca61f6de.js:6:60018',true),
  rule('595cbd76de','a242c2b791',239403,88227,'33aff8c175.js:6:59940',true,':346:37342',':346:37157',':21:8683')
];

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
  const runtime=createDraftRuntime(stats,hooks,now,draftUrl,
    lanes,undefined,activity(lanes.writer),hooks.gate?.maximum);
  return {...runtime,comparable:()=>false};
};
