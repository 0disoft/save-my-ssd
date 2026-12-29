import { journal } from './journal.ts';

// Only the random event name crosses worlds. No extension credentials enter MAIN.
export default function stageJournal() {
  const scope = window;
  const event = 'sms-' + crypto.randomUUID();
  function create(...args: Parameters<typeof journal>) {
    const log = journal(...args);
    // A synchronous start can consume the factory but return without any hooks.
    // A successful start owns the slot until its normal final report.
    queueMicrotask(() => {
      if (args[0].running && !(Symbol.for('save-my-ssd.observer.v7') in scope)) log.report(true, 0);
    });
    return log;
  }
  Object.defineProperty(scope, event, { configurable: true, value: create });
  setTimeout(() => {
    // The live observer consumes this property at startup and sends its own
    // final notice. Only an abandoned receiver needs an expiry notice.
    if (Reflect.get(scope, event) !== create) return;
    Reflect.deleteProperty(scope, event);
    scope.dispatchEvent(new CustomEvent(event, { detail: 'X' }));
  }, 5000);
  return event;
}
