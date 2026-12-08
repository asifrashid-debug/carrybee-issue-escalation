// Reads one consignment row from a Hive orders page.
// Business Info (first line) = merchant name. Hub Info, the line starting "LMH:" = concern hub
// (and the Last Mile hub for mode 'lmh'). The line starting "Pickup:", "FMH:" or "First Mile:"
// is the pickup hub (mode 'fmh'); if the row has no such line the caller falls back to the
// order data API's pickupHubName.
// Columns are matched by position under the "Business Info" and "Hub Info" headings,
// so this works whether Hive renders a <table> or a grid of <div>s.
// mode is 'lmh' | 'fmh' | null; it only relaxes/tightens which fields are required.
(function (root) {
  // Heading match: exact text first, then text that starts with the heading (ignores icons or counts).
  function leafWithText(doc, text) {
    var want = text.toLowerCase();
    var all = [].slice.call(doc.querySelectorAll('body *')).filter(function (el) {
      return el.children.length === 0;
    });
    var exact = all.find(function (el) { return (el.textContent || '').trim().toLowerCase() === want; });
    if (exact) return exact;
    var best = null, bestLen = Infinity;
    [].slice.call(doc.querySelectorAll('body *')).forEach(function (el) {
      var t = (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (t.indexOf(want) === 0 && t.length <= want.length + 12 && t.length < bestLen) { best = el; bestLen = t.length; }
    });
    return best;
  }

  // Short visible labels on the page, returned with errors so mismatches are visible on screen.
  function visibleLabels(doc) {
    var out = [];
    [].slice.call(doc.querySelectorAll('body *')).forEach(function (el) {
      if (el.children.length !== 0) return;
      var t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (t && t.length <= 24 && out.indexOf(t) === -1) out.push(t);
    });
    return out.slice(0, 40);
  }

  function box(el) { return el.getBoundingClientRect(); }
  function centerX(el) { var r = box(el); return r.left + r.width / 2; }

  function lines(el) {
    return (el.innerText || el.textContent || '')
      .split(/\n+/)
      .map(function (s) { return s.trim(); })
      .filter(Boolean);
  }

  // The cell under a heading: the one whose box contains the heading centre, else the nearest one.
  function cellUnder(cells, head) {
    var hx = centerX(head);
    for (var i = 0; i < cells.length; i++) {
      var r = box(cells[i]);
      if (hx >= r.left && hx <= r.right) return cells[i];
    }
    var best = null, bestD = Infinity;
    cells.forEach(function (c) {
      var d = Math.abs(centerX(c) - hx);
      if (d < bestD) { bestD = d; best = c; }
    });
    return best;
  }

  // Whole-ID match, ignoring case and dashes: CB-2026110845 matches cb2026110845 but 10948271 does not match 109482710.
  function idKey(s) { return String(s || '').toUpperCase().replace(/-/g, ''); }
  function hasId(text, id) {
    var want = idKey(id);
    if (!want) return false;
    return String(text || '').split(/[^A-Za-z0-9-]+/).some(function (tok) { return idKey(tok) === want; });
  }

  // "Pickup: X" / "FMH: X" / "First Mile: X" in a Hub Info line = the pickup hub.
  function pickupLine(text) {
    var m = String(text || '').match(/^(?:Pickup|FMH|First\s*Mile)(?:\s*Hub)?\s*:\s*(.+)$/i);
    return m ? m[1].trim() : null;
  }

  function parseHiveRow(doc, id, mode) {
    if (!id) return { ok: false, error: 'no-id' };
    var isFmh = mode === 'fmh';

    var leaves = [].slice.call(doc.querySelectorAll('body *')).filter(function (el) {
      return el.children.length === 0 && hasId(el.textContent, id);
    });
    if (!leaves.length) return { ok: false, error: 'not-found' };

    // The order row is the lowest ancestor that holds both the consignment ID and an LMH line.
    var row = null;
    for (var n = leaves[0]; n && n !== doc.body; n = n.parentElement) {
      var t = n.innerText || '';
      if (hasId(t, id) && /LMH\s*:/i.test(t)) { row = n; break; }
    }
    if (!row) return { ok: false, error: 'row-not-found' };
    while (row.children.length === 1) row = row.children[0];

    var bizHead = leafWithText(doc, 'Business Info');
    var hubHead = leafWithText(doc, 'Hub Info');
    if (!bizHead || !hubHead) return { ok: false, error: 'headers-not-found', labels: visibleLabels(doc) };

    var cells = [].slice.call(row.children);
    if (cells.length < 2) return { ok: false, error: 'row-not-found' };

    var bizCell = cellUnder(cells, bizHead);
    var hubCell = cellUnder(cells, hubHead);
    var merchant = (lines(bizCell)[0] || '').trim();
    var hub = null;
    var pickup = null;
    lines(hubCell).forEach(function (l) {
      var m = l.match(/^LMH\s*:\s*(.+)$/i);
      if (m) hub = m[1].trim();
      var p = pickupLine(l);
      if (p) pickup = p;
    });
    // The pickup line may sit in another cell of the same row; scan the whole row once.
    if (!pickup) {
      lines(row).forEach(function (l) {
        if (!pickup) pickup = pickupLine(l);
      });
    }

    if (isFmh) {
      // The row itself is enough: the caller resolves the pickup hub (this line or the API)
      // and shows whatever of the three fields is available.
      if (!merchant && !hub && !pickup) {
        return { ok: false, error: 'fields-missing', merchant: merchant, hub: hub, rowText: (row.innerText || '').slice(0, 300) };
      }
      return { ok: true, merchant: merchant, hub: hub || '', pickupHub: pickup || '' };
    }

    if (!merchant || !hub) return { ok: false, error: 'fields-missing', merchant: merchant, hub: hub, rowText: (row.innerText || '').slice(0, 300) };
    return { ok: true, merchant: merchant, hub: hub, pickupHub: pickup || '' };
  }

  root.CBHiveParse = { parseHiveRow: parseHiveRow };
})(typeof self !== 'undefined' ? self : window);
