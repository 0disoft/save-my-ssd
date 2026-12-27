import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dshBuilds } from "../adapters/dsh-builds.ts";
import { base } from "../scripts/sources.mjs";
import { unpackExtension } from "./preview-package.mjs";
import { openAction, openPopup } from "../tests/chromium.mjs";

// Separate from the unmodified ZIP measurements. Grant only this temporary
// Chromium profile loopback access to avoid automating a native prompt.
export async function verifyWebResume(url, root, profile, asset) {
  const dir = join(root, "resume-extension");
  await unpackExtension(dir, readFileSync(".output/" + base + "-chrome.zip"));
  const path = join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(path));
  manifest.host_permissions = ["http://127.0.0.1/*"];
  writeFileSync(path, JSON.stringify(manifest));
  const selector = "[data-composer-input=true][contenteditable=true][data-lexical-editor=true][role=textbox]";
  for (const phase of ["remember", "restart", "revoked"]) {
    let close;
    try {
      const { page, ctx, evaluatePopup, url:popupUrl } = await openPopup({after:f => close=f}, async (page, context, optionsURL) => {
        // Wait for the freshly loaded extension's worker before navigating,
        // without activating a popup or asking it to start a writer.
        const options = await context.newPage();
        await options.goto(optionsURL);
        await options.locator("#sites p").waitFor();
        const key = "dsh:" + new URL(url).origin;
        const saved = await options.evaluate(async key => (await chrome.storage.local.get(key))[key],key);
        assert.equal(saved, phase === "restart" ? asset : undefined, phase + " stored build");
        await options.close();
        await page.bringToFront();
        await page.goto(url);
        await page.locator(selector).waitFor();
        assert.equal(await page.locator(selector).count(), 1);
        assert.ok(await page.evaluate(asset => Array.from(document.scripts).some(s => s.src === location.origin + asset),asset));
        if (phase === "restart") await page.waitForFunction(() => !!window.__smsDshWeb1);
      }, dir, profile);
      await evaluatePopup("");
      async function state(mode, saved, click) {
        await evaluatePopup(`
          const panel = document.querySelector('#dsh-web');
          const remember = panel.querySelector('.remember');
          ${click ? "panel.querySelector('" + click + "').click();" : ""}
          for(let i=0; i<200; i++) {
            if(!panel.hidden && !remember.disabled && remember.dataset.saved === "${saved}" &&
               panel.dataset.state === "${mode}") return;
            await new Promise(resolve=>setTimeout(resolve,50));
          }
          throw Error("Unexpected remember state: " + panel.dataset.state + "/" + remember.dataset.saved);
        `);
      }
      await state(phase === "restart" ? "on" : "off", phase === "restart");
      if (phase === "remember") {
        await state("on", false, "button");
        await state("on", true, ".remember");
      } else if (phase === "restart") {
        await state("off", false, ".remember");
      }
      assert.equal(await page.evaluate(() => !!window.__smsDshWeb1),phase === "remember");
      const session = await ctx.browser().newBrowserCDPSession();
      if (phase === "remember") {
        const opened = ctx.waitForEvent("page");
        await session.send("Target.createTarget", {url:"about:blank",newWindow:true});
        const other = await opened;
        await other.goto(url);
        await other.locator(selector).waitFor();
        await other.waitForFunction(() => window.__smsDshReason === "busy");
        assert.equal(await other.evaluate(() => !!window.__smsDshWeb1),false);
        await other.close();
        await page.bringToFront();
        assert.ok(await page.evaluate(() => !!window.__smsDshWeb1));
      } else if (phase === "revoked") {
        // The previous build's permission cannot activate this build.
        const settings = await ctx.newPage();
        await settings.goto(popupUrl.replace("popup.html", "options.html"));
        const key = "dsh:" + new URL(url).origin;
        const previous = Object.values(dshBuilds).find(path => path !== asset);
        assert.ok(previous);
        await settings.evaluate(({key, previous}) => chrome.storage.local.set({[key]:previous}), {key, previous});
        await page.bringToFront();
        await page.reload();
        await page.locator(selector).waitFor();
        const changed = await openAction(page, ctx, session, new URL(popupUrl).hostname);
        await changed.evaluatePopup("");
        await changed.evaluatePopup(`
          for (let i=0;i<200;i++){
            const panel = document.querySelector("#dsh-web");
            if(panel?.dataset.state==="off" && panel.querySelector(".remember").dataset.saved==="true" &&
              panel.innerText.includes("빌드 변경")) return;
            await new Promise(resolve=>setTimeout(resolve,50));
          }
          throw Error("Old build consent was not isolated");
        `);
        assert.equal(await page.evaluate(() => !!window.__smsDshWeb1),false);
        await changed.close();
        await session.send("Extensions.uninstall", {id:new URL(popupUrl).hostname});
        await page.reload();
        await page.locator(selector).waitFor();
        assert.equal(await page.evaluate(() => !!window.__smsDshWeb1),false);
      }
      console.log("web", phase, "passed");
    } finally { await close?.(); }
  }
}
