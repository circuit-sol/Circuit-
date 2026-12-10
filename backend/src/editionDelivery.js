'use strict';
// Validation for the delivery options on an edition. Off-chain metadata only:
// it does not change the on-chain price a buyer pays.
const FIELDS = ['allows_delivery', 'delivery_fee_usd', 'delivery_notes'];
const MAX_FEE = 9999999999.99;
const MAX_NOTES = 2000;

function invalid(field) {
  const error = new Error('INVALID_FIELD');
  error.field = field;
  return error;
}

// Returns only the delivery fields present in `body`, normalized.
// Throws an Error('INVALID_FIELD') carrying `.field` on bad input.
function normalizeDelivery(body) {
  const out = {};
  if (Object.hasOwn(body, 'allows_delivery')) {
    if (typeof body.allows_delivery !== 'boolean') throw invalid('allows_delivery');
    out.allows_delivery = body.allows_delivery;
  }
  if (Object.hasOwn(body, 'delivery_fee_usd')) {
    const fee = body.delivery_fee_usd;
    const cents = Math.round(fee * 100);
    if (typeof fee !== 'number' || !Number.isFinite(fee) || fee < 0 || fee > MAX_FEE
      || Math.abs(fee * 100 - cents) > 0.000001) throw invalid('delivery_fee_usd');
    out.delivery_fee_usd = cents / 100;
  }
  if (Object.hasOwn(body, 'delivery_notes')) {
    if (typeof body.delivery_notes !== 'string' || body.delivery_notes.length > MAX_NOTES) {
      throw invalid('delivery_notes');
    }
    out.delivery_notes = body.delivery_notes.trim();
  }
  return out;
}

module.exports = { DELIVERY_FIELDS: FIELDS, normalizeDelivery };
