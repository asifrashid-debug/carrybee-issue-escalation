// Fetches the live Hive order status for one Consignment ID.
// It requests the same URL the Hive All Orders page uses when you search by Consignment ID, with your
// own Hive login cookies, from the extension's background worker (host permission for hive.carrybee.com).
// The login token is never read or stored.
//
// Step 1: a server-data request (RSC). Step 2, only if step 1 has no order data: a normal HTML request
// for the same URL, whose page script carries the same data.
(function (root) {
  var ORDERS_URL = 'https://hive.carrybee.com/orders';

  function buildUrl(consignmentId) {
    return ORDERS_URL + '?page=1&consignmentId=' + encodeURIComponent(consignmentId);
  }

  // Returns { error } for login, HTTP and network problems, else { text, contentType }.
  async function getText(url, init, opts) {
    var res;
    try {
      res = await opts.fetch(url, init);
    } catch (e) {
      return { error: 'network' };
    }
    if (res.status === 401 || res.status === 403) return { error: 'login' };
    if (res.url && res.url.indexOf('/login') !== -1) return { error: 'login' };
    if (!res.ok) return { error: 'http-' + res.status };
    var text;
    try {
      text = await res.text();
    } catch (e) {
      return { error: 'network' };
    }
    var ct = res.headers && res.headers.get ? (res.headers.get('content-type') || '') : '';
    return { text: text, contentType: ct };
  }

  // opts.fetch  : fetch function (injected so the tests can use a mock)
  // opts.parser : object with parseDirectOrder(text, id) and summarize(text)
  async function fetchOrderStatus(consignmentId, opts) {
    var id = String(consignmentId || '').trim();
    if (!id) return { ok: false, error: 'not-found' };
    var url = buildUrl(id);
    var base = { method: 'GET', credentials: 'include', cache: 'no-store', redirect: 'follow' };

    var rsc = await getText(url, Object.assign({}, base, {
      headers: { 'RSC': '1', 'Accept': 'text/x-component' }
    }), opts);
    if (rsc.error) return { ok: false, error: rsc.error };
    var r1 = opts.parser.parseDirectOrder(rsc.text, id);
    if (r1.ok || r1.error !== 'shape-changed') return r1;

    var html = await getText(url, Object.assign({}, base, {
      headers: { 'Accept': 'text/html' }
    }), opts);
    if (html.error) return { ok: false, error: html.error };
    var r2 = opts.parser.parseDirectOrder(html.text, id);
    if (r2.ok || r2.error !== 'shape-changed') return r2;

    // Both attempts failed. The detail describes the structure only, never the values.
    return {
      ok: false,
      error: 'shape-changed',
      detail: 'server data: ' + (rsc.contentType || 'no type') + ', ' + opts.parser.summarize(rsc.text) +
        ' | html page: ' + (html.contentType || 'no type') + ', ' + opts.parser.summarize(html.text)
    };
  }

  root.CBHiveStatus = { fetchOrderStatus: fetchOrderStatus, buildUrl: buildUrl };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.CBHiveStatus;
})(typeof self !== 'undefined' ? self : globalThis);
