import {buildState,signatureId} from './build-selection.mjs';
import { gaps } from './trials.mjs';
import {geckoCatalog,services,pairedService,pairedRoute,geminiService,geminiCandidate} from '../core/catalog.ts';
import { readFileSync } from 'node:fs';
import { hash } from './sources.mjs';
import { conversationUrl, routeKey } from '../adapters/conversation.ts';
import { grant } from '../core/registry.ts';

export function qualified(review, conversation = false) {
  return review?.loggedIn === true && review.allBuildChecks === true &&
    (!conversation || (review.conversation?.trials >= 100 && Number.isSafeInteger(review.send?.trials) &&
      review.send.trials > 0 && review.send.mismatches === 0)) &&
    ['reload','close','conversation','account'].every(k => Number.isSafeInteger(review[k]?.trials) && review[k].trials > 0 && review[k].mismatches === 0) &&
    Number.isSafeInteger(review.before) && review.before > 0 && Number.isSafeInteger(review.after) &&
    review.after > 0 && review.after * 5 <= review.before * 4 &&
    Number.isFinite(review.failureDelta) && review.failureDelta <= 0 && review.netBenefit === true;
}

export function geckoReady(review) {
  return review?.engine === 'firefox' && review.unsupportedAdjustments === 0 &&
    ['background','restore','send'].every(key =>
      Number.isSafeInteger(review[key]?.trials) && review[key].trials > 0 && review[key].mismatches === 0);
}

// A review applies to one engine, route, code path and exact asset builds.
// Include shared matchers even when only a thin route factory is registered.
export function fingerprintFiles({policy:p,runtime,contract},legacy=false) {
  const files = new Set([runtime,...contract.dependencies,
    'optimizers/scheduler.ts','optimizers/coordination.ts','optimizers/confirmation.ts','optimizers/receipts.ts',
    'optimizers/lifecycle.ts','core/engine.ts','core/lifecycle.ts','core/adaptive.ts','observers/hooks.ts','observers/indexeddb.ts']);
  if (contract.storage==='localStorage') files.add('observers/web-storage.ts');
  if (p.scope === 'conversation' || p.browser === 'firefox') {
    files.add('adapters/conversation-runtime.ts');
    files.add('adapters/conversation.ts');
  }
  if(!legacy){
    for(const path of ['core/runtime.ts','core/journal.ts','observers/estimator.ts','observers/web-storage.ts',
      'scripts/engine.mjs','scripts/compact.mjs','scripts/policies.mjs','scripts/build-selection.mjs'])files.add(path);
    if(contract.benefit)for(const path of ['core/draft-pressure.ts','core/impact.ts','core/history-limits.ts'])files.add(path);
    if(p.channel==='stable' && (p.browser==='firefox' || ['paired-throttle','debounce'].includes(contract.strategy)))files.add('scripts/trials.mjs');
    if(p.channel==='preview')files.add('adapters/preview-route.ts');
  }
  return [...files];
}

export function fingerprint(binding,legacy=false) {
  const {policy:p,factory,signatures,contract}=binding;
  const code = fingerprintFiles(binding,legacy).map(file => [file,hash(readFileSync(file,'utf8').replaceAll('\r',''))]);
  // The old single-route proof still pins its original file and signature list.
  if(legacy)return hash(JSON.stringify([grant(p),p.reviewed,factory,contract,signatures,code]));
  return hash(JSON.stringify(['runtime-v2',grant(p),p.browser,p.url,factory,contract,code]));
}

export function reviewedBuilds(binding) {
  const {policy:p,signatures,review} = binding;
  const ids = signatures.map(signatureId);
  const rows = review?.builds;
  if (!ids.length || !Array.isArray(rows) || rows.length !== ids.length ||
      !rows.some(r=>r?.date===p.reviewed) ||
      new Set(ids).size !== ids.length || review.fingerprint !== fingerprint(binding)) return false;
  return ids.every(id => rows.some(r =>
    r?.signature === id && buildState(review.fingerprint,id,r)==='approved' && (r.lanes===undefined || r.lanes===1 ||
      (r.lanes===2 && binding.factory==='createLiveChat' && signatures.find(s=>hash(JSON.stringify(s))===id)?.callers.length===2)) && r.engine === p.browser && r.scope === p.scope && r.date <= p.reviewed &&
    r.source === 'live' && r.accounts >= 2 && Number.isSafeInteger(r.accounts) &&
    r.unsupportedAdjustments === 0 && r.send?.mismatches === 0 &&
    Number.isSafeInteger(r.send.trials) && r.send.trials > 0 &&
    ['ime','paste','delete','offline','tabs'].every(k => Number.isSafeInteger(r[k]?.trials) &&
      r[k].trials > 0 && r[k].mismatches === 0) &&
    qualified(r,p.scope === 'conversation') && (p.browser !== 'firefox' || geckoReady(r))));
}

