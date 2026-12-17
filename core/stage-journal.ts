import { journal } from './journal.ts';

// Only the random event name crosses worlds. No extension credentials enter MAIN.
export default function stageJournal() {
  const event = 'sms-' + crypto.randomUUID();
  Object.defineProperty(window,event,{configurable:true,value:journal});
  setTimeout(() => {
    // The live observer consumes this property at startup and sends its own
    // final notice. Only an abandoned receiver needs an expiry notice.
    if (Reflect.get(window, event) !== journal) return;
    Reflect.deleteProperty(window, event);
    window.dispatchEvent(new CustomEvent(event, { detail: 'X' }));
  }, 5000);
  return event;
}
