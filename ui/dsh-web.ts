import { approvedAsset, dshKey, localPattern } from "../core/dsh-access";
declare function dshControl(
  origin: string,
  command: "read" | "start" | "stop" | "info" | "build",
): Promise<string | undefined>;

export default async function init() {
  const globals = globalThis as unknown as {
    browser?: typeof browser;
    chrome: typeof browser;
  };
  const api = globals.browser ?? globals.chrome;
  const current = async () =>
    (await api.tabs.query({ active: true, currentWindow: true }))[0];
  const tab = await current();
  if (!tab?.url || tab.id == null || tab.incognito) return;
  const site = new URL(tab.url);
  const { origin } = site,
    pattern = localPattern(site);
  if (!pattern) return;
  const tabId = tab.id,
    url = tab.url;
  const panel = document.getElementById("dsh-web")!;
  const button = panel.querySelector("button")!;
  const label = panel.querySelector<HTMLElement>(".dsh-detail")!;
  const remember = panel.querySelector<HTMLButtonElement>(".remember")!;
  const key = dshKey(origin);
  const message = (code: string) => {
    const item = panel.querySelector<HTMLElement>(
      '[data-code="' + code + '"]',
    )!;
    label.dataset.en = item.dataset.en ?? "";
    label.textContent = item.textContent;
  };
  async function run(command: "start" | "stop" | "info" | "build") {
    const active = await current();
    if (active?.id !== tabId || active.url !== url) throw Error();
    const [frame] = await api.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: dshControl,
      args: [origin, command],
    });
    return frame?.result;
  }
  async function update(command: "start" | "stop" | "info") {
    button.disabled = remember.disabled = true;
    try {
      const reason = await run(command);
      if (!reason) {
        panel.hidden = true;
        return;
      }
      const warning = panel.querySelector<HTMLElement>(".lookup-error")!;
      let approval: unknown, asset: string | undefined;
      try {
        approval = (await api.storage.local.get(key))[key];
        asset = await run("build");
        warning.hidden = true;
      } catch {
        warning.hidden = false;
      }
      let saved = Boolean(approval);
      remember.hidden = !warning.hidden || (!saved && !approvedAsset(asset));
      remember.dataset.saved = String(!!saved);
      remember.title = origin;
      remember.onclick = async () => {
        button.disabled = remember.disabled = true;
        let stopped = "off";
        try {
          if (
            !saved &&
            globals.browser &&
            !(await api.permissions.request({ origins: [pattern!] }))
          )
            throw Error();
          // Manual starts in an existing tab have no listener for a grant
          // created elsewhere. Stop the writer before releasing access.
          if (saved && (state === "on" || state === "failed")) {
            const result = await run("stop");
            if (result !== "off" && result !== "storage" && result !== "conflict") throw Error();
            stopped = result;
          }
          const ok = await api.runtime.sendMessage({
            type: "dsh",
            tabId,
            origin,
            asset: saved ? null : asset,
          });
          if (!ok) throw Error();
          if (saved) {
            saved = false;
            remember.dataset.saved = "false";
            remember.hidden = !approvedAsset(asset);
            panel.dataset.state = stopped === "off" ? "off" : "failed";
            message(stopped);
            button.onclick = () => void update(stopped === "off" ? "start" : "stop");
          } else await update("info");
        } catch {
          const recorded = await update("info");
          if (stopped !== "off") message(stopped);
          else if (saved && recorded === false) message("release");
          else if (saved || recorded === false) message("permission");
        } finally {
          button.disabled = remember.disabled = false;
        }
      };
      const item = Array.from(
        panel.querySelectorAll<HTMLElement>("[data-code]"),
      ).find((el) => el.dataset.code === reason);
      const state = item?.dataset.mode;
      if (!state) throw Error();
      panel.hidden = false;
      panel.dataset.state = state;
      button.hidden = state === "unsupported";
      message(
        saved && asset && asset !== approval && reason === "off"
          ? "changed"
          : reason,
      );
      button.onclick = () => void update(state === "off" ? "start" : "stop");
      button.disabled = remember.disabled = false;
      return warning.hidden ? saved : undefined;
    } catch {
      if (panel.hidden) return;
      panel.dataset.state = "failed";
      message("failed");
      button.hidden = true;
    }
  }
  document
    .getElementById("retry")!
    .addEventListener("click", () => update("info"));
  await update("info");
}
