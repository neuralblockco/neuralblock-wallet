// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';

/** Production CSP: no remote sources at all (the chain API is reached from the main process only). */
export const PRODUCTION_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
  "media-src 'none'",
  "worker-src 'none'",
].join('; ');

/** Injects the strict CSP meta tag into the built index.html (not in dev, where HMR needs inline). */
function cspMeta(): Plugin {
  return {
    name: 'nbt-csp-meta',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${PRODUCTION_CSP}" />`);
    },
  };
}

/**
 * The treasury core is imported from source (no separate build step) and bundled into the main
 * process together with @neuralblock/core and @noble/hashes: every dependency of this package is
 * a devDependency, so the packaged app carries no node_modules at all.
 */
const alias = {
  '@neuralblock/gui-core/node': resolve(__dirname, '../core/src/node.ts'),
  '@neuralblock/gui-core': resolve(__dirname, '../core/src/index.ts'),
};

/**
 * The wallet core's SHA-256, fixed into the main bundle at build time. The app refuses to start
 * with any other `nb_wasm.wasm` (src/main/services/core.ts). Building without the core fails here.
 */
const WASM = resolve(__dirname, '../../../core-js/nb_wasm.wasm');
function wasmSha256(): string {
  try {
    return createHash('sha256').update(readFileSync(WASM)).digest('hex');
  } catch {
    throw new Error(`${WASM} is missing: build the wallet core first (cd wallets/core-js && npm run wasm && npm run build)`);
  }
}

export default defineConfig({
  main: {
    resolve: { alias },
    define: { __NB_WASM_SHA256__: JSON.stringify(wasmSha256()) },
    build: {
      outDir: 'out/main',
      rollupOptions: { input: { index: resolve(__dirname, 'src/main/index.ts') } },
    },
  },
  preload: {
    build: {
      outDir: 'out/preload',
      rollupOptions: { input: { index: resolve(__dirname, 'src/preload/index.ts') } },
    },
  },
  renderer: {
    plugins: [react(), cspMeta()],
    ...(process.env['NB_GUI_DEBUG_BUILD'] ? { mode: 'development', define: { 'process.env.NODE_ENV': JSON.stringify('development') } } : {}),
    root: resolve(__dirname, 'src/renderer'),
    build: {
      outDir: 'out/renderer',
      // Images are emitted as files (the CSP allows img-src 'self', never data:).
      assetsInlineLimit: 0,
      // NB_GUI_DEBUG_BUILD=1: readable code and React's development build, for stack traces (the e2e test's report).
      ...(process.env['NB_GUI_DEBUG_BUILD'] ? { minify: false, sourcemap: true } : {}),
      rollupOptions: { input: { index: resolve(__dirname, 'src/renderer/index.html') } },
    },
  },
});
