import {geckoChatRules,geckoGeminiRules} from '../adapters/gecko-live.ts';
import {liveRules} from '../adapters/live-chat.ts';
import {geminiContract,geminiRules} from '../adapters/live-gemini.ts';
import { chatRuntime, chatContract } from '../adapters/chatgpt-contract.ts';
import { draftPolicy, signatures } from '../adapters/chatgpt.ts';
import { firefoxSignatures } from '../adapters/firefox-runtime.ts';
import { candidates } from '../adapters/draft-review.ts';
import type { OptimizationPolicy } from './registry.ts';

export {routeKey} from '../adapters/routes.ts';

// Explicit origin registry. A new service supplies its own contract and
// resolver, never an arbitrary runtime path from the review report.
type Signature = {assetBase:string;scheduler:string;update:string;draft:string;callers:readonly string[];callback:string};
type StorageContract = {storage:'indexedDB'; completion:'transaction'} |
  {storage:'localStorage'; completion:'return'};
export type Service = {
  contract: StorageContract & {
    route?: 'gemini-locale';
    benefit?: number;
    latencyMs?: number;
    rapid?: 'native-sufficient';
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

export const hasExperiment = false;
export const serviceEffects = true;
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
const trial={...draftPolicy,channel:'preview',reviewed:'2026-12-17',
  evidence:'benchmarks/preview-v1.52.1.md'} as const;

// A service owns both channels. A preview contract never replaces the production
// resolver implicitly, even when it has the same origin and route.
type Deployment = { release?: Service; preview?: Service };
export function deployments(entries: readonly (readonly [string, Deployment])[]) {
  if (new Set(entries.map(([origin]) => origin)).size !== entries.length) throw Error('Duplicate service');
  function select(channel: keyof Deployment) {
    const selected: [string, Service][] = [];
    for (const [origin, variants] of entries) {
      if (!variants.release && !variants.preview) throw Error('Missing deployment');
      const service = variants[channel];
      if (service) selected.push([origin, service]);
    }
    const result = catalog(selected);
    for (const binding of result.bindings)
      if ((binding.channel === 'preview') !== (channel === 'preview')) throw Error('Wrong deployment channel');
    return result;
  }
  return { release: select('release'), preview: select('preview') };
}

const paired = {
  contract:{...chatContract,benefit:25,latencyMs:125,strategy:'paired-throttle',allowedDelaysMs:[500,2100],pressure:[3000,4,20,10000]},
  rules:()=>liveRules, resolve:()=>({factory:'createLiveChat',runtime:'adapters/live-chat.ts'}),
} as const;

// This identity stays stable during review. No preview or legacy grant transfers.
export const pairedService: Service = {
  ...paired,
  routes:[{...draftPolicy,id:'chat-paired',revision:'2',channel:'stable',risk:'observed',
    storage:'indexedDB',enabled:true,reviewed:'2026-12-19',evidence:'benchmarks/paired-v1.73.md'}],
};
export const pairedRoute = catalog([['https://chatgpt.com',pairedService]]).bindings[0]!;

const gemini = {
  contract:{...geminiContract,benefit:30,latencyMs:16,rapid:'native-sufficient'}, rules:()=>geminiRules,
  resolve:()=>({factory:'createLiveGemini',runtime:'adapters/live-gemini.ts'}),
} as const;
const geminiPolicy = {...draftPolicy,url:'https://gemini.google.com/app',storage:'localStorage',risk:'synchronous'} as const;
export const geminiService: Service = {
  ...gemini,
  resolve:()=>({factory:'createLiveGemini',runtime:'adapters/stable-gemini.ts'}),
  routes:[{...geminiPolicy,id:'gemini-draft',revision:'2',channel:'stable',
    reviewed:'2026-12-19',evidence:'benchmarks/gemini-v1.74.md'}],
};
export const geminiCandidate = catalog([['https://gemini.google.com',geminiService]]).bindings[0]!;

const firefoxReview = {browser:'firefox',reviewed:'2026-12-19',revision:'1',
  channel:'stable',evidence:'benchmarks/firefox-v1.76.md'} as const;
const firefoxDependencies=['adapters/firefox-runtime.ts','adapters/live-gemini.ts','adapters/preview-route.ts'];
export const geckoCatalog = catalog([
  ['https://chatgpt.com',{
    contract:{...chatContract,dependencies:[...chatContract.dependencies,...firefoxDependencies]},
    resolve:()=>({factory:'createGeckoChat',runtime:'adapters/gecko-live.ts'}),rules:()=>geckoChatRules,
    routes:[{...draftPolicy,...firefoxReview,id:'gecko-chat',storage:'indexedDB',risk:'observed'}],
  }],
  ['https://gemini.google.com',{
    contract:{...gemini.contract,dependencies:firefoxDependencies},
    resolve:()=>({factory:'createGeckoGemini',runtime:'adapters/gecko-live.ts'}),rules:()=>geckoGeminiRules,
    routes:[{...geminiPolicy,...firefoxReview,id:'gecko-gemini'}],
  }],
]);

const matrix = deployments([
  ['https://chatgpt.com', {
    release: {
      contract:chatContract, resolve:chatRuntime, routes:[draftPolicy,...candidates],
      rules:p=>p.browser==='firefox'?firefoxSignatures:signatures,
    },
    preview: {
      ...paired,
      routes:[{...trial,revision:'9',id:'chat-preview',storage:'indexedDB',risk:'observed'}],
    },
  }],
  ['https://gemini.google.com', {
    preview: {
      ...gemini,
      routes:[{...geminiPolicy,channel:'preview',reviewed:trial.reviewed,evidence:trial.evidence,revision:'6',id:'gemini-preview'}],
    },
  }],
]);
export const { services } = matrix.release;
export function selectRelease(legacy: typeof matrix.release.bindings, review?: unknown, geminiReview?: unknown) {
  const chat = review ? [...legacy.filter(b=>b.policy!==draftPolicy), {...pairedRoute,review}] : legacy;
  return geminiReview ? [...chat,{...geminiCandidate,review:geminiReview}] : chat;
}
export function selectGecko(reviews:ReadonlyMap<string,unknown>){
  return geckoCatalog.bindings.flatMap(b=>{
    const review=reviews.get(grant(b.policy));
    return review ? [{...b,review}] : [];
  });
}
// Only explicitly reviewed Gecko dossiers may enter the package plan.
const geckoReviews = new Map<string,unknown>();
export const bindings = [...selectRelease(matrix.release.bindings),...selectGecko(geckoReviews)];
export const previewCatalog = matrix.preview;
export const reviewBindings = [...bindings, ...previewCatalog.bindings,
  ...[pairedRoute,geminiCandidate,...geckoCatalog.bindings].filter(route=>!bindings.some(b=>b.policy===route.policy))
    .map(route=>({...route,channel:'candidate' as const,policy:{...route.policy,enabled:false}}))];
// Preserve SPA diagnosis on browsers without an approved optimizer.
export const passiveRoutes = [{browser:'firefox', origin:new URL(draftPolicy.url).origin, strategy:'observe-only'}] as const;
export const policies: readonly OptimizationPolicy[] = bindings.map(({policy,contract}) => contract.benefit ? {...policy,benefit:contract.benefit,ceiling:contract.allowedDelaysMs[1]} : policy).filter(p => p.enabled && p.channel !== 'preview');

export function grant(p: OptimizationPolicy) {
  if(p.risk || p.channel==='preview' || p.storage==='localStorage')
    return 'v3:'+JSON.stringify([p.channel??'stable',p.browser,p.url,p.id,p.revision,p.scope,p.action,p.storage,p.risk]);
  // Pin the pre-1.6 alias to the original tuple, including locks and impact cohorts.
  const key = JSON.stringify([p.browser, p.url, p.id, p.revision, p.scope, p.action]);
  return key === '["chrome","https://chatgpt.com/","draft-pilot","2","new-chat","delay-draft"]'
    ? 'draft-pilot/2/new-chat/delay-draft' : 'v2:' + key;
}
