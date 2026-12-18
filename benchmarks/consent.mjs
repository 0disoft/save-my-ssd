import assert from 'node:assert/strict';

export async function approve({page,evaluatePopup,clickQuick},options,origin,fixture){
  if(!fixture){
    await evaluatePopup("if((await chrome.permissions.getAll()).origins.length)throw Error('Unexpected initial host access')");
    console.log('임시 Chromium에서 '+origin+' 시험용 사이트 접근 요청을 확인하세요.');
  }
  await evaluatePopup("if(!document.querySelector('#quick').offsetWidth)throw Error('No opt-in')");
  await clickQuick();
  const deadline=Date.now()+(fixture?15000:300000);
  let granted=false, allowedAt=0;
  while(Date.now()<deadline && !granted){
    const [allowed,enabled]=await options.evaluate(async origin=>{
      const key='auto:'+origin;
      const setting=(await chrome.storage.local.get(key))[key];
      return [await chrome.permissions.contains({origins:[origin+'/*']}),
        setting?.monitoring==='adaptive' && setting.grants?.length===1];
    },origin);
    if(allowed&&!allowedAt){
      console.log(origin,'host allowed');
      allowedAt=Date.now();
    }
    granted=allowed&&enabled;
    if(allowedAt && !enabled && Date.now()-allowedAt>10000)
      throw Error('Host allowed but first click did not save the setting');
    if(!granted)await page.waitForTimeout(250);
  }
  assert.ok(granted,allowedAt?'No confirmed popup approval':'No host permission');
  console.log(origin,'popup enabled');
}

export async function revoke(reopen){
  const action=await reopen();
  await action.evaluatePopup('');
  await action.evaluatePopup(`
    const revoke=document.querySelector('#revoke');
    const end=Date.now()+10000;
    while(revoke.hidden && Date.now()<end)await new Promise(r=>setTimeout(r,30));
    if(revoke.hidden)throw Error('Missing grant');
    revoke.click();
    while(revoke.disabled)await new Promise(r=>setTimeout(r,30));
  `);
}
