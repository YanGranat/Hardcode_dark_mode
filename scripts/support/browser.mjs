import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export function createBrowserHarness({ server, extension = true, headless = process.env.HDM_HEADLESS === "1",
  viewport = { width: 1000, height: 850 }, deviceScaleFactor, timeout = 0, name = "Browser", directory,
  extensionDirectory = project } = {}) {
  let context, scratch, watchdog, timeoutError;

  function deadline() {
    clearTimeout(watchdog);
    if (!timeout) return;
    watchdog = setTimeout(() => {
      timeoutError = Error(`${name} scenario exceeded ${timeout / 1000} seconds`);
      void context?.close().catch(error => console.error("Browser deadline cleanup:", error));
    }, timeout);
  }

  async function launch() {
    if (!process.env.HDM_PLAYWRIGHT_PATH) throw Error("Set HDM_PLAYWRIGHT_PATH to an installed Playwright entry point.");
    await context?.close();
    if (!scratch) {
      if (directory) {
        const target = path.resolve(directory);
        assert(!fs.existsSync(target), "Refuse to reuse an existing browser directory");
        fs.mkdirSync(target);
        scratch = target;
      } else {
        const base = path.resolve(process.env.HDM_TEMP_DIR || path.join(project, "temporary_files"));
        fs.mkdirSync(base, { recursive: true });
        scratch = fs.mkdtempSync(path.join(base, "browser-"));
      }
    }
    const { chromium } = await import(pathToFileURL(process.env.HDM_PLAYWRIGHT_PATH));
    context = await chromium.launchPersistentContext(path.join(scratch, "p"), {
      executablePath: process.env.HDM_CHROMIUM || undefined, headless, viewport,
      ...(deviceScaleFactor === undefined ? {} : { deviceScaleFactor }),
      ignoreDefaultArgs: ["--disable-blink-features=AutomationControlled", ...(extension ? ["--disable-extensions"] : [])],
      args: ["--enable-automation", ...(extension ? [`--disable-extensions-except=${path.resolve(extensionDirectory)}`, `--load-extension=${path.resolve(extensionDirectory)}`] : [])]
    });
    // State checks must also progress while a different test tab is foreground.
    const configured = new WeakSet();
    const configureWait = target => {
      if (!target.waitForFunction || configured.has(target)) return;
      configured.add(target);
      const wait = target.waitForFunction.bind(target);
      target.waitForFunction = (predicate, argument, options) => wait(predicate, argument, { polling: 100, ...options });
    };
    const configurePage = page => {
      configureWait(page);
      for (const frame of page.frames?.() || []) configureWait(frame);
      page.on?.("frameattached", configureWait);
    };
    context.on?.("page", configurePage);
    for (const page of context.pages()) configurePage(page);
    const page = context.pages()[0] || await context.newPage();
    const session = await context.newCDPSession(page);
    try {
      const command = await session.send("Browser.getBrowserCommandLine");
      assert(!command.arguments.some(value => value.includes("AutomationControlled")), "Unexpected browser automation override");
    } finally {
      await session.detach();
    }
    return context;
  }

  function removeScratch() {
    if (!scratch) return;
    assert.equal(fs.realpathSync(scratch), scratch, "Browser scratch directory changed");
    const inspect = directory => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const filename = path.join(directory, entry.name);
        let stat;
        try { stat = fs.lstatSync(filename); } catch (error) { if (error.code === "ENOENT") continue; throw error; }
        assert(!stat.isSymbolicLink(), "Refuse cleanup through symbolic links");
        if (entry.isDirectory()) inspect(filename);
      }
    };
    inspect(scratch);
    fs.rmSync(scratch, { recursive: true, maxRetries: 5, retryDelay: 100 });
    assert(!fs.existsSync(scratch), "Browser scratch cleanup did not finish");
  }

  async function run(operation) {
    if (!process.env.HDM_PLAYWRIGHT_PATH) {
      console.log(`SKIP ${name}: set HDM_PLAYWRIGHT_PATH to run browser checks.`);
      return;
    }
    let failed = false, failure;
    try { await operation(); } catch (error) { failed = true; failure = error; }
    clearTimeout(watchdog);
    const results = await Promise.allSettled([
      context?.close(),
      server && new Promise((resolve, reject) => {
        if (!server.listening) return resolve();
        server.close(error => error ? reject(error) : resolve());
      })
    ]);
    const failures = results.filter(result => result.status === "rejected").map(result => result.reason);
    if (results[0].status === "fulfilled") {
      try { removeScratch(); } catch (error) { failures.push(error); }
    }
    if (timeoutError) {
      failure = failed ? new AggregateError([timeoutError, failure], timeoutError.message, { cause: failure }) : timeoutError;
      failed = true;
    }
    if (failed && failures.length) throw new AggregateError([failure, ...failures], failure?.message || String(failure), { cause: failure });
    if (failed) throw failure;
    if (failures.length) throw new AggregateError(failures, "Browser fixture cleanup failed");
  }

  return { launch, run, deadline, get scratch() { return scratch; } };
}

export async function decodePng(page, png) {
  const result = await page.evaluate(async encoded => {
    const image = new Image(); image.src = `data:image/png;base64,${encoded}`; await image.decode();
    const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext("2d"); context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, image.width, image.height).data;
    const compressed = new Uint8Array(await new Response(new Blob([pixels]).stream()
      .pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < compressed.length; offset += 32768) {
      binary += String.fromCharCode(...compressed.subarray(offset, offset + 32768));
    }
    return { width: image.width, height: image.height, encoded: btoa(binary) };
  }, png.toString("base64"));
  const pixels = inflateSync(Buffer.from(result.encoded, "base64"));
  assert.equal(pixels.length, result.width * result.height * 4, "Decoded pixel size differs");
  return { width: result.width, height: result.height, pixels: Array.from(pixels) };
}

export async function waitForAsync(target, predicate, argument, { timeout = 30000, polling = 100 } = {}) {
  assert(timeout > 0 && polling > 0, "Async browser waits require positive bounds");
  let stopped = false, pollTimer, timeoutTimer;
  const poll = async () => {
    while (!stopped) {
      const result = await target.evaluate(predicate, argument);
      if (stopped) return;
      if (result) return result;
      await new Promise(resolve => { pollTimer = setTimeout(resolve, polling); });
    }
  };
  try {
    return await Promise.race([poll(), new Promise((_, reject) => {
      timeoutTimer = setTimeout(() => reject(Error(`Async browser condition timed out after ${timeout}ms`)), timeout);
    })]);
  } finally {
    stopped = true; clearTimeout(pollTimer); clearTimeout(timeoutTimer);
  }
}
