const $ = id => document.getElementById(id);
let hasAllSites = false;
let sites = [], currentTab = null, currentSite = null, activeFilter = "all", visibleCount = 50, pendingAction = null;
const MAX_HISTORY_DAYS = 90;

function normalizeSite(value) {
  let raw = (value || "").trim();
  if (!raw) return null;
  if (!/^https?:\/\//i.test(raw)) raw = "https://" + raw;
  try {
    const u = new URL(raw);
    if (!["http:", "https:"].includes(u.protocol)) return null;
    return { host: u.hostname.toLowerCase(), origin: u.origin };
  } catch { return null; }
}
function cleanHost(host) { return (host || "").replace(/^\./, "").toLowerCase(); }
function letter(host) { return (host || "?").replace(/^www\./, "").charAt(0).toUpperCase() || "?"; }
function toast(message) {
  $("toast").textContent = message; $("toast").classList.add("show");
  clearTimeout(toast.timer); toast.timer = setTimeout(() => $("toast").classList.remove("show"), 2600);
}
function matchesHost(cookieHost, host) { return cookieHost === host || cookieHost.endsWith("." + host); }
function formatBytes(bytes) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), 2);
  return `${(bytes / Math.pow(1024, i)).toFixed(i ? 1 : 0)} ${units[i]}`;
}
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $("themeToggle").textContent = theme === "dark" ? "☀" : "☾";
  $("themeToggle").title = theme === "dark" ? "Switch to light theme" : "Switch to dark theme";
}
async function initTheme() {
  const { theme = "dark" } = await chrome.storage.local.get("theme");
  applyTheme(theme);
}
$("themeToggle").addEventListener("click", async () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  applyTheme(next); await chrome.storage.local.set({ theme: next });
});

