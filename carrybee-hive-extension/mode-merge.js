// Mode-aware lookup merge for the escalation form's LMH and FMH sub categories (v1.6.0).
//
// The tracker form sends mode with the hub lookup request:
//   mode 'lmh' -> Last Mile: the Concern Hub comes from the row's "LMH:" line (the same source
//                 the plain lookup uses), and the info block shows the Last Mile picture.
//   mode 'fmh' -> Pickup hub: the Concern Hub comes from the row's pickup line, else the order
//                 API's pickupHubName, and the info block leads with the pickup hub.
//
// The background worker searches Hive's All Orders page (DOM: merchant + hub lines) and the
// order data API (structured hubs + status), then mergeModeResult combines both into the reply
// the form shows: { ok, merchant, hub, info }.
//
// Pure functions only (no chrome APIs), so they can be tested with node.
(function (root) {
  function normalizeMode(m) {
    return m === 'lmh' || m === 'fmh' ? m : null;
  }

  function str(v) {
    return typeof v === 'string' ? v.trim() : '';
  }

  // One display line: skip empty values.
  function put(info, key, value) {
    var v = str(value);
    if (v) info[key] = v;
  }

  // The info block the tracker form shows under the lookup result. Field order matters: the
  // mode's own hub first. dom comes from the All Orders row, api from the order data endpoint;
  // either may be null or { ok: false } and the available half is still shown.
  function buildInfo(mode, dom, api) {
    var info = {};
    dom = dom && dom.ok ? dom : null;
    api = api && api.ok ? api : null;
    if (mode === 'fmh') {
      put(info, 'pickup_hub', (dom && dom.pickupHub) || (api && api.pickupHub));
      put(info, 'last_mile_hub', dom && dom.hub);
      put(info, 'current_hub', api && api.currentHub);
      put(info, 'delivery_hub', api && api.deliveryHub);
    } else {
      put(info, 'last_mile_hub', dom && dom.hub);
      put(info, 'pickup_hub', api && api.pickupHub);
      put(info, 'current_hub', api && api.currentHub);
      put(info, 'delivery_hub', api && api.deliveryHub);
    }
    put(info, 'order_status', api && api.orderStatus);
    put(info, 'status_updated_at', api && api.statusUpdatedAt);
    return info;
  }

  // The hub the form should preselect, or '' when neither source has it for this mode.
  // Never guessed: the LMH fill only comes from the row's LMH line (the proven source); the
  // pickup fill comes from the row's pickup line or the API's own pickupHubName field.
  function resolveHub(mode, domRes, apiRes) {
    if (mode === 'fmh') {
      return str(domRes && domRes.pickupHub) || str(apiRes && apiRes.pickupHub);
    }
    return str(domRes && domRes.ok && domRes.hub);
  }

  // Combine the DOM search and the API enrichment into one reply.
  // domRes / apiRes are the raw results (either may be null). Returns:
  //   { ok: true, merchant, hub, info }  — hub may be '' (the form then shows info only)
  //   { ok: false, error, ... }          — the best error from the two sources
  function mergeModeResult(mode, domRes, apiRes) {
    domRes = domRes || { ok: false, error: 'timeout' };
    apiRes = apiRes || { ok: false, error: 'timeout' };

    if (domRes.ok || apiRes.ok) {
      var info = buildInfo(mode, domRes, apiRes);
      var hub = resolveHub(mode, domRes, apiRes);
      // A thin "ok" with nothing to show is a not-found, not an empty success.
      if (!hub && !Object.keys(info).length) return { ok: false, error: 'not-found' };
      return { ok: true, merchant: str(domRes.merchant), hub: hub, info: info };
    }

    // Both failed. Login wins: the API sees it even when the tab is on another Hive page.
    if (apiRes.error === 'login' || domRes.error === 'login') return { ok: false, error: 'login' };
    if (domRes.error) return domRes;
    return apiRes;
  }

  root.CBModeMerge = {
    normalizeMode: normalizeMode,
    buildInfo: buildInfo,
    resolveHub: resolveHub,
    mergeModeResult: mergeModeResult
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.CBModeMerge;
})(typeof self !== 'undefined' ? self : globalThis);
