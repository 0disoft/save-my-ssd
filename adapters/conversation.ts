// Only this exact route family is eligible for template matching. Never
// use the literal template or a user-specific URL as a grant.
export const conversationUrl = 'https://chatgpt.com/c/:id';
export function routeKey(href: string) {
  if (href === conversationUrl) return;
  return /^https:\/\/chatgpt\.com\/c\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(href)
    ? conversationUrl : href;
}
