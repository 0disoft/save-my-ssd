import { checkTab, inspectAPIs } from '../../readiness';
import { sites } from '../../sites';

const messages = {
  ready: ['API 확인됨', '저장소 API 3개를 확인했습니다. 실제로 데이터를 저장해 보지는 않습니다.'],
  partial: ['일부 제한', '브라우저 설정에 따라 일부 API가 보이지 않을 수 있습니다.'],
  blocked: ['확인 제한', '저장소 API가 보이지 않습니다. 사이트 권한을 확인하세요.'],
  unavailable: ['접근 불가', '현재 탭의 주소를 확인할 수 없습니다. 일반 웹페이지에서 다시 열어 주세요.'],
  denied: ['확인 실패', '탭에 접근할 수 없습니다. 사이트 권한을 확인한 뒤 다시 시도하세요.'],
  unsupported: ['대상 외', '지원 사이트 · ' + Object.values(sites).map(site => site.name).join(', ')],
  changed: ['탭 변경', '확인 중 페이지가 바뀌었습니다. 현재 탭을 다시 확인하세요.'],
} as const;

const byId = (id: string) => document.getElementById(id)!;
const button = document.querySelector('button')!;
byId('version').textContent = 'v' + browser.runtime.getManifest().version;

async function refresh() {
  button.disabled = true;
  byId('apis').hidden = true;
  byId('site').textContent = '현재 탭';
  byId('status').textContent = '확인 중';
  byId('status').dataset.state = 'checking';
  byId('message').textContent = '사이트를 확인하고 있습니다.';
  try {
    const result = await checkTab(
      async () => (await browser.tabs.query({ active: true, currentWindow: true }))[0],
      async (tabId, host) => {
        const [frame] = await browser.scripting.executeScript({
          target: { tabId }, func: inspectAPIs, args: [host],
        });
        return frame?.result;
      },
      import.meta.env.BROWSER,
    );
    if ('host' in result) byId('site').textContent = sites[result.host].name;
    if ('apis' in result) {
      for (const [api, ok] of Object.entries(result.apis)) {
        byId(api).textContent = ok ? '확인됨' : '확인 불가';
        byId(api).dataset.ok = String(ok);
      }
      byId('apis').hidden = false;
    }
    const [label, message] = messages[result.state];
    byId('message').textContent = message;
    byId('status').textContent = label;
    byId('status').dataset.state = result.state;
  } finally {
    button.disabled = false;
  }
}

button.addEventListener('click', refresh);
void refresh();
