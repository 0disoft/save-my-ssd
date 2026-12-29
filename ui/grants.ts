import { hasExperiment } from '../core/catalog';
import { element } from './dom';
import { available, blockKey, grant } from '../core/registry';
import { approvals } from '../core/policies';
import { labelText } from './i18n';
import type { WebSite } from '../adapters/generic';

declare const __DRAFT_PREVIEW__: boolean;
declare const __HAS_SITE_ADAPTERS__: boolean;

export function grantControls(parent: HTMLElement, site: WebSite, stored: unknown,
  mode: HTMLSelectElement, save: HTMLButtonElement, data: Record<string, unknown>, locked = false) {
  const engine = import.meta.env.BROWSER;
  const initial = approvals(site, stored, engine);
  const rules = available(site.origin, engine);
  const experimental = hasExperiment && rules.some(p => p.experimental);
  const adaptive = mode.querySelector<HTMLOptionElement>('[value=adaptive]')!;
  if (hasExperiment) adaptive.textContent = labelText(experimental ? 'experimental' : 'adaptive');
  const choices = !__HAS_SITE_ADAPTERS__ ? [] : rules.filter(p => !data[blockKey(grant(p))]).map(p => {
    const label = element('label');
    const input = element('input');
    input.type = 'checkbox';
    const newChat = __DRAFT_PREVIEW__ || (p.scope === 'new-chat' && p.action === 'delay-draft');
    if (!experimental && newChat) input.className = 'new-chat';
    input.value = grant(p);
    input.defaultChecked = input.checked = initial.includes(input.value);
    label.append(input, experimental ? labelText('experiment-rule') : newChat
      ? labelText('new-rule') : p.scope === 'conversation' && p.action === 'delay-draft'
      ? labelText('chat-rule') : p.scope + ' · ' + p.action);
    parent.append(label);
    return input;
  });
  const previous = mode.value;
  const selected = () => choices.filter(c => c.checked && !c.disabled).map(c => c.value);
  const disableChoices = (busy: boolean) => {
    for (const c of choices) c.disabled = busy || locked || mode.value === 'off' || (experimental && mode.value !== 'adaptive');
  };
  const refresh = () => {
    disableChoices(false);
    save.disabled = previous === mode.value && choices.every(c => c.defaultChecked === c.checked);
  };
  for (const c of choices) c.onchange = refresh;
  mode.onchange = () => {
    // Leaving adaptive mode must not silently remove its pressure guard.
    if (previous === 'adaptive') for (const c of choices) c.checked = false;
    refresh();
  };
  refresh();
  return { selected, disableChoices, adaptive, choices };
}
