// Serialized by scripting.executeScript. Keep all dependencies local.
export async function insertDraft(host: string, page: string, selector: string, text: string) {
  const url = location.href;
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url));
  const hash = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
  if (hash !== page || location.href !== url || location.host !== host || location.protocol !== 'https:')
    return 'changed';
  const targets = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(el =>
    el.getClientRects().length && getComputedStyle(el).visibility === 'visible' &&
    !el.closest('[inert],[aria-disabled="true"],[aria-hidden="true"]') &&
    (el instanceof HTMLTextAreaElement ? !el.disabled && !el.readOnly : el.isContentEditable));
  if (targets.length !== 1 || !text.trim()) return 'missing';
  const el = targets[0]!;
  const occupied = () => el instanceof HTMLTextAreaElement ? el.value.length > 0 :
    !!el.textContent || !!el.querySelector('img,video,[contenteditable="false"]');
  if (occupied()) return 'busy';
  el.focus();
  if (!el.isConnected || location.href !== url || document.activeElement !== el || occupied()) return 'busy';
  if (el instanceof HTMLTextAreaElement) {
    if (el.maxLength >= 0 && text.length > el.maxLength) return 'limit';
    // Bypass the instance value tracker used by controlled React inputs.
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, text);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
  } else {
    // Use native editing so rich editors see input and retain undo history.
    const selection = window.getSelection();
    if (!selection) return 'manual';
    selection.selectAllChildren(el);
    const block = document.createElement('div');
    for (const [i, line] of text.split('\n').entries()) {
      if (i) block.append(document.createElement('br'));
      block.append(document.createTextNode(line));
    }
    if (!document.execCommand('insertHTML', false, block.innerHTML)) return 'manual';
  }
  await new Promise(resolve => setTimeout(resolve, 100));
  const value = el instanceof HTMLTextAreaElement ? el.value : el.innerText;
  return el.isConnected && location.href === url && value === text ? 'ok' : 'manual';
}
