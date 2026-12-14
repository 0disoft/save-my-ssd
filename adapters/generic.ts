// Keep the exact origin for settings, even when a host permission covers multiple ports.
export function webSite(raw: string) {
  if (!URL.canParse(raw)) return;
  const url = new URL(raw);
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname ||
      url.username || url.password || url.hostname.includes('*')) return;
  if (['chromewebstore.google.com', 'addons.mozilla.org', 'microsoftedge.microsoft.com'].includes(url.hostname) ||
      (url.hostname === 'chrome.google.com' && url.pathname.startsWith('/webstore'))) return;
  return {
    origin: url.origin, host: url.host, protocol: url.protocol,
    pattern: url.protocol + '//' + url.hostname + '/*',
  };
}

export type WebSite = NonNullable<ReturnType<typeof webSite>>;
