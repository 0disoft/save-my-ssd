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

export function plan(bindings) {
  const seen = new Set(), groups = new Map();
  for (const binding of bindings) {
    const { policy: p, runtime, factory, signatures, review } = binding;
    if (p.enabled === false) continue;
    if (p.enabled !== true) throw Error('Missing activation state');
    const url = new URL(p.url);
    const firefox = p.browser === 'firefox';
    const conversation = p.url === conversationUrl && p.scope === 'conversation' &&
      (firefox ? runtime === 'adapters/firefox-runtime.ts' && factory === 'createFirefoxConversation'
        : runtime === 'adapters/conversation-runtime.ts' && factory === 'createConversation');
    if (url.origin === 'https://chatgpt.com' && firefox && !conversation &&
        (url.pathname !== '/' || url.href !== url.origin + '/' || p.scope !== 'new-chat' ||
          runtime !== 'adapters/firefox-runtime.ts' || factory !== 'createFirefoxDraft'))
      throw Error('Invalid Firefox policy route');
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
    if (approval !== 'draft-pilot/2/new-chat/delay-draft' &&
        (!qualified(review, conversation) || (firefox && !geckoReady(review)) || !lines.includes(approval + ' ' + hash(JSON.stringify(review)))))
      throw Error('Unqualified policy ' + key);
    const group = p.browser + ':' + url.origin;
    if (!groups.has(group)) groups.set(group, { browser: p.browser, origin: url.origin, items: [] });
    groups.get(group).items.push(binding);
  }
  return [...groups.values()];
}

export function entry(items) {
  const imports = ["import stage from '../core/runtime.ts'"];
  const routes = items.map(({ policy, runtime, factory }, i) => {
    imports.push('import { ' + factory + ' as create' + i + " } from '../" + runtime + "'");
    return '[' + JSON.stringify(policy.url) + ',' + JSON.stringify(grant(policy)) + ',create' + i + ']';
  });
  const template = items.some(i => i.policy.url === conversationUrl);
  if (template) imports.push("import {routeKey} from '../adapters/conversation.ts'");
  return imports.join('\n') + '\nexport default (key: string) => stage(key,[' + routes.join(',') + ']' + (template ? ',routeKey' : '') + ')\n';
}
