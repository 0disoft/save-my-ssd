// Detection is independent of whether a verified optimization exists.
type Site = {
  name: string;
  browsers: readonly ('chrome' | 'firefox')[];
};

const supported = ['chrome', 'firefox'] as const;
export const sites = {
  'chatgpt.com': { name: 'ChatGPT', browsers: supported },
  'gemini.google.com': { name: 'Gemini', browsers: supported },
  'claude.ai': { name: 'Claude', browsers: supported },
  'grok.com': { name: 'Grok', browsers: supported },
  'chat.deepseek.com': { name: 'DeepSeek', browsers: supported },
} as const satisfies Record<string, Site>;

export type Host = keyof typeof sites;

export function siteFor(url: string): Host | undefined {
  if (!URL.canParse(url)) return;
  const { protocol, host } = new URL(url);
  if (protocol === 'https:' && Object.hasOwn(sites, host)) return host as Host;
}
