import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { setTimeout as delay } from 'node:timers/promises';
import { resolve } from 'node:path';

export async function openPopup(t, prepare, dir = resolve('.output/chrome-mv3'), profile = '', headless = true) {
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless,
    args: ['--enable-unsafe-extension-debugging', '--disable-extensions-except=' + dir],
  });
  t.after(() => ctx.close());
  const session = await ctx.browser().newBrowserCDPSession();
  const { id } = await session.send('Extensions.loadUnpacked', { path: dir });
  const page = ctx.pages()[0];
  await prepare(page, ctx, 'chrome-extension://' + id + '/options.html');
  return openAction(page,ctx,session,id);
}

export async function openAction(page,ctx,session,id) {
  const { targetInfos } = await session.send('Target.getTargets', {filter:[{type:'tab'}]});
  const { targetId } = targetInfos.find(t => t.url === page.url());
  await session.send('Extensions.triggerAction', { id, targetId });
  const url = 'chrome-extension://' + id + '/popup.html';
  // Toolbar popups are separate CDP targets, outside context.pages().
  let popup;
  for (let i = 0; i < 100 && !popup; i++) {
    const targets = await session.send('Target.getTargets');
    popup = targets.targetInfos.find(t => t.url === url);
    if (!popup) await delay(50);
  }
  assert.ok(popup, 'toolbar popup did not open');
  const { sessionId } = await session.send('Target.attachToTarget', { targetId: popup.targetId });
  async function evaluatePopup(expression, timeout = 30000) {
    const response = new Promise((resolve, reject) => {
      const timer=setTimeout(()=>{
        session.off('Target.receivedMessageFromTarget',receive);
        reject(Error('Popup did not respond'));
      },timeout);
      const receive = event => {
        const message = JSON.parse(event.message);
        if (event.sessionId !== sessionId || message.id !== 1) return;
        session.off('Target.receivedMessageFromTarget', receive);
        clearTimeout(timer);
        if (message.error || message.result.exceptionDetails) reject(Error(event.message));
        else resolve(message.result.result.value);
      };
      session.on('Target.receivedMessageFromTarget', receive);
    });
    async function readPopup() {
      // refresh sets status before it finishes loading the site's policy.
      while (!document.querySelector('#status[data-state]:not([data-state="checking"])') ||
          !document.querySelector('#toggle:enabled')) {
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      return document.body.innerText;
    }
    await session.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({
      id: 1, method: 'Runtime.evaluate', params: { userGesture: true,
        expression: '(async()=>{' + expression + ';return (' + readPopup.toString() + ')()})()', awaitPromise: true,
      },
    }) });
    return response;
  }
  // A native permission prompt can destroy the popup before Runtime.evaluate
  // returns. Send the click once and check the resulting grant independently.
  const clickQuick=()=>session.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({
    id:2,method:'Runtime.evaluate',params:{userGesture:true,expression:"document.querySelector('#quick').click()"}
  })});
  async function close() {
    await session.send("Target.closeTarget",{targetId:popup.targetId});
    // Reopening immediately can otherwise attach to the previous popup.
    for(let i=0;i<100;i++){
      const {targetInfos}=await session.send("Target.getTargets");
      if(!targetInfos.some(t=>t.targetId===popup.targetId))return;
      await delay(30);
    }
    throw Error("Popup did not close");
  }
  return { close, evaluatePopup, clickQuick, page, ctx, url, reopen:()=>openAction(page,ctx,session,id) };
}
