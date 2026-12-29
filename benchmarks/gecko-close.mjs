// The reader outlives the editor. All timestamps come from that one window.
export const closeCases=[
  ...[0,80,240,320,440].map(wait=>({action:'pending-close',wait})),
  ...['external-close','request-close','success-close','complete-close'].map(action=>({action}))
];

export function closeProof(action,trace,mode){
  const order={
    'external-close':'input,scheduled,close,released,request,success,complete',
    'pending-close':'input,scheduled,close,released,request,success,complete',
    'request-close':'input,scheduled,released,request,close,success,complete',
    'success-close':'input,scheduled,released,request,success,close,complete',
    'complete-close':'input,scheduled,released,request,success,complete,close',
  };
  if(mode==='native')order['pending-close']='input,native-set,native-run,request,success,complete,hold,close,unlock';
  if(mode==='blocked')order['pending-close']='input,scheduled,hold,close,released,request,unlock,success,complete';
  if(!Object.hasOwn(order,action) || !Array.isArray(trace) || trace[0]?.ms!==0 ||
    !trace.every((e,i)=>Number.isFinite(e?.ms) && (!i || e.ms>=trace[i-1].ms)))return false;
  const events=trace.map(e=>e.event);
  return events.filter(e=>!['pagehide','hidden','blur','beforeunload'].includes(e)).join(',')===order[action];
}
