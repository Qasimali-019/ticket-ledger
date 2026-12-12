import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { RefreshCw } from 'lucide-react';
import { codesLeft, currentGateCode, secondsToNext } from '../../lib/liveQr';

// Colours and size as the server-drawn QR (qrTicketService.generateQRDataUrl); error correction M keeps the longer
// rotating pass easy to scan
const QR_OPTIONS = { errorCorrectionLevel: 'M', margin: 2, width: 320, color: { dark: '#030712', light: '#ffffff' } };

/**
 * The gate QR. With strict entry it changes every 30 seconds (a screenshot stops working at the gate about a minute
 * later) and asks for a fresh batch before the current one runs out. Without it, the fixed server-drawn image.
 */
export default function LiveQr({ qr, alt, onRunningLow }) {
  const live = qr?.live?.codes?.length ? qr.live : null;
  const [now, setNow] = useState(() => Date.now());
  const [image, setImage] = useState(null);
  const asked = useRef(null);
  const code = live ? currentGateCode(qr, now) : null;

  useEffect(() => {
    if (!live) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [live]);

  useEffect(() => {
    if (!code) return undefined;
    let cancelled = false;
    QRCode.toDataURL(code, QR_OPTIONS).then((url) => !cancelled && setImage(url)).catch(() => !cancelled && setImage(null));
    return () => {
      cancelled = true;
    };
  }, [code]);

  // A new batch well before this one ends (once per batch)
  const left = live ? codesLeft(qr, now) : Infinity;
  useEffect(() => {
    if (!live || left > 6 || asked.current === live.serverTime) return;
    asked.current = live.serverTime;
    onRunningLow?.();
  }, [live, left, onRunningLow]);

  if (!live) return qr?.qrCodeDataUrl ? <img src={qr.qrCodeDataUrl} alt={alt} /> : null;
  if (!code) {
    return (
      <div className="tl-pass-qr-cover is-locked">
        <RefreshCw className="w-8 h-8 animate-spin" aria-hidden="true" />
        <strong>Refreshing QR</strong>
        <span>Connect to the internet for a moment to load a fresh code.</span>
      </div>
    );
  }
  const secs = secondsToNext(live, now);
  return (
    <>
      {image && <img src={image} alt={alt} />}
      <span className="tl-pass-live" aria-live="off">
        <span className="tl-pass-live-dot" aria-hidden="true" /> Live QR · changes in {secs}s
      </span>
    </>
  );
}
