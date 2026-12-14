import { createDraftRuntime } from './chatgpt-runtime.ts';
import { conversationUrl, routeKey } from './conversation.ts';
import type { Factory } from '../core/registry.ts';

// Hold the identifier in this document's closure only. A cached record
// with a different thread, inherited field or accessor cannot arm timing.
export function conversationScope(route: string) {
  if (routeKey(route) !== conversationUrl) throw Error('Invalid conversation');
  const id = route.slice(route.lastIndexOf('/') + 1);
  return (drafts: object) => {
    const item = Object.getOwnPropertyDescriptor(drafts, id)?.value;
    return location.href === route && !!item && typeof item === 'object' &&
      (Object.getPrototypeOf(item) === Object.prototype || Object.getPrototypeOf(item) === null);
  };
}

export const createConversation: Factory = (stats, hooks, now) => {
  const route = location.href;
  return createDraftRuntime(stats, hooks, now, route, undefined, conversationScope(route));
};
