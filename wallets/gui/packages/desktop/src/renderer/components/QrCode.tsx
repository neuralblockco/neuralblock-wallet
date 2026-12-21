// Copied unchanged from the web wallet: the web wallet: src/QrCode.tsx ( MIT,
// neuralblockco). Styled by .qr, .qr-light and .qr-dark of web-wallet.css.
import { useMemo } from 'react';
import qrcode from 'qrcode-generator';

/** The QR matrix of `text` (byte mode, error correction M), computed locally: no network, no canvas. */
export function qrMatrix(text: string): boolean[][] {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, row) => Array.from({ length: n }, (_, col) => qr.isDark(row, col)));
}

/** An SVG QR code: dark modules on a light quiet zone (theme colours), scaled by CSS. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => {
    const matrix = qrMatrix(text);
    const quiet = 4;
    let d = '';
    matrix.forEach((cells, row) => cells.forEach((dark, col) => {
      if (dark) d += `M${col + quiet} ${row + quiet}h1v1h-1z`;
    }));
    return { size: matrix.length + 2 * quiet, path: d };
  }, [text]);
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={size} height={size} className="qr-light" />
      <path d={path} className="qr-dark" />
    </svg>
  );
}
