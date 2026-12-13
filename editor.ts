import { sites } from './sites';
import { insertDraft } from './insert';

const params = new URLSearchParams(location.hash.slice(1));
const host = params.get('site') as keyof typeof sites;
const site = Object.hasOwn(sites, host) ? sites[host] : undefined;
const editor = document.querySelector('textarea')!;
const output = document.querySelector('output')!;
const insert = document.querySelector<HTMLButtonElement>('#insert')!;
const copy = document.querySelector<HTMLButtonElement>('#copy')!;
document.querySelector('#site')!.textContent = site?.[0] ?? '복사 전용';
output.value = site ? '원래 탭의 빈 입력창에 넣습니다. 전송은 직접 해주세요.' :
  'ChatGPT, Gemini, Claude, Grok, DeepSeek 탭에서 확장을 열면 바로 넣을 수 있습니다.';
function update() {
  document.querySelector('#count')!.textContent = editor.value.length.toLocaleString() + '자';
  insert.disabled = !site || !editor.value.trim() || editor.readOnly;
  copy.disabled = !editor.value;
}
editor.oninput = update;
update();
copy.onclick = async () => {
  try {
    await navigator.clipboard.writeText(editor.value);
    output.value = '복사했습니다. 원하는 곳에 붙여넣으세요.';
  } catch {
    editor.select();
    output.value = '선택한 초안을 직접 복사해주세요.';
  }
};

const messages = {
  ok: '입력창에 넣었습니다. 내용을 확인한 뒤 직접 전송하세요.',
  changed: '대화 주소가 바뀌어 넣지 않았습니다.',
  busy: '기존 내용이 있거나 입력할 수 없어 중단했습니다.',
  limit: '입력 길이 제한을 초과했습니다.',
  missing: '입력창을 특정할 수 없습니다. 복사해서 붙여넣으세요.',
  manual: '결과를 확인할 수 없습니다. 원래 입력창을 확인하세요.',
};
insert.onclick = async () => {
  if (!site || insert.disabled) return;
  editor.readOnly = true;
  update();
  try {
    const [response] = await browser.scripting.executeScript({
      target: { tabId: Number(params.get('tab')) },
      func: insertDraft, args: [host, params.get('page')!, site[1], editor.value],
    });
    output.value = messages[response?.result ?? 'manual'];
  } catch {
    output.value = '원래 탭에 접근하지 못했습니다. 복사해서 붙여넣으세요.';
  } finally {
    editor.readOnly = false;
    update();
  }
};
