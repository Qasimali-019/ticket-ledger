/**
 * A refund's state in words for the customer. Safepay and resale (no method) refunds are made by hand and are
 * stored as FAILED until an admin marks them as sent, so for those "failed" only means "not sent yet". The same
 * rule as ticketStage in apps/api/src/services/ticketStatus.js.
 */
export function refundStateLabel({ status, method }) {
  if (status === 'SUCCEEDED') return 'Refunded';
  return status === 'FAILED' && method && method !== 'SAFEPAY' ? 'Refund delayed' : 'Refund in progress';
}
