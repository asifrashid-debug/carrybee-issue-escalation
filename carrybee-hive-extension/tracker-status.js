// Runs on the escalation tracker. Shows a "Status" button on each issue card, to the left of the Open
// column. Clicking it asks the extension for the live Hive order status of that card's Consignment ID.
// The status is shown as a Carrybee-yellow badge with the status word in bold, for example
// "Delivered · 03:30". Long text is clipped with "…" and never wraps.
//
// The buttons are placed in their own layer on top of the page. The tracker's card markup is not
// changed, because the tracker is a React app and foreign nodes inside its tree break its rendering.
// Nothing is saved. The result stays on the page until it is reloaded.
(function () {
  var MARK = 'data-cb-status';
  var ID_RE = /^F[0-9A-Z]{8,14}$/i;   // Hive Consignment IDs, for example F1116BWQ5VR
  var SCAN_MS = 1500;                 // the tracker re-renders its cards, so scan regularly
  var GAP_PX = 10;                    // space between the overlay and the Open column
  var YELLOW = '#FFCC00';             // Carrybee yellow (matches the tracker header)

  var MESSAGES = {
    'login': 'Log in to Hive in this Chrome first.',
    'not-found': 'Not found on Hive.',
    'network': 'Could not reach Hive. Try again.',
    'shape-changed': 'Hive page changed. Tell the developer.',
    'status-missing': 'No status on Hive.',
    'extension-error': 'Reload the extension and try again.'
  };

  var lastResult = {};        // consignment ID -> result, kept across re-renders
  var overlays = new Map();   // "Open" element -> { id, idEl, openEl, wrap, btn, box }
  var seenIds = {};
  var missed = {};

  function timeNow() {
    try {
      return new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dhaka' });
    } catch (e) {
      return '';
    }
  }

  function messageFor(res) {
    if (!res) return 'Status lookup failed.';
    if (MESSAGES[res.error]) return MESSAGES[res.error];
    if (/^http-/.test(res.error || '')) return 'Hive returned an error (' + res.error.slice(5) + ').';
    return 'Status lookup failed.';
  }

  // The clickable "Open" element(s) inside node. "Open" may be a button, a link, or a plain div/span.
  // The result is the outermost element whose text is only "Open".
  function openTargets(node) {
    var out = [];
    var els = node.querySelectorAll('*');
    for (var j = 0; j < els.length; j++) {
      var e = els[j];
      if (e.children.length !== 0) continue;
      if ((e.textContent || '').trim() !== 'Open') continue;
      var target = e.closest('button, a, [role="button"]') || e;
      while (target.parentElement && target.parentElement !== node &&
             (target.parentElement.textContent || '').trim() === 'Open') {
        target = target.parentElement;
      }
      if (out.indexOf(target) === -1) out.push(target);
    }
    return out;
  }

  // The card is the nearest ancestor (within 12 levels) that holds exactly one "Open" element.
  // If an ancestor holds more than one, it is a list of cards, so the search stops.
  function cardFor(el) {
    var node = el;
    for (var i = 0; node && i < 12; i++, node = node.parentElement) {
      var opens = openTargets(node);
      if (opens.length === 1) return { openEl: opens[0] };
      if (opens.length > 1) return null;
    }
    return null;
  }

  var PILL_BASE = 'display:inline-block;max-width:200px;overflow:hidden;white-space:nowrap;' +
    'text-overflow:ellipsis;vertical-align:middle;border-radius:999px;padding:3px 10px;line-height:1.3;';

  // Shows a result as a badge inside the overlay's box. Built with DOM nodes, never innerHTML.
  function showResult(box, r) {
    while (box.firstChild) box.removeChild(box.firstChild);
    box.title = r.title || '';

    var pill = document.createElement('span');
    pill.textContent = r.text;
    if (r.kind === 'status') {
      pill.style.cssText = PILL_BASE + 'background:' + YELLOW + ';color:#111;font-weight:700;';
      box.appendChild(pill);
      if (r.time) {
        var t = document.createElement('span');
        t.textContent = r.time;
        t.style.cssText = 'color:#6b7280;font-size:11px;white-space:nowrap;margin-left:6px;flex:none;';
        box.appendChild(t);
      }
    } else if (r.kind === 'busy') {
      pill.style.cssText = PILL_BASE + 'background:#eef0f4;color:#4b5563;font-weight:600;';
      box.appendChild(pill);
    } else {
      pill.style.cssText = PILL_BASE + 'background:#fdecec;color:#b42318;font-weight:600;';
      box.appendChild(pill);
    }
  }

  function onStatusClick(entry) {
    var btn = entry.btn;
    if (btn.disabled) return;
    btn.disabled = true;
    showResult(entry.box, { kind: 'busy', text: 'Checking Hive…' });

    chrome.runtime.sendMessage({ type: 'LOOKUP_HIVE_STATUS', consignmentId: entry.id }, function (res) {
      btn.disabled = false;
      var r;
      if (chrome.runtime.lastError || !res) {
        r = { kind: 'error', text: 'Reload the extension and try again.' };
      } else if (!res.ok) {
        if (res.detail) console.warn('[CarryBee Status] ' + entry.id + ' unexpected Hive response: ' + res.detail);
        r = { kind: 'error', text: messageFor(res), title: messageFor(res) };
      } else {
        var when = timeNow();
        r = {
          kind: 'status',
          text: res.orderStatus,
          time: when,
          title: 'Hive status: ' + res.orderStatus + '. Last changed in Hive: ' + (res.statusUpdatedAt || 'unknown') + '.'
        };
      }
      lastResult[entry.id] = r;
      showResult(entry.box, r);
    });
  }

  function makeOverlay(id, openEl, idEl) {
    var wrap = document.createElement('div');
    wrap.setAttribute(MARK, id);
    wrap.style.cssText = 'position:fixed;z-index:2147483000;display:none;align-items:center;gap:8px;' +
      'font:12px system-ui,-apple-system,"Segoe UI",sans-serif;pointer-events:auto;max-width:300px';

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Status';
    btn.style.cssText = 'flex:none;font:600 12px system-ui,sans-serif;padding:4px 10px;border-radius:6px;' +
      'cursor:pointer;border:1px solid #1f2937;background:#111827;color:#fff;white-space:nowrap';

    var box = document.createElement('span');
    box.style.cssText = 'display:inline-flex;align-items:center;min-width:0;max-width:240px;overflow:hidden';

    wrap.appendChild(btn);
    wrap.appendChild(box);
    document.body.appendChild(wrap);

    var entry = { id: id, idEl: idEl, openEl: openEl, wrap: wrap, btn: btn, box: box };
    if (lastResult[id]) showResult(box, lastResult[id]);
    btn.addEventListener('click', function () { onStatusClick(entry); });
    overlays.set(openEl, entry);
    return entry;
  }

  // Lines each overlay up with its card: vertically centred on the ID row, and ending just before
  // the Open column (so it never covers the ? or Open buttons). Reads all positions first, then writes.
  function placeAll() {
    var rects = [];
    overlays.forEach(function (entry) {
      if (!entry.idEl.isConnected || !entry.openEl.isConnected) {
        rects.push({ entry: entry, gone: true });
        return;
      }
      rects.push({ entry: entry, i: entry.idEl.getBoundingClientRect(), o: entry.openEl.getBoundingClientRect() });
    });
    var viewW = document.documentElement.clientWidth || window.innerWidth;
    var viewH = window.innerHeight;
    rects.forEach(function (x) {
      if (x.gone) {
        x.entry.wrap.remove();
        overlays.delete(x.entry.openEl);
        return;
      }
      var show = x.o.width > 0 && x.i.bottom > 0 && x.i.top < viewH;
      if (!show) { x.entry.wrap.style.display = 'none'; return; }
      var rowH = 26; // the overlay's height
      x.entry.wrap.style.display = 'flex';
      x.entry.wrap.style.top = Math.max(0, x.i.top + (x.i.height - rowH) / 2) + 'px';
      x.entry.wrap.style.right = Math.max(0, viewW - (x.o.left - GAP_PX)) + 'px';
    });
  }

  function scan() {
    // 1. Drop overlays whose card was re-rendered away.
    overlays.forEach(function (entry, key) {
      if (!entry.idEl.isConnected || !entry.openEl.isConnected) {
        entry.wrap.remove();
        overlays.delete(key);
      }
    });

    // 2. Add an overlay for each card that has an ID and an Open element.
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    var node;
    while ((node = walker.nextNode())) {
      var parent = node.parentElement;
      var text = node.nodeValue || '';
      if (!parent || !text || text.length > 300) continue;
      if (parent.closest('[' + MARK + ']')) continue;

      // The ID may sit inside a longer line, for example "CB-18-11-4CP2 — F1111TA9Q67".
      var id = null;
      var tokens = text.split(/[^A-Za-z0-9]+/);
      for (var k = 0; k < tokens.length; k++) {
        if (ID_RE.test(tokens[k])) { id = tokens[k]; break; }
      }
      if (!id) continue;

      var found = cardFor(parent);
      if (!found) {
        if (!missed[id]) {
          missed[id] = true;
          console.info('[CarryBee Status] Found ' + id + ' but no "Open" element next to it.');
        }
        continue;
      }
      if (overlays.has(found.openEl)) continue; // this card already has a Status button

      makeOverlay(id, found.openEl, parent);
      if (!seenIds[id]) {
        seenIds[id] = true;
        console.info('[CarryBee Status] Status button added for ' + id);
      }
    }

    // 3. Place every overlay beside its card.
    placeAll();
  }

  var raf = false;
  function scheduleReposition() {
    if (raf) return;
    raf = true;
    requestAnimationFrame(function () { raf = false; placeAll(); });
  }
  window.addEventListener('scroll', scheduleReposition, true);
  window.addEventListener('resize', scheduleReposition);

  console.info('[CarryBee Status] script loaded');
  scan();
  setInterval(scan, SCAN_MS);
})();
