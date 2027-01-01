(function exposeController(global) {
  function isTransparent(color) {
    return color === "transparent" || /^rgba\([^)]*,\s*0(?:\.0+)?%?\s*\)$/i.test(color) ||
      /\/\s*0(?:\.0+)?%?\s*\)$/.test(color);
  }
  function nativeDark(fallback) {
    const root = document.documentElement;
    if (!root || !document.body) return false;
    for (const node of [document.body, root]) {
      const color = getComputedStyle(node).backgroundColor;
      if (isTransparent(color)) continue;
      const rgb = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/.exec(color);
      if (!rgb || Number(rgb[4]) < 0.5 || (node === root && fallback?.isConnected &&
          color === "rgb(255, 255, 255)")) continue;
      return 0.213 * rgb[1] + 0.715 * rgb[2] + 0.072 * rgb[3] < 112;
    }
    const scheme = getComputedStyle(root).colorScheme;
    return scheme?.includes("dark") && (!scheme.includes("light") || matchMedia("(prefers-color-scheme: dark)").matches);
  }

  function watchTheme(update) {
    const query = matchMedia("(prefers-color-scheme: dark)");
    let frame = 0;
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; update(); });
    };
    const observer = new MutationObserver(records => {
      if (records.some(({ target, addedNodes, removedNodes }) =>
        target === document.documentElement || target === document.body || target.nodeName === "STYLE" ||
        [...addedNodes, ...removedNodes].some(node => ["BODY", "HTML", "LINK", "STYLE"].includes(node.nodeName)))) schedule();
    });
    observer.observe(document, { subtree: true, attributes: true, childList: true,
      attributeFilter: ["class", "style", "data-theme", "data-mode", "data-color-scheme", "data-bs-theme", "media", "disabled"] });
    query.addEventListener("change", schedule);
    window.addEventListener("resize", schedule);
    const check = event => {
      if (event.target.nodeName === "LINK" || event.target === document.documentElement || event.target === document.body) schedule();
    };
    for (const name of ["load", "transitionend", "animationend"]) document.addEventListener(name, check, true);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      query.removeEventListener("change", schedule);
      window.removeEventListener("resize", schedule);
      for (const name of ["load", "transitionend", "animationend"]) document.removeEventListener(name, check, true);
    };
  }

  function create() {
    const shadowStyleAttribute = "data-hdm-universal-shadow-style";
    const bodyStyleAttribute = "data-hdm-universal-body-style";
    const mediaSelector = 'img, video, iframe, [style*="url(" i]:where([style*="background" i])';
    // Mirrors styles/universal.css for content inside open shadow roots.
    const shadowMediaCSS = `@media screen {
      :host-context(html.dmx-on.dmx-site-universal:not(.dmx-mode-selected)) :is(${mediaSelector}) {
        filter: invert(100%) contrast(125%) hue-rotate(180deg) !important;
      }
      :host-context(html.dmx-on.dmx-site-universal:not(.dmx-mode-selected)) [style*="url(" i]:where([style*="background" i]) :is(${mediaSelector}),
      :host-context(html.dmx-on.dmx-site-universal:not(.dmx-mode-selected)) canvas {
        filter: none !important;
      }
      :host-context(html.dmx-on.dmx-site-universal:not(.dmx-mode-selected)) :is(:fullscreen, :modal, :popover-open):not(video):not(img):not(iframe):not(canvas):not([data-hdm-picker]) {
        filter: var(--hdm-site-filter, invert(90%) hue-rotate(180deg)) !important;
      }
      :host-context(html.dmx-on.dmx-site-universal:not(.dmx-mode-selected)) :is(video, img, iframe):is(:fullscreen, :modal, :popover-open) {
        filter: none !important;
      }
      @scope (:host-context(html.dmx-on.dmx-site-universal:not(.dmx-mode-selected)) :is(:fullscreen, :modal, :popover-open)) to (:fullscreen, :modal, :popover-open) {
        :host-context(html.dmx-on.dmx-site-universal:not(.dmx-mode-selected)) :scope :is(${mediaSelector}) { filter: invert(100%) contrast(125%) hue-rotate(180deg) !important; }
        :host-context(html.dmx-on.dmx-site-universal:not(.dmx-mode-selected)) :scope [style*="url(" i]:where([style*="background" i]) :is(${mediaSelector}) { filter: none !important; }
      }
      :host-context(html.dmx-on.dmx-site-universal:not(.dmx-mode-selected)) :is(:modal, :popover-open)::backdrop {
        filter: brightness(10%) !important;
      }
    }`;
    let enabled = false, stopWatching = null, toneStyle = null;
    let mode = "page";
    let currentSite = null, currentAccess = false, accessDenied = false, matchViewer = null;
    let revision = 0;
    let observer = null;
    let rootObserver = null;
    let backgroundObserver = null, backgroundBody = null, observedRoot = null;
    const shadowStyles = new Map();
    const exclusions = HdmRulePainter.create(() => [...shadowStyles.keys()]);
    const inclusions = HdmRulePainter.create(() => [...shadowStyles.keys()], "invert");
    let bodyStyle = null;
    let retryTimer = null, retryAttempt = 0;
    const retryDelays = [250, 1000, 3000];
    let disposed = false;
    function alive() {
      let valid = false;
      try { valid = Boolean(chrome.runtime.id); } catch {}
      if (!valid && !disposed) dispose();
      return valid && !disposed;
    }
    function dispose() {
      if (disposed) return;
      disposed = true; revision++;
      stopWatching?.();
      clearTimeout(retryTimer); retryTimer = null;
      matchViewer?.close();
      toneStyle?.remove();
      disable();
      try { chrome.storage?.onChanged.removeListener(onStorage); } catch {}
      try { chrome.runtime?.onMessage.removeListener(onMessage); } catch {}
      document.removeEventListener("hdm-controller-replace", onReplace);
    }
    function onReplace() { alive(); }
    document.dispatchEvent(new Event("hdm-controller-replace"));
    document.addEventListener("hdm-controller-replace", onReplace);

    function pageOrigin() {
      let url = location.href;
      if (!/^https?:$/.test(location.protocol)) {
        url = location.origin !== "null" ? location.origin : location.ancestorOrigins[0];
      }
      return HdmSites.fromUrl(url).origin;
    }

    function ensureMarkers() {
      if (!alive()) return;
      const root = document.documentElement;
      if (!enabled || !root) return;
      if (root.classList.contains("dmx-auto") !== Boolean(stopWatching)) root.classList.toggle("dmx-auto", Boolean(stopWatching));
      if (toneStyle && !toneStyle.isConnected) (document.head || root).appendChild(toneStyle);
      if (rootObserver && observedRoot !== root) {
        rootObserver.disconnect();
        rootObserver.observe(root, { attributes: true, attributeFilter: ["class"] });
        observedRoot = root;
        backgroundBody = null;
      }
      for (const name of ["dmx-site", "dmx-site-universal", "dmx-on"]) {
        if (!root.classList.contains(name)) root.classList.add(name);
      }
      if (root.classList.contains("dmx-mode-selected") !== (mode === "selected")) root.classList.toggle("dmx-mode-selected", mode === "selected");
    }

    // The provisional canvas of content/boot.js ends once this document is decided.
    const endBoot = () => {
      const root = document.documentElement;
      if (root?.classList.contains("dmx-boot")) root.classList.remove("dmx-boot");
    };

    function ensureOpaqueBackground() {
      if (mode === "selected" || window !== window.top) { bodyStyle?.remove(); bodyStyle = null; endBoot(); return; }
      if (!enabled) { endBoot(); return; }
      if (!document.body) return;
      if (backgroundBody !== document.body) {
        backgroundBody = document.body;
        backgroundObserver?.disconnect();
        backgroundObserver?.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
        backgroundObserver?.observe(backgroundBody, { attributes: true, attributeFilter: ["class", "style"] });
      }
      // The provisional canvas must not count as the site's own background.
      endBoot();
      const body = getComputedStyle(document.body), root = getComputedStyle(document.documentElement);
      const fallbackVisible = bodyStyle?.isConnected && root.backgroundColor === "rgb(255, 255, 255)";
      // Preserve the html background that normally paints through a clear body.
      if (!isTransparent(body.backgroundColor) || (!isTransparent(root.backgroundColor) && !fallbackVisible) ||
          root.backgroundImage !== "none" || body.backgroundImage !== "none") { bodyStyle?.remove(); bodyStyle = null; return; }
      if (!bodyStyle) {
        bodyStyle = document.createElement("style"); bodyStyle.setAttribute(bodyStyleAttribute, "");
        // Paint only the transparent canvas, below any site-owned background.
        bodyStyle.textContent = "@media screen { :where(html.dmx-on.dmx-site-universal:not(.dmx-mode-selected)) { background-color: #fff; } }";
      }
      if (!bodyStyle.isConnected) (document.head || document.documentElement).appendChild(bodyStyle);
    }

    function scan(node) {
      if (HdmSelectors.owned(node)) return;
      if (node.nodeType === Node.ELEMENT_NODE && node.shadowRoot) protect(node.shadowRoot);
      node.querySelectorAll?.("*").forEach((element) => {
        if (element.shadowRoot && !HdmSelectors.owned(element)) protect(element.shadowRoot);
      });
    }

    function protect(shadowRoot) {
      if (!enabled || HdmSelectors.owned(shadowRoot.host) || shadowStyles.has(shadowRoot)) return;
      const style = document.createElement("style");
      style.setAttribute(shadowStyleAttribute, "");
      style.textContent = shadowMediaCSS;
      shadowStyles.set(shadowRoot, style);
      shadowRoot.appendChild(style);
      observer.observe(shadowRoot, { childList: true, subtree: true });
      scan(shadowRoot);
      exclusions.schedule();
      inclusions.schedule();
    }

    function onShadow(event) {
      if (!alive() || !enabled) return;
      const host = event.composedPath()[0];
      if (host?.shadowRoot) protect(host.shadowRoot);
    }

    function enable() {
      if (enabled) { ensureMarkers(); ensureOpaqueBackground(); return; }
      enabled = true;
      observer = new MutationObserver((mutations) => {
        if (!alive()) return;
        ensureMarkers();
        if (mutations.some(mutation => !HdmSelectors.owned(mutation.target) && (
          mutation.target.nodeName === "STYLE" || [...mutation.addedNodes, ...mutation.removedNodes].some(node =>
            !HdmSelectors.owned(node) && (node.nodeName === "STYLE" || node.nodeName === "LINK" || node === document.body || node === document.documentElement))))) ensureOpaqueBackground();
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (node.nodeType === Node.ELEMENT_NODE) scan(node);
          }
        }
        for (const [shadowRoot, style] of shadowStyles) {
          if (!shadowRoot.host.isConnected) {
            style.remove();
            shadowStyles.delete(shadowRoot);
          } else if (!style.isConnected) {
            shadowRoot.appendChild(style);
          }
        }
      });
      observer.observe(document, { childList: true, subtree: true });
      backgroundObserver = new MutationObserver(() => { if (alive() && enabled) ensureOpaqueBackground(); });
      backgroundObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
      ensureMarkers();
      rootObserver = new MutationObserver(ensureMarkers);
      rootObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
      observedRoot = document.documentElement;
      document.addEventListener("hdm-shadow-root", onShadow);
      document.addEventListener("load", onBackgroundLoad, true);
      window.addEventListener("resize", onBackgroundResize);
      document.dispatchEvent(new Event("hdm-shadow-enable"));
      ensureOpaqueBackground();
      scan(document);
    }

    function disable() {
      exclusions.set([], false);
      inclusions.set([], false);
      enabled = false;
      observer?.disconnect();
      rootObserver?.disconnect();
      backgroundObserver?.disconnect(); backgroundObserver = null; backgroundBody = observedRoot = null;
      observer = rootObserver = null;
      document.removeEventListener("hdm-shadow-root", onShadow);
      document.removeEventListener("load", onBackgroundLoad, true);
      window.removeEventListener("resize", onBackgroundResize);
      document.dispatchEvent(new Event("hdm-shadow-disable"));
      document.documentElement?.classList.remove("dmx-on", "dmx-site-universal", "dmx-site", "dmx-mode-selected", "dmx-boot", "dmx-auto");
      for (const style of shadowStyles.values()) style.remove();
      shadowStyles.clear();
      bodyStyle?.remove();
      bodyStyle = null;
    }

    function applySite(site, active) {
      currentSite = site || null;
      mode = site?.mode || "page";
      stopWatching?.(); stopWatching = null;
      if (active && site.skipDark) {
        endBoot();
        document.documentElement?.classList.add("dmx-auto");
        stopWatching = watchTheme(() => {
          if (alive() && enabled === Boolean(nativeDark(bodyStyle))) paintSite(site, !enabled);
        });
        active = !nativeDark(bodyStyle);
      }
      paintSite(site, active);
    }

    function paintSite(site, active) {
      toneStyle?.remove();
      toneStyle = null;
      if (active && (site.brightness || site.contrast)) {
        toneStyle = document.createElement("style");
        toneStyle.setAttribute("data-hdm-rule-style", "");
        toneStyle.textContent = `html.dmx-site { --hdm-site-filter: invert(90%) hue-rotate(180deg) brightness(${site.brightness || 100}%) contrast(${site.contrast || 100}%); }`;
      }
      if (active) enable();
      else disable();
      exclusions.set(site?.exclusions, Boolean(active) && mode === "page");
      inclusions.set(site?.inclusions, Boolean(active) && mode === "selected", site?.protections, site);
    }

    async function refresh(retrying = false) {
      if (!alive()) return false;
      clearTimeout(retryTimer); retryTimer = null;
      if (!retrying) retryAttempt = 0;
      const request = ++revision;
      let settingsApplied = false;
      try {
        const origin = pageOrigin();
        // Browser-authorized injection can paint saved settings while the worker wakes.
        // Capture rejection immediately even if the independent storage read is slower.
        const accessResult = HdmRequests.send(() => chrome.runtime.sendMessage({ type: "hdm-document-access", origin }), 3000, "timeout")
          .then(access => ({ access }), error => ({ error }));
        const stored = await chrome.storage.local.get({ universalSites: [] });
        if (!alive() || request !== revision) return false;
        const site = HdmSites.findSite(HdmSites.normalizeLibrary(stored.universalSites), HdmSites.fromUrl(origin));
        matchViewer?.close();
        const provisionalActive = Boolean(site?.enabled && !accessDenied);
        applySite(site, provisionalActive);
        settingsApplied = true;
        const { access, error } = await accessResult;
        if (!alive() || request !== revision) return false;
        if (error) throw error;
        if (typeof access.allowed !== "boolean") throw Error("worker_error");
        retryAttempt = 0;
        currentAccess = access.allowed;
        accessDenied = !access.allowed;
        const verifiedActive = Boolean(site?.enabled && currentAccess);
        if (verifiedActive !== provisionalActive) applySite(site, verifiedActive);
        return true;
      } catch (error) {
        if (alive() && request === revision) {
          currentAccess = false; matchViewer?.close();
          if (!settingsApplied) applySite(null, false);
          if (retryAttempt < retryDelays.length) retryTimer = setTimeout(() => {
            retryTimer = null;
            if (request === revision && alive()) void refresh(true);
          }, retryDelays[retryAttempt++]);
        }
        return false;
      }
    }

    function onBackgroundLoad(event) { if (alive() && enabled && event.target.nodeName === "LINK") ensureOpaqueBackground(); }
    function onBackgroundResize() { if (alive() && enabled) ensureOpaqueBackground(); }
    let languageChange;
    function onStorage(changes, area) {
      if (!alive()) return;
      if (area === "local" && changes.universalSites) refresh();
      if (area === "sync" && changes.language) {
        const language = changes.language.newValue ?? HdmLanguages.detect(chrome.i18n.getUILanguage());
        languageChange = { language };
        exclusions.setLanguage(language);
        inclusions.setLanguage(language);
        matchViewer?.setLanguage(language);
      }
    }
    function onMessage(message, sender, sendResponse) {
      if (!alive()) return false;
      if (message?.type === "hdm-rule-status" && sender.id === chrome.runtime.id) {
        if (!currentSite || !currentAccess || message.origin !== pageOrigin() || currentSite.origin !== message.origin) return false;
        const missing = [];
        const check = (rule, kind, parent = null, roots = null) => {
          if (rule.enabled === false) return;
          const result = rule.matchAll ? HdmSelectors.resolveGroupResult(rule, kind === "protection")
            : { elements: HdmSelectors.resolveRules([rule]) };
          if (result.overflow) return;
          const found = roots ? result.elements.filter(node => HdmSelectors.inside(node, roots)) : result.elements;
          if (!found.length) missing.push(HdmRules.statusKey(kind, rule, parent));
          else if (kind === "inversion") for (const child of rule.protections || []) check(child, "protection", rule, found);
        };
        if (enabled) {
          if (mode === "page") currentSite.exclusions.forEach(rule => check(rule, "exclusion"));
          else {
            currentSite.inclusions.forEach(rule => check(rule, "inversion"));
            currentSite.protections.forEach(rule => check(rule, "protection"));
          }
        }
        sendResponse({ ok: true, native: Boolean(stopWatching && !enabled), missing });
        return false;
      }
      const previous = languageChange;
      const editorLanguage = () => previous === languageChange ? message.language : languageChange.language;
      if (message?.type === "hdm-rule-show" && sender.id === chrome.runtime.id) {
        refresh().then(applied => {
          if (!applied || !currentSite || !currentAccess) throw Error("settings_changed");
          if (exclusions.isEditing?.() || inclusions.isEditing?.()) throw Error("editor_open");
          const fields = { exclusion: "exclusions", inversion: "inclusions", protection: "protections" };
          if (!Object.hasOwn(fields, message.kind)) throw Error("invalid_message");
          let rules = currentSite[fields[message.kind]], parentRule = null;
          if (message.parent) {
            if (message.kind !== "protection") throw Error("invalid_message");
            parentRule = currentSite.inclusions.find(rule => HdmRules.identity(rule) === HdmRules.identity(message.parent));
            rules = parentRule?.protections;
          }
          const rule = rules?.find(rule => HdmRules.identity(rule) === HdmRules.identity(message));
          if (!rule) throw Error("rule_not_found");
          matchViewer = HdmMatches.open(rule, { language: editorLanguage(), parentRule, protection: message.kind === "protection",
            scopes: () => [document, ...shadowStyles.keys()], onClose() { matchViewer = null; } });
          sendResponse({ ok: true });
        }).catch(error => sendResponse({ ok: false, error: error.message }));
        return true;
      }
      if (message?.type === "hdm-exclusion-pick" && sender.id === chrome.runtime.id) {
        refresh().then((applied) => {
          if (!applied) throw new Error("settings_changed");
          if (!currentAccess || currentSite?.origin !== pageOrigin() || message.action || message.mode !== mode || (message.rule && mode !== "selected")) throw new Error("settings_changed");
          (mode === "selected" ? inclusions : exclusions).start(editorLanguage(), pageOrigin(), message.rule || null);
          sendResponse({ ok: true });
        }).catch(error => sendResponse({ ok: false, ...(["editor_open", "selector_unavailable"].includes(error.message) ? { error: error.message } : {}) }));
        return true;
      }
      if (message?.type !== "hdm-universal-refresh" || sender.id !== chrome.runtime.id) return false;
      if (message.origins && !message.origins.includes(pageOrigin()) && !message.parents?.some(origin =>
        HdmSites.covers({ ...HdmSites.fromUrl(origin), subdomains: true }, HdmSites.fromUrl(pageOrigin())))) return false;
      refresh().then(() => sendResponse({ enabled }));
      return true;
    }
    chrome.storage.onChanged.addListener(onStorage);
    chrome.runtime.onMessage.addListener(onMessage);

    return { refresh };
  }
  global.HdmThemeController = { create, isTransparent };
})(globalThis);
