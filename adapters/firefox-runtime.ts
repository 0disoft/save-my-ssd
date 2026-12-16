import {geminiFactory,matchGemini,type geminiRule} from './live-gemini.ts';
import { draftUrl, matchDraft } from './chatgpt.ts';
import { createDraftRuntime } from './chatgpt-runtime.ts';
import { conversationScope } from './conversation-runtime.ts';
import type { Factory } from '../core/registry.ts';

// Fixture locations only until independently reviewed on a logged-in Gecko build.
const assetBase = 'https://chatgpt.com/test-fixture/gecko/';
export const firefoxSignatures = [{
  assetBase, scheduler:assetBase+'timer.js:2:180', update:assetBase+'timer.js:4:380',
  draft:assetBase+'composer.js:8:510', callers:[assetBase+'composer.js:3:200'],
  callback:'()=>{P(e,o)}',
}];
export function matchFirefox(stack: string, callback: string) {
  return matchDraft(stack, callback, firefoxSignatures, (frame, pos) => frame?.endsWith('@' + pos));
}

export function gecko(route: string, scope?: (drafts: object) => boolean, match = matchFirefox): Factory {
  return guarded(route,(stats,hooks,now)=>createDraftRuntime(stats,hooks,now,route,match,scope));
}

// Gecko stacks must be reviewed separately. No Chromium fallback.
export function firefoxGemini(route:string,rules:readonly (typeof geminiRule)[]):Factory {
  return guarded(route,geminiFactory((stack,fn)=>{
    for(const rule of rules)if(matchGemini(stack,fn,rule,true)===true)return true;
    return rules.some(r=>r.callback===fn)?'assets':false;
  }));
}
export function guarded(route:string,create:Factory):Factory{
  return (stats,hooks,now)=>{
    const runtime=create(stats,hooks,now);
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    function suspend() { runtime.pause('lifecycle'); }
    return {
      ...runtime,
      activate() {
        if (location.href !== route) return runtime.pause('navigation');
        if (document.hidden) return suspend();
        // Without pre-navigation events a history change can precede a flush.
        // The shared runtime refuses to arm when the Navigation API is absent.
        runtime.activate();
        document.addEventListener('visibilitychange', () => {
          if (document.hidden || location.href !== route) suspend();
        }, options);
        document.addEventListener('freeze', suspend, options);
        window.addEventListener('pagehide', suspend, options);
        window.addEventListener('pageshow', event => { if (event.persisted) suspend(); }, options);
      },
      stop() {
        listeners.abort();
        runtime.stop();
      },
    };
  };
}
export const createFirefoxDraft = gecko(draftUrl);
export const createFirefoxConversation: Factory = (stats, hooks, now) => {
  const route = location.href;
  return gecko(route, conversationScope(route))(stats, hooks, now);
};

export {geminiFactory as webFixture};
