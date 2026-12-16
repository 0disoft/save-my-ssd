// Detection is independent of whether a verified optimization exists.
export const names = {
  'chatgpt.com': 'ChatGPT', 'gemini.google.com': 'Gemini', 'claude.ai': 'Claude',
  'grok.com': 'Grok', 'chat.deepseek.com': 'DeepSeek',
} as const;
export type Host = keyof typeof names;
// Preserve the source catalog for tools. The toolbar needs only display names.
export const sites = /* @__PURE__ */ Object.fromEntries(Object.entries(names).map(([host,name])=>
  [host,{name,browsers:['chrome','firefox'] as const}])) as Record<Host,{name:string;browsers:readonly ['chrome','firefox']}>;

export function siteFor(url: string): Host | undefined {
  if (!URL.canParse(url)) return;
  const { protocol, host } = new URL(url);
  if (protocol === 'https:' && Object.hasOwn(names, host)) return host as Host;
}
