// The document icons of NeuralBlock's file types (.neuwallet, .neutreasury, .neupay): a white page with the NB logo
// and the extension on a coloured band, drawn on a canvas in a hidden Electron window from branding/icon.png.
// Writes branding/file-<ext>.png (1024 px), .ico (PNG inside, 256 px) and, on macOS, .icns (iconutil).
//
//   npx electron scripts/make-file-icons.mjs        (run again when the logo changes; the outputs are committed)
import { app, BrowserWindow } from 'electron';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
const brand = join(pkg, 'branding');
// Colours of the NeuralBlock theme (assets/theme/neu-theme.css): dark green, lime, and the light page.
const TYPES = [
  { ext: 'neuwallet', band: '#1d3208', text: '#a6e36e' },
  { ext: 'neutreasury', band: '#2f4f14', text: '#f9fbf7' },
  { ext: 'neupay', band: '#a6e36e', text: '#1d3208' },
];

function ico(png256) {
  // ICONDIR + one ICONDIRENTRY pointing at a PNG (Windows Vista and later read PNG icons).
  const head = Buffer.alloc(22);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(1, 4);
  head.writeUInt8(0, 6); // 256
  head.writeUInt8(0, 7);
  head.writeUInt8(0, 8);
  head.writeUInt8(0, 9);
  head.writeUInt16LE(1, 10);
  head.writeUInt16LE(32, 12);
  head.writeUInt32LE(png256.length, 14);
  head.writeUInt32LE(22, 18);
  return Buffer.concat([head, png256]);
}

app.whenReady().then(async () => {
  const logo = `data:image/png;base64,${readFileSync(join(brand, 'icon.png')).toString('base64')}`;
  const w = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
  await w.loadURL('data:text/html,<canvas id=c></canvas>');
  for (const t of TYPES) {
    const draw = async (size) =>
      w.webContents.executeJavaScript(`(async () => {
        const s = ${size};
        const c = document.getElementById('c'); c.width = s; c.height = s;
        const g = c.getContext('2d'); g.clearRect(0, 0, s, s);
        const x0 = s * 0.17, x1 = s * 0.83, y0 = s * 0.06, y1 = s * 0.94, fold = s * 0.17, r = s * 0.035;
        g.fillStyle = 'rgba(0,0,0,0.18)'; g.beginPath(); g.roundRect(x0 + s * 0.01, y0 + s * 0.015, x1 - x0, y1 - y0, r); g.fill();
        g.fillStyle = '#ffffff'; g.strokeStyle = '#c9d6bb'; g.lineWidth = s * 0.006;
        g.beginPath(); g.moveTo(x0 + r, y0); g.lineTo(x1 - fold, y0); g.lineTo(x1, y0 + fold); g.lineTo(x1, y1 - r);
        g.quadraticCurveTo(x1, y1, x1 - r, y1); g.lineTo(x0 + r, y1); g.quadraticCurveTo(x0, y1, x0, y1 - r); g.lineTo(x0, y0 + r);
        g.quadraticCurveTo(x0, y0, x0 + r, y0); g.closePath(); g.fill(); g.stroke();
        g.fillStyle = '#e8efe0'; g.beginPath(); g.moveTo(x1 - fold, y0); g.lineTo(x1 - fold, y0 + fold); g.lineTo(x1, y0 + fold); g.closePath(); g.fill(); g.stroke();
        const img = new Image(); img.src = ${JSON.stringify(logo)}; await img.decode();
        const L = s * 0.42; g.drawImage(img, (s - L) / 2, s * 0.2, L, L);
        g.fillStyle = '${t.band}'; g.fillRect(x0, s * 0.7, x1 - x0, s * 0.15);
        g.fillStyle = '${t.text}'; g.font = '800 ' + Math.round(s * 0.085) + 'px -apple-system, Segoe UI, Inter, sans-serif';
        g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('.${t.ext.toUpperCase()}'.slice(0, 12), s / 2, s * 0.775, (x1 - x0) * 0.92);
        return c.toDataURL('image/png');
      })()`);
    const png = (url) => Buffer.from(url.split(',')[1], 'base64');
    const big = png(await draw(1024));
    writeFileSync(join(brand, `file-${t.ext}.png`), big);
    writeFileSync(join(brand, `file-${t.ext}.ico`), ico(png(await draw(256))));
    if (process.platform === 'darwin') {
      const set = join(brand, `file-${t.ext}.iconset`);
      rmSync(set, { recursive: true, force: true });
      mkdirSync(set);
      for (const size of [16, 32, 128, 256, 512]) {
        writeFileSync(join(set, `icon_${size}x${size}.png`), png(await draw(size)));
        writeFileSync(join(set, `icon_${size}x${size}@2x.png`), png(await draw(size * 2)));
      }
      execFileSync('iconutil', ['-c', 'icns', set, '-o', join(brand, `file-${t.ext}.icns`)]);
      rmSync(set, { recursive: true, force: true });
    }
    console.log(`file-${t.ext}: done`);
  }
  app.quit();
});
