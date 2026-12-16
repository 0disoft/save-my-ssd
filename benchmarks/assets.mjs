// Compare resource names in the isolated trial. Never export page URLs, script
// text, draft contents or arbitrary resource names to the evidence report.
export async function inventory(page,rules) {
  return page.evaluate(rules=>{
    const loaded = new Set([...Array.from(document.scripts,s=>s.src),
      ...performance.getEntriesByType('resource').map(e=>e.name)]);
    return rules.map(({scheduler,update,draft,callers,assetBase})=>{
      const expected=new Set([scheduler,update,draft,...callers].map(s=>s.replace(/:\d+:\d+$/,'')));
      const found = [...expected].filter(url=>loaded.has(url)).length;
      return {expected:expected.size,found, status:found===expected.size ? 'assets-present' :
        [...loaded].some(url=>url.startsWith(assetBase))?'review-needed':'unknown'};
    });
  },rules);
}
