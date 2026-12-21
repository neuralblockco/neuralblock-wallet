// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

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
    globals: true,
    environment: 'node',
    // Argon2 and ML-DSA workloads: keep files sequential so CI scheduling stays predictable.
    fileParallelism: false,
    testTimeout: 120_000,
    include: ['test/**/*.test.ts'],
    exclude: ['node_modules', 'out', 'release'],
  },
});
