import {mkdirSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {snapshot,changes} from './compatibility.mjs';

const args=process.argv.slice(2);
const watch=args.find(a=>a.startsWith('--watch='));
if(args.some(a=>!['--online','--run',watch].includes(a)) ||
  watch && (!/^--watch=\d+$/.test(watch)||+watch.slice(8)<5||+watch.slice(8)>1440))
  throw Error('Expected --online, --run, --watch=5..1440 (minutes)');
if(watch){
  // Fresh imports each time, including catalog edits. Never overlap runs.
  for(;;){
    try{execFileSync(process.execPath,[process.argv[1],...args.filter(a=>a!==watch),'--run'],
      {stdio:'inherit',windowsHide:true})}
    catch{console.error('Review failed. Keeping the previous baseline.')}
    await delay(+watch.slice(8)*60000);
  }
}
mkdirSync('.output',{recursive:true});
const online=args.includes('--online');
const prefix='.output/compatibility'+(online?'-guest':'');
const state=prefix+'-baseline.json';
let previous;
try{previous=JSON.parse(readFileSync(state,'utf8'))}
catch(e){if(e.code!=='ENOENT')throw e}
if(previous && previous.schema!==1)throw Error('Unknown compatibility baseline');
const observations=online?await (await import('../benchmarks/compatibility.mjs')).probeSites():{};
const {next,...plan}=changes(previous,snapshot(),observations);
const save=(path,data)=>{
  const tmp=path+'.'+process.pid+'.tmp';
  writeFileSync(tmp,JSON.stringify(data,null,2)+'\n');
  renameSync(tmp,path);
};
save(prefix+'-plan.json',{...plan,observations,policies:next.policies});
console.log(JSON.stringify(plan,null,2));
if(args.includes('--run')){
  if(plan.tests.length){
    const run=(...args)=>execFileSync(process.execPath,args,{windowsHide:true,stdio:'inherit'});
    run(process.env.npm_execpath,'run','check');
    run(process.env.npm_execpath,'run','build');
    run('--experimental-strip-types','--test',...plan.tests);
    run(process.env.npm_execpath,'run','audit:packages');
  }
  save(state,next);
}
if(plan.unavailable.length)process.exitCode=2;