export function plan(bindings) {
  const seen = new Set(), groups = new Map();
  for (const binding of bindings) {
    const { policy: p, runtime, factory, signatures, review } = binding;
    if (p.enabled === false) continue;
    if (p.channel && p.channel!=='stable' || binding.channel && binding.channel!=='stable')
      throw Error('Invalid deployment route evidence');
    if (p.enabled !== true) throw Error('Missing activation state');
    const url = new URL(p.url);
    const conversation = p.url === conversationUrl && p.scope === 'conversation';
    const gecko=geckoCatalog.bindings.find(b=>grant(b.policy)===grant(p));
    if(gecko && (p.channel!=='stable' || p.reviewed!==gecko.policy.reviewed ||
      p.evidence!==gecko.policy.evidence || !signatures?.length))
      throw Error('Missing Firefox route evidence');
    const paired=binding.contract?.strategy==='paired-throttle';
    if(paired && (grant(p)!==grant(pairedRoute.policy) || p.channel!=='stable' ||
      p.evidence!==pairedRoute.policy.evidence || p.reviewed!==pairedRoute.policy.reviewed))
      throw Error('Invalid paired route evidence');
    const gemini=binding.contract?.strategy==='debounce';
    if(gemini && !gecko && (grant(p)!==grant(geminiCandidate.policy) || p.channel!=='stable' ||
      p.evidence!==geminiCandidate.policy.evidence || p.reviewed!==geminiCandidate.policy.reviewed))
      throw Error('Invalid Gemini route evidence');
    const service = gecko ? geckoCatalog.services.get(url.origin) : paired ? pairedService : gemini ? geminiService : services.get(url.origin);
    if (!service) throw Error('Unknown policy route');
    const expected = service.resolve(p);
    timingTuple(service.contract,false,binding);
    if (JSON.stringify(signatures)!==JSON.stringify(service.rules(p))) throw Error('Mismatched route rule evidence');
    if (binding.contract !== service.contract || runtime !== expected.runtime || factory !== expected.factory)
      throw Error('Invalid route or factory evidence');
    const key = p.browser + ':' + url.href;
    if (!['chrome','firefox'].includes(p.browser) || url.protocol !== 'https:' || url.href !== p.url ||
        url.username || url.password || (!conversation && (url.pathname.includes(':') || p.scope === 'conversation' ||
          routeKey(p.url) !== p.url || url.origin === 'https://chatgpt.com' && url.pathname.startsWith('/c/'))) || url.href.includes('*') ||
        ![p.scope,p.action,p.revision,p.id,p.reviewed].every(x => typeof x === 'string' && x))
      throw Error('Invalid policy route ' + key);
    if (seen.has(key)) throw Error('Duplicate policy ' + key);
    seen.add(key);
    if (!/^adapters\/[\w/-]+\.ts$/.test(runtime) || !/^[A-Za-z_]\w*$/.test(factory) ||
        !/^benchmarks\/[\w.-]+\.md$/.test(p.evidence) || !signatures?.length)
      throw Error('Invalid binding ' + key);
    const evidence = readFileSync(p.evidence, 'utf8');
    const approval = grant(p);
    const digest = hash(readFileSync(runtime, 'utf8').replaceAll('\r',''));
    const scheduler = 'optimizers/scheduler.ts';
    const proof = [approval, hash(JSON.stringify(signatures)), runtime, factory, digest,
      scheduler, hash(readFileSync(scheduler, 'utf8').replaceAll('\r',''))].join(' ');
    const lines = evidence.split(/\r?\n/).map(s => s.trim());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(p.reviewed) || !evidence.includes(p.reviewed) || !lines.includes(proof))
      throw Error('Missing policy evidence ' + key);
    if (signatures.some(rule=>rule.assetBase?.includes('/test-fixture/'))) throw Error('Fixture evidence cannot ship');
    if (approval === 'draft-pilot/2/new-chat/delay-draft') {
      if (runtime !== 'adapters/chatgpt-runtime.ts' || factory !== 'createDraftRuntime' ||
          p.reviewed !== '2026-12-14' || p.evidence !== 'benchmarks/chatgpt-v0.4.md' ||
          hash(JSON.stringify(signatures)) !== 'f5203f20ad0ea8d30caa31a1f91f7a8f6d7b4a26f2b09d1c38796bb2ab95c915' ||
          !lines.includes('runtime-v1 ' + fingerprint(binding,true))) throw Error('Invalid legacy evidence ' + key);
    } else if (!reviewedBuilds(binding) || gaps(binding).length || !lines.includes(approval + ' ' + hash(JSON.stringify(review)))) {
      throw Error('Unqualified policy ' + key);
    }
    const group = p.browser + ':' + url.origin;
    if (!groups.has(group)) groups.set(group, { browser: p.browser, origin: url.origin, items: [] });
    groups.get(group).items.push(binding);
  }
  return [...groups.values()];
}

