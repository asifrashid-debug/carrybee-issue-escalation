// Reads one order from the Hive "orders" response for a single Consignment ID.
// The response is a Next.js RSC stream. The order list is on the line that starts with "d:"
// and holds JSON: { data: { orders: [...] }, pagination: {...} }.
// If the server sends a full HTML page instead, the same stream is inside
// self.__next_f.push([1, "..."]) script tags. Both forms are read here.
// Only the fields the tracker needs are returned. Customer name, phone and address are not kept.
(function (root) {
  function idKey(s) { return String(s || '').toUpperCase().replace(/-/g, ''); }

  // "delivery_on_hold" -> "Delivery on hold". Underscores become spaces and the first letter is capitalised.
  function displayStatus(text) {
    var t = String(text || '').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
    return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
  }

  // Finds the order-list payload. Next.js labels every row of the stream with an ID (for example
  // "d:", "1a:"), and the ID changes between renders, so any row whose JSON has data.orders is accepted.
  function findPayload(stream) {
    var lines = String(stream || '').split('\n');
    for (var i = 0; i < lines.length; i++) {
      var m = lines[i].match(/^[0-9A-Za-z]+:(\{.*)$/);
      if (!m) continue;
      var payload = null;
      try { payload = JSON.parse(m[1]); } catch (e) { payload = null; }
      if (payload && payload.data && Array.isArray(payload.data.orders)) return payload;
    }
    return null;
  }

  // Joins the RSC stream that an HTML page carries in its script tags.
  function flightFromHtml(html) {
    var out = '';
    var re = /self\.__next_f\.push\(\[\s*\d+\s*,\s*("(?:[^"\\]|\\.)*")\s*\]\)/g;
    var m;
    while ((m = re.exec(html))) {
      try { out += JSON.parse(m[1]); } catch (e) { /* skip a piece we cannot read */ }
    }
    return out;
  }

  function parseDirectOrder(text, consignmentId) {
    var want = idKey(consignmentId);
    if (!want) return { ok: false, error: 'no-id' };

    var body = String(text || '');
    var payload = findPayload(body);
    if (!payload) payload = findPayload(flightFromHtml(body));
    if (!payload) return { ok: false, error: 'shape-changed' };

    var order = payload.data.orders.find(function (o) { return idKey(o.consignmentId) === want; });
    if (!order) return { ok: false, error: 'not-found' };

    if (!order.transferStatusText) return { ok: false, error: 'status-missing' };

    return {
      ok: true,
      consignmentId: order.consignmentId,
      orderStatus: displayStatus(order.transferStatusText),
      orderStatusRaw: order.transferStatusText,
      statusUpdatedAt: order.transferStatusUpdatedAt || '',
      merchant: order.businessName || '',
      pickupHub: order.pickupHubName || '',
      deliveryHub: order.deliveryHubName || '',
      currentHub: order.currentHubName || ''
    };
  }

  // Describes the structure of a response without any values (no names, phones or addresses).
  function summarize(text) {
    var s = String(text || '');
    var prefixes = [];
    s.split('\n').forEach(function (l) {
      var m = l.match(/^([0-9A-Za-z]{1,3}):/);
      if (m && prefixes.indexOf(m[1]) === -1 && prefixes.length < 12) prefixes.push(m[1]);
    });
    return 'length ' + s.length +
      ', line types [' + prefixes.join(' ') + ']' +
      ', order row ' + (findPayload(s) ? 'yes' : 'no') +
      ', "orders" ' + (s.indexOf('"orders"') !== -1 ? 'yes' : 'no') +
      ', "transferStatusText" ' + (s.indexOf('transferStatusText') !== -1 ? 'yes' : 'no') +
      ', page script data ' + (/self\.__next_f\.push/.test(s) ? 'yes' : 'no');
  }

  root.CBDirectParse = { parseDirectOrder: parseDirectOrder, displayStatus: displayStatus, flightFromHtml: flightFromHtml, summarize: summarize };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.CBDirectParse;
})(typeof self !== 'undefined' ? self : globalThis);
