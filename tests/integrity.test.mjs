import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {build} from 'rolldown';
import {activity} from '../adapters/live-chat.ts';
import {receipts} from '../optimizers/receipts.ts';

test('async writer activity drains as a group without assigning a run',()=>{
  class IDBRequest {}
  const window={};
  const track=runInNewContext('('+activity+')', {IDBRequest,window})(()=> 'writerFrame');
  const transactions=[{},{}];
  function writerFrame(i,valid=true){
    const transaction=transactions[i];
    const target=Object.assign(new IDBRequest(),{transaction});
    window.event={type:'success',isTrusted:valid,target};
    const request={transaction};
    track.observe(request);
    return request;
  }
  const old=writerFrame(0);
  for(const run of [1,2])track.invoke(()=>{},run,assert.fail);
  const bad=writerFrame(0,false), a=writerFrame(0), duplicate=writerFrame(0), b=writerFrame(1);
  for(const r of [old,bad,duplicate,b,b])assert.equal(track.take(r),undefined);
  const result=track.take(a);
  assert.equal(result.observed,true);
  assert.ok(!('run' in result));
  assert.equal(track.take(a),undefined);
});

test('explicit receipts reject re-observation after consumption or early settlement',async()=>{
  const r=receipts(), request={};
  let failures=0;
  const claim=async run=>{
    r.invoke(async()=>{r.observe(request);return request},run,()=>failures++);
    await Promise.resolve();
  };
  await claim(1);
  assert.equal(r.take(request).run,1);
  await claim(2);
  assert.equal(r.take(request),undefined);
  const early={};
  r.invoke(async()=>{r.observe(early);r.take(early);return early},3,()=>failures++);
  await Promise.resolve();
  assert.equal(failures,2);
});

// Use the real scheduler with a virtual clock. The test owns all timers and
// can deliberately deliver a cancelled callback after its numeric ID is reused.
test('10,000 seeded races preserve timer and transaction ownership',async()=>{
  const {output}=await build({input:'optimizers/scheduler.ts',write:false,tsconfig:false,
    transform:{define:{__HAS_PAIRS__:'true'}},output:{format:'iife',name:'scheduler'}});
  let seed=0x164;
  const random=n=>(seed=(Math.imul(seed,1664525)+1013904223)>>>0) / 4294967296*n | 0;
  const callbacks=new Map(), events={};
  let time=0, id=0;
  class Box {isConnected=true;isContentEditable=true;getAttribute(){return 'textbox'}}
  const box=new Box();
  const window={
    setTimeout(fn,delay){callbacks.set(++id,{fn,at:time+delay});return id},
    clearTimeout(i){callbacks.delete(i)},
    addEventListener(name,fn){events[name]=fn},navigation:{addEventListener(){}}
  };
  const document={visibilityState:'visible',activeElement:box,addEventListener(){}};
  const route='https://example.org/';
  const create=runInNewContext(output[0].code+';scheduler.createScheduler',{
    window,document,location:{href:route},navigator:{onLine:true},AbortController,HTMLElement:Box
  });
  const native=[window.setTimeout,window.clearTimeout];
  for(let i=0;i<=10000;i++){
    callbacks.clear();
    time=id=0;
    const pilot={state:'active',adjusted:0,pending:0,writes:1};
    const stats={pilot,running:true,intact:true};
    const hooks=[];
    const cap=i===10000?2100:1300;
    const api=create(stats,{hooks,hook(obj,key,call){
      const original=obj[key];
      obj[key]=(...args)=>call(original,obj,args);
      hooks.push({intact:()=>true,undo(){obj[key]=original}});
    },gate:{paired:true,native:250,maximum:cap,ready:()=>true,delay:()=>cap,merged(){}}},
    ()=>time,{route,nativeMs:250,delayMs:cap,matchTimer:()=>true,
      database:{validRecord:()=>true,resets:()=>false}});
    api.activate();
    const edit=()=>events.beforeinput({isTrusted:true,type:'beforeinput',target:box,inputType:'insertText'});
    const writes=[], completions=[];
    function schedule(lane){
      return window.setTimeout(()=>{
        writes.push(lane);
        const transaction={addEventListener(name,fn){if(name==='complete')completions.push(fn)}};
        api.onRequest(true,'sets',{transaction},[],{addEventListener(){}},{total:1});
      },250);
    }
    edit();
    const first=schedule(1), stale=callbacks.get(id).fn;
    const second=schedule(2), alarm=callbacks.get(id).fn;
    const old=callbacks.get(first).fn;
    assert.equal(callbacks.get(id).at,750);
    assert.equal(callbacks.get(first).at,cap);
    if(i===10000){
      for (time of [620,1240,1860]) {
        events.input({isTrusted:true,type:'input',target:box,inputType:'insertText'});
        alarm();
        assert.equal(callbacks.get(id).at,time+750);
        assert.equal(callbacks.get(first).at,2100);
        assert.deepEqual(writes,[]);
      }
      time=2100;
      old();
      assert.deepEqual(writes,[1,2]);
      assert.equal(pilot.pending,0);
      api.stop();
      continue;
    }
    time=random(490);
    assert.equal(pilot.pending,2,JSON.stringify(pilot));
    stale();
    assert.equal(writes.length,0);
    const mode=random(7);
    if(mode===0){
      api.pause('reset');
      old();alarm();
      assert.deepEqual(writes,[]);
    }else{
      if(mode===1){
        window.clearTimeout(first);
        alarm();old();
        assert.equal(writes.length,0);
        assert.equal(callbacks.get(id).at,Math.max(250,time));
      }
      if(mode===2){
        window.clearTimeout(first);window.clearTimeout(second);
        id=0;
        edit();schedule(3);assert.equal(pilot.pending,1,JSON.stringify(pilot));
        old();alarm();
        assert.equal(writes.length,0);
      }
      if(mode===5)edit(); // Both callbacks still belong to a previous edit.
      if(mode===6){
        events.beforeinput({isTrusted:true,type:'beforeinput',target:box,inputType:'insertFromPaste'});
        assert.equal(pilot.pending,2);
        events.input({isTrusted:true,type:'input',target:box,inputType:'insertFromPaste'});
        schedule(4);
        assert.equal(pilot.pending,0); // The paste uses the site's native timer.
      }
      events.blur();
      assert.deepEqual(writes,mode===1?[2]:mode===2?[3]:[1,2]);
      if(mode===3)edit();
      const late=[...callbacks.values()].filter(t=>t.at===time+5000);
      if(random(2))completions.reverse();
      for(const complete of completions){
        assert.equal(pilot.confirmed,false);
        complete();
      }
      assert.equal(pilot.confirmed,mode!==3 && mode<5);
      for(const timer of late)timer.fn();
      assert.equal(pilot.state,'active');
    }
    assert.equal(pilot.pending,0);
    api.stop();
    assert.deepEqual([window.setTimeout,window.clearTimeout],native);
  }
});
