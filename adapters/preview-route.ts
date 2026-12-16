export function previewRoute(href:string) {
  return /^https:\/\/gemini\.google\.com\/app\?hl=[a-z]{2}(?:-[A-Za-z]{2})?$/.test(href)?
    'https://gemini.google.com/app':href;
}
