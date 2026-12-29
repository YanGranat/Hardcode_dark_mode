import assert from "node:assert/strict";
import http from "node:http";
import { createBrowserHarness, decodePng } from "./support/browser.mjs";

const server = http.createServer((request, response) => {
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(request.url === "/canvas"
    ? '<!doctype html><style>body{background:black;margin:20px;height:60px}</style><div style="height:30px"></div>'
    : `<!doctype html><style>body{margin:0;background:white}#work{width:600px;height:200px;background:white}.card{height:40px}</style>
      <div id="work"><div id="keep">Keep</div><div id="second">Second</div><div id="counter">0</div><div id="empty"></div></div>
      <section id="cards"><div class="card css-1abc23" id=":r1:">First</div><div class="card css-4def56" id=":r2:">Second</div></section>
      ${"<div class=row>row</div>".repeat(3000)}`);
});
const harness = createBrowserHarness({ server, headless: true, name: "Render updates", timeout: 60000 });
await harness.run(async () => {
  harness.deadline();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const context = await harness.launch();
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${new URL(worker.url()).host}/popup/popup.html`);
  const page = await context.newPage(), origin = "http://127.0.0.1";
  await page.goto(`${origin}:${server.address().port}/canvas`);
  const send = async message => {
    const result = await popup.evaluate(message => chrome.runtime.sendMessage(message), { origin, ...message });
    assert.equal(result.ok, true, result.error);
  };
  await send({ type: "hdm-universal-add-site", url: page.url() });
  await page.waitForFunction(() => document.documentElement.classList.contains("dmx-on"));
  await page.bringToFront();
  for (const color of ["#000000", "#000001", "#ffff00", "#ff0000"]) {
    await page.evaluate(color => document.body.style.backgroundColor = color, color);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator("[data-hdm-universal-body-style]").count(), 0, color);
    const pixel = async (x, y) => (await decodePng(page, await page.screenshot({ clip: { x, y, width: 1, height: 1 } }))).pixels;
    const canvas = await pixel(5, 5);
    assert.deepEqual(canvas, await pixel(100, 40), `${color}: body and canvas agree`);
    assert.deepEqual(canvas, await pixel(100, 700), `${color}: short body fills canvas`);
  }
  console.log("PASS opaque zero-blue backgrounds preserve the complete canvas");

  await page.goto(`${origin}:${server.address().port}/`);
  await page.waitForFunction(() => document.documentElement.classList.contains("dmx-on"));
  const pageFilter = await page.locator("html").evaluate(node => getComputedStyle(node).filter);
  await page.evaluate(() => {
    const host = document.createElement("section"), image = document.createElement("img");
    host.id = "media-host"; image.id = "media-image";
    document.body.append(image, host);
    host.attachShadow({ mode: "open" }).append(document.createElement("img"));
  });
  await page.waitForFunction(() => document.getElementById("media-host").shadowRoot.querySelector("[data-hdm-universal-shadow-style]"));
  const filters = await page.evaluate(() => [getComputedStyle(document.getElementById("media-image")).filter,
    getComputedStyle(document.getElementById("media-host").shadowRoot.querySelector("img")).filter]);
  assert.equal(filters[0], filters[1], "document and shadow media share the same compensation");
  await page.evaluate(async () => {
    const parent = document.createElement("section"); parent.id = "neutral-parent";
    const image = document.createElement("img"); image.id = "neutral-image";
    const values = [0, 26, 64, 128, 191, 230, 255];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="112" height="16">${values.map((value, index) =>
      `<rect x="${index * 16}" width="16" height="16" fill="rgb(${value},${value},${value})"/>`).join("")}</svg>`;
    image.src = "data:image/svg+xml," + encodeURIComponent(svg);
    parent.append(image); document.body.prepend(parent); await image.decode();
  });
  const neutralPixels = () => page.locator("#neutral-image").screenshot().then(png => decodePng(page, png));
  const neutralPage = await neutralPixels();
  for (const [index, expected] of [26, 26, 64, 128, 191, 229, 229].entries()) {
    const offset = (8 * neutralPage.width + index * 16 + 8) * 4;
    assert(neutralPage.pixels.slice(offset, offset + 3).every(channel => Math.abs(channel - expected) <= 1),
      `media neutral ${index} retains its midtone instead of inheriting compressed page contrast`);
  }
  await send({ type: "hdm-universal-set-mode", mode: "selected" });
  await send({ type: "hdm-inversion-save", rule: { path: ["#neutral-parent"] } });
  await page.waitForFunction(() => document.getElementById("neutral-image").getAttribute("data-hdm-invert-media") === "root");
  assert.deepEqual((await neutralPixels()).pixels, neutralPage.pixels, "page and selected media retain identical neutral colors");
  await send({ type: "hdm-inversion-remove", path: ["#neutral-parent"] });
  await send({ type: "hdm-universal-set-mode", mode: "page" });
  await page.locator("#neutral-parent").evaluate(node => node.remove());
  console.log("PASS media compensation restores neutral midtones consistently in page and selected modes");
  const tabId = await popup.evaluate(async url => (await chrome.tabs.query({})).find(tab => tab.url === url).id, page.url());
  const isolated = async operation => (await worker.evaluate(async ({ tabId, operation }) =>
    chrome.scripting.executeScript({ target: { tabId }, func: operation => {
      if (operation === "install") {
        globalThis.renderCounts = { queries: 0, spans: 0, ownership: 0 };
        const query = Document.prototype.querySelectorAll, create = document.createElement.bind(document), owned = HdmSelectors.owned;
        Document.prototype.querySelectorAll = function (...args) { renderCounts.queries++; return query.apply(this, args); };
        document.createElement = function (name, ...args) { if (name === "span") renderCounts.spans++; return create(name, ...args); };
        HdmSelectors.owned = function (...args) { renderCounts.ownership++; return owned(...args); };
      }
      if (operation === "reset") renderCounts.queries = renderCounts.spans = renderCounts.ownership = 0;
      if (operation === "selection") {
        const first = document.querySelector(".card"), rule = HdmSelectors.ruleFor(first), other = first.nextElementSibling;
        [first.id, other.id] = [other.id, first.id]; first.className = "card css-9new99";
        return { rule, exact: HdmSelectors.resolveRule(rule) === first, group: HdmSelectors.groupRuleFor(first) };
      }
      return renderCounts;
    }, args: [operation] }), { tabId, operation }))[0].result;
  await send({ type: "hdm-exclusion-add", rule: { path: ["#keep"] } });
  await send({ type: "hdm-exclusion-add", rule: { path: ["#second"] } });
  await page.waitForFunction(() => document.querySelectorAll("[data-hdm-excluded]").length === 2);
  await isolated("install");
  const frames = async operation => page.evaluate(async operation => {
    for (let index = 0; index < 60; index++) {
      if (operation === "text") document.getElementById("counter").textContent = String(index);
      else for (const node of document.querySelectorAll(".row:nth-child(-n+65)")) node.style.transform = `translateX(${index % 2}px)`;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    await new Promise(resolve => requestAnimationFrame(resolve));
  }, operation);
  await page.evaluate(async () => {
    const feed = document.createElement("aside");
    document.body.append(feed);
    for (let i = 0; i < 5; i++) {
      feed.className = "tick-" + i;
      feed.replaceChildren(document.createElement("span"));
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    feed.remove();
  });
  assert.equal((await isolated("counts")).queries, 0, "unrelated branches do not trigger selector scans");
  await frames("text");
  assert.equal((await isolated("counts")).queries, 0, "text-only updates must not rescan simple rules");
  await send({ type: "hdm-universal-set-mode", mode: "selected" });
  await send({ type: "hdm-inversion-save", rule: { path: ["#work"] } });
  await page.waitForFunction(() => document.getElementById("work").hasAttribute("data-hdm-inverted"));
  const status = () => popup.evaluate(({ tabId, origin }) =>
    chrome.tabs.sendMessage(tabId, { type: "hdm-rule-status", origin }, { frameId: 0 }), { tabId, origin });
  assert.equal((await status()).missing.length, 0);
  await page.locator("#work").evaluate(node => node.id = "hidden-work");
  assert.equal((await status()).missing.length, 1);
  await page.locator("#hidden-work").evaluate(node => node.id = "work");
  await page.waitForSelector("#work[data-hdm-inverted]");
  assert.equal((await status()).missing.length, 0);
  assert.equal(await page.locator("#work").evaluate(node => getComputedStyle(node).filter), pageFilter,
    "selected blocks and page surfaces share the inversion formula");
  await isolated("reset");
  await frames("transform");
  const counts = await isolated("counts");
  assert.deepEqual([counts.queries, counts.spans, counts.ownership], [0, 0, 0], "unrelated transforms bypass parsing, ownership and selector scans");
  console.log("PASS text and transform activity performs no rule scans or inline-style parsing");

  await send({ type: "hdm-inversion-remove", path: ["#work"] });
  await send({ type: "hdm-inversion-save", rule: { path: ["#empty:empty"] } });
  const empty = page.locator("#empty");
  await empty.waitFor({ state: "attached" });
  await page.waitForFunction(() => document.getElementById("empty").hasAttribute("data-hdm-inverted"));
  await empty.evaluate(node => node.textContent = "text");
  await page.waitForFunction(() => !document.getElementById("empty").hasAttribute("data-hdm-inverted"));
  await empty.evaluate(node => node.firstChild.data = "");
  await page.waitForFunction(() => document.getElementById("empty").hasAttribute("data-hdm-inverted"));
  console.log("PASS imported text-sensitive selectors retain child and character-data invalidation");

  const selection = await isolated("selection");
  assert.equal(selection.exact, true, "reassigned generated IDs cannot redirect a new rule");
  assert(!JSON.stringify(selection.rule).includes(":r"));
  assert.deepEqual(selection.group.path, ["div.card"]);
  console.log("PASS generated IDs and hash classes do not own new exact or similar rules");

  await page.evaluate(() => {
    const outer = document.createElement("section"); outer.id = "dynamic-media";
    outer.innerHTML = '<div id="dynamic-keep" style="width:100px;height:100px;background:#234567"></div>';
    document.body.prepend(outer);
  });
  const replaceRules = exclusions => send({ type: "hdm-library-import", sites: [{ origin, enabled: true, mode: "page", exclusions }] });
  await replaceRules([{ path: ["#dynamic-keep"] }]);
  const marker = "data-hdm-excluded";
  await page.waitForFunction(() => document.getElementById("dynamic-keep").getAttribute("data-hdm-excluded") === "root");
  const capture = () => page.locator("#dynamic-keep").screenshot().then(png => decodePng(page, png));
  const original = await capture();
  await page.locator("#dynamic-media").evaluate(node => node.style.backgroundImage = "url(data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20width=%221%22%20height=%221%22%3E%3Crect%20width=%221%22%20height=%221%22%20fill=%22red%22/%3E%3C/svg%3E)");
  await page.waitForFunction(() => document.getElementById("dynamic-keep").getAttribute("data-hdm-excluded") === "inside");
  assert.deepEqual((await capture()).pixels, original.pixels, "a new media ancestor must not compensate the exclusion twice");
  await page.locator("#dynamic-media").evaluate(node => node.style.removeProperty("background-image"));
  await page.waitForFunction(() => document.getElementById("dynamic-keep").getAttribute("data-hdm-excluded") === "root");
  assert.deepEqual((await capture()).pixels, original.pixels, "removing a media ancestor restores standalone compensation");
  console.log("PASS whole-page exclusions track inline media ancestors without changing protected pixels");

  await page.evaluate(() => {
    const form = document.createElement("form");
    form.innerHTML = '<button id="state-button" type="button">State</button><input id="state-input" type="checkbox">';
    document.body.prepend(form);
  });
  await replaceRules([{ path: ["button:disabled"], matchAll: true }, { path: ["input:checked"], matchAll: true }]);
  const hasMarker = selector => page.locator(selector).getAttribute(marker);
  assert.equal(await hasMarker("#state-button"), null);
  assert.equal(await hasMarker("#state-input"), null);
  await page.evaluate(() => {
    document.getElementById("state-button").disabled = true;
    document.getElementById("state-input").checked = true;
  });
  await page.waitForFunction(() => ["state-button", "state-input"].every(id => document.getElementById(id).hasAttribute("data-hdm-excluded")));
  await page.evaluate(() => {
    document.getElementById("state-button").disabled = false;
    document.getElementById("state-input").checked = false;
  });
  await page.waitForFunction(() => ["state-button", "state-input"].every(id => !document.getElementById(id).hasAttribute("data-hdm-excluded")));
  console.log("PASS imported state selectors follow attributes and property-only changes without synthetic events");

  await page.evaluate(() => {
    const work = document.createElement("section"); work.id = "state-work";
    work.style.cssText = "width:120px;height:120px;background:white";
    work.innerHTML = '<input type="checkbox" class="state-group" style="display:none">'.repeat(501);
    document.body.prepend(work);
  });
  await send({ type: "hdm-universal-set-mode", mode: "selected" });
  await send({ type: "hdm-inversion-save", rule: { path: ["#state-work"],
    protections: [{ path: ["input.state-group:checked"], matchAll: true }] } });
  await page.waitForFunction(() => document.getElementById("state-work").hasAttribute("data-hdm-inverted"));
  assert.equal(await page.locator("#state-work").getAttribute("data-hdm-cutout"), null);
  await page.evaluate(() => document.querySelectorAll("input.state-group").forEach(input => input.checked = true));
  await page.waitForFunction(() => document.getElementById("state-work").getAttribute("data-hdm-cutout") === "blocked");
  await page.evaluate(() => document.querySelectorAll("input.state-group").forEach(input => input.checked = false));
  await page.waitForFunction(() => !document.getElementById("state-work").hasAttribute("data-hdm-cutout"));
  console.log("PASS property-only group overflow suspends protection safely and releases it when matches disappear");

  harness.deadline();
  const domain = "https://library.test", child = "https://docs.library.test";
  await context.route("https://*.library.test/**", route => route.fulfill({
    contentType: "text/html", body: `<!doctype html><style>
      body{background:white;margin:0}body[data-theme="night"]{background:#111}
      @media(prefers-color-scheme:dark){body{background:#181818}}
      #surface{width:320px;height:180px;background:#eee;view-transition-name:surface}
      #original{width:120px;height:90px;background:#245675}
      ::view-transition-group(*){animation-duration:20s}
      </style><div id="surface"><div id="original"></div></div>
      <table style="position:absolute;left:400px;top:0;width:200px;height:60px"><tr><td>Contents</td></tr></table>
      <div id="plain" style="background-image:none"></div>
      <div id="gradient" style="background-image:linear-gradient(white,white)"></div>
      <div id="shorthand" style="background:url(data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==)"></div>
      <div id="container"><div class="Card_root__a1B2c" id="_r_3_"></div></div>`
  }));
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(child);
  const on = expected => page.waitForFunction(value => document.documentElement.classList.contains("dmx-on") === value, expected);
  const settings = options => send({ type: "hdm-site-options", origin: domain, options });
  await send({ type: "hdm-universal-add-site", url: domain });
  await settings({ subdomains: true, skipDark: true });
  await on(true);
  await page.reload(); await on(true);
  const filtersFor = () => page.evaluate(() => ["plain","gradient","shorthand"].map(id => getComputedStyle(document.getElementById(id)).filter));
  const [plain, gradient, shorthand] = await filtersFor();
  assert.equal(plain, "none"); assert.equal(gradient, "none"); assert.match(shorthand, /invert/);
  await send({ type: "hdm-exclusion-add", origin: domain, rule: { path: ["#shorthand"], invertMedia: true } });
  await page.waitForFunction(() => getComputedStyle(document.getElementById("shorthand")).filter === "none");
  await page.emulateMedia({ colorScheme: "dark" }); await on(false);
  await page.emulateMedia({ colorScheme: "light" }); await on(true);
  await page.evaluate(() => document.body.dataset.theme = "night"); await on(false);
  await page.evaluate(() => delete document.body.dataset.theme); await on(true);
  const rgb = async (x, y) => (await decodePng(page, await page.screenshot({ clip: { x, y, width: 2, height: 2 } }))).pixels[0];
  const initial = await rgb(200, 120);
  assert(initial < 50);
  await page.evaluate(async () => {
    window.transition = document.startViewTransition(() => document.body.dataset.step = "2");
    await transition.ready;
  });
  assert(Math.abs(await rgb(200, 120) - initial) <= 2, "named snapshots retain page colors during transitions");
  await page.evaluate(() => transition.skipTransition());
  const actual = await popup.evaluate(async url => (await chrome.tabs.query({})).find(tab => tab.url?.startsWith(url)).id, child);
  const [dynamic] = await worker.evaluate(tabId => chrome.scripting.executeScript({ target: { tabId }, func: () => {
    const card = document.querySelector("#container div");
    const rule = HdmSelectors.ruleFor(card);
    const other = document.body.appendChild(document.createElement("div"));
    other.id = card.id; card.id = "«r6»"; card.className = "Card_root__b7F2b";
    const survived = HdmSelectors.resolveRule(rule) === card;
    card.className = "newsletter";
    const newsletter = HdmSelectors.ruleFor(card);
    other.className = "newsletter";
    return { survived, disambiguated: HdmSelectors.resolveRule(newsletter) === card };
  }}), actual);
  assert.deepEqual(dynamic.result, { survived: true, disambiguated: true });
  await settings({ brightness: 65, contrast: 100 });
  await page.waitForFunction(() => getComputedStyle(document.documentElement).filter.includes("brightness"));
  assert(await rgb(200, 120) < initial - 8);
  await send({ type: "hdm-universal-set-mode", origin: domain, mode: "selected" });
  await send({ type: "hdm-inversion-save", origin: domain, rule: { path: ["#surface"], protections: [{ path: ["#original"] }] } });
  await page.waitForFunction(() => document.querySelector("#surface").getAttribute("data-hdm-cutout") === "mask");
  assert.equal(await rgb(30, 30), 36, "a tone change preserves the unfiltered region");
  assert(await rgb(200, 120) < initial - 8);
  await settings({ brightness: 100, contrast: 100 });
  await page.waitForFunction(() => !document.querySelector('feComponentTransfer[result="brightness"]'));
  assert(Math.abs(await rgb(200, 120) - initial) <= 2);
  await send({ type: "hdm-inversion-save", origin: domain, rule: { path: ["table"] } });
  await page.waitForSelector("table[data-hdm-inverted]");
  assert(await rgb(570, 10) > 245, "transparent regions do not acquire a background over the page");
  assert(await rgb(625, 10) > 245, "the surrounding page stays light");
  await send({ type: "hdm-universal-add-site", url: child, enabled: false });
  await on(false); await page.reload(); await on(false);
  await send({ type: "hdm-universal-remove-site", origin: child }); await on(true);
  await settings({ subdomains: false }); await on(false);
  console.log("PASS inherited settings, dynamic native themes, media, transitions, selectors and protected colors");
});
