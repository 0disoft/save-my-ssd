import type { PauseReason } from '../core/safety.ts';

export function watchEditor(options: AddEventListenerOptions, input: (e:InputEvent)=>void, leave: ()=>void,
  enter: (e:KeyboardEvent)=>void, pause:(reason:PauseReason)=>void) {
  window.addEventListener('beforeinput', input, options);
  window.addEventListener('input', input as EventListener, options);
  window.addEventListener('keydown', enter, options);
  for (const name of ['beforeunload', 'blur', 'visibilitychange', 'pointerdown', 'submit', 'popstate', 'hashchange']) {
    window.addEventListener(name, leave, options);
  }
  window.addEventListener('offline', () => pause('offline'), options);
  document.addEventListener('freeze', () => pause('lifecycle'), options);
  window.addEventListener('pageshow', event => { if (event.persisted) pause('lifecycle'); }, options);
  // The Navigation API covers pushState/replaceState without wrapping the site's history.
  const navigation = (window as Window & { navigation?: EventTarget }).navigation;
  if (!navigation) return false;
  navigation.addEventListener('navigate', () => pause('navigation'), options);
  navigation.addEventListener('currententrychange', leave, options);
  return true;
}
