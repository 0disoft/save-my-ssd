import type { WebSite } from '../adapters/generic.ts';

export const prefix = 'auto:';
export const keyFor = (site: WebSite) => prefix + site.origin;
export const pauseKey = (site: WebSite) => 'paused:' + site.origin;
