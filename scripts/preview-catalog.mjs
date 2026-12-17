import {previewCatalog,grant,bindings} from '../core/catalog.ts';
import {inventoryFor} from './build-selection.mjs';
import {previewPins} from './build-pins.mjs';
import {timingTuple,fingerprint} from './policies.mjs';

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
