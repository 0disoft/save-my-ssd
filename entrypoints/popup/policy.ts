import type { WebSite } from '../../adapters/generic';
import { keyFor, modeFor } from '../../core/policies';

const mode = document.querySelector<HTMLSelectElement>('#mode')!;
const apply = document.querySelector<HTMLButtonElement>('#apply')!;
const pilot = document.querySelector<HTMLOptionElement>('#pilot-mode')!;
const risk = document.querySelector<HTMLElement>('#risk')!;
const feedback = document.querySelector<HTMLElement>('#policy-feedback')!;
const panel = document.querySelector<HTMLDetailsElement>('#automation')!;
const title = document.querySelector<HTMLElement>('#policy-title')!;
const origin = document.querySelector<HTMLElement>('#origin')!;
const engine = import.meta.env.BROWSER;

export async function showPolicy(site: WebSite, refresh: () => Promise<void>, disableOnly = false) {
  if (!browser.storage?.local || !browser.permissions?.request) return;
  const key = keyFor(site);
  try {
    const active = modeFor(site, (await browser.storage.local.get(key))[key], engine);
    if (disableOnly && active === 'off') return;
    if (origin.textContent !== site.origin) {
      panel.open = false;
      feedback.textContent = '';
    }
    origin.textContent = site.origin;
    pilot.hidden = modeFor(site, 'optimize', engine) !== 'optimize';
    pilot.disabled = pilot.hidden || disableOnly;
    mode.querySelector<HTMLOptionElement>('[value="diagnose"]')!.disabled = disableOnly;
    mode.value = active;
    title.textContent = '사이트 설정 · ' + mode.selectedOptions[0]?.textContent;
    const changed = () => {
      apply.disabled = mode.value === active;
      risk.hidden = mode.value !== 'optimize';
    };
    mode.onchange = () => {
      feedback.textContent = '';
      changed();
    };
    changed();
    panel.hidden = false;
    apply.onclick = async () => {
      const desired = mode.value;
      let applied = false;
      mode.disabled = apply.disabled = true;
      feedback.textContent = '';
      try {
        // Must execute synchronously within the user's click.
        if (desired !== 'off' && !await browser.permissions.request({ origins: [site.pattern] })) {
          feedback.textContent = '권한 요청을 취소했습니다. 기존 설정을 유지합니다.';
          return;
        }
        const saved = await browser.runtime.sendMessage({ type: 'set-mode', origin: site.origin, mode: desired });
        if (saved !== true) throw Error('Settings unavailable');
        applied = true;
        feedback.textContent = desired === 'off' ? '자동 실행을 해제했습니다.' : '다음 방문부터 적용합니다.';
        await refresh();
      } catch {
        feedback.textContent = '적용하지 못했습니다. 사이트 권한을 확인한 뒤 다시 시도하세요.';
      } finally {
        mode.disabled = false;
        if (!applied) changed();
      }
    };
  } catch {
    panel.hidden = true;
  }
}