const ALL_SITES = { origins: ["http://*/*", "https://*/*"] };
function baseHost(host) { return host.replace(/^www\./, ""); }
function siteOrigins(host) { const b = baseHost(host); return [`*://${b}/*`, `*://*.${b}/*`]; }
async function refreshAllSitesPermission() {
  hasAllSites = await chrome.permissions.contains(ALL_SITES);
  $("grantAll").hidden = hasAllSites;
}
// Must be called directly from a click handler, before any await, so Chrome shows the prompt.
function requestSiteAccess(host) {
  if (hasAllSites) return Promise.resolve(true);
  return chrome.permissions.request({ origins: siteOrigins(host) }).catch(() => false);
}
// Without host access, cookies.getAll only returns cookies for sites the user has allowed.
async function getCookies() { return chrome.cookies.getAll({}); }
async function loadSites() {
  await refreshAllSitesPermission();
  const [cookies, historyItems] = await Promise.all([
    getCookies(),
    chrome.history.search({ text: "", startTime: Date.now() - MAX_HISTORY_DAYS * 86400000, maxResults: 1000 })
  ]);
  const map = new Map();
  function ensure(host, origin) {
    if (!host || host === "localhost" || !host.includes(".")) return null;
    if (!map.has(host)) map.set(host, { host, origin: origin || `https://${host}`, lastVisit: 0, visitCount: 0, cookieCount: 0, cookieBytes: 0 });
    return map.get(host);
  }
  for (const item of historyItems) {
    const site = normalizeSite(item.url);
    if (!site) continue;
    const record = ensure(site.host, site.origin);
    if (!record) continue;
    record.lastVisit = Math.max(record.lastVisit, item.lastVisitTime || 0);
    record.visitCount += item.visitCount || 0;
  }
  for (const cookie of cookies) {
    const host = cleanHost(cookie.domain);
    const record = ensure(host, `https://${host}`);
    if (!record) continue;
    record.cookieCount++;
    record.cookieBytes += (cookie.name?.length || 0) + (cookie.value?.length || 0) + (cookie.path?.length || 0) + 40;
  }
  if (currentSite) ensure(currentSite.host, currentSite.origin);
  sites = [...map.values()];
  renderSites();
}
function renderSites() {
  const query = $("search").value.trim().toLowerCase();
  const sort = $("sort").value;
  let filtered = sites.filter(s => {
    if (query && !s.host.includes(query)) return false;
    if (activeFilter === "recent" && !s.lastVisit) return false;
    if (activeFilter === "cookies" && !s.cookieCount) return false;
    return true;
  });
  if (sort === "alpha") filtered.sort((a,b) => a.host.localeCompare(b.host));
  else if (sort === "size") filtered.sort((a,b) => b.cookieBytes - a.cookieBytes || b.lastVisit - a.lastVisit);
  else filtered.sort((a,b) => b.lastVisit - a.lastVisit || a.host.localeCompare(b.host));
  $("siteCount").textContent = filtered.length;
  const list = $("siteList"); list.replaceChildren();
  if (!filtered.length) {
    const empty = document.createElement("div"); empty.className = "empty";
    empty.textContent = query ? "No matching websites" : "No websites match this filter";
    list.append(empty); $("loadMore").hidden = true; return;
  }
  for (const site of filtered.slice(0, visibleCount)) {
    const row = document.createElement("div"); row.className = "site-row";
    const avatar = document.createElement("div"); avatar.className = "avatar"; avatar.textContent = letter(site.host);
    const info = document.createElement("div"); info.className = "site-info";
    const name = document.createElement("strong"); name.textContent = site.host;
    const meta = document.createElement("span");
    const bits = [];
    if (site.lastVisit) bits.push(new Date(site.lastVisit).toLocaleDateString());
    if (site.cookieCount) bits.push(`${site.cookieCount} cookies · ${formatBytes(site.cookieBytes)}`);
    else if (hasAllSites) bits.push("No cookies found");
    meta.textContent = bits.join(" · ");
    info.append(name, meta);
    const actions = document.createElement("div"); actions.className = "row-actions";
    for (const [label, type] of [["🍪", "cookies"], ["Cache", "cache"], ["All", "all"]]) {
      const btn = document.createElement("button"); btn.className = "mini"; btn.textContent = label;
      btn.title = type === "cookies" ? "Clear cookies" : type === "cache" ? "Clear cache" : "Clear all site data";
      btn.addEventListener("click", () => askClean(site, type)); actions.append(btn);
    }
    row.append(avatar, info, actions); list.append(row);
  }
  $("loadMore").hidden = filtered.length <= visibleCount;
}
function askDeleteEverything() {
  pendingAction = { type: "everything" };
  $("confirmTitle").textContent = "Nuke ALL website data?";
  $("confirmText").textContent = "This will permanently delete cookies, cache, local storage, IndexedDB, service workers and other site data for EVERY website in your browser, not just the ones listed here. You will be signed out of all sites, and all open web tabs will reload. This cannot be undone.";
  $("confirmClean").textContent = "Nuke everything";
  $("confirmLayer").hidden = false;
}
async function performDeleteEverything() {
  try {
    await chrome.browsingData.remove({ since: 0 }, {
      appcache: true, cache: true, cacheStorage: true, cookies: true,
      fileSystems: true, indexedDB: true, localStorage: true,
      serviceWorkers: true, webSQL: true
    });
    const tabs = await chrome.tabs.query({});
    await Promise.allSettled(tabs.filter(t => normalizeSite(t.url)).map(t => chrome.tabs.reload(t.id)));
    await loadSites();
    toast("💥 Nuked data for all websites · open tabs refreshed");
  } catch (error) {
    toast(`Couldn't finish deleting: ${error.message}`);
  }
}
$("deleteAll").addEventListener("click", askDeleteEverything);
function askClean(site, type) {
  const names = { cookies: "cookies", cache: "cache", all: "all site data" };
  $("confirmClean").textContent = "Nuke it";
  pendingAction = { site, type };
  $("confirmTitle").textContent = `Nuke ${names[type]}?`;
  $("confirmText").textContent = type === "all"
    ? `This will remove cookies, HTTP cache, Cache Storage, local storage, IndexedDB, service workers and other supported site storage for ${site.host}. You may be signed out. The matching open tab will reload.`
    : type === "cache"
      ? `This will clear the HTTP cache and Cache Storage for ${site.host}. The matching open tab will reload.`
      : `This will delete cookies belonging to ${site.host}. You may be signed out. The matching open tab will reload.`;
  $("confirmLayer").hidden = false;
}
$("cancelClean").addEventListener("click", () => { $("confirmLayer").hidden = true; pendingAction = null; });
$("confirmLayer").addEventListener("click", e => { if (e.target === $("confirmLayer")) { $("confirmLayer").hidden = true; pendingAction = null; } });

