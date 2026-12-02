// Per-layer response timestamps mirrored to Active!AK:AM.
// The database trigger in supabase/migrations/035_layer_response_times.sql owns
// stamping; these helpers only map the stored values back to sheet cells.
export const LAYER_RESPONSE_TIME_FIELDS = [
  { response: 'layer1_response', time: 'layer1_response_time', col: 'AK', idx: 36 },
  { response: 'layer2_response', time: 'layer2_response_time', col: 'AL', idx: 37 },
  { response: 'layer3_response', time: 'layer3_response_time', col: 'AM', idx: 38 },
];

export function layerTimeFieldForResponse(field) {
  return LAYER_RESPONSE_TIME_FIELDS.find((entry) => entry.response === field)?.time || null;
}
