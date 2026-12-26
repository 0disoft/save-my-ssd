import { dshReason, dshState } from "./dsh-state";

declare function dshControl(
  origin: string,
  command: "read" | "start" | "stop" | "info",
): string | undefined;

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
  const { origin, hostname, protocol } = new URL(tab.url);
  if (
    protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(hostname)
  )
    return;
  const tabId = tab.id,
    url = tab.url;
  const panel = document.getElementById("dsh-web")!;
  const button = panel.querySelector("button")!;
  const label = panel.querySelector("small")!;
  async function update(command: "start" | "stop" | "info") {
    button.disabled = true;
    try {
      const active = await current();
      if (active?.id !== tabId || active.url !== url) throw Error();
      const [frame] = await api.scripting.executeScript({
        target: { tabId },
        world: "MAIN",
        func: dshControl,
        args: [origin, command],
      });
      const reason = frame?.result;
      const state = reason && dshState(reason);
      if (!state) throw Error();
      const en = (await api.storage.local.get("language")).language === "en";
      panel.hidden = false;
      panel.dataset.state = state;
      button.hidden = state === "unsupported";
      label.textContent = dshReason(reason, !en);
      button.onclick = () => void update(state === "off" ? "start" : "stop");
      button.disabled = false;
    } catch {
      if (panel.hidden) return;
      panel.dataset.state = "failed";
      label.textContent = "⚠";
      button.hidden = true;
    }
  }
  document
    .getElementById("retry")!
    .addEventListener("click", () => update("info"));
  await update("info");
}
