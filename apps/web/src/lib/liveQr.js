/*
 * Rotating gate QR (strict entry, apps/api/src/config/strictEntry.js). The wallet receives a batch of signed TL3
 * passes, one per 30-second step, with the server's time. The pass for "now" (the phone clock corrected by the
 * server time) is the one shown; the gate refuses a pass about a minute after its step, so screenshots expire.
 */

/** Milliseconds to add to this device's clock to get the server's (set when the wallet arrived). */
export const liveOffset = (live) => (live?.receivedAt && live?.serverTime ? Date.parse(live.serverTime) - live.receivedAt : 0);

/** The 30-second step for `now` on the server's clock. */
export const liveStep = (live, now = Date.now()) => Math.floor((now + liveOffset(live)) / ((live?.rotationSeconds || 30) * 1000));

/** Seconds until the QR changes. */
export const secondsToNext = (live, now = Date.now()) => {
  const period = (live?.rotationSeconds || 30) * 1000;
  return Math.ceil((period - ((now + liveOffset(live)) % period)) / 1000);
};

/** The pass to show now: the live one, or the fixed pass when strict entry is off. null = the batch ran out. */
export const currentGateCode = (qr, now = Date.now()) => {
  if (!qr) return null;
  if (!qr.live?.codes?.length) return qr.code || null;
  const step = liveStep(qr.live, now);
  return qr.live.codes.find((c) => c.step === step)?.code || null;
};

/** Passes still ahead in the batch (including the current one). */
export const codesLeft = (qr, now = Date.now()) => {
  if (!qr?.live?.codes?.length) return Infinity;
  const step = liveStep(qr.live, now);
  return qr.live.codes.filter((c) => c.step >= step).length;
};

/** Marks when a wallet response arrived, so the clock offset can be worked out (call on every fetched ticket). */
export const stampLive = (ticket, receivedAt = Date.now()) => (ticket?.qr?.live ? { ...ticket, qr: { ...ticket.qr, live: { ...ticket.qr.live, receivedAt } } } : ticket);
