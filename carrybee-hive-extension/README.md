# CarryBee Hive to Tracker (Chrome extension, v1.7.1)

When a Consignment ID is entered on the tracker's KAM or MX intake form, the extension:

1. Opens Hive's **All Orders** page (`https://hive.carrybee.com/orders`) in a pinned background tab, in your own Chrome, where you are already logged in to Hive.
2. Types the Consignment ID into the page's **Consignment ID** filter box, presses Enter, and waits for the matching order row.
3. Reads the row: **Business Info** first line = Merchant name; **Hub Info** `LMH:` line = Concern Hub; a `Pickup:` / `FMH:` / `First Mile:` line = Pickup hub.
4. Fills the form. Zone and KAM update from the chosen hub and merchant, as they do when typed by hand.

The lookup is automatic. There is no button to press. The Hive tab stays open (pinned) and is reused for every lookup, so each new search is faster than the first.

The extension never reads or stores your Hive login token.

## What is new in 1.7.1 (hub fill fix)

- **No false "not in the hub list" warning.** When the tracker form had already chosen the hub Hive returned, the extension typed the same name again; the form did not filter its list, so the extension could not find the hub and reported it as missing. It now leaves a hub that is already chosen alone, and clears the box before typing a new one.
- The warning no longer starts with an empty "Filled ." when nothing else was filled.

## What is new in 1.7.0 (Pickup Request)

- **Pickup Request category → Pickup hub.** When the form's Issue Category is **Pickup Request**, the Concern Hub is filled from the parcel's pickup hub (FMH lookup), whatever the sub category, and even before a sub category is chosen.
- **Mode from the form, not the hint text.** The tracker now puts the lookup mode on the form (`<form data-cb-lookup-mode="fmh|lmh|">`). 1.6.0 read the "Set by the sub category:" hint, which the redesigned form no longer shows, so its auto-fill always used the Last Mile hub. Older tracker builds still fall back to the hint (both spellings).
- **Mode change re-runs the lookup.** Choosing Pickup Request (or an LMH / FMH sub category) after the Consignment ID was looked up searches again with the new mode. The 10-minute cache per mode keeps this quick.
- **Merchant on the KAM form.** The KAM form shows a Merchant box for Pickup Request; the extension fills it from Hive's Business Info, as on the MX form.

Reload the extension in `chrome://extensions` after updating the folder.

## What is new in 1.6.0 (LMH / FMH)

Sub categories routed to **LMH** (Last Mile hub) or **FMH** (Pickup hub) now get their own lookup:

| Sub category routing | Concern Hub is filled from | Extra info shown |
| --- | --- | --- |
| LMH | the row's `LMH:` line (Last Mile hub) | Last Mile info: last mile hub, pickup hub, order status |
| FMH | the row's `Pickup:` line, else the order record's pickup hub | Pickup info: pickup hub, last mile hub, order status |
| everything else (HUB, IR, Central Sort, TNL, free) | the row's `LMH:` line, as before | — |

