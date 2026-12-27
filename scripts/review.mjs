import {readFileSync} from 'node:fs';
import {base,hash} from './sources.mjs';
import {indexEvidence,assess,installedPlan} from './evidence.mjs';
import {gaps} from './trials.mjs';
import {bindings,grant,reviewBindings} from '../core/catalog.ts';
import {inventoryFor} from './build-selection.mjs';
import {previewPins} from './build-pins.mjs';
import {plan,fingerprint,reviewedBuilds} from './policies.mjs';

plan(bindings);
const [flag,path,...extra]=process.argv.slice(2);
let reports,archive;
if(flag){
  if(flag!=='--file'||!path||extra.length)throw Error('Expected --file <report>');
  reports=indexEvidence(JSON.parse(readFileSync(path,'utf8')),reviewBindings);
  archive=hash(readFileSync('.output/'+base+'-draft-preview.zip'));
}
for (const binding of reviewBindings) {
  const {policy} = binding;
  const runtime=fingerprint(binding);
  const builds=inventoryFor(binding,runtime,binding.channel==='preview'?previewPins:binding.review?.builds??[]);
  const verified=reviewedBuilds(binding)&&!gaps(binding).length;
  const row=reports?.get(grant(policy));
  const anchor=row?.mixed??row?.normal??row?.rapid;
  console.log(JSON.stringify({
    installed:row?installedPlan(binding,row,archive,anchor?.signature,anchor?.browserVersion):undefined,
    channel:binding.channel, approval: grant(policy), engine:policy.browser, scope:policy.scope,
    measurement:reports?.has(grant(policy))?assess(binding,reports.get(grant(policy)),archive):undefined,
    gaps:gaps(binding), status: binding.channel==='preview'?'preview-only':!policy.enabled ? 'disabled' : verified ? 'reviewed' : 'legacy-revalidation-required',
    contract:binding.contract, fingerprint:runtime,
    signatures:builds.map(b=>b.signature),
    builds:builds.map(({rule,...info})=>({...info,
      status:rule.assetBase.includes('/test-fixture/')?'fixture':
        !policy.enabled?'disabled':verified?'verified':info.status})),
  }));
}
