export function geminiRoute(href:string) {
  return href.replace(/^(https:\/\/gemini\.google\.com\/app)\?hl=[a-z]{2}(?:-(?:[A-Z]{2}|[A-Z][a-z]{3}|\d{3}))?$/,'$1');
}

export { geminiRoute as previewRoute };
