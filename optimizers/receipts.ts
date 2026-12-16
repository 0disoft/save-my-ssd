// Only for reviewed callbacks returning a Promise for their exact IDBRequest.
// No ambient async hooks. Ignore old, reused, mixed or already settled requests.
export function receipts() {
  let sequence = 0;
  const pending = new WeakMap<IDBRequest,{order:number;run:number}>();
  return {
    observe(request:IDBRequest) { pending.set(request,{order:++sequence,run:0}); },
    invoke(call:()=>unknown,run:number,fail:()=>void) {
      const floor = sequence;
      const result = call();
      if (!(result instanceof Promise)) return fail();
      result.then(request=>{
        const token = pending.get(request);
        if (!token || token.order<=floor || token.run) return fail();
        token.run=run;
      },fail);
    },
    take(request:IDBRequest) {
      const token=pending.get(request);
      pending.delete(request);
      return token?.run ? {run:token.run,observed:false} : undefined;
    },
  };
}
