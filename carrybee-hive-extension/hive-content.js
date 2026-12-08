// Runs on hive.carrybee.com. The background worker opens the All Orders page in a background tab
// and sends CB_SEARCH. This script types the Consignment ID into the page's own "Consignment ID"
// filter (the first box on All Orders), submits it, waits for the matching row, and replies with
// the merchant (Business Info) and the concern hub (LMH line under Hub Info).
(function () {
  if (window.__cbHiveLoaded) return;
  window.__cbHiveLoaded = true;

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg) return false;
    if (msg.type === 'CB_PING') {
      sendResponse({ ok: true, path: location.pathname });
      return false;
    }
    if (msg.type === 'CB_SEARCH') {
      search(msg.consignmentId, msg.mode).then(sendResponse, function (e) {
        sendResponse({ ok: false, error: 'page-error', detail: String(e) });
      });
      return true; // async reply
    }
    return false;
  });

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function isLogin() {
    return location.pathname.indexOf('/login') === 0;
  }

  // Find the Consignment ID filter box: by placeholder / aria-label / name, else by the label text beside it.
  function findConsignmentInput() {
    var inputs = [].slice.call(document.querySelectorAll('input'));
    var hit = inputs.find(function (i) {
      var hay = [i.placeholder, i.getAttribute('aria-label'), i.name, i.id].join(' ').toLowerCase();
      return hay.indexOf('consignment') !== -1;
    });
    if (hit) return hit;

    var labelEl = [].slice.call(document.querySelectorAll('body *')).find(function (el) {
      return el.children.length === 0 && (el.textContent || '').trim().toLowerCase() === 'consignment id';
    });
    if (!labelEl) return null;
    for (var n = labelEl.parentElement, depth = 0; n && depth < 5; n = n.parentElement, depth++) {
      var inp = n.querySelector('input');
      if (inp) return inp;
    }
    return null;
  }

  // React-friendly value set: use the native setter, then fire input/change.
  function setNative(input, value) {
    var setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // Submit the filter: Enter key, then a Search/Apply button in the same filter bar if there is one.
  function submit(input) {
    ['keydown', 'keypress', 'keyup'].forEach(function (type) {
      input.dispatchEvent(new KeyboardEvent(type, {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true
      }));
    });
    var scope = input.parentElement;
    for (var i = 0; i < 4 && scope && scope.parentElement; i++) scope = scope.parentElement;
    var btn = scope && [].slice.call(scope.querySelectorAll('button')).find(function (b) {
      var t = ((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '')).trim().toLowerCase();
      return t === 'search' || t === 'apply' || t === 'apply filters';
    });
    if (btn) btn.click();
  }

  async function search(consignmentId, mode) {
    var id = String(consignmentId || '').trim();
    if (!id) return { ok: false, error: 'not-found' };
    var parseMode = mode === 'lmh' || mode === 'fmh' ? mode : null;

    var input = null;
    var t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      if (isLogin()) return { ok: false, error: 'login' };
      var cand = findConsignmentInput();
      if (cand && !cand.disabled && !cand.readOnly) { input = cand; break; }
      await sleep(150);
    }
    if (!input) return { ok: false, error: isLogin() ? 'login' : 'filter-not-found' };

    input.focus();
    setNative(input, id);
    submit(input);

    // Results load after the filter runs. Poll for the row that holds this ID.
    var started = Date.now();
    var notFoundSince = 0;
    var lastError = null;
    while (Date.now() - started < 30000) {
      if (isLogin()) return { ok: false, error: 'login' };
      var r = self.CBHiveParse.parseHiveRow(document, id, parseMode);
      if (r.ok) return r;
      if (r.error === 'not-found') {
        if (!notFoundSince) notFoundSince = Date.now();
        // Give the results a short quiet period before deciding there is no match.
        if (Date.now() - notFoundSince > 3000) return { ok: false, error: 'not-found' };
      } else {
        notFoundSince = 0;
      }
      lastError = r;
      await sleep(200);
    }
    return lastError && lastError.error !== 'not-found'
      ? { ok: false, error: lastError.error, labels: lastError.labels, rowText: lastError.rowText }
      : { ok: false, error: 'timeout' };
  }
})();