The mode is read from the tracker form itself (since 1.7.0 the form's `data-cb-lookup-mode` attribute), so it always matches the category and sub category you selected. Changing the sub category after the ID was filled re-runs the lookup with the new mode. Mode lookups also read the order record from Hive's data endpoint, so the info line can show the live order status even when the All Orders row does not carry it.

The info is plain text under the fields — it is never written into the form.

## Install (Chrome or Edge)

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. If you installed an earlier version, click **Reload** on the extension (or remove it and load again).
3. Click **Load unpacked** and select this folder (`carrybee-hive-extension`).
4. Make sure you are logged in to https://hive.carrybee.com in the same Chrome profile.
5. Reload the tracker tab. Open the MX or KAM intake form and type the Consignment ID. The lookup starts once the ID has at least 8 characters and you pause for about a second, or at once when you paste it.

## Find current hub in Hive (escalation form button)

The escalation form has a **Find current hub in Hive** button under the Consignment ID. It asks this extension for the hub through the page (`window.postMessage`, same window and origin only). The extension does the same background lookup — with the form's LMH/FMH mode when the chosen sub category locks the hub — and replies with the hub text, the info block, or an error. The form then matches the hub against the active hub list and preselects it only when exactly one hub matches. The agent must confirm the zone and hub before the form can be submitted.

The page sends `CARRYBEE_HUB_PING` to check that the extension is installed, then `CARRYBEE_HUB_LOOKUP_REQUEST` (`{ requestId, parcelId, mode? }` — `mode` only for LMH/FMH sub categories). The extension answers with `CARRYBEE_HUB_PONG` and `CARRYBEE_HUB_LOOKUP_RESPONSE` (`{ hub, info? }` or `{ error }`).

On phones the form skips the extension and asks the tracker server instead (unchanged).

## Status button on issue cards

Each tracker issue card gets a **Status** button (left of the Open column). Clicking it asks Hive for that card's live order status and shows it as a yellow badge, for example `Delivered · 14:05`, using the order's last-updated time from Hive. Nothing is saved; a status is reused for 5 minutes.

## Status messages

- **Keep typing…**: the ID is shorter than 8 characters, so no search runs yet.
- **Searching Hive for <ID>…** (with `(LMH)` or `(FMH)` when a mode lookup runs). An ID typed during a search is searched next.
- **Filled from Hive: ...**: merchant and/or hub were filled.
- **From Hive — ...** (info line): the extra fields Hive returned for an LMH/FMH lookup.
- **No pickup hub on Hive. Info from Hive is shown below the fields.**: the order was found, but neither the row nor the order record carries a pickup hub (FMH).
- **Not found on Hive for this Consignment ID.**: the search ran, but no row matched.
- **Log in to Hive in this Chrome first, then try again.**: Hive sent you to its login page.
- **Hive opened, but the Consignment ID search box was not found.**: the Hive page layout differs from the expected All Orders page.
- **Hive opened, but the Business Info or Hub Info columns were not found.** The status line lists the labels it did see, so the mismatch can be fixed quickly.

## Notes

- The Consignment ID goes to Hive exactly as you type it in the form (spaces at the ends are trimmed). Formats like `CB-2026110845` and `10948271` are both searched as typed.
- The row match ignores case and dashes, so `cb-2026110845` and `CB2026110845` find the row shown as `CB-2026110845`. It matches whole IDs only, so `10948271` does not match `109482710`.
- Works on `carrybee-escalation-tracker.vercel.app` and on `localhost:3000`.
- Merchant name is written as Hive shows it. The tracker's own business lookup then checks it, which sets the KAM. If the name is not in the tracker's business list, the KAM becomes CM, as it does for any manual entry.
- If the hub name does not match a hub in the tracker's list, the status line says so and you choose the hub by hand.
- One Hive search per ID: a found row is reused for 10 minutes per mode, so switching a sub category and re-looking-up does not search Hive again. Not-found results are never cached.
- Test status: the search flow was tested in Chromium against a mock of the All Orders page (filter box, Enter to search, login redirect, slow results, several rows, not found). The mode merge and parsing are covered by `tests/extension-mode-merge.test.mjs` and `tests/extension-parse.test.mjs` in the tracker repo. The live Hive page needs a logged-in session; if the filter box or columns differ there, send the status text shown under the form.

## Files in this folder

| File | What it does |
| --- | --- |
| `manifest.json` | Extension manifest (MV3), version 1.7.1 |
| `background.js` | Service worker: pinned Hive tab, lookup queue, mode-aware merge, caching |
| `mode-merge.js` | Pure helpers: combine the row search and the order record per mode (testable) |
| `hive-content.js` | On Hive: types the ID into the filter and finds the matching row |
| `hive-parse.js` | On Hive: reads merchant, LMH hub and pickup hub from the row |
| `hive-status.js` | Fetches one order's record from Hive's data endpoint (mode + status lookups) |
| `parse-direct.js` | Parses that record (status, hubs, merchant) from the response stream |
| `background-status.js` | Answers the Status button's messages, with its 5-minute cache |
| `tracker-content.js` | On the tracker: auto-fill, mode detection, page bridge for the form's button |
| `tracker-status.js` | On the tracker: the Status button overlay on issue cards |
