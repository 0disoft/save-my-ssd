import {previewCatalog,grant,bindings} from '../core/catalog.ts';
import {inventoryFor} from './build-selection.mjs';
import {previewPins} from './build-pins.mjs';
import {timingTuple,fingerprint,plan} from './policies.mjs';

const seen=new Set(bindings.map(b=>grant(b.policy)));
export const previewGroups=previewCatalog.bindings.filter(b=>b.channel==='preview').flatMap(item=>{
  const {policy,contract}=item;
  const decisions=inventoryFor(item,fingerprint(item),previewPins);
  const signatures=decisions.filter(r=>r.status==='preview').map(r=>r.rule);
  if(!signatures.length)return [];
  timingTuple(contract,true);
  const origin=new URL(policy.url).origin;
  if(seen.has(grant(policy)) || seen.has(origin) ||
    policy.browser!=='chrome'||policy.scope!=='new-chat') throw Error('Unsafe preview');
  seen.add(origin);
  seen.add(grant(policy));
  return {browser:policy.browser,origin,items:[{...item,signatures}]};
});

// Keep stable evidence checks independent. A stable route supersedes the experiment.
export function packageGroups(stable=plan(bindings), trials=previewGroups){
  const origin='https://gemini.google.com';
  if(stable.some(g=>g.browser==='chrome' && g.origin===origin))return stable;
  const trial=trials.find(g=>g.browser==='chrome' && g.origin===origin);
  if(!trial)return stable;
  const [item]=trial.items;
  if(trial.items.length!==1 || item.policy.id!=='gemini-preview' || item.policy.url!==origin+'/app' ||
     item.channel!=='preview' || item.factory!=='createLiveGemini' || !item.signatures.length)
    throw Error('Invalid Gemini experiment');
  const policy={...item.policy,id:'gemini-experiment',experimental:true};
  return [...stable,{...trial,items:[{...item,policy}]}];
}
