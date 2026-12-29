import { approvedAsset, dshKey, localPattern } from "./dsh-access";

async function records() {
  const { local } = browser.storage;
  const keys = local.getKeys
    ? (await local.getKeys()).filter((k) => k.startsWith("dsh:"))
    : null;
  return Object.keys(await local.get(keys)).filter(
    (k) => k.startsWith("dsh:") && URL.canParse(k.slice(4)),
  );
}
export async function usesDsh(pattern: string) {
  return (await records()).some(
    (key) => localPattern(new URL(key.slice(4))) === pattern,
  );
}
function resume(origin: string, asset: string) {
  const host = window as Window & {
    __smsDshInit?: (origin: string, command: string, asset: string) => unknown;
  };
  const init = host.__smsDshInit;
  delete host.__smsDshInit;
  if (location.origin === origin && window === top && init)
    return init(origin, "resume", asset);
}
function matches(origin: string, asset: string) {
  return (
    window === top &&
    location.origin === origin &&
    location.pathname === "/" &&
    Array.from(document.scripts).some((s) => s.src === origin + asset) &&
    document.querySelectorAll(
      "[data-composer-input=true][contenteditable=true][data-lexical-editor=true][role=textbox]",
    ).length === 1
  );
}
function watch(key: string, asset: string) {
  const globals = globalThis as unknown as {
    browser?: typeof browser;
    chrome: typeof browser;
  };
  const changes = (globals.browser ?? globals.chrome).storage.onChanged;
  const changed = (
    delta: Record<string, { newValue?: unknown }>,
    area: string,
  ) => {
    if (area === "local" && delta[key] && delta[key].newValue !== asset) {
      changes.removeListener(changed);
      window.dispatchEvent(new Event("sms:dsh-revoke"));
    }
  };
  changes.addListener(changed);
}
async function activate(tabId: number, origin: string, asset: string) {
  const { scripting } = browser;
  const target = { tabId };
  await scripting.executeScript({
    target,
    func: watch,
    args: [dshKey(origin), asset],
  });
  await scripting.executeScript({
    target,
    world: "MAIN",
    files: ["/chunks/dsh-web.js"],
  });
  await scripting.executeScript({
    target,
    world: "MAIN",
    func: resume,
    args: [origin, asset],
  });
}
export function dshResume(
  enqueue: (work: () => Promise<unknown>) => Promise<unknown>,
  release: (pattern: string) => Promise<unknown>,
) {
  const {
    runtime,
    storage: { local },
    permissions,
    tabs,
  } = browser;
  async function forget(origin: string) {
    await local.remove(dshKey(origin));
  }
  permissions.onRemoved.addListener(({ origins }) => {
    if (origins)
      void enqueue(async () => {
        for (const key of await records()) {
          const origin = key.slice(4);
          const pattern = localPattern(new URL(origin));
          if (
            pattern &&
            (origins.includes(pattern) ||
              !(await permissions.contains({ origins: [pattern] })))
          )
            await forget(origin);
        }
      });
  });
  const pending = new Map<string, object>();
  runtime.onMessage.addListener((msg, sender, reply) => {
    if (
      sender.id !== runtime.id ||
      sender.url !== runtime.getURL("/popup.html") ||
      sender.tab?.incognito ||
      msg?.type !== "dsh" ||
      typeof msg.origin !== "string" ||
      !URL.canParse(msg.origin)
    )
      return;
    const { origin, asset } = msg,
      url = new URL(origin),
      pattern = localPattern(url);
    if (
      !pattern ||
      url.origin !== origin ||
      (asset !== null && !approvedAsset(asset))
    )
      return;
    const token = {};
    pending.set(origin, token);
    const request =
      asset && import.meta.env.BROWSER === "chrome"
        ? permissions.request({ origins: [pattern] })
        : Promise.resolve(true);
    void request
      .catch(() => false)
      .then((ok) =>
        enqueue(async () => {
          if (pending.get(origin) !== token) return false;
          pending.delete(origin);
          if (!ok) return false;
          if (asset === null) {
            await forget(origin);
            return release(pattern);
          } else {
            if (!(await permissions.contains({ origins: [pattern] })))
              return false;
            const key = dshKey(origin);
            let recorded = false;
            try {
              const tab = await tabs.get(msg.tabId);
              if (
                tab.incognito ||
                !tab.url ||
                new URL(tab.url).origin !== origin ||
                (await local.get(key))[key]
              )
                return false;
              const [frame] = await browser.scripting.executeScript({
                target: { tabId: msg.tabId },
                func: matches,
                args: [origin, asset],
              });
              if (!frame?.result) return false;
              await local.set({ [key]: asset });
              recorded = true;
              await activate(msg.tabId, origin, asset);
            } catch {
              if (recorded) await forget(origin);
              recorded = false;
              return false;
            } finally {
              if (!recorded) await release(pattern);
            }
          }
          return true;
        }),
      )
      .then(reply);
    return true;
  });
  tabs?.onUpdated?.addListener((tabId, change, tab) => {
    if (
      change.status !== "complete" ||
      !tab.url ||
      tab.incognito ||
      !tab.url.startsWith("http:")
    )
      return;
    const url = new URL(tab.url),
      pattern = localPattern(url);
    if (!pattern || url.pathname !== "/") return;
    const { origin } = url,
      key = dshKey(origin);
    void enqueue(async () => {
      const asset = (await local.get(key))[key];
      if (!approvedAsset(asset)) return;
      if (!(await permissions.contains({ origins: [pattern] })))
        return forget(origin);
      await activate(tabId, origin, asset);
    });
  });
}