async function removeSiteCookies(host) {
  const all = await getCookies();
  const target = baseHost(host);
  const matching = all.filter(c => matchesHost(cleanHost(c.domain), target));
  const results = await Promise.allSettled(matching.map(c => {
    const cookieHost = cleanHost(c.domain);
    const url = `${c.secure ? "https" : "http"}://${cookieHost}${c.path || "/"}`;
    return chrome.cookies.remove({ url, name: c.name, storeId: c.storeId, partitionKey: c.partitionKey });
  }));
  const failed = results.filter(r => r.status === "rejected").length;
  return { count: matching.length, failed };
}
async function reloadMatchingTabs(host) {
  const tabs = await chrome.tabs.query({});
  const matches = tabs.filter(tab => {
    const site = normalizeSite(tab.url);
    return site && matchesHost(site.host, host);
  });
  await Promise.allSettled(matches.map(tab => chrome.tabs.reload(tab.id)));
  return matches.length;
}
async function performClean(site, type, accessPromise) {
  const host = site.host.toLowerCase();
  try {
    let cookieResult = { count: 0, failed: 0 }, cookiesSkipped = false;
    if (type === "cookies" || type === "all") {
      const allowed = await accessPromise;
      if (allowed) cookieResult = await removeSiteCookies(host);
      else if (type === "cookies") return toast(`Cookies for ${host} were not touched because access wasn't allowed`);
      else cookiesSkipped = true;
    }
    if (type === "cache") {
      await chrome.browsingData.remove({ origins: [site.origin] }, { cache: true, cacheStorage: true });
    } else if (type === "all") {
      await chrome.browsingData.remove({ origins: [site.origin] }, {
        appcache: true, cache: true, cacheStorage: true, cookies: false,
        fileSystems: true, indexedDB: true, localStorage: true,
        serviceWorkers: true, webSQL: true
      });
    }
    const reloaded = await reloadMatchingTabs(host);
    await loadSites();
    const label = type === "all" ? "site data" : type;
    toast(`💥 Nuked ${label} for ${host}${cookieResult.count ? ` · ${cookieResult.count} cookies` : ""}${reloaded ? " · tab refreshed" : ""}`);
    if (cookiesSkipped) toast(`Cleaned site data for ${host}, but cookies were kept because access wasn't allowed`);
    if (cookieResult.failed) toast(`Some cookies could not be removed (${cookieResult.failed})`);
  } catch (error) {
    toast(`Couldn't finish cleaning: ${error.message}`);
  }
}
$("confirmClean").addEventListener("click", async () => {
  const action = pendingAction;
  $("confirmLayer").hidden = true; pendingAction = null;
  if (!action) return;
  if (action.type === "everything") return performDeleteEverything();
  // Ask for this site's access right away, while the click still counts as a user gesture.
  const access = action.type === "cache" ? null : requestSiteAccess(action.site.host);
  await performClean(action.site, action.type, access);
});
$("grantAll").addEventListener("click", async () => {
  const granted = await chrome.permissions.request(ALL_SITES).catch(() => false);
  if (granted) { await loadSites(); toast("🍪 Cookie counts are now shown for every site"); }
  else toast("No problem. You'll be asked per site when you clean cookies.");
});

async function setupCurrent() {
  [currentTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  currentSite = normalizeSite(currentTab?.url);
  if (!currentSite) {
    $("currentSite").textContent = "Unsupported page";
    $("currentMeta").textContent = "Open a regular website to clean it";
    return;
  }
  $("currentSite").textContent = currentSite.host;
  $("currentMeta").textContent = currentSite.origin;
  $("currentAvatar").textContent = letter(currentSite.host);
  for (const [id, type] of [["currentCookies","cookies"],["currentCache","cache"],["currentAll","all"]]) {
    $(id).disabled = false;
    $(id).addEventListener("click", () => askClean(currentSite, type));
  }
}
$("search").addEventListener("input", () => { visibleCount = 50; renderSites(); });
$("sort").addEventListener("change", () => { visibleCount = 50; renderSites(); });
document.querySelectorAll(".filter").forEach(btn => btn.addEventListener("click", () => {
  activeFilter = btn.dataset.filter; visibleCount = 50;
  document.querySelectorAll(".filter").forEach(b => b.classList.toggle("active", b === btn));
  renderSites();
}));
$("loadMore").addEventListener("click", () => { visibleCount += 50; renderSites(); });
$("addSite").addEventListener("click", () => {
  const site = normalizeSite($("manualSite").value);
  if (!site) return toast("Enter a valid website, such as example.com");
  $("manualSite").value = ""; askClean(site, "all");
});
$("manualSite").addEventListener("keydown", e => { if (e.key === "Enter") $("addSite").click(); });

(async () => {
  try { await initTheme(); await setupCurrent(); await loadSites(); }
  catch (error) { $("siteList").textContent = `Unable to read browser data: ${error.message}`; }
})();