export function timingTuple(c,preview=false,binding) {
  const throttle=c.strategy==='paired-throttle';
  if (throttle && !preview && (c!==pairedService.contract || binding?.contract!==c ||
    binding.factory!=='createLiveChat' || grant(binding.policy)!==grant(pairedRoute.policy) ||
    !reviewedBuilds(binding) || gaps(binding).length))
    throw Error('Unqualified paired timing strategy');
  const gecko=binding?.policy.browser==='firefox' && binding?.runtime==='adapters/gecko-live.ts';
  if (gecko && !preview){
    const candidate=geckoCatalog.bindings.find(b=>grant(b.policy)===grant(binding.policy));
    if(!candidate || c!==candidate.contract || c!==binding.contract || candidate.factory!==binding.factory ||
       !reviewedBuilds(binding) || gaps(binding).length)throw Error('Unqualified Firefox timing evidence');
  }
  if (binding && !gecko && !preview && c.strategy==='debounce' && (c!==geminiService.contract ||
    binding.contract!==c || binding.factory!=='createLiveGemini' || grant(binding.policy)!==grant(geminiCandidate.policy) ||
    !reviewedBuilds(binding) || gaps(binding).length))
    throw Error('Unqualified Gemini timing strategy');
  if (throttle ? c.storage!=='indexedDB' :
      c.strategy==='debounce' ? c.storage!=='localStorage' : c.strategy!=='single-throttle')
    throw Error('Invalid timing strategy');
  const [medium,maximum]=c.allowedDelaysMs;
  const tuple=[c.nativeDelayMs,medium,maximum,c.maximumExtraDelayMs,c.minimumWriteBytes];
  if (!tuple.every(n=>Number.isSafeInteger(n)&&n>0) || c.allowedDelaysMs.length!==2 ||
    !(tuple[0]<medium && medium<maximum && (maximum<=(throttle?1300:1000) || throttle && tuple[0]===250 && medium===500 && maximum===2100) && maximum<=tuple[3] && tuple[3]<=3000))
    throw Error('Invalid timing contract');
  // Debounce uses the middle tier only for fast-only input and after
  // ineffective merges. In both cases keep the native site delay.
  if(c.rapid!==undefined){
    if(c.rapid!=='native-sufficient'||c.strategy!=='debounce'||c.route!=='gemini-locale'||
      c.completion!=='return')throw Error('Invalid rapid timing contract');
    tuple[1]=c.nativeDelayMs;
  }
  if(c.pressure){
    const [sample,unknown,soften,hold]=c.pressure;
    if(c.pressure.length!==4 || !c.pressure.every(Number.isSafeInteger) ||
      sample<maximum || sample>3000 || unknown<(throttle?4:5) || unknown>20 ||
      soften<5 || soften>20 || hold<sample || hold>10000)throw Error('Invalid pressure contract');
    tuple.push(...c.pressure);
  }
  if(c.strategy!=='single-throttle'){
    if(!c.pressure)tuple.push(3000,5,20,10000);
    tuple.push(c.strategy);
    if(c.benefit!==undefined){
      if(!Number.isInteger(c.benefit)||c.benefit<20||c.benefit>100||
        !Number.isInteger(c.latencyMs)||c.latencyMs<1||c.latencyMs>c.nativeDelayMs)
        throw Error('Invalid effect thresholds');
      tuple.push(c.latencyMs);
    }
  }
  return tuple;
}
export function entry(items, preview = false) {
  if(!preview && items.some(b=>b.runtime==='adapters/gecko-live.ts'||['paired-throttle','debounce'].includes(b.contract.strategy))){
    if(items.some(b=>!b.policy.enabled))throw Error('Disabled route');
    plan(items);
  }
  return render(items, preview, preview);
}

// Measurement never accepts a runtime or rule from an external report.
export function measurementEntry(binding) {
  const gecko = geckoCatalog.bindings.find(b=>b.factory==='createGeckoGemini');
  if (binding !== pairedRoute && binding !== geminiCandidate &&
      !(binding===gecko && binding.signatures.length)) throw Error('Unknown measurement route');
  return render([binding], false, true);
}

function render(items, preview, measuring) {
  const imports = ["import stage from '../core/runtime.ts'"];
  const routes = items.map(({ policy, runtime, factory, contract }, i) => {
    imports.push('import { ' + factory + ' as create' + i + " } from '../" + runtime + "'");
    const timing=timingTuple(contract,measuring,items[i]);
    return '[' + JSON.stringify(policy.url) + ',' + JSON.stringify(grant(policy)) + ',create' + i + ',' + JSON.stringify(timing) + ']';
  });
  const template = items.some(i => i.policy.url === conversationUrl);
  const locale = items.some(i=>i.contract.route==='gemini-locale');
  if (preview || locale) imports.push("import {geminiRoute as routeKey} from '../adapters/preview-route.ts'");
  else if (template) imports.push("import {routeKey} from '../adapters/conversation.ts'");
  if(preview) return imports.join('\n')+`
export default (key:string)=>{
  const routes:Parameters<typeof stage>[1]=[${routes.join(',')}];
  const local=routes.filter(([url])=>new URL(url).origin===location.origin);
  if(local.length)stage(key,local,routeKey);
}`;
  return imports.join('\n') + '\nexport default (key: string) => stage(key,[' + routes.join(',') + ']' + (template || locale ? ',routeKey' : '') + ')\n';
}
