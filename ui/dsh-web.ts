declare function dshControl(
  origin: string,
  command: "read" | "start" | "stop",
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
  const label = panel.querySelector("strong")!;
  async function update(command: "read" | "start" | "stop") {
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
      const state = frame?.result;
      if (state !== "on" && state !== "off" && state !== "failed")
        throw Error();
      const en = (await api.storage.local.get("language")).language === "en";
      panel.hidden = false;
      panel.dataset.state = state;
      label.textContent =
        "DSH Web · " +
        (state === "failed"
          ? en
            ? "Stopped"
            : "중단됨"
          : state === "on"
            ? en
              ? "On"
              : "최적화 켜짐"
            : en
              ? "Experimental"
              : "실험 기능");
      button.textContent =
        state === "off"
          ? en
            ? "Optimize this tab"
            : "이 탭 초안 최적화"
          : en
            ? "Turn off"
            : "최적화 끄기";
      button.onclick = () => void update(state === "off" ? "start" : "stop");
      button.disabled = false;
    } catch {
      if (command !== "read") label.textContent = "DSH Web · ⚠";
    }
  }
  await update("read");
}
