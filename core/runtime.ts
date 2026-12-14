import type { Factory } from './registry.ts';

// The first runtime on an origin coordinates off-route tabs without approval.
export default function stagePolicy(key: string, routes: [string, string, Factory][]) {
  if (location.origin !== new URL(routes[0]![0]).origin || window !== window.top) return;
  Object.defineProperty(window, key, { configurable: true, value: (approval?: string) => {
    const match = routes.find(([url]) => location.href === url);
    return { create: (match ?? routes[0]!)[2], route: match?.[0], enable: !!match && match[1] === approval };
  } });
  setTimeout(() => Reflect.deleteProperty(window, key), 5000);
}
