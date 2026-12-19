import { element } from './dom';
import { available, blockKey, grant } from '../core/registry';
import { approvals } from '../core/policies';
import { t } from './i18n';
import type { WebSite } from '../adapters/generic';

export function grantControls(parent: HTMLElement, site: WebSite, stored: unknown,
  mode: HTMLSelectElement, save: HTMLButtonElement, data: Record<string, unknown>, locked = false) {
  const engine = import.meta.env.BROWSER;
  const initial = approvals(site, stored, engine);
  const choices = available(site.origin, engine).filter(p => !data[blockKey(grant(p))]).map(p => {
    const label = element('label');
    const input = element('input');
    input.type = 'checkbox';
    if (p.scope === 'new-chat' && p.action === 'delay-draft') input.className = 'new-chat';
    input.value = grant(p);
    input.defaultChecked = input.checked = initial.includes(input.value);
    label.append(input, input.className
      ? t('새 채팅 초안 간격 조정', 'New chat draft timing') : p.scope === 'conversation' && p.action === 'delay-draft'
      ? t('기존 대화 초안 간격 조정','Existing chat draft timing') : p.scope + ' · ' + p.action);
    parent.append(label);
    return input;
  });
  const previous = mode.value;
  const selected = () => choices.filter(c => c.checked && !c.disabled).map(c => c.value);
  const disableChoices = (busy: boolean) => {
    for (const c of choices) c.disabled = busy || locked || mode.value === 'off';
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
  return { selected, disableChoices };
}
