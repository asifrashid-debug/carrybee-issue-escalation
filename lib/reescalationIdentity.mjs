// A re-escalation must carry the parent issue's real Consignment ID. The hub is
// a separate field and must never become the consignment identifier.
const clean = (value) => String(value ?? '').trim();

export function consignmentMatchesHub(consignmentId, concernHub) {
  const consignment = clean(consignmentId).toLowerCase();
  const hub = clean(concernHub).toLowerCase();
  return Boolean(consignment) && Boolean(hub) && consignment === hub;
}

export function consignmentHubError(consignmentId, concernHub) {
  if (!consignmentMatchesHub(consignmentId, concernHub)) return null;
  return 'Consignment ID cannot be the hub name. Enter the parcel Consignment ID and keep the hub in Concern Hub.';
}

// Safe value for a Consignment ID label. Legacy rows may have the hub name in
// consignment_id; those must never be rendered as though they were a parcel ID.
export function consignmentView(consignmentId, concernHub) {
  const value = clean(consignmentId);
  if (!value) return { value: null, invalid: false };
  if (consignmentMatchesHub(value, concernHub)) return { value: null, invalid: true };
  return { value, invalid: false };
}

// Build the identity copied to a re-escalated row.
//
// Normal case: only the parent's stored identity is used; a client payload can
// never replace it. A legacy row can already have the hub name in
// consignment_id. For that case only, an explicitly corrected consignment ID
// is accepted. This prevents the bad value from silently propagating again.
export function resolveReescalationIdentity(parent, correctedConsignmentId) {
  const parentConsignment = clean(parent?.consignment_id);
  const concernHub = clean(parent?.concern_hub);

  if (!consignmentMatchesHub(parentConsignment, concernHub)) {
    return {
      consignment_id: parentConsignment || null,
      concern_hub: concernHub || null,
      corrected: false,
    };
  }

  const correction = clean(correctedConsignmentId);
  if (!correction) {
    return {
      error: 'This issue has the hub name stored as its Consignment ID. Enter the correct Consignment ID before re-escalating.',
      code: 'CONSIGNMENT_IS_HUB',
    };
  }
  if (consignmentMatchesHub(correction, concernHub)) {
    return {
      error: 'Consignment ID cannot be the hub name. Enter the parcel Consignment ID, not the Concern Hub.',
      code: 'CONSIGNMENT_IS_HUB',
    };
  }
  return {
    consignment_id: correction,
    concern_hub: concernHub || null,
    corrected: true,
  };
}