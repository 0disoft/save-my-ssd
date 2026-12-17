import {gaps} from './trials.mjs';
import {bindings,grant,previewCatalog} from '../core/catalog.ts';
import {inventoryFor} from './build-selection.mjs';
import {previewPins} from './build-pins.mjs';
import {plan,fingerprint,reviewedBuilds} from './policies.mjs';

plan(bindings);
for (const binding of [...bindings,...previewCatalog.bindings]) {
  const {policy} = binding;
  const runtime=fingerprint(binding);
  const builds=inventoryFor(binding,runtime,binding.channel==='preview'?previewPins:binding.review?.builds??[]);
  const verified=reviewedBuilds(binding)&&!gaps(binding).length;
  console.log(JSON.stringify({
    channel:binding.channel, approval: grant(policy), engine:policy.browser, scope:policy.scope,
    gaps:gaps(binding), status: binding.channel==='preview'?'preview-only':!policy.enabled ? 'disabled' : verified ? 'reviewed' : 'legacy-revalidation-required',
    contract:binding.contract, fingerprint:runtime,
    signatures:builds.map(b=>b.signature),
    builds:builds.map(({rule,...info})=>({...info,
      status:rule.assetBase.includes('/test-fixture/')?'fixture':
        !policy.enabled?'disabled':verified?'verified':info.status})),
  }));
}
