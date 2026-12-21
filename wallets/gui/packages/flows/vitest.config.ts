// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The flow tests import the sibling workspaces by source, so `npm run flows` needs no prior build
// of the treasury packages (only of @neuralblock/core, whose wasm and dist the core loads). Keep
// these aliases in step with tsconfig.json#paths.
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@neuralblock/gui-core/node': here('../core/src/node.ts'),
      '@neuralblock/gui-core': here('../core/src/index.ts'),
      '@neuralblock/gui-mock-chain': here('../mock-chain/src/index.ts'),
    },
  },
  test: {
    include: ['src/**/*.flow.test.ts'],
    environment: 'node',
    testTimeout: 120_000,
    hookTimeout: 120_000,
    // Each flow starts its own mock chain on an ephemeral port; run files serially.
    fileParallelism: false,
  },
});
