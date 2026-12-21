// Data only. Packaged adapters receive just the selected rows.
export const chatRows: [string,string,number,number,string,boolean,string?,string?,string?][]=[
  ['1e32d88eec','ad2cfe04b9',234849,88072,'ccc43a98df.js:6:60211',false],
  ['1e32d88eec','809bd22e0a',235182,88405,'882e292ae8.js:6:60211',true],
  ['e29f8cac30','3e6264009c',234535,86752,'62ca61f6de.js:6:60018',true],
  ['595cbd76de','a242c2b791',239403,88227,'33aff8c175.js:6:59940',true,':346:37342',':346:37157',':21:8683'],
];

export const geminiRows: [string,string,number,string,string][]=[
  ['Rvf','awf',4742,'2762595136','Mvf'],
  ['exf','oxf',4743,'2389257588','$wf'],
  ['Dxf','Nxf',4759,'2528655412','yxf'],
  ['AAf','KAf',4789,'2479226054','vAf'],
];

// The observed bundles share the same offsets and callback shape.
export function geminiFrame([timer,update,line,caller,fn]:typeof geminiRows[number]){
  return {
    assetBase:'https://gemini.gstatic.com/',scheduler:timer+':'+line+':233',update:update+':'+(line+8)+':77',
    draft:'Object.next:'+(line+10)+':202',callers:[caller],callback:'()=>{a.oa=void 0;'+fn+'(a)}'
  };
}
export const geminiRules=geminiRows.map(geminiFrame);
export const geminiRule=geminiRules[0]!;
