import { pressure as legacy, type Pressure, type Timing } from './adaptive.ts';

declare const __HAS_SINGLE__: boolean;

// Modern editors have different cancellation semantics. Keep the approved
// single throttle intact in packages which also carry a legacy route.
export function pressure(now:()=>number, limit=1000, timing?:Timing | readonly [...Required<Timing>,number]):Pressure & {sync?(ms:number):void; samples?:number} {
  if ((typeof __HAS_SINGLE__==='undefined'||__HAS_SINGLE__) && (!timing || timing.length!==11))
    return legacy(now,limit,timing);
  const [native,medium,maximum,windowMs,minimum,sample=3000,unknown=5,soften=20,hold=10000,strategy,budget=native]=timing!;
  const paired=strategy==='paired-throttle';
  let last=-Infinity,large=-Infinity,start=-Infinity,until=-Infinity,bridge=-Infinity;
  let deadline=Infinity,latency=0,floor=0,count=0,single=0,previous=0;
  let eligible=false,merged=false;
  return {
    native,maximum,paired,revision:0,samples:0,
    sync(ms){latency=Math.max(latency,ms)},
    reset(){
      floor=++this.revision;
      last=large=start=until=bridge=-Infinity;
      deadline=Infinity;
      latency=single=count=0;
      eligible=merged=false;
    },
    input(e){
      this.revision++;
      const at=now(), gap=at-last;
      deadline=Math.min(deadline,at+windowMs);
      if(e.isComposing || e.inputType!=='insertText'){
        eligible=false;
        last=bridge=-Infinity;
        return;
      }
      last=at;
      // One recent large commit plus a new edit after the native deadline
      // is enough for a short trial. Never speculate from unknown sizes.
      if((gap>=native || paired && at-large<native) && gap<=sample && at-large<=sample)
        until=Math.max(until,at+maximum);
      if(gap>=native)bridge=gap<=maximum?at+maximum:-Infinity;
      eligible=paired || gap<=sample && (gap>=native || at<bridge);
    },
    delay(){
      const at=now();
      return eligible && at<until && at-last<=100 && this.ready(at)
        ? Math.max(native,Math.min(maximum,limit,deadline-at)) : native;
    },
    completed(bytes,revision,elapsed=0){
      if(revision!==undefined && revision<floor)return;
      this.samples=(this.samples??0)+1;
      latency=Math.max(elapsed,latency*.5);
      if(revision===this.revision)deadline=Infinity;
      const at=now();
      if(at-start>sample){start=at;count=0}
      if(bytes===undefined){
        if(++count>=unknown)until=at+hold;
      }else if(bytes<minimum){
        until=large=-Infinity;
        count=0;
      }else{
        if(at-large<=sample || merged && at<until)until=at+hold;
        large=at;
      }
      merged=false;
    },
    merged(){merged=true;single=0},
    settled(adjusted){
      if(previous===adjusted)return false;
      single=adjusted===previous+1?single+1:0;
      previous=adjusted;
      if(single>=soften)limit=Math.min(limit,medium);
      return single>=soften*2;
    },
    // The scheduler checks readiness before the input listener updates the gap.
    // Arm hooks after a large synchronous save, but only delay under pressure.
    ready:(at=now())=>(at<until || !paired && at-large<=native) && latency<budget
  };
}
