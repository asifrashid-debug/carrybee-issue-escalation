// Runs on the escalation tracker. The KAM and MX intake forms are reached by in-app navigation
// (no page reload), so this script watches the page and attaches whenever the form appears.
// Fully automatic: when a Consignment ID is typed or pasted (at least 8 characters, then a short pause,
// or at once on paste), it asks the background worker for the Hive row, then fills:
//   Merchant name  <- Business Info (first line), whenever the form shows a merchant box
//                     (always on MX; on KAM for the Pickup Request category)
//   Concern Hub    <- mode-aware: LMH -> the row's LMH hub, FMH (and the Pickup Request category)
//                     -> the pickup hub, else the row's LMH hub (the default).
// Mode comes from the form's data-cb-lookup-mode attribute (set by the tracker from the category and
// sub category), so it always matches the tracker. When the mode changes for an ID already looked
// up, the lookup runs again. Mode lookups also return an info block, shown as a small plain-text
// line under the fields.
// The page's "Find current hub in Hive" button talks to this script with window.postMessage
// (bridge at the bottom) and carries the mode itself; replies carry { hub, info } or { error }.
(function () {
  var TAG = 'data-cb-hive';
  var MIN_LEN = 8;       // shorter IDs are not searched, so partial typing does not start lookups
  var QUIET_MS = 450;    // wait this long after the last keystroke before searching

  var IDLE = 'Hive lookup is automatic. Type a Consignment ID and the merchant and hub fill in.';

  var MESSAGES = {
    'not-found': 'Not found on Hive for this Consignment ID.',
    'login': 'Log in to Hive in this Chrome first, then try again.',
    'timeout': 'Hive did not respond in time. Retype the Consignment ID to try again.',
    'row-not-found': 'Hive opened, but the order row was not readable.',
    'headers-not-found': 'Hive opened, but the Business Info or Hub Info columns were not found.',
    'fields-missing': 'Hive row found, but the merchant name or LMH hub is missing.',
    'filter-not-found': 'Hive opened, but the Consignment ID search box was not found.',
    'page-error': 'Hive page changed while searching. Retype the Consignment ID to try again.',
    'shape-changed': 'Hive answered in a new format. Tell the developer.',
    'extension-error': 'The Hive helper hit an error. Reload the extension and try again.'
  };

  // The mode for this form right now. The tracker puts it on the form as data-cb-lookup-mode
  // ('fmh', 'lmh' or empty). Older tracker builds without the attribute: read the routing hint
  // ("Set by the sub category: LMH" / "Set by the sub-category: FMH. ..."). Else a plain lookup.
  function domLookupMode() {
    var form = document.querySelector('form[data-cb-lookup-mode]');
    if (form) {
      var a = (form.getAttribute('data-cb-lookup-mode') || '').trim().toLowerCase();
      return a === 'lmh' || a === 'fmh' ? a : null;
    }
    var hints = document.querySelectorAll('.hint');
    for (var i = 0; i < hints.length; i++) {
      var t = (hints[i].textContent || '').trim();
      var m = /^Set by the sub[ -]category:\s*([A-Za-z]+)/.exec(t);
      if (!m) continue;
      var b = hints[i].querySelector('b');
      var v = ((b ? b.textContent : m[1]) || '').trim().toUpperCase();
      if (v === 'LMH') return 'lmh';
      if (v === 'FMH') return 'fmh';
      return null;
    }
    return null;
  }

  function isFormPath() {
    var p = location.pathname;
    return p.indexOf('/mx/new') === 0 || p.indexOf('/kam/new') === 0;
  }

  function labelInput(prefix) {
    var labels = [].slice.call(document.querySelectorAll('label'));
    var lab = labels.find(function (l) { return l.textContent.trim().indexOf(prefix) === 0; });
    if (!lab) return null;
    var sib = lab.nextElementSibling;
    var inp = sib && sib.querySelector ? sib.querySelector('input') : null;
    return inp || lab.querySelector('input');
  }

  // Native setter so React's controlled inputs see the change.
  function setNative(input, value) {
    var setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // Concern Hub is a search box. Type the hub, then choose the matching option.
  function fillHub(hubInput, name) {
    return new Promise(function (resolve) {
      if (!hubInput) return resolve(false);
      // The tracker form asks the extension too and may already have chosen this hub. Typing the
      // same text again is not a change for the page, so its list would not filter: nothing to do.
      if (hubInput.value.trim() === name) return resolve(true);
      hubInput.focus();
      // Empty first, so the page always sees the hub name as new text and filters its list.
      setNative(hubInput, '');
      setNative(hubInput, name);
      var tries = 0;
      (function look() {
        var opts = [].slice.call(document.querySelectorAll('li.combo-opt'));
        var hit = opts.find(function (li) {
          var s = li.querySelector('span');
          return s && s.textContent.trim() === name;
        });
        if (hit) {
          hit.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
          return resolve(true);
        }
        if (++tries >= 12) return resolve(false); // about 1.2 seconds for the list to render
        setTimeout(look, 100);
      })();
    });
  }

  var attachedTo = null;
  var attachedPath = null;
  var modeTick = null;   // the attached form's "did the mode change?" check, run by the attach loop

  function attach() {
    if (!isFormPath()) {
      var stale = document.querySelector('[' + TAG + ']');
      if (stale) stale.remove();
      attachedTo = null;
      attachedPath = null;
      modeTick = null;
      return;
    }
    var consInput = labelInput('Consignment ID');
    if (consInput && consInput === attachedTo && location.pathname === attachedPath) {
      if (modeTick) modeTick();
      return;
    }
    if (!consInput) return;
    attachedTo = consInput;
    attachedPath = location.pathname;

    var old = document.querySelector('[' + TAG + ']');
    if (old) old.remove();

    var hubInput = labelInput('Concern Hub');

    var holder = consInput.closest('.fctl') || consInput.parentElement;
    var bar = document.createElement('div');
    bar.setAttribute(TAG, '1');
    bar.style.cssText = 'display:flex;align-items:center;gap:8px;margin-top:6px;flex-wrap:wrap';
    var status = document.createElement('span');
    status.style.cssText = 'font-size:12px;color:var(--mut,#888)';
    status.textContent = IDLE;
    bar.appendChild(status);
    holder.parentElement.insertBefore(bar, holder.nextSibling);

    function say(text, bad) {
      status.textContent = text;
      status.style.color = bad ? 'var(--bad,#FF5D73)' : 'var(--good,#3DDC97)';
    }

    var busy = false;      // a Hive lookup is running
    var lastId = '';       // the ID most recently searched (not searched again unless it changes)
    var lastMode = null;   // the mode that search used (a new mode searches the same ID again)
    var pendingId = '';    // an ID typed while a lookup was running; searched next
    var failed = false;    // the last lookup failed; focusing the field allows a retry
    var timer = null;
    var infoEl = null;     // shows the mode lookup's info block (plain text)

    function showInfo(info) {
      if (!info) {
        if (infoEl) infoEl.remove();
        infoEl = null;
        return;
      }
      var text = typeof info === 'string'
        ? info
        : Object.keys(info).map(function (k) {
            return k.replace(/_/g, ' ') + ': ' + info[k];
          }).join(' · ');
      if (!text) { if (infoEl) infoEl.remove(); infoEl = null; return; }
      if (!infoEl || !infoEl.isConnected) {
        infoEl = document.createElement('span');
        infoEl.style.cssText = 'flex-basis:100%;font-size:12px;color:var(--mut,#888);white-space:normal';
        bar.appendChild(infoEl);
      }
      infoEl.textContent = 'From Hive — ' + text;
    }

    function run(id) {
      if (!id || id.length < MIN_LEN) return;
      if (busy) { pendingId = id; return; }
      var mode = domLookupMode();
      if (id === lastId && mode === lastMode) return;
      lastId = id;
      lastMode = mode;
      busy = true;
      say('Searching Hive for ' + id + (mode ? ' (' + mode.toUpperCase() + ')' : '') + '…', false);

      var msg = { type: 'LOOKUP_HIVE', consignmentId: id };
      if (mode) msg.mode = mode;
      chrome.runtime.sendMessage(msg, function (res) {
        busy = false;
        var current = consInput.value.trim();
        var next = pendingId;
        pendingId = '';

        if (chrome.runtime.lastError || !res) {
          failed = true;
          if (current === id) say('Extension could not reach Hive. Reload the extension, then retype the ID.', true);
        } else if (!res.ok) {
          failed = true;
          if (current === id) {
            showInfo(null);
            var detail = '';
            if (res.error === 'headers-not-found' && res.labels) detail = ' Labels seen on Hive: ' + res.labels.slice(0, 15).join(' | ');
            if (res.error === 'fields-missing' && res.rowText) detail = ' Row text: ' + res.rowText.replace(/\s+/g, ' ').slice(0, 160);
            say((MESSAGES[res.error] || 'Hive lookup failed.') + detail, true);
          }
        } else if (current === id) {
          failed = false;
          showInfo(res.info);
          var done = [];
          // Looked up now: the KAM form shows its merchant box only for the Pickup Request category.
          var merchantInput = labelInput('Merchant name');
          if (merchantInput && res.merchant) {
            setNative(merchantInput, res.merchant);
            done.push('merchant: ' + res.merchant);
          }
          if (!res.hub) {
            // Mode lookup found the order but no hub for this mode; the info line above shows what Hive has.
            say((mode ? 'No ' + (mode === 'fmh' ? 'pickup' : 'Last Mile') + ' hub on Hive. ' : '') +
              'Info from Hive is shown below the fields.', false);
            if (next && next !== id && next === current) run(next);
            return;
          }
          fillHub(hubInput, res.hub).then(function (ok) {
            if (ok) {
              done.push((mode === 'fmh' ? 'pickup hub: ' : 'hub: ') + res.hub);
              say('Filled from Hive: ' + done.join(' · '), false);
            } else {
              say((done.length ? 'Filled ' + done.join(' · ') + '. ' : '') +
                'Hub "' + res.hub + '" is not in the hub list, choose it manually.', true);
            }
          });
        }
        // The field changed while this lookup ran: search the new value next.
        if (next && next !== id && next === current) run(next);
      });
    }

    // Typing: wait for a short pause once the ID is long enough.
    function schedule() {
      clearTimeout(timer);
      var id = consInput.value.trim();
      if (!id) {
        lastId = '';
        say(IDLE, false);
        return;
      }
      if (id.length < MIN_LEN) {
        say('Keep typing. Hive is searched once the Consignment ID is complete.', false);
        return;
      }
      timer = setTimeout(function () { run(consInput.value.trim()); }, QUIET_MS);
    }

    consInput.addEventListener('input', schedule);
    consInput.addEventListener('paste', function () {
      clearTimeout(timer);
      setTimeout(function () { run(consInput.value.trim()); }, 0);
    });
    consInput.addEventListener('change', function () { clearTimeout(timer); run(consInput.value.trim()); });
    consInput.addEventListener('blur', function () { clearTimeout(timer); run(consInput.value.trim()); });
    consInput.addEventListener('focus', function () {
      if (failed) { lastId = ''; failed = false; }
    });

    // Choosing the Pickup Request category (or an LMH / FMH sub category) after the ID was looked
    // up changes the mode: look the same ID up again so the right hub (and merchant box) is filled.
    modeTick = function () {
      if (busy || !lastId) return;
      var id = consInput.value.trim();
      if (id !== lastId || id.length < MIN_LEN) return;
      if (domLookupMode() !== lastMode) run(id);
    };
  }

  // ---- Page bridge for the escalation form's "Find current hub in Hive" button ----
  // The page talks to this script with window.postMessage. Only messages from this same window and
  // origin are answered. The page sends mode: 'lmh' | 'fmh' when the chosen sub category locks the
  // hub to Last Mile / Pickup hub. Replies carry { hub, info? } or { error }; info is the mode
  // lookup's extra Hive data (string or flat object), shown by the form as plain text.
  var PARCEL_RE = /^[a-zA-Z0-9_-]{1,80}$/;

  function hubReply(requestId, payload) {
    var msg = { type: 'CARRYBEE_HUB_LOOKUP_RESPONSE', requestId: requestId };
    if (payload.hub !== undefined) msg.hub = payload.hub;
    if (payload.info !== undefined) msg.info = payload.info;
    if (payload.error !== undefined) msg.error = payload.error;
    window.postMessage(msg, location.origin);
  }

  // ---- Page bridge for the tracker's Status button (Hive order status) ----
  // The page asks with CARRYBEE_STATUS_REQUEST and gets CARRYBEE_STATUS_RESPONSE. The background worker
  // does the Hive lookup with the user's own Hive login. Only these fields are passed back to the page.
  var STATUS_ID_RE = /^[A-Za-z0-9-]{4,40}$/;

  function statusReply(d) {
    var id = typeof d.consignmentId === 'string' ? d.consignmentId.trim() : '';
    function send(result) {
      window.postMessage({ type: 'CARRYBEE_STATUS_RESPONSE', requestId: d.requestId, result: result }, location.origin);
    }
    if (!STATUS_ID_RE.test(id)) { send({ ok: false, error: 'no-id' }); return; }
    try {
      chrome.runtime.sendMessage({ type: 'LOOKUP_HIVE_STATUS', consignmentId: id }, function (res) {
        if (chrome.runtime.lastError || !res) { send({ ok: false, error: 'extension-error' }); return; }
        if (!res.ok) { send({ ok: false, error: String(res.error || 'extension-error') }); return; }
        send({
          ok: true,
          orderStatus: String(res.orderStatus || ''),
          statusUpdatedAt: String(res.statusUpdatedAt || ''),
          merchant: String(res.merchant || ''),
          pickupHub: String(res.pickupHub || ''),
          deliveryHub: String(res.deliveryHub || ''),
          currentHub: String(res.currentHub || '')
        });
      });
    } catch (e) {
      send({ ok: false, error: 'extension-error' });
    }
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window || event.origin !== location.origin) return;
    var d = event.data;
    if (!d || typeof d !== 'object' || typeof d.requestId !== 'string') return;

    if (d.type === 'CARRYBEE_STATUS_PING') {
      window.postMessage({ type: 'CARRYBEE_STATUS_PONG', requestId: d.requestId }, location.origin);
      return;
    }
    if (d.type === 'CARRYBEE_STATUS_REQUEST') {
      statusReply(d);
      return;
    }
    if (d.type === 'CARRYBEE_HUB_PING') {
      window.postMessage({ type: 'CARRYBEE_HUB_PONG', requestId: d.requestId }, location.origin);
      return;
    }
    if (d.type !== 'CARRYBEE_HUB_LOOKUP_REQUEST') return;

    var parcel = typeof d.parcelId === 'string' ? d.parcelId.trim() : '';
    if (!PARCEL_RE.test(parcel)) {
      hubReply(d.requestId, { error: 'Enter a valid Consignment ID first.' });
      return;
    }
    var mode = d.mode === 'lmh' || d.mode === 'fmh' ? d.mode : null;
    var req = { type: 'LOOKUP_HIVE', consignmentId: parcel };
    if (mode) req.mode = mode;
    try {
      chrome.runtime.sendMessage(req, function (res) {
        if (chrome.runtime.lastError || !res) {
          hubReply(d.requestId, { error: MESSAGES['extension-error'] });
        } else if (!res.ok) {
          hubReply(d.requestId, { error: MESSAGES[res.error] || 'Hive lookup failed.' });
        } else {
          hubReply(d.requestId, { hub: String(res.hub || ''), info: res.info });
        }
      });
    } catch (e) {
      // The extension was reloaded or updated while this page stayed open.
      hubReply(d.requestId, { error: MESSAGES['extension-error'] });
    }
  });

  attach();
  setInterval(attach, 600);
})();
