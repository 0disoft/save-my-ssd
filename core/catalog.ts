import {liveRules} from '../adapters/live-chat.ts';
import {geminiContract,geminiRules} from '../adapters/live-gemini.ts';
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
    strategy: import('./adaptive.ts').Strategy;
    pressure?: readonly [number,number,number,number];
    reset: readonly string[];
    nativeDelayMs: number; allowedDelaysMs: readonly [number, number];
    maximumExtraDelayMs: number; minimumWriteBytes: number; dependencies: readonly string[];
  };
  resolve: (p: OptimizationPolicy) => { runtime: string; factory: string };
  rules: (p: OptimizationPolicy) => readonly Signature[];
  routes: readonly OptimizationPolicy[];
};

export const channels = { stable:true, preview:true, candidate:false, suspended:false } as const;

export function catalog(entries: readonly (readonly [string, Service])[]) {
  const services = new Map(entries);
  if (services.size !== entries.length) throw Error('Duplicate service');
  const bindings = entries.flatMap(([origin, service]) => {
    const { contract, routes } = service;
    if (!['single-throttle','paired-throttle','debounce','observe-only'].includes(contract.strategy) ||
        new URL(origin).origin !== origin || !origin.startsWith('https://') ||
        !(contract.storage === 'indexedDB' && contract.completion === 'transaction' ||
          contract.storage === 'localStorage' && contract.completion === 'return') ||
        !['clear','delete'].every(k=>contract.reset.includes(k)) || !contract.dependencies.length ||
        !contract.dependencies.every(path=>/^adapters\/[\w/-]+\.ts$/.test(path)))
      throw Error('Invalid service contract');
    return routes.map(policy => {
      if (new URL(policy.url).origin !== origin) throw Error('Cross-origin route');
      if ((policy.storage??'indexedDB')!==contract.storage) throw Error('Wrong policy storage');
      const channel=policy.channel ?? (policy.enabled?'stable':'candidate');
      if(!Object.hasOwn(channels,channel) || policy.enabled !== channels[channel] ||
        (policy.enabled && contract.strategy==='observe-only') || policy.action!=='delay-draft' ||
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
// Preserve SPA diagnosis on browsers without an approved optimizer.
export const passiveRoutes = [{browser:'firefox', origin:new URL(draftPolicy.url).origin, strategy:'observe-only'}] as const;
export const policies: readonly OptimizationPolicy[] = bindings.map(b => b.policy).filter(p => p.enabled && p.channel !== 'preview');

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
    contract:{...chatContract,strategy:'paired-throttle',allowedDelaysMs:[500,1300],pressure:[3000,4,20,10000]}, rules:()=>liveRules,
    resolve:()=>({factory:'createLiveChat',runtime:'adapters/live-chat.ts'}),
    routes:[{...trial,revision:'7',id:'chat-preview',storage:'indexedDB',risk:'observed'}],
  }],
  ['https://gemini.google.com',{
    contract:geminiContract,
    rules:()=>geminiRules,resolve:()=>({factory:'createLiveGemini',runtime:'adapters/live-gemini.ts'}),
    routes:[{...trial,revision:'3',id:'gemini-preview',url:'https://gemini.google.com/app',storage:'localStorage',risk:'synchronous'}],
  }],
]);
