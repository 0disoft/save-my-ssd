import { hasExperiment } from '../../core/catalog';
import { id } from '../../ui/dom';
import { available, blockKey, grant } from '../../core/registry';
import { grantControls } from '../../ui/grants';
import type { WebSite } from '../../adapters/generic';
import { keyFor, savedMode, pauseKey } from '../../core/policies';
import { labelText } from '../../ui/i18n';

const mode = id('mode') as HTMLSelectElement;
const apply = id('apply') as HTMLButtonElement;
const choices = id('grants') as HTMLElement;
const risk = id('risk') as HTMLElement;
const feedback = id('policy-feedback') as HTMLElement;
const panel = id('automation') as HTMLDetailsElement;
const title = id('policy-title') as HTMLElement;
const origin = id('origin') as HTMLElement;

export async function showPolicy(site: WebSite, refresh: () => Promise<void>, disableOnly = false, approval?: string) {
  if (!browser.storage?.local || !browser.permissions?.request) return;
  const key = keyFor(site);
  try {
    const rules = available(site.origin, import.meta.env.BROWSER);
    const data = await browser.storage.local.get([key, pauseKey(site), ...rules.map(p => blockKey(grant(p)))]);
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
      if (option.value !== 'off') option.disabled = disableOnly;
    }
    mode.value = active;
    const paused = data[pauseKey(site)];
    choices.replaceChildren();
    const { selected, disableChoices, adaptive: option, choices: inputs } = grantControls(choices, site, stored, mode, apply, data, disableOnly);
    risk.hidden = !inputs.length;
    option.disabled = disableOnly || risk.hidden;
    const quick = id('quick');
    const approved = selected().length > 0;
    const adaptive = active === 'adaptive';
    quick.hidden = !!paused || !approval || approved || !(active === 'off' || adaptive) ||
      inputs.length !== 1 || inputs[0]!.className !== 'new-chat';
    quick.onclick = () => {
      if (quick.hidden || mode.disabled) return;
      panel.open = false;
      mode.value = 'adaptive';
      mode.dispatchEvent(new Event('change'));
      inputs[0]!.checked = true;
      apply.disabled = false;
      apply.click();
    };

    title.textContent = labelText('site-settings') + (paused ? labelText('paused') :
      adaptive && !approved ? labelText('unapproved') : mode.selectedOptions[0]!.textContent);
    for (const mode of ['revoke','mismatch']) {
      const button = id(mode) as HTMLButtonElement;
      button.hidden = !approved;
      button.onclick = async () => {
        button.disabled = true;
        try {
          if (!await browser.runtime.sendMessage({ type: 'set-mode', origin: site.origin, mode })) throw Error();
          panel.open = false;
          feedback.textContent = '';
          await refresh();
        } catch { feedback.textContent = labelText('saveError'); }
        finally { button.disabled = false; }
      };
    }
    panel.hidden = false;
    apply.onclick = async () => {
      const desired = mode.value;
      const grants = selected();
      let applied = false;
      mode.disabled = apply.disabled = true;
      disableChoices(true);
      feedback.textContent = '';
      try {
        const enable = desired !== 'off';
        if (import.meta.env.BROWSER !== 'chrome' && enable && !await browser.permissions.request({ origins: [site.pattern] })) {
          feedback.textContent = labelText('declined');
          return;
        }
        const type = import.meta.env.BROWSER === 'chrome' && enable ? 'allow' : 'set-mode';
        const saved = await browser.runtime.sendMessage({ type, origin: site.origin, mode: desired, grants });
        if (saved === null) {
          feedback.textContent = labelText('declined');
          return;
        }
        if (saved !== true) throw Error();
        applied = true;
        feedback.textContent = desired === 'off' ? labelText('disabled') : labelText('settings-saved');
        await refresh();
      } catch {
        feedback.textContent = labelText('saveError');
      } finally {
        mode.disabled = false;
        disableChoices(false);
        if (!applied) apply.disabled = false;
      }
    };
    if (paused) return 'resume-site';
    if (!approval) return rules.length ? 'draft-scope' : 'unsupported';
    if (!selected().includes(approval)) {
      if (hasExperiment && rules.some(p => p.experimental && grant(p) === approval)) return 'experiment-consent';
      return adaptive ? 'select-rule' : undefined;
    }
    if (!await browser.permissions.contains({ origins: [site.pattern] })) return 'check-access';
    if (feedback.textContent === labelText('settings-saved')) feedback.textContent = '';
    return 'saved';
  } catch {
    panel.hidden = true;
    return 'check-access';
  }
}
