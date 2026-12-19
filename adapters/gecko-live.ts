import { draftUrl,matchDraft,type draftRule } from './chatgpt.ts';
import { firefoxGemini,gecko } from './firefox-runtime.ts';
import type { geminiRule } from './build-data.ts';
import type { Factory } from '../core/registry.ts';

// Reviewed Gecko builds only. Guest observations and loopback signatures
// are never imported into these lists.
export const geckoChatRules: readonly (typeof draftRule)[]=[];
export const geckoGeminiRules: readonly (typeof geminiRule)[]=[];

export const createGeckoChat=gecko(draftUrl,undefined,(stack,fn)=>
  matchDraft(stack,fn,geckoChatRules,(frame,pos)=>frame?.endsWith('@'+pos)));
export const createGeckoGemini:Factory=(stats,hooks,now)=>
  firefoxGemini(location.href,geckoGeminiRules)(stats,hooks,now);
