// Runs against the built package (npm run wasm && npm run build): a type-3 and a 2-of-3 multisig spend end to end,
// checked by the chain's own witness check inside the module.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadCore, LOCK_MLDSA65, LOCK_MLDSA65_MULTISIG, parseNeu, formatNeu } from "../dist/index.js";

const core = await loadCore(readFileSync(new URL("../nb_wasm.wasm", import.meta.url)));
const chainId = new Uint8Array(32).fill(9);

test("a single-key spend is accepted by the chain's check", () => {
  const seed = core.newSeed();
  const { lockData } = core.keyFromSeed(seed);
  const addr = core.address("testnet", { lockType: LOCK_MLDSA65, lockData });
  assert.match(addr, /^tneu1q/);
  assert.deepEqual(core.lockOfAddress("testnet", addr).lockData, lockData);
  assert.equal(core.isAddress("mainnet", addr), false);
  const spent = { amount: 80_000n, lockType: LOCK_MLDSA65, lockData };
  const tx = core.buildTx([{ txid: new Uint8Array(32).fill(3), index: 1 }], [{ ...spent, amount: 50_000n }]);
  const signed = core.signSingle(tx, chainId, 0, spent, seed);
  assert.doesNotThrow(() => core.checkWitness(signed, chainId, 0, spent));
  // The decoder reads every field back, and rebuilding from them gives the same bytes.
  const d = core.decodeTx(signed);
  assert.equal(d.version, 1);
  assert.equal(d.inputs.length, 1);
  assert.equal(d.inputs[0].index, 1);
  assert.equal(d.outputs[0].amount, 50_000n);
  assert.deepEqual(d.outputs[0].lockData, lockData);
  const rebuilt = core.setWitness(core.buildTx(d.inputs, d.outputs), 0, d.inputs[0].witness);
  assert.deepEqual(rebuilt, signed);
  assert.throws(() => core.decodeTx(Uint8Array.of(...signed, 0)), /canonical|trailing|bytes/);
  assert.throws(() => core.checkWitness(signed, new Uint8Array(32), 0, spent));
});

test("a 2-of-3 multisig spend is accepted", () => {
  const seeds = [core.newSeed(), core.newSeed(), core.newSeed()];
  const keys = seeds.map((s) => core.keyFromSeed(s).publicKey);
  const lockData = core.multisigLock(2, keys);
  assert.match(core.address("mainnet", { lockType: LOCK_MLDSA65_MULTISIG, lockData }), /^neu1p/);
  const spent = { amount: 120_000n, lockType: LOCK_MLDSA65_MULTISIG, lockData };
  const tx = core.buildTx([{ txid: new Uint8Array(32).fill(4), index: 0 }], [{ ...spent, amount: 90_000n }]);
  const msg = core.sighash(tx, chainId, 0, spent);
  const sigs = [2, 0].map((i) => ({ index: i, signature: core.sign(seeds[i], msg) }));
  const signed = core.setWitness(tx, 0, core.multisigWitness(2, keys, msg, sigs));
  assert.doesNotThrow(() => core.checkWitness(signed, chainId, 0, spent));
});

test("amounts parse and format exactly", () => {
  assert.equal(parseNeu("12.5"), 1_250_000_000n);
  assert.equal(formatNeu(1n), "0.00000001");
  assert.throws(() => parseNeu("1.123456789"));
});
