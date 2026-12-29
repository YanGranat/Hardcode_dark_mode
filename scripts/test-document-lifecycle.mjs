import assert from "node:assert/strict";
import http from "node:http";
import { createBrowserHarness, waitForAsync } from "./support/browser.mjs";

const server = http.createServer((_, response) => {
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end('<!doctype html><html><head><style>html,body{margin:0}body{min-height:100vh}iframe{width:100px;height:100px;border:0}</style></head><body><div id="work" style="width:400px;height:200px;background:white"><span id="keep">keep</span></div><iframe src="about:blank"></iframe></body></html>');
});
const harness = createBrowserHarness({ server, headless: true, name: "Document lifecycle", timeout: 60000 });
await harness.run(async () => {
  harness.deadline();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const context = await harness.launch();
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker", { timeout: 15000 });
  let popup = await context.newPage();
  await popup.goto(`chrome-extension://${new URL(worker.url()).host}/popup/popup.html`);
  // The same server under another host name is a site that is never added to the library.
  // It is opened first: the themed page must stay the foreground tab, or its frames slow down.
  const outsider = await context.newPage();
  await outsider.goto(`http://localhost:${server.address().port}`);
  await outsider.evaluate(() => {
    document.documentElement.classList.add("dmx-site");
    window.extensionTraces = [];
    for (const type of ["hdm-controller-replace", "hdm-shadow-root", "hdm-shadow-enable", "hdm-shadow-disable"]) {
      document.addEventListener(type, () => window.extensionTraces.push(type), true);
    }
    new MutationObserver(records => window.extensionTraces.push(...records.map(record => record.type)))
      .observe(document, { subtree: true, childList: true, attributes: true });
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const send = async message => {
    const response = await popup.evaluate(message => chrome.runtime.sendMessage(message), message);
    assert.equal(response.ok, true, response.error);
    return response;
  };
  await send({ type: "hdm-universal-add-site", url: page.url() });
  await page.waitForFunction(() => document.documentElement.classList.contains("dmx-on"));
  const shim = '[data-hdm-universal-body-style]';
  assert.equal(await page.locator(shim).count(), 1);
  const blank = page.frames().find(frame => frame.url() === "about:blank");
  await blank.waitForFunction(() => document.documentElement.classList.contains("dmx-on"));
  assert.equal(await blank.locator(shim).count(), 0, "transparent embedded frames retain their canvas");
  const backgroundChurn = await page.evaluate(async () => {
    const original = document.querySelector("[data-hdm-universal-body-style]");
    let writes = 0;
    const observer = new MutationObserver(records => {
      for (const record of records) for (const node of [...record.addedNodes, ...record.removedNodes]) {
        if (node === original) writes++;
      }
    });
    observer.observe(document, { subtree: true, childList: true });
    for (let index = 0; index < 16; index++) {
      document.body.style.setProperty("--progress", String(index));
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    await new Promise(resolve => requestAnimationFrame(resolve));
    observer.disconnect();
    return { writes, retained: original === document.querySelector("[data-hdm-universal-body-style]") };
  });
  assert.equal(backgroundChurn.writes, 0, "unrelated body style changes must not detach the fallback stylesheet");
  assert.equal(backgroundChurn.retained, true);
  for (const target of ["body", "html"]) {
    await page.evaluate(target => document.querySelector(target).style.backgroundColor = "rgb(12, 34, 56)", target);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator(shim).count(), 0, "a site-owned background replaces the provisional canvas");
    assert.equal(await page.locator(target).evaluate(element => getComputedStyle(element).backgroundColor), "rgb(12, 34, 56)");
    await page.evaluate(target => document.querySelector(target).style.removeProperty("background-color"), target);
    await page.waitForFunction(() => !!document.querySelector('[data-hdm-universal-body-style]'));
    await page.evaluate(target => document.querySelector(target).style.backgroundColor = "color(srgb .1 .2 .3 / 0)", target);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator(shim).count(), 1, "zero-alpha colors retain the transparent canvas fallback");
    await page.evaluate(target => document.querySelector(target).style.removeProperty("background-color"), target);
  }
  await page.evaluate(() => {
    const style = document.createElement("style"); style.id = "late-theme";
    style.textContent = "body{background:#123456}"; document.head.append(style);
  });
  await page.waitForFunction(() => !document.querySelector('[data-hdm-universal-body-style]'));
  await page.locator("#late-theme").evaluate(element => element.remove());
  await page.waitForFunction(() => !!document.querySelector('[data-hdm-universal-body-style]'));
  console.log("PASS late site backgrounds and transparent embedded canvases");
  await page.emulateMedia({ media: "print" });
  assert.equal(await page.locator("html").evaluate(element => getComputedStyle(element).filter), "none");
  assert.equal(await page.locator("html").evaluate(element => getComputedStyle(element).backgroundColor), "rgba(0, 0, 0, 0)");
  await page.emulateMedia({ media: "screen" });
  await page.evaluate(() => {
    const root = document.createElement("html");
    root.innerHTML = '<head><style>html,body{margin:0}body{min-height:100vh}</style></head><body><div id="work" style="width:400px;height:200px;background:white"><span id="keep">keep</span></div></body>';
    document.replaceChild(root, document.documentElement);
  });
  await page.waitForFunction(() => document.documentElement.classList.contains("dmx-on"));
  await page.evaluate(() => { document.documentElement.className = "site-restored"; document.body.style.backgroundColor = "#123456"; });
  await page.waitForFunction(() => document.documentElement.classList.contains("dmx-on") && !document.querySelector('[data-hdm-universal-body-style]'));
  console.log("PASS root replacement rebinds marker and background observers");

  const tabId = await popup.evaluate(async url => (await chrome.tabs.query({})).find(tab => tab.url === url).id, page.url());
  await popup.evaluate(tabId => chrome.scripting.executeScript({ target: { tabId }, func: () => {
    globalThis.__hdmMediaQueries = [];
    for (const type of [Document, Element, ShadowRoot]) {
      const query = type.prototype.querySelectorAll;
      type.prototype.querySelectorAll = function(selector) {
        if (selector === 'img, video, iframe, [style*="url(" i]:where([style*="background" i])') globalThis.__hdmMediaQueries.push(this === document ? "document" : this.id || this.host?.id || this.localName);
        return query.call(this, selector);
      };
    }
  } }), tabId);

  await send({ type: "hdm-universal-set-mode", origin: "http://127.0.0.1", mode: "selected" });
  await send({ type: "hdm-inversion-save", origin: "http://127.0.0.1", rule: { path: ["#work"], label: "work", protections: [{ path: ["#keep"], label: "keep" }] } });
  await page.waitForFunction(() => document.getElementById("work").hasAttribute("data-hdm-cutout"));
  const queries = () => popup.evaluate(async tabId => (await chrome.scripting.executeScript({ target: { tabId }, func: () => globalThis.__hdmMediaQueries }))[0].result, tabId);
  assert((await queries()).includes("work"));
  assert(!(await queries()).includes("document"), "selected media searches stay inside selected branches");
  const before = (await queries()).length;
  await page.evaluate(() => { const node = document.createElement("div"); node.id = "unrelated"; document.body.append(node); });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const afterInsert = (await queries()).length;
  assert(afterInsert >= before);
  await page.evaluate(() => document.getElementById("unrelated").classList.toggle("unrelated-state"));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal((await queries()).length, afterInsert, "ID-only rules do not repaint for unrelated class changes");
  console.log("PASS selected media traversal and selector-dependent invalidation");
  // Count owned DOM writes over real rendering frames, not just the final state.
  await page.evaluate(() => { window.ownedWrites = 0; window.probe = new MutationObserver(records => { window.ownedWrites += records.filter(record => record.target.closest?.('[data-hdm-filter-resources]') || record.attributeName?.startsWith('data-hdm-')).length; }); window.probe.observe(document, { subtree: true, attributes: true, childList: true }); });
  await page.evaluate(() => new Promise(resolve => { let frames = 0; function next() { if (++frames === 12) resolve(); else requestAnimationFrame(next); } requestAnimationFrame(next); }));
  assert.equal(await page.evaluate(() => { window.probe.disconnect(); return window.ownedWrites; }), 0);
  console.log("PASS unchanged protected geometry performs no DOM writes");
  await popup.evaluate(tabId => chrome.scripting.executeScript({ target: { tabId }, func: () => {
    globalThis.__hdmStyleReads = 0;
    const original = globalThis.getComputedStyle;
    globalThis.getComputedStyle = function (...args) { globalThis.__hdmStyleReads++; return original.apply(this, args); };
  } }), tabId);
  await page.evaluate(() => new Promise(resolve => {
    let frames = 0;
    function next() { if (++frames === 16) resolve(); else requestAnimationFrame(next); }
    requestAnimationFrame(next);
  }));
  const styleReads = await popup.evaluate(async tabId => (await chrome.scripting.executeScript({
    target: { tabId }, func: () => globalThis.__hdmStyleReads
  }))[0].result, tabId);
  assert.equal(styleReads, 0, "idle cutouts reuse live computed declarations without rebuilding their plan");
  await page.evaluate(() => {
    const style = document.createElement("style"); style.id = "geometry-style";
    style.textContent = "#work { perspective: none; }"; document.head.append(style);
  });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.bringToFront();
  const cssMotion = await page.evaluate(async () => {
    for (let index = 0; index < 72; index++) await new Promise(resolve => requestAnimationFrame(resolve));
    const rule = document.getElementById("geometry-style").sheet.cssRules[0];
    const nextFrames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    rule.style.perspective = "100px"; await nextFrames();
    const blocked = document.getElementById("work").getAttribute("data-hdm-cutout");
    rule.style.perspective = "none"; await nextFrames();
    return { blocked, restored: document.getElementById("work").getAttribute("data-hdm-cutout") };
  });
  assert.deepEqual(cssMotion, { blocked: "blocked", restored: "mask" }, "CSSOM-only safety changes apply within rendering frames, including after idle");
  await page.locator("#geometry-style").evaluate(element => element.remove());
  console.log("PASS cached geometry retains CSSOM-only safety transitions");

  for (const [attribute, path, value] of [
    ["class", '[cl\\61 ss~="enabled"]', "enabled"],
    ["id", '[i\\64="identified"]', "identified"],
    ["data-state", '[data-state="ready"]', "ready"],
    ["title", '[ti\\74 le="ready"]', "ready"],
    ["style", '[style*="outline-color"]', "width:100px;height:100px;background:white;outline-color:red"],
  ]) {
    await page.evaluate(() => { const node = document.createElement("section"); node.id = "dependency"; node.style.cssText = "width:100px;height:100px;background:white"; document.body.append(node); });
    const target = await page.locator("#dependency").elementHandle();
    await send({ type: "hdm-inversion-save", origin: "http://127.0.0.1", rule: { path: [path], label: "section" } });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.locator("#dependency").evaluate((node, { attribute, value }) => node.setAttribute(attribute, value), { attribute, value });
    assert.equal(await page.locator(path).count(), 1, `native selector must match after changing ${attribute}: ${path}`);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator(path).getAttribute("data-hdm-inverted"), "root", `attribute changes update a saved selector's match: ${path}`);
    await page.locator(path).evaluate((node, attribute) => node.removeAttribute(attribute), attribute);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await target.getAttribute("data-hdm-inverted"), null,
      "a nonmatching attribute must release the selected rule");
    await target.evaluate(node => node.remove());
    await target.dispose();
    await send({ type: "hdm-inversion-remove", origin: "http://127.0.0.1", path: [path] });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  const current = await popup.evaluate(() => chrome.storage.local.get("universalSites"));
  const previousRule = current.universalSites.find(site => site.origin === "http://127.0.0.1").inclusions.find(rule => rule.path[0] === "#work");
  await send({ type: "hdm-inversion-save", origin: "http://127.0.0.1", previousRule,
    rule: { ...previousRule, protections: [{ path: ['[data-original="yes"]'] }] } });
  await page.waitForFunction(() => !document.getElementById("work").hasAttribute("data-hdm-cutout"));
  await page.evaluate(() => document.getElementById("keep").setAttribute("data-original", "yes"));
  await page.waitForFunction(() => document.getElementById("work").getAttribute("data-hdm-cutout") === "mask");
  await page.evaluate(() => document.getElementById("keep").removeAttribute("data-original"));
  await page.waitForFunction(() => !document.getElementById("work").hasAttribute("data-hdm-cutout"));
  await send({ type: "hdm-universal-set-mode", origin: "http://127.0.0.1", mode: "page" });
  await send({ type: "hdm-exclusion-add", origin: "http://127.0.0.1", rule: { path: ['[data-exempt="yes"]'] } });
  await page.evaluate(() => document.getElementById("keep").setAttribute("data-exempt", "yes"));
  await page.waitForFunction(() => document.getElementById("keep").getAttribute("data-hdm-excluded") === "root");
  await page.evaluate(() => document.getElementById("keep").removeAttribute("data-exempt"));
  await page.waitForFunction(() => !document.getElementById("keep").hasAttribute("data-hdm-excluded"));
  await send({ type: "hdm-universal-set-mode", origin: "http://127.0.0.1", mode: "selected" });
  console.log("PASS attribute and inline-style selectors update and release matches in both modes");

  await worker.evaluate(async () => {
    await sessionRestoration;
    await operationQueue;
    await applicationQueue;
  });
  await popup.evaluate(tabId => chrome.scripting.executeScript({ target: { tabId },
    func: () => globalThis.__hardcodeDarkModeUniversalController.refresh() }), tabId);
  await page.bringToFront();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const failedRefresh = await popup.evaluate(async tabId => (await chrome.scripting.executeScript({
    target: { tabId }, func: async () => {
      const original = chrome.runtime.sendMessage;
      const probe = globalThis.__hdmRetryProbe = { attempts: 0, successful: 0 };
      globalThis.__hdmRestoreRetryProbe = () => {
        chrome.runtime.sendMessage = original;
        delete globalThis.__hdmRetryProbe;
        delete globalThis.__hdmRestoreRetryProbe;
      };
      chrome.runtime.sendMessage = function (...args) {
        if (args[0]?.type !== "hdm-document-access") return original.apply(this, args);
        if (++probe.attempts === 1) return Promise.reject(Error("worker unavailable"));
        return original.apply(this, args).then(response => {
          if (response?.ok && response.allowed) probe.successful++;
          return response;
        });
      };
      return globalThis.__hardcodeDarkModeUniversalController.refresh();
    }
  }))[0].result, tabId);
  assert.equal(failedRefresh, false);
  try {
    await waitForAsync(popup, async tabId => {
      const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, func: () => globalThis.__hdmRetryProbe });
      return result.attempts >= 2 && result.successful >= 1;
    }, tabId, { timeout: 5000, polling: 100 });
  } finally {
    await popup.evaluate(tabId => chrome.scripting.executeScript({ target: { tabId }, func: () => globalThis.__hdmRestoreRetryProbe() }), tabId);
  }
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains("dmx-on")), true);
  console.log("PASS a transient worker failure recovers without another settings change");

  await page.evaluate(() => { window.documentToken = crypto.randomUUID(); });
  const token = await page.evaluate(() => window.documentToken);
  const extension = `chrome-extension://${new URL(worker.url()).host}`;
  const detail = await context.newPage();
  await detail.goto("chrome://extensions/");
  const developer = detail.locator("#devMode");
  if (!(await developer.evaluate(element => element.checked))) await developer.click();
  await detail.locator(`extensions-item[id="${new URL(worker.url()).host}"] #dev-reload-button`).click({ timeout: 5000 });
  await detail.goto(`chrome://extensions/?id=${new URL(worker.url()).host}`);
  await page.bringToFront();
  popup = await context.newPage();
  const retryUntil = Date.now() + 5000;
  while (true) {
    try { await popup.goto(`${extension}/popup/popup.html`); break; }
    catch (error) {
      const unavailable = error.message.includes("ERR_BLOCKED_BY_CLIENT") ||
        error.message.includes('is interrupted by another navigation to "chrome-error://chromewebdata/"');
      if (Date.now() >= retryUntil || !unavailable) throw error;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  await send({ type: "hdm-universal-set-enabled", origin: "http://127.0.0.1", enabled: false });
  await page.waitForFunction(() => !document.documentElement.classList.contains("dmx-on") && !document.querySelector("[data-hdm-cutout]"));
  await page.evaluate(() => { document.documentElement.classList.add("site-update"); });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains("dmx-on")), false);
  assert.equal(await page.evaluate(() => window.documentToken), token, "extension replacement does not navigate the page");
  assert.deepEqual(pageErrors, [], "document lifecycle changes do not throw into the page");
  console.log("PASS native extension reload retires stale controllers before later toggles");
  const resumed = await send({ type: "hdm-universal-set-enabled", origin: "http://127.0.0.1", enabled: true });
  assert.equal(resumed.warning ?? null, null, "reloaded document application must finish");
  await page.waitForFunction(() => document.documentElement.classList.contains("dmx-on"), null, { polling: 100 });
  const toggle = detail.locator("extensions-detail-view #enableToggle");
  async function setExtensionEnabled(enabled) {
    assert.equal(await detail.evaluate(() => document.querySelector("extensions-manager").shadowRoot
      .querySelector("extensions-detail-view").data.state), enabled ? "DISABLED" : "ENABLED");
    await toggle.focus();
    await toggle.press("Space");
    await detail.waitForFunction(enabled => document.querySelector("extensions-manager").shadowRoot
      .querySelector("extensions-detail-view").data.state === (enabled ? "ENABLED" : "DISABLED"), enabled);
  }
  for (let index = 0; index < 3; index++) {
    const currentWorker = context.serviceWorkers().find(worker => worker.url().startsWith(extension));
    await currentWorker.evaluate(() => sessionRestoration);
    await setExtensionEnabled(false);
    await page.evaluate(index => { document.documentElement.classList.add(`disabled-update-${index}`); }, index);
    await page.waitForFunction(() => !document.documentElement.classList.contains("dmx-on"), null, { polling: 100 });
    const waking = context.waitForEvent("serviceworker", { predicate: worker => worker.url().startsWith(extension), timeout: 5000 });
    await setExtensionEnabled(true);
    const restoredWorker = await waking;
    await restoredWorker.evaluate(() => sessionRestoration);
    await page.waitForFunction(() => document.documentElement.classList.contains("dmx-on"), null, { timeout: 5000, polling: 100 });
    assert.equal(await page.evaluate(() => window.documentToken), token, "re-enabling does not reload an open document");
  }
  console.log("PASS native extension re-enable restores an open document");
  assert.deepEqual(await outsider.evaluate(() => window.extensionTraces), [],
    "library changes and an extension reload send no event to a site outside the library and leave its page untouched");
  console.log("PASS a site outside the library observes nothing");
});
