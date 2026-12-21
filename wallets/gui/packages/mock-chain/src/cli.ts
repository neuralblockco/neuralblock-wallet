#!/usr/bin/env node
// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * nb-gui-mock-chain [--port 3000] [--network regtest] [--chain-id <64 hex>] [--fund ADDRESS:NEU ...] [--quiet]
 *
 * Serves the NEU chain API contract from memory, for trying the desktop wallet without a node.
 * `--fund` pays an address in a new block (repeatable). Mines a block every `--block-seconds`
 * (default 30) so broadcast spends confirm.
 */
import { isNetwork, parseAmount } from '@neuralblock/gui-core';
import { loadCoreFromFile } from '@neuralblock/gui-core/node';
import { startMockChain } from './server.js';

function args(name: string): string[] {
  const out: string[] = [];
  process.argv.forEach((a, i) => {
    if (a === name && process.argv[i + 1]) out.push(process.argv[i + 1]!);
  });
  return out;
}

async function main(): Promise<void> {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    process.stdout.write('usage: nb-gui-mock-chain [--port N] [--network regtest|testnet|mainnet] [--chain-id HEX] [--fund ADDRESS:NEU]... [--block-seconds N] [--quiet]\n');
    return;
  }
  const network = args('--network')[0] ?? 'regtest';
  if (!isNetwork(network)) throw new Error(`unknown network ${network}`);
  const core = await loadCoreFromFile();
  const chain = await startMockChain({
    core,
    network,
    chainId: args('--chain-id')[0] ?? '07'.repeat(32),
    height: 300,
    port: Number(args('--port')[0] ?? 3000),
    log: !process.argv.includes('--quiet'),
  });
  for (const f of args('--fund')) {
    const i = f.lastIndexOf(':');
    const o = chain.state.fund(f.slice(0, i), parseAmount(f.slice(i + 1)));
    process.stdout.write(`funded ${f.slice(0, i)} in ${o.txid}\n`);
  }
  const seconds = Number(args('--block-seconds')[0] ?? 30);
  const timer = setInterval(() => chain.state.mine(), seconds * 1000);
  process.stdout.write(`mock NEU chain API (${network}, chain id ${chain.state.chainId}) at ${chain.baseUrl}/api, tip ${chain.state.height}\n`);
  const stop = () => {
    clearInterval(timer);
    chain.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e) => {
  process.stderr.write(`${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
  process.exit(1);
});
