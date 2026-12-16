import { createDraftRuntime } from './chatgpt-runtime.ts';
import { conversationUrl, routeKey } from './conversation.ts';
import type { Factory } from '../core/registry.ts';

export function threadGuard(route:string){
  if(routeKey(route)!==conversationUrl && !/^https:\/\/gemini\.google\.com\/app\/[a-f0-9]{16}$/.test(route))
    throw Error('Invalid conversation');
  const navigation=(window as Window & {navigation?:{currentEntry?:{id?:string}}}).navigation;
  const generation=navigation?.currentEntry?.id;
  const original=document;
  return ()=>!!generation && document===original && location.href===route && navigation?.currentEntry?.id===generation;
}

// Hold the identifier in this document's closure only. A cached record
// with a different thread, inherited field or accessor cannot arm timing.
export function conversationScope(route: string) {
  if (routeKey(route) !== conversationUrl) throw Error('Invalid conversation');
  // A → B → A may leave the same URL with a new navigation entry.
  const current=threadGuard(route);
  const id = route.slice(route.lastIndexOf('/') + 1);
  return (drafts: object) => {
    const item = Object.getOwnPropertyDescriptor(drafts, id)?.value;
    return current() && !!item && typeof item === 'object' &&
      (Object.getPrototypeOf(item) === Object.prototype || Object.getPrototypeOf(item) === null);
  };
}

export const createConversation: Factory = (stats, hooks, now) => {
  const route = location.href;
  return createDraftRuntime(stats, hooks, now, route, undefined, conversationScope(route));
};
