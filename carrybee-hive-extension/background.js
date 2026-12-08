// Uses one pinned Hive tab (your own logged-in Chrome session) for every lookup, instead of opening
// and closing a tab per search. hive-content.js types the Consignment ID into the page's own filter
// and reads the matching row. DOM lookups run one at a time, because they share that one filter.
// Mode-aware lookups (mode: 'lmh' / 'fmh', from the escalation form's LMH and FMH sub categories)
// also ask the order data API in parallel and merge both answers (mode-merge.js).
// Status lookups (LOOKUP_HIVE_STATUS) live in their own files.
importScripts('parse-direct.js', 'hive-status.js', 'background-status.js', 'mode-merge.js');

var ORDERS_URL = 'https://hive.carrybee.com/orders';
var OK_TTL_MS = 10 * 60 * 1000; // a found row is reused for 10 minutes (not-found is never cached)
var CACHE_MAX = 500;
var API_TIMEOUT_MS = 15000;     // the order data API never holds a mode lookup longer than this

var cache = new Map(); // consignment ID (+'@mode') -> { at, res }
var queue = Promise.resolve();

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (msg && msg.type === 'LOOKUP_HIVE') {
    var id = String(msg.consignmentId || '').trim();
    var mode = self.CBModeMerge.normalizeMode(msg.mode);
    lookup(id, mode).then(sendResponse, function (e) {
      sendResponse({ ok: false, error: 'extension-error', detail: String(e) });
    });
    return true; // keep the channel open for the async reply
  }
  return false;
});

function enqueue(fn) {
  var run = queue.then(fn, fn);
  queue = run.catch(function () {});
  return run;
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise(function (_, reject) { setTimeout(function () { reject(new Error('timeout')); }, ms); })
  ]);
}

// The Hive content script may not be ready the moment a page loads, so poll until it answers.
async function pingHive(tabId, totalMs) {
  var t0 = Date.now();
  while (Date.now() - t0 < totalMs) {
    try {
      var res = await chrome.tabs.sendMessage(tabId, { type: 'CB_PING' });
      if (res) return res;
    } catch (e) { /* not ready yet */ }
    await sleep(200);
  }
  return null;
}

// The Hive tab id is kept in session storage, so it survives the service worker going idle.
async function storedTabId() {
  var got = await chrome.storage.session.get('hiveTabId');
  return got.hiveTabId == null ? null : got.hiveTabId;
}

async function setStoredTabId(id) {
  await chrome.storage.session.set({ hiveTabId: id });
}

// Returns the existing Hive tab if it is still open, else opens a new pinned background tab.
async function hiveTab() {
  var id = await storedTabId();
  if (id !== null) {
    try {
      await chrome.tabs.get(id);
      return { id: id, fresh: false };
    } catch (e) { /* closed by the user */ }
  }
  var tab = await chrome.tabs.create({ url: ORDERS_URL, active: false, pinned: true });
  await setStoredTabId(tab.id);
  return { id: tab.id, fresh: true };
}

chrome.tabs.onRemoved.addListener(function (tabId) {
  storedTabId().then(function (id) {
    if (id === tabId) setStoredTabId(null);
  });
});

// One lookup for one Consignment ID. mode is 'lmh' | 'fmh' | null (null = the plain lookup the
// intake forms use). The DOM search is queued (one shared Hive filter); a mode lookup's API
// enrichment runs alongside it, so it never delays the queue.
async function lookup(consignmentId, mode) {
  if (!consignmentId) return { ok: false, error: 'not-found' };

  var key = mode ? consignmentId + '@' + mode : consignmentId;
  var hit = cache.get(key);
  if (hit && Date.now() - hit.at < OK_TTL_MS) return hit.res;

  var domPromise = enqueue(function () { return searchTab(consignmentId, mode); });
  var res;
  if (!mode) {
    res = await domPromise;
  } else {
    var apiPromise = withTimeout(statusLookup(consignmentId), API_TIMEOUT_MS)
      .catch(function (e) { return { ok: false, error: 'timeout', detail: String(e) }; });
    res = self.CBModeMerge.mergeModeResult(mode, await domPromise, await apiPromise);
  }

  if (res.ok) {
    if (cache.size >= CACHE_MAX) cache.clear();
    cache.set(key, { at: Date.now(), res: res });
  }
  return res;
}

// The pinned-tab search: type the ID into the All Orders filter and read the matching row.
async function searchTab(consignmentId, mode) {
  var t = await hiveTab();
  var ping = await pingHive(t.id, t.fresh ? 25000 : 1500);
  if (!ping) {
    // The tab stopped answering (for example, it was on another Hive page): load the orders page again.
    try {
      await chrome.tabs.update(t.id, { url: ORDERS_URL });
    } catch (e) {
      await setStoredTabId(null);
      return { ok: false, error: 'timeout' };
    }
    ping = await pingHive(t.id, 25000);
    if (!ping) return { ok: false, error: 'timeout' };
  }
  if (ping.path && ping.path.indexOf('/login') === 0) return { ok: false, error: 'login' };

  var res;
  try {
    var msg = { type: 'CB_SEARCH', consignmentId: consignmentId };
    if (mode) msg.mode = mode;
    res = await withTimeout(chrome.tabs.sendMessage(t.id, msg), 50000);
  } catch (e) {
    // The page may have navigated (for example to /login) while searching.
    var again = await pingHive(t.id, 3000);
    if (again && again.path && again.path.indexOf('/login') === 0) return { ok: false, error: 'login' };
    return { ok: false, error: 'timeout' };
  }
  return res || { ok: false, error: 'timeout' };
}
