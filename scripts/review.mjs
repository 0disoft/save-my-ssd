import {gaps} from './trials.mjs';
import {bindings,grant,previewCatalog} from '../core/catalog.ts';
import {hash} from './sources.mjs';
import {plan,fingerprint,reviewedBuilds} from './policies.mjs';

plan(bindings);
for (const binding of [...bindings,...previewCatalog.bindings]) {
  const {policy,signatures} = binding;
  console.log(JSON.stringify({
    channel:binding.channel, approval: grant(policy), engine:policy.browser, scope:policy.scope,
    gaps:gaps(binding), status: binding.channel==='preview'?'preview-only':!policy.enabled ? 'disabled' : reviewedBuilds(binding) ? 'reviewed' : 'legacy-revalidation-required',
    contract:binding.contract, fingerprint:fingerprint(binding),
    signatures:signatures.map(rule=>hash(JSON.stringify(rule))),
    builds:signatures.map(rule=>{
      const signature=hash(JSON.stringify(rule));
      return {signature,status:rule.assetBase.includes('/test-fixture/')?'fixture':
        !policy.enabled?'disabled':reviewedBuilds(binding)&&!gaps(binding).length?'verified':'needs-recheck'};
    }),
  }));
}
