export type Language = 'ko' | 'en';
export let language: Language = 'ko';

export async function initializeLanguage() {
  try {
    if ((await browser.storage.local.get('language')).language === 'en') language = 'en';
  } catch { /* Korean is the default even if settings are unavailable. */ }
  document.documentElement.lang = language;
  if (language === 'en') {
    for (const root of [document, ...Array.from(document.querySelectorAll('template'), t => t.content)])
      for (const el of root.querySelectorAll<HTMLElement>('[data-en]')) el.textContent = el.dataset.en!;
    for (const el of document.querySelectorAll<HTMLElement>('[data-label]')) el.ariaLabel = el.dataset.label!;
  }
  document.body.hidden = false;
}

const labels = document.querySelector<HTMLTemplateElement>('#labels')!.content;
export function labelText(id: string | number, ...values: (string | number)[]) {
  const label = typeof id === 'number' ? labels.children[id] as HTMLElement : labels.getElementById('text-' + id)!;
  const text = label.dataset[language]!;
  return values.length ? text.replace(/\{(\d+)\}/g, (_, i) => String(values[i])) : text;
}
