import { routeKey as conversationKey } from './conversation.ts';
import { geminiRoute } from './preview-route.ts';

export const routeKey = (href:string) => conversationKey(geminiRoute(href));
