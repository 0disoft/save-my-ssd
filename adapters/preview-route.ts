export function geminiRoute(href:string) {
  return /^https:\/\/gemini\.google\.com\/app\?hl=[a-z]{2}(?:-(?:[A-Z]{2}|[A-Z][a-z]{3}|[0-9]{3}))?$/.test(href)?
    'https://gemini.google.com/app':href;
}

export { geminiRoute as previewRoute };
