// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * @neuralblock/gui-mock-chain: an in-memory mock of the NEU chain API for tests and local
 * development of the treasury wallet. Spends are checked with the chain's own witness check
 * through `@neuralblock/core`.
 */
export { startMockChain, MockChainRouter, API_PREFIX, DEFAULT_FEE_ESTIMATES } from './server.js';
export type { MockChain } from './server.js';
export { MockChainState, MockChainError } from './state.js';
export type { MockChainOptions, MockOutput, MockTx } from './state.js';
export { addressJson, txJson, utxoJson, statusJson } from './esplora.js';
