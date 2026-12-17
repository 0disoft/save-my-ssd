import type { WebSite } from '../adapters/generic.ts';

export const prefix = 'auto:';
export const pausePrefix = 'paused:';
export const keyFor = (site: Pick<WebSite, 'origin'>) => prefix + site.origin;
export const pauseKey = (site: Pick<WebSite, 'origin'>) => pausePrefix + site.origin;
