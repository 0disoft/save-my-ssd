import {liveRules} from '../adapters/live-chat.ts';
import {geminiRule} from '../adapters/live-gemini.ts';
import { chatRuntime, chatContract } from '../adapters/chatgpt-contract.ts';
import { draftPolicy, signatures } from '../adapters/chatgpt.ts';
import { firefoxSignatures } from '../adapters/firefox-runtime.ts';
import { candidates } from '../adapters/draft-review.ts';
import type { OptimizationPolicy } from './registry.ts';

export { routeKey } from '../adapters/conversation.ts';

// Explicit origin registry. A new service supplies its own contract and
// resolver, never an arbitrary runtime path from the review report.
type Signature = {assetBase:string;scheduler:string;update:string;draft:string;callers:readonly string[];callback:string};
type StorageContract = {storage:'indexedDB'; completion:'transaction'} |
  {storage:'localStorage'; completion:'return'};
type Service = {
  contract: StorageContract & {
    reset: readonly string[];
    nativeDelayMs: number; allowedDelaysMs: readonly [number, number];
    maximumExtraDelayMs: number; minimumWriteBytes: number; dependencies: readonly string[];
  };
  resolve: (p: OptimizationPolicy) => { runtime: string; factory: string };
  rules: (p: OptimizationPolicy) => readonly Signature[];
  routes: readonly OptimizationPolicy[];
};

export function catalog(entries: readonly (readonly [string, Service])[]) {
  const services = new Map(entries);
  if (services.size !== entries.length) throw Error('Duplicate service');
  const bindings = entries.flatMap(([origin, service]) => {
    const { contract, routes } = service;
    if (new URL(origin).origin !== origin || !origin.startsWith('https://') ||
        !(contract.storage === 'indexedDB' && contract.completion === 'transaction' ||
          contract.storage === 'localStorage' && contract.completion === 'return') ||
        !['clear','delete'].every(k=>contract.reset.includes(k)) || !contract.dependencies.length ||
        !contract.dependencies.every(path=>/^adapters\/[\w/-]+\.ts$/.test(path)))
      throw Error('Invalid service contract');
    return routes.map(policy => {
      if (new URL(policy.url).origin !== origin) throw Error('Cross-origin route');
      if ((policy.storage??'indexedDB')!==contract.storage) throw Error('Wrong policy storage');
      const channel=policy.channel ?? (policy.enabled?'stable':'candidate');
      if(policy.enabled !== (channel==='stable'||channel==='preview') || policy.action!=='delay-draft' ||
        !/^\d+$/.test(policy.revision) || (channel==='preview' && policy.risk!==(contract.storage==='indexedDB'?'observed':'synchronous')))
        throw Error('Invalid deployment');
      return {channel,policy,contract,...service.resolve(policy),signatures:service.rules(policy)};
    });
  });
  return {services,bindings};
}
export const {services, bindings} = catalog([['https://chatgpt.com',{
  contract:chatContract, resolve:chatRuntime, routes:[draftPolicy,...candidates],
  rules:p=>p.browser==='firefox'?firefoxSignatures:signatures,
}]]);
export const policies: readonly OptimizationPolicy[] = bindings.map(b => b.policy).filter(p => p.enabled);

export function grant(p: OptimizationPolicy) {
  if(p.risk || p.channel==='preview' || p.storage==='localStorage')
    return 'v3:'+JSON.stringify([p.channel??'stable',p.browser,p.url,p.id,p.revision,p.scope,p.action,p.storage,p.risk]);
  // Pin the pre-1.6 alias to the original tuple, including locks and impact cohorts.
  const key = JSON.stringify([p.browser, p.url, p.id, p.revision, p.scope, p.action]);
  return key === '["chrome","https://chatgpt.com/","draft-pilot","2","new-chat","delay-draft"]'
    ? 'draft-pilot/2/new-chat/delay-draft' : 'v2:' + key;
}


const trial={...draftPolicy,channel:'preview',revision:'2',reviewed:'2026-12-17',
  evidence:'benchmarks/preview-v1.52.1.md'} as const;
export const previewCatalog=catalog([
  ['https://chatgpt.com',{
    contract:chatContract, rules:()=>liveRules,
    resolve:()=>({factory:'createLiveChat',runtime:'adapters/live-chat.ts'}),
    routes:[{...trial,id:'chat-preview',storage:'indexedDB',risk:'observed'}],
  }],
  ['https://gemini.google.com',{
    contract:{...chatContract,storage:'localStorage',completion:'return',
      dependencies:['adapters/preview-route.ts','adapters/live-gemini.ts'],
      nativeDelayMs:300,allowedDelaysMs:[600,900],minimumWriteBytes:4096},
    rules:()=>[geminiRule],resolve:()=>({factory:'createLiveGemini',runtime:'adapters/live-gemini.ts'}),
    routes:[{...trial,id:'gemini-preview',url:'https://gemini.google.com/app',storage:'localStorage',risk:'synchronous'}],
  }],
]);
