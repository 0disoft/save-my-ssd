import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export function host(kind, stub) {
  const desktop = kind === "desktop",
    win = process.platform === "win32";
  if (!win && process.platform !== "linux") throw Error("Unsupported DSH OS");
  const binary = process.env.SMS_DSH_DESKTOP;
  const electron = desktop || (win && !process.env.SMS_DSH_CLI);
  if (desktop && !win && !binary)
    throw Error(
      "Linux desktop not verified: set SMS_DSH_DESKTOP to the official executable",
    );
  const exe = electron
    ? binary
      ? resolve(binary)
      : join(
          process.env.LOCALAPPDATA,
          "Programs",
          "DeepSeek Harness",
          "DeepSeek Harness.exe",
        )
    : process.env.SMS_DSH_CLI
      ? resolve(process.env.SMS_DSH_CLI)
      : "dsh";
  if (electron && !existsSync(exe)) throw Error("Missing DSH desktop");
  const cli = electron
    ? [
        "--expose-internals",
        join(
          dirname(exe),
          "resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js",
        ),
      ]
    : [];
  const root = mkdtempSync(join(tmpdir(), "sms-dsh-")),
    profile = join(root, "electron");
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !/^(DSH_|DEEPSEEK_|ELECTRON_|NODE_OPTIONS$)/i.test(key),
      ),
    ),
    DSH_HOME: join(root, "dsh"),
    HOME: root,
    USERPROFILE: root,
    DEEPSEEK_API_KEY: "test-only",
    DEEPSEEK_BASE_URL: stub.url,
    LANG: "en-US",
  };
  if (electron && !desktop) env.ELECTRON_RUN_AS_NODE = "1";

  if (!win) mkdirSync(join(root, "home"));
  if (!win)
    Object.assign(env, {
      HOME: join(root, "home"),
      XDG_DOCUMENTS_DIR: join(root, "home", "Documents"),
      USERPROFILE: join(root, "home"),
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_DATA_HOME: join(root, "data"),
      XDG_CACHE_HOME: join(root, "cache"),
    });
  return {
    exe,
    cli,
    env,
    root,
    profile,
    detached: !win,
    async close(proc) {
      if (proc?.pid && proc.exitCode === null) {
        if (win) {
          try {
            execFileSync("taskkill", ["/pid", String(proc.pid), "/t", "/f"], {
              windowsHide: true,
              stdio: "ignore",
            });
          } catch (e) {
            if (proc.exitCode === null) proc.kill();
          }
        } else {
          const stop = (signal) => {
            try {
              process.kill(-proc.pid, signal);
            } catch (e) {
              if (e.code !== "ESRCH") throw e;
            }
          };
          stop("SIGTERM");
          await sleep(600);
          stop("SIGKILL");
        }
      }
      await sleep(600);
      await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    },
  };
}

// Cold starts on rc.1 can still be loading plugins after the first window appears.
export async function desktopReady(app) {
  const page = await app.firstWindow({timeout:45000});
  await page.locator("[data-composer-input=true]").waitFor({timeout:90000});
  return page;
}
