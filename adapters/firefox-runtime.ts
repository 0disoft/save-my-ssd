import { draftUrl, matchDraft, signatures } from './chatgpt.ts';
import { createDraftRuntime } from './chatgpt-runtime.ts';
import { conversationScope } from './conversation-runtime.ts';
import type { Factory } from '../core/registry.ts';

// Fixture locations only until independently reviewed on a logged-in Gecko build.
export const firefoxSignatures = signatures.map(rule => ({ ...rule, callers: [...rule.callers] }));
export function matchFirefox(stack: string, callback: string) {
  return matchDraft(stack, callback, firefoxSignatures, (frame, pos) => frame?.endsWith('@' + pos));
}

function gecko(route: string, scope?: (drafts: object) => boolean): Factory {
  return (stats, hooks, now) => {
    const runtime = createDraftRuntime(stats, hooks, now, route, matchFirefox, scope);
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
          if (document.hidden) suspend();
        }, options);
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
