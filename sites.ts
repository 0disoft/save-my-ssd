import { draftPolicy } from './adapters/chatgpt.ts';

// Detection is independent of whether a verified optimization exists.
type Site = {
  name: string;
  browsers: readonly ('chrome' | 'firefox')[];
  policy: string | null;
};

const supported = ['chrome', 'firefox'] as const;
export const sites = {
  'chatgpt.com': { name: 'ChatGPT', browsers: supported, policy: draftPolicy.id },
  'gemini.google.com': { name: 'Gemini', browsers: supported, policy: null },
  'claude.ai': { name: 'Claude', browsers: supported, policy: null },
  'grok.com': { name: 'Grok', browsers: supported, policy: null },
  'chat.deepseek.com': { name: 'DeepSeek', browsers: supported, policy: null },
} as const satisfies Record<string, Site>;

export type Host = keyof typeof sites;

export function siteFor(url: string): Host | undefined {
  if (!URL.canParse(url)) return;
  const { protocol, host } = new URL(url);
  if (protocol === 'https:' && Object.hasOwn(sites, host)) return host as Host;
}
