// KAM Pickup Request merchant capture (form + API + extension wiring).
// Rule: on the KAM form the merchant box opens only for the Pickup Request category — like the MX
// form. With a Consignment ID the extension fills the merchant; without one the KAM gives a
// business ID (auto-picked from the business master) or types the merchant name. Source-shape
// assertions keep the three pieces in lockstep.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const route = read('../app/api/escalations/route.js');
const form = read('../components/EscalationForm.js');
const ext = read('../carrybee-hive-extension/tracker-content.js');
const manifest = JSON.parse(read('../carrybee-hive-extension/manifest.json'));

test('server: KAM Pickup Request opens the merchant path, the Consignment ID stays required elsewhere', () => {
  assert.match(route, /const kamPickup = isKam && body\.issue_category === 'Pickup Request';/);
  assert.match(route, /if \(isKam && !kamPickup && !body\.consignment_id\?\.trim\(\)\)/);
  assert.match(route, /'Consignment ID is required for KAM issues\.'/);
  // At least one of Consignment ID / merchant for the forms that show the merchant box.
  assert.match(route, /if \(\(!isKam \|\| kamPickup\) && !body\.consignment_id\?\.trim\(\) && !body\.merchant_name\?\.trim\(\)\)/);
  assert.match(route, /Consignment ID and Merchant Name cannot both be empty/);
});

test('server: KAM keeps the signed-in KAM; the merchant is resolved from the business master for Pickup Request only', () => {
  const block = route.slice(route.indexOf('  // Business (MX, and KAM Pickup Request)'), route.indexOf('  // Duplicate guard'));
  const kamBranch = block.slice(block.indexOf('if (isKam)'), block.indexOf('} else {'));
  assert.match(kamBranch, /if \(!kamPickup\) merchant_name = null;/);
  assert.match(kamBranch, /kam_name = \(session\.display_name \|\| ''\)\.trim\(\) \|\| session\.email;/);
  assert.match(kamBranch, /if \(kamPickup && merchant_name\) \{[\s\S]*lookupBusiness\(sb, merchant_name\)[\s\S]*if \(biz\.found\) merchant_name = biz\.business_name;/);
  // The business KAM must NOT replace the signed-in account on the KAM form.
  assert.doesNotMatch(kamBranch, /kam_name = biz\.kam_name/);
  // MX keeps its rule: business KAM, no match -> CM (via lookupBusiness inside).
  assert.match(block, /kam_name = biz\.kam_name;\s*\n\s*\} catch \(e\)/);
});

test('form: the merchant box opens for MX always and for KAM only on Pickup Request', () => {
  assert.match(form, /const kamPickup = isKam && form\.issue_category === 'Pickup Request';/);
  assert.match(form, /const merchantBox = !isKam \|\| kamPickup;/);
  // The merchant box itself is gated by merchantBox, not by the old {!isKam && ( ... )} (which the
  // MX-only IR / Central Sort / TNL boxes may still use elsewhere in the file).
  const boxStart = form.indexOf('{merchantBox && (');
  assert.notEqual(boxStart, -1);
  assert.doesNotMatch(form.slice(boxStart, form.indexOf('</div>\n', boxStart)), /\{!isKam && \(/);
  // The box carries the same label as the MX form, so the extension finds it by that label.
  assert.match(form, /Merchant name or business ID/);
});

test('form: the business lookup runs whenever the box is open, and a found ID auto-picks the name', () => {
  const effect = form.slice(form.indexOf('// Resolve the business ID or name typed in the merchant box'), form.indexOf('}, [merchantQ, merchantBox]);'));
  assert.match(effect, /if \(!merchantBox \|\| !merchantQ\) \{ setBiz\(null\); return undefined; \}/);
  assert.match(effect, /\/api\/business\/lookup/);
  assert.match(effect, /if \(j\.found && j\.input_type === 'id' && j\.business_name\)/);
});

test('form: submit rules and payload follow the box, and a KAM category change clears the merchant', () => {
  assert.match(form, /if \(isKam && !kamPickup && !form\.consignment_id\.trim\(\)\) \{ setErr\('Consignment ID is required\.'\); return; \}/);
  assert.match(form, /if \(merchantBox && !form\.consignment_id\.trim\(\) && !form\.merchant_name\.trim\(\)\)/);
  assert.match(form, /if \(merchantBox\) body\.merchant_name = form\.merchant_name;/);
  const chooseCat = form.slice(form.indexOf('function chooseCategory'), form.indexOf('// Short note'));
  assert.match(chooseCat, /if \(isKam\) setBiz\(null\);/);
  assert.match(chooseCat, /merchant_name: ''/);
  assert.match(chooseCat, /if \(lock\) setRoutes\(NO_ROUTES\)/); // existing routing guard stays
});

test('form: the Consignment ID star and hint follow the optional-ID rule', () => {
  assert.match(form, /Consignment ID \{isKam && !kamPickup && <i className="rf-req">\*<\/i>\}/);
  assert.match(form, /Enter a Consignment ID to auto-fill the hub and merchant/);
});

test('extension: the merchant box is resolved per lookup and back-filled when it appears late', () => {
  // Fresh resolution inside run(), not captured at attach time.
  assert.match(ext, /var merchantInput = labelInput\('Merchant name'\);\n\s+say\(/);
  assert.doesNotMatch(ext, /var isMX = location\.pathname/);
  // Back-fill in attach(): same ID, box empty, not already filled.
  assert.match(ext, /if \(mi && mi\.value\.trim\(\) === '' && !merchantFilled\.has\(mi\) &&\n\s+lastMerchant && merchantForId === consInput\.value\.trim\(\)\)/);
  assert.match(ext, /var merchantFilled = new WeakSet\(\);/);
  // Tracking: success keeps the merchant for the ID, failures clear it; direct fills are recorded.
  assert.match(ext, /merchantForId = id;\n\s+lastMerchant = String\(res\.merchant \|\| ''\);/);
  assert.match(ext, /merchantFilled\.add\(merchantInput\);/);
});

test('extension: manifest bumped to 1.6.1', () => {
  assert.equal(manifest.version, '1.6.1');
});
