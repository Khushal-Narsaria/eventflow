import { useEffect, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';

/** Camera QR scanner. Calls onScan(text) once per distinct code within a short window. */
export function QrScanner({ onScan, paused }) {
  const elementId = 'qr-reader';
  const scannerRef = useRef(null);
  const lastRef = useRef({ text: '', at: 0 });
  const [error, setError] = useState(null);
  const [active, setActive] = useState(false);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  useEffect(() => {
    if (!active) return undefined;
    const scanner = new Html5Qrcode(elementId, { verbose: false });
    scannerRef.current = scanner;
    scanner
      .start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 240, height: 240 } },
        (text) => {
          const now = Date.now();
          if (text === lastRef.current.text && now - lastRef.current.at < 3000) return;
          lastRef.current = { text, at: now };
          onScanRef.current(text);
        },
        () => {},
      )
      .catch(() => {
        setError('Camera unavailable. Allow camera access or use manual code entry.');
        setActive(false);
      });
    return () => {
      scanner
        .stop()
        .catch(() => {})
        .finally(() => scanner.clear());
    };
  }, [active]);

  useEffect(() => {
    const s = scannerRef.current;
    if (!s || !active) return;
    try {
      if (paused) s.pause(true);
      else s.resume();
    } catch {
      /* scanner not yet running */
    }
  }, [paused, active]);

  return (
    <div>
      <div id={elementId} className="overflow-hidden rounded-lg bg-slate-900/5" style={{ minHeight: active ? 260 : 0 }} />
      {error && <p className="mt-2 text-sm text-rose-600">{error}</p>}
      <button type="button" className="btn-secondary mt-3" onClick={() => setActive((a) => !a)}>
        {active ? 'Stop camera' : 'Start camera scan'}
      </button>
    </div>
  );
}
