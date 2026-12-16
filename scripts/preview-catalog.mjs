import {previewCatalog,grant,bindings} from '../core/catalog.ts';
import {timingTuple} from './policies.mjs';

const seen=new Set(bindings.map(b=>grant(b.policy)));
export const previewGroups=previewCatalog.bindings.filter(b=>b.channel==='preview').map(item=>{
  const {policy,contract,signatures}=item;
  timingTuple(contract,true);
  const origin=new URL(policy.url).origin;
  if(seen.has(grant(policy)) || seen.has(origin) || !signatures.length ||
    policy.browser!=='chrome'||policy.scope!=='new-chat') throw Error('Unsafe preview');
  seen.add(origin);
  seen.add(grant(policy));
  return {browser:policy.browser,origin,items:[item]};
});
