import test from 'node:test';
import assert from 'node:assert/strict';
import {pressure} from '../core/draft-pressure.ts';
import {pressure as prior} from '../core/adaptive.ts';
import {include,compare} from '../core/impact.ts';
import {previewGroups} from '../scripts/preview-catalog.mjs';
import {timingTuple} from '../scripts/policies.mjs';

for(const {origin,items:[{policy,contract:c}]} of previewGroups){
  const chat=c.strategy==='paired-throttle';
  const tuple=timingTuple(c,true);
  const [native,,maximum]=tuple;
  const service={...policy,benefit:c.benefit,ceiling:maximum};
  test(origin+' short mixed burst uses only completed evidence and backs off after slow storage',()=>{
    let clock=0;
    const gate=pressure(()=>clock,maximum,tuple);
    const input=(gap,event={})=>{
      clock+=gap;
      gate.input({inputType:'insertText',...event});
      return gate.delay();
    };
    assert.equal(input(0),native);
    gate.completed(c.minimumWriteBytes,gate.revision);
    assert.equal(input(380),maximum);
    assert.equal(input(150),maximum);
    if(chat)gate.completed(c.minimumWriteBytes,gate.revision,c.latencyMs);
    else gate.sync(c.latencyMs);
    assert.equal(input(380),native);
    gate.completed(c.minimumWriteBytes,gate.revision,0);
    assert.equal(input(380),maximum);
    assert.equal(input(150,{isComposing:true}),native);
    assert.equal(input(150,{inputType:'deleteContentBackward'}),native);
    const old=gate.revision;
    gate.reset();
    gate.completed(90000,old);
    input(0);
    assert.equal(input(380),native);
    gate.completed(c.minimumWriteBytes-1,gate.revision);
    assert.equal(input(380),native);
    assert.throws(()=>timingTuple({...c,latencyMs:native+1},true));
    assert.throws(()=>timingTuple({...c,benefit:19},true));
  });

  test(origin+' stays within deadline, narrows after ineffective adjustments and respects the session ceiling',()=>{
    let clock=0;
    const gate=pressure(()=>clock,500,tuple);
    gate.completed(90000);
    gate.completed(90000);
    for(clock=0;clock<3500;clock+=380){
      gate.input({inputType:'insertText'});
      assert.ok(gate.delay()<=Math.max(native,Math.min(500,3000-clock)));
    }
    const n=c.pressure[2];
    for(let i=1;i<=n;i++)assert.equal(gate.settled(i),false);
    gate.merged();
    for(let i=1;i<=n*2;i++)assert.equal(gate.settled(n+i),i===n*2);
  });

  test(origin+' evaluates matched completed target bytes separately from counts and grants',()=>{
    const row=(bytes,writes=15)=>{
      let r;
      for(let i=0;i<4;i++)for(const active of [0,1]){
        const count=active?writes:20;
        r=include(r,{calls:count,completed:count,lightSessions:1,pilotSessions:active,adjusted:active,
          durationMs:20000,repeats:0,failures:0,paused:0,limited:0},
          {inputs:24,writes:count,idle:0,requests:count,failed:0,targetBytes:active?bytes:1000,missing:0},service);
      }
      return [r,r,r];
    };
    const assess=rows=>compare(rows,service,'',false,true);
    assert.equal(assess(row(750)).limit,chat?maximum:500);
    assert.equal(assess(row(700,14)).verdict,'effective');
    assert.equal(assess(row(1100,10)).limit,500);
    assert.equal(assess(row(1100,20)).limit,0);
    assert.equal(compare(row(700),{...service,revision:'old'},'',false,true).matched,0);
    assert.equal(assess(row(700).slice(1)).limit,maximum);
  });

  test(origin+' replays short and long mixed intervals with a fixed native deadline',t=>{
    // Deterministic timer model. No service script, browser or account is involved.
    function replay(factory,gaps,n){
      let at=0,due=Infinity,first=0,hard=Infinity,latest='',stored='',bytes=0,commits=0;
      const gate=factory?.(()=>at,maximum,tuple);
      function commit(){
        at=due;
        stored=latest;
        bytes+=10000+stored.length;
        commits++;
        gate?.completed(90000,gate.revision,2);
        due=Infinity;
      }
      let next=0;
      for(let i=0;i<n;i++){
        if(due<=next)commit();
        at=next;
        latest+='x';
        gate?.input({inputType:'insertText'});
        const delay=gate?.delay()??native;
        if(!chat)due=Math.min(at+delay,at+maximum);
        else if(!Number.isFinite(due)){
          first=at;
          hard=at+delay;
          due=Math.min(hard,at+750);
        }else if(due>first+native)due=Math.min(at+750,hard);
        next+=gaps[i%gaps.length];
      }
      commit();
      assert.equal(stored,latest);
      return {bytes,commits};
    }
    for(const gaps of [[380,380,150,150,323,150],[80,180,460,135,620,140,255,310],[150]]){
      for(const n of gaps.length===1?[24]:[2*gaps.length,48]){
        const base=replay(null,gaps,n),old=replay(prior,gaps,n),current=replay(pressure,gaps,n);
        t.diagnostic(JSON.stringify({n,firstGap:gaps[0],base,old,current}));
        assert.ok(current.commits<=base.commits);
        if(gaps.length===1&&!chat)assert.equal(current.commits,1);
        if(gaps.length>1){
          assert.ok(current.bytes<=old.bytes);
          if(n<48)assert.ok(current.bytes<=base.bytes*.35);
          if(chat)assert.ok(current.commits<old.commits);
        }
      }
    }
  });
}

test('Gemini can arm before the second input without delaying a native burst',()=>{
  const {contract:c}=previewGroups.find(g=>g.origin==='https://gemini.google.com').items[0];
  const tuple=timingTuple(c,true);
  let clock=0;
  const gate=pressure(()=>clock,tuple[2],tuple);
  const type=()=>gate.input({inputType:'insertText'});
  type();
  clock=320;
  gate.completed(c.minimumWriteBytes,gate.revision);
  clock=380;
  assert.equal(gate.ready(),true);
  assert.equal(gate.delay(),c.nativeDelayMs);
  type();
  assert.equal(gate.delay(),tuple[2]);
  gate.reset();
  type();
  gate.completed(c.minimumWriteBytes,gate.revision);
  clock+=150;
  type();
  assert.equal(gate.delay(),c.nativeDelayMs);
  clock+=151;
  assert.equal(gate.ready(),false);
});
