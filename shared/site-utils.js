(function exposeSiteUtils(global) {
  const SUPPORTED_PROTOCOLS = new Set(["http:", "https:"]);
  const SCRIPT_PREFIX = "hdm-universal-";
  function isRestrictedPage(url) {
    return url.hostname === "chromewebstore.google.com" ||
      (url.hostname === "chrome.google.com" && url.pathname.startsWith("/webstore"));
  }

  const scriptId = origin => SCRIPT_PREFIX + origin;

  function fromUrl(value) {
    try {
      const url = new URL(value);
      if (!SUPPORTED_PROTOCOLS.has(url.protocol) || isRestrictedPage(url)) {
        return { supported: false, reason: "restricted" };
      }

      const hostname = url.hostname.toLowerCase();
      // "*" parses as a host name but would be a match pattern for every site.
      if (!hostname || hostname.includes("*")) return { supported: false, reason: "invalid" };
      // Chrome match patterns scope a host across ports.
      const origin = `${url.protocol}//${hostname}`;
      return {
        supported: true,
        origin,
        hostname,
        label: hostname.replace(/^www\./, ""),
        matchPattern: `${url.protocol}//${hostname}/*`,
        scriptId: scriptId(origin)
      };
    } catch (error) {
      return { supported: false, reason: "invalid" };
    }
  }

  function canIncludeSubdomains(hostname) {
    return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(hostname) && !/\.\d+$/.test(hostname);
  }

  function options(value, hostname) {
    const result = {};
    for (const key of ["brightness", "contrast"]) {
      const amount = value[key];
      if (Number.isInteger(amount) && amount >= 50 && amount <= 150 && amount !== 100) result[key] = amount;
    }
    if (value.skipDark === true) result.skipDark = true;
    if (value.subdomains === true && canIncludeSubdomains(hostname)) result.subdomains = true;
    return result;
  }

  function storedFields({ origin, enabled, addedAt, mode, exclusions, inclusions, protections, ...rest }) {
    return { origin, enabled, addedAt, mode, exclusions, inclusions, protections, ...options(rest, rest.hostname) };
  }

  function covers(site, address) {
    return site.origin === address.origin || Boolean(site.subdomains && address.hostname?.endsWith("." + site.hostname) &&
      site.origin.split(":")[0] === address.origin.split(":")[0]);
  }

  function findSite(sites, address) {
    return sites.reduce((best, site) => covers(site, address) &&
      (!best || site.hostname.length > best.hostname.length) ? site : best, null);
  }

  function normalizeStoredSite(value) {
    if (!value || typeof value.origin !== "string") {
      return null;
    }

    const site = fromUrl(value.origin);
    if (!site.supported) {
      return null;
    }

    return {
      origin: site.origin,
      hostname: site.hostname,
      label: site.label,
      matchPattern: site.matchPattern,
      scriptId: site.scriptId,
      enabled: value.enabled !== false,
      ...options(value, site.hostname),
      mode: value.mode === "selected" ? "selected" : "page",
      exclusions: HdmRules.normalizeExclusions(value.exclusions),
      inclusions: HdmRules.normalizeInclusions(value.inclusions),
      protections: HdmRules.normalizeExclusions(value.protections),
      addedAt: Number.isFinite(value.addedAt) && value.addedAt > 0 ? value.addedAt : 0
    };
  }

  function normalizeLibrary(value) {
    const seen = new Set();
    return (Array.isArray(value) ? value : []).map(normalizeStoredSite).filter(site => {
      if (!site || seen.has(site.origin)) return false;
      seen.add(site.origin);
      return true;
    });
  }

  global.HdmSites = {
    fromUrl,
    options, storedFields, findSite, covers, canIncludeSubdomains,
    normalizeStoredSite,
    normalizeLibrary,
    ownsRegistration: id => typeof id === "string" && id.startsWith(SCRIPT_PREFIX)
  };
})(globalThis);
