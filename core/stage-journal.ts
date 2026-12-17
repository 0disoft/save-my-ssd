import { journal } from './journal.ts';

// Only the random event name crosses worlds. No extension credentials enter MAIN.
export default function stageJournal() {
  const event = 'sms-' + crypto.randomUUID();
  Object.defineProperty(window,event,{configurable:true,value:journal});
  setTimeout(()=>Reflect.deleteProperty(window,event),5000);
  return event;
}
