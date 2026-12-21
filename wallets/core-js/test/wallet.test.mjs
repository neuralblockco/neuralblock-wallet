// The .neuwallet file and the recovery phrase through the module (build the module and the wrapper first), checked
// against the shared vectors in vectors/wallet/wallet-vectors.json, which the Rust crate (nb-keystore) also checks:
// a file one program writes is a file every other program reads, byte for byte.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadCore, fromHex, toHex, LOCK_MLDSA65, TEST_WALLET_KDF } from "../dist/index.js";

const core = await loadCore(readFileSync(new URL("../nb_wasm.wasm", import.meta.url)));
const vectors = JSON.parse(readFileSync(new URL("../../../vectors/wallet/wallet-vectors.json", import.meta.url), "utf8"));

test("the vectors are generated", () => {
  assert.equal(vectors.generated, true, "run the generator (the wallet rules) and commit the file");
});

test("phrases: BIP 39 words and checksum", () => {
  for (const v of vectors.phrases ?? []) {
    assert.equal(core.phraseFromEntropy(fromHex(v.entropy)), v.phrase);
    assert.equal(toHex(core.checkPhrase(v.phrase.toUpperCase())), v.entropy);
  }
  assert.throws(() => core.checkPhrase(Array(24).fill("abandon").join(" ")), /check/);
  assert.equal(core.isPhrase("abandon"), false);
  assert.equal(core.newPhrase().split(" ").length, 24);
});

test("derivation: master, seeds and addresses", () => {
  for (const d of vectors.derivation ?? []) {
    const master = core.phraseMaster(d.phrase, d.passphrase);
    assert.equal(toHex(master), d.master);
    for (const k of d.keys) {
      const seed = core.deriveSeed(master, k.network, k.chain, k.index);
      assert.equal(toHex(seed), k.seed);
      const { lockData } = core.keyFromSeed(seed);
      assert.equal(toHex(lockData), k.lock_data);
      assert.equal(core.address(k.network, { lockType: LOCK_MLDSA65, lockData }), k.address);
    }
  }
});

test("round trip: open the Rust file, re-save it here, get the bytes Rust gets", () => {
  const c = vectors.container;
  if (!c) return;
  assert.equal(core.detectWallet(c.file), "neuwallet-v1");
  assert.equal(core.walletHeader(c.file).network, JSON.parse(c.payload).wallet.network);
  const wallet = core.openWallet(c.file, c.password, { allowTestKdf: true });
  // Every member survives, extra included, and the module writes it back in the same canonical form.
  assert.deepEqual(wallet, JSON.parse(c.payload));
  assert.deepEqual(core.checkWallet(wallet), wallet);
  const resaved = core.sealWallet(wallet, c.password, {
    kdf: TEST_WALLET_KDF,
    allowTestKdf: true,
    salt: fromHex(c.reseal.salt),
    nonce: fromHex(c.reseal.nonce),
  });
  // The Rust test opens reseal.file and finds the same payload: Rust -> core-js -> Rust, nothing lost.
  assert.equal(resaved, c.reseal.file);
  assert.throws(() => core.openWallet(c.file, c.password + "x", { allowTestKdf: true }), /password/);
  assert.throws(() => core.openWallet(c.file, c.password), /weaker/);
  const keys = core.walletKeys(wallet);
  assert.deepEqual(
    keys.map((k) => core.address(wallet.wallet.network, { lockType: LOCK_MLDSA65, lockData: k.lockData })),
    c.addresses,
  );
  const read = core.readWallet(c.file, { password: c.password, allowTestKdf: true });
  assert.equal(read.format, "neuwallet-v1");
  assert.deepEqual(read.wallet, wallet);
});

test("a new phrase wallet seals and opens with the production costs", () => {
  const phrase = core.newPhrase();
  const wallet = core.walletFromPhrase(phrase, { network: "testnet", name: "test" });
  assert.equal(wallet.next.receive, 1);
  wallet.extra["web.example"] = { theme: "dark", n: 3 };
  const file = core.sealWallet(wallet, "correct horse battery staple");
  assert.deepEqual(core.openWallet(file, "correct horse battery staple"), wallet);
  const [first] = core.walletKeys(wallet);
  assert.equal(first.origin, "receive");
  assert.deepEqual(first.seed, core.deriveSeed(core.phraseMaster(phrase), "testnet", 0, 0));
});

test("older files: key lines are read and need a network", () => {
  const line = `mldsa65:${"11".repeat(32)}\n`;
  assert.equal(core.detectWallet(line), "key-lines");
  assert.throws(() => core.readWallet(line), /network/);
  const { format, wallet } = core.readWallet(line, { network: "regtest" });
  assert.equal(format, "key-lines");
  assert.equal(wallet.imported[0].seed, "11".repeat(32));
  assert.throws(() => core.detectWallet("hello"), /not a wallet/);
});
