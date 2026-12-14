import { available, blockKey, grant } from '../../core/registry';
import { grantControls } from '../../ui/grants';
import type { WebSite } from '../../adapters/generic';
import { keyFor, savedMode, pauseKey } from '../../core/policies';
import { labelText, t } from '../../ui/i18n';

const mode = document.querySelector<HTMLSelectElement>('#mode')!;
const apply = document.querySelector<HTMLButtonElement>('#apply')!;
const choices = document.querySelector<HTMLElement>('#grants')!;
const risk = document.querySelector<HTMLElement>('#risk')!;
const feedback = document.querySelector<HTMLElement>('#policy-feedback')!;
const panel = document.querySelector<HTMLDetailsElement>('#automation')!;
const title = document.querySelector<HTMLElement>('#policy-title')!;
const origin = document.querySelector<HTMLElement>('#origin')!;

export async function showPolicy(site: WebSite, refresh: () => Promise<void>, disableOnly = false) {
  if (!browser.storage?.local || !browser.permissions?.request) return;
  const key = keyFor(site);
  try {
    const data = await browser.storage.local.get([key, ...available(site.origin, import.meta.env.BROWSER).map(p => blockKey(grant(p)))]);
    const stored = data[key];
    const active = savedMode(site, stored);
    if (disableOnly && active === 'off') return;
    if (origin.textContent !== site.origin) {
      panel.open = false;
      feedback.textContent = '';
    }
    origin.textContent = site.origin;
    if ((stored as {review?: boolean})?.review) {
      feedback.textContent = labelText('changed');
    }
    for (const option of mode.options) {
      if (option.value === 'diagnose' || option.value === 'detailed') option.disabled = disableOnly;
    }
    mode.value = active;
    const paused = (await browser.storage.local.get(pauseKey(site)))[pauseKey(site)];
    title.textContent = labelText('site-settings') + (paused ? t('일시 중지', 'Paused') : mode.selectedOptions[0]?.textContent);
    choices.replaceChildren();
    const selected = grantControls(choices, site, stored, mode, apply, data, disableOnly);
    risk.hidden = !choices.childElementCount;
    panel.hidden = false;
    apply.onclick = async () => {
      const desired = mode.value;
      const grants = selected();
      let applied = false;
      mode.disabled = apply.disabled = true;
      feedback.textContent = '';
      try {
        // Must execute synchronously within the user's click.
        if (desired !== 'off' && !await browser.permissions.request({ origins: [site.pattern] })) {
          feedback.textContent = labelText('declined');
          return;
        }
        const saved = await browser.runtime.sendMessage({ type: 'set-mode', origin: site.origin, mode: desired, grants });
        if (saved !== true) throw Error('Settings unavailable');
        applied = true;
        feedback.textContent = desired === 'off' ? labelText('disabled') : labelText('nextVisit');
        await refresh();
      } catch {
        feedback.textContent = labelText('saveError');
      } finally {
        mode.disabled = false;
        if (!applied) apply.disabled = false;
      }
    };
  } catch {
    panel.hidden = true;
  }
}
