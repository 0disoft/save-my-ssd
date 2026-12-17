export type Receipt = {run:number;observed:false} | {observed:true};
export type Links = Omit<ReturnType<typeof receipts>,'take'> & {take(request:IDBRequest):Receipt|undefined};

// Only for reviewed callbacks returning a Promise for their exact IDBRequest.
// No ambient async hooks. Ignore old, reused, mixed or already settled requests.
export function receipts() {
  let sequence = 0;
  const seen=new WeakSet<IDBRequest>();
  const pending = new WeakMap<IDBRequest,{order:number;run:number}>();
  return {
    observe(request:IDBRequest) {
      if(seen.has(request))return;
      seen.add(request);
      pending.set(request,{order:++sequence,run:0});
    },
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
      return token?.run ? {run:token.run,observed:false as const} : undefined;
    },
  };
}
