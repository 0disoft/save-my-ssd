import type { WebSite } from '../../adapters/generic';
import { keyFor, modeFor, savedMode, pauseKey } from '../../core/policies';
import { t } from '../../ui/i18n';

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
    const stored = (await browser.storage.local.get(key))[key];
    const active = savedMode(site, stored, engine);
    if (disableOnly && active === 'off') return;
    if (origin.textContent !== site.origin) {
      panel.open = false;
      feedback.textContent = '';
    }
    origin.textContent = site.origin;
    if (active === 'diagnose' && stored !== 'diagnose') {
      feedback.textContent = t('정책 변경으로 진단만 실행합니다. 간격 조정은 다시 선택하세요.',
        'Policy changed. Monitoring only until you enable timing again.');
    }
    pilot.hidden = modeFor(site, 'optimize', engine) !== 'optimize';
    pilot.disabled = pilot.hidden || disableOnly;
    for (const option of mode.options) {
      if (option.value === 'diagnose' || option.value === 'detailed') option.disabled = disableOnly;
    }
    mode.value = active;
    const paused = (await browser.storage.local.get(pauseKey(site)))[pauseKey(site)];
    title.textContent = t('사이트 설정 · ', 'Site settings · ') + (paused ? t('일시 중지', 'Paused') : mode.selectedOptions[0]?.textContent);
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
          feedback.textContent = t('권한 요청을 취소했습니다. 기존 설정을 유지합니다.', 'Access declined. Settings unchanged.');
          return;
        }
        const saved = await browser.runtime.sendMessage({ type: 'set-mode', origin: site.origin, mode: desired });
        if (saved !== true) throw Error('Settings unavailable');
        applied = true;
        feedback.textContent = desired === 'off' ? t('자동 실행을 해제했습니다.', 'Automatic monitoring off.') : t('다음 방문부터 적용합니다.', 'Applies on your next visit.');
        await refresh();
      } catch {
        feedback.textContent = t('적용하지 못했습니다. 사이트 권한을 확인한 뒤 다시 시도하세요.', 'Could not save. Check site permissions and retry.');
      } finally {
        mode.disabled = false;
        if (!applied) changed();
      }
    };
  } catch {
    panel.hidden = true;
  }
}
