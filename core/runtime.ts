import type { Factory } from './registry.ts';

type Timing = import('./adaptive.ts').Timing;
type StageTiming = Timing | readonly [...Required<Timing>, latencyMs: number];

// The first runtime on an origin coordinates off-route tabs without approval.
export default function stagePolicy(key: string, routes: [string, string, Factory, StageTiming?][], resolve?: (url: string) => string | undefined) {
  if (location.origin !== new URL(routes[0]![0]).origin || window !== window.top) return;
  const href = location.href;
  Object.defineProperty(window, key, { configurable: true, value: (approval?: string) => {
    if (location.href !== href) return;
    const match = routes.find(([url]) => (resolve ? resolve(href) : href) === url);
    return { create: (match ?? routes[0]!)[2], route: match && href, timing: match?.[3], enable: !!match && match[1] === approval };
  } });
  setTimeout(() => Reflect.deleteProperty(window, key), 5000);
}
