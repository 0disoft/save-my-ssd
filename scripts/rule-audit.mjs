import {bindings,previewCatalog} from '../core/catalog.ts';

// Shared timer assets occur in several GPT builds. Only forbid markers
// absent from every included rule; check the draft and both caller assets too.
export function markers(items){
  const result=new Set();
  for(const {policy,contract,signatures} of items){
    if(policy.channel==='preview')result.add(policy.id);
    if(contract.storagePrefix)result.add(contract.storagePrefix);
    for(const r of signatures){
      for(const frame of [r.scheduler,r.update,r.draft,...r.callers,r.writer]){
        if(!frame)continue;
        const asset=frame.match(/\/(?:\d+)\.([a-f0-9]{10})\.js:/);
        if(asset)result.add(asset[1]);
        else if(/^\d{7,}$/.test(frame))result.add(frame);
      }
    }
  }
  return result;
}

export function auditRules(files,included){
  const allowed=markers(included);
  const all=markers([...bindings,...previewCatalog.bindings]);
  const scripts=Object.entries(files).filter(([path])=>path.endsWith('.js'));
  for(const needle of all){
    const matches=scripts.filter(([,bytes])=>Buffer.from(bytes).includes(needle));
    if(!allowed.has(needle)&&matches.length)throw Error('Unexpected rule in '+matches[0][0]);
    if(allowed.has(needle)&&!matches.length)throw Error('Missing package marker '+needle);
  }
}
