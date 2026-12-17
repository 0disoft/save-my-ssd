import {previewRoute} from '../adapters/preview-route.ts';

// Interactive baseline only. The operator switches accounts. Never inspect IDs
// or touch a draft unless it is empty or contains exactly this trial's marker.
export async function geminiIsolation(page,confirm){
  const root='https://gemini.google.com/app';
  const box=page.locator('div.ql-editor[contenteditable=true]:visible');
  const marker=()=> 'SSD trial '+crypto.randomUUID();
  const a=marker(),b=marker();
  const blank='';
  async function check(expected){
    await box.waitFor({timeout:15000});
    await page.waitForTimeout(1800);
    if(previewRoute(page.url())!==root || !await box.evaluate((el,text)=>
      el.isContentEditable && (el.innerText===text || (!text && el.innerText==='\n')),expected))
      throw Error('Unexpected draft or route');
  }
  async function edit(from,to){
    await check(from);
    // Recheck ownership and selection in one task. Never select the whole page.
    const url=page.url();
    if(previewRoute(url)!==root)throw Error('Route changed');
    const changed=await box.evaluate((el,{from,to,url})=>{
      if(location.href!==url)return false;
      el.focus();
      if(el.querySelector("img,video,audio,[contenteditable=false]") || document.activeElement!==el || !(el.innerText===from || (!from && el.innerText==='\n')))return false;
      const range=document.createRange();
      range.selectNodeContents(el);
      const selection=getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return document.execCommand(to?'insertText':'delete',false,to);
    },{from,to,url});
    if(!changed)throw Error('Edit interrupted');
    await check(to);
    await page.reload({waitUntil:'domcontentloaded'});
    await check(to);
  }
  await confirm('Use an empty Gemini new chat in test account A. Allow temporary drafts and reloads?');
  await edit(blank,a);
  await confirm('Switch to test account B and open an empty new chat.');
  await edit(blank,b);
  await confirm('Switch back to A and reopen its new chat.');
  await edit(a,blank);
  await confirm('Return to B and reopen its new chat to clear the test marker.');
  await edit(b,blank);
  return {account:true,reload:true,restore:true,cleared:true,operatorConfirmed:true};
}
