// Answers LOOKUP_HIVE_STATUS messages from the tracker's Status button.
// Loaded by background.js with importScripts. Separate from the existing LOOKUP_HIVE listener,
// which returns false for any message type it does not handle.
var STATUS_TTL_MS = 5 * 60 * 1000; // a status is reused for 5 minutes (not-found and errors are never cached)
var STATUS_CACHE_MAX = 500;
var statusCache = new Map(); // consignment ID -> { at, res }

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg || msg.type !== 'LOOKUP_HIVE_STATUS') return false;
  var id = String(msg.consignmentId || '').trim();
  statusLookup(id).then(sendResponse, function (e) {
    sendResponse({ ok: false, error: 'extension-error', detail: String(e) });
  });
  return true; // keep the channel open for the async reply
});

async function statusLookup(consignmentId) {
  if (!consignmentId) return { ok: false, error: 'not-found' };

  var hit = statusCache.get(consignmentId);
  if (hit && Date.now() - hit.at < STATUS_TTL_MS) return hit.res;

  var res = await self.CBHiveStatus.fetchOrderStatus(consignmentId, {
    fetch: function (url, init) { return fetch(url, init); },
    parser: self.CBDirectParse
  });

  if (res.ok) {
    if (statusCache.size >= STATUS_CACHE_MAX) statusCache.clear();
    statusCache.set(consignmentId, { at: Date.now(), res: res });
  }
  return res;
}
