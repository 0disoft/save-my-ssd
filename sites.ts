export const sites = {
  'chatgpt.com': ['ChatGPT', '#prompt-textarea'],
  'gemini.google.com': ['Gemini', 'rich-textarea [contenteditable="true"]'],
  'claude.ai': ['Claude', '[data-testid="chat-input"], div.ProseMirror[contenteditable="true"]'],
  'grok.com': ['Grok', 'textarea, div.ProseMirror[contenteditable="true"]'],
  'chat.deepseek.com': ['DeepSeek', 'textarea#chat-input, textarea[placeholder]'],
} as const;

export function siteFor(url: string) {
  const { protocol, host } = new URL(url);
  if (protocol === 'https:' && Object.hasOwn(sites, host)) return host as keyof typeof sites;
}

export async function fingerprint(url: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}
