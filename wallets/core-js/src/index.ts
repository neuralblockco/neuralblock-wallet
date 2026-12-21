/**
 * @neuralblock/core: NeuralBlock's wallet core for JavaScript.
 *
 * A typed wrapper around `nb_wasm.wasm`, the WebAssembly build of the node's own transaction code (`nb-tx` through
 * `nb-wasm`): keys, addresses, unsigned transactions, sighashes, ML-DSA-65 signing, multisig locks and witnesses, and
 * the chain's witness check. Wallets call these functions instead of re-implementing an encoding, a hash or a
 * signature check, so what a wallet signs is exactly what the chain verifies.
 *
 * Runs in browsers, Electron and Node (any environment with WebAssembly). Randomness never comes from inside the
 * module: seeds and the hedged-signing randomness are taken from `crypto.getRandomValues` here.
 */

/** Lock type of a single ML-DSA-65 key (`neu1q…`). */
export const LOCK_MLDSA65 = 3;
/** Lock type of an m-of-n ML-DSA-65 multisig (`neu1p…`). */
export const LOCK_MLDSA65_MULTISIG = 4;
export const MLDSA65_PK_BYTES = 1952;
export const MLDSA65_SIG_BYTES = 3309;
export const MULTISIG_MAX_KEYS = 100;
export const MULTISIG_MAX_SIGS = 16;
/** Base units per NEU. */
export const COIN = 100_000_000n;
/** The interface version this wrapper is written for (`nb_version`). */
export const INTERFACE_VERSION = 3;

/** The three networks and their address prefixes and default node ports (P2P, work service, JSON-RPC). */
export const NETWORKS = {
  mainnet: { prefix: "neu", ports: { p2p: 7350, work: 7351, rpc: 7352 } },
  testnet: { prefix: "tneu", ports: { p2p: 17350, work: 17351, rpc: 17352 } },
  regtest: { prefix: "rneu", ports: { p2p: 27350, work: 27351, rpc: 27352 } },
} as const;
export type Network = keyof typeof NETWORKS;

/** A lock: its type (3 or 4) and 32 bytes of lock data. */
export interface Lock {
  lockType: number;
  lockData: Uint8Array;
}

/** An outpoint a transaction spends. */
export interface Outpoint {
  txid: Uint8Array; // 32 bytes, as the chain stores it
  index: number;
}

/** An output: amount in base units and its lock. */
export interface Output extends Lock {
  amount: bigint;
}

/** A transaction's fields, as the chain's own decoder reads them. */
export interface DecodedTx {
  version: number;
  inputs: (Outpoint & { witness: Uint8Array })[];
  outputs: Output[];
}

/** Argon2id costs of a `.neuwallet` file. */
export interface KdfCosts {
  memoryKiB: number;
  passes: number;
  lanes: number;
}

/**
 * What every wallet writes (the wallet rules): 64 MiB, 3 passes, 1 lane. In browser WebAssembly this takes about
 * 0.5 to 2 seconds on a recent laptop or phone, once per unlock and once per save.
 */
export const WALLET_KDF: KdfCosts = { memoryKiB: 65_536, passes: 3, lanes: 1 };
/** The cheap test costs: accepted only with `allowTestKdf` (tests and test vectors). */
export const TEST_WALLET_KDF: KdfCosts = { memoryKiB: 1_024, passes: 1, lanes: 1 };

/** The kinds of wallet file `readWallet` reads. */
export type WalletFormat =
  | "neuwallet-v1"
  | "nb-wallet-encrypted-1"
  | "key-lines"
  | "web-vault-1"
  | "treasury-signer-1";

/**
 * The decrypted wallet: the payload of a `.neuwallet` v1 file (the wallet rules), member names as in the file.
 * Every app keeps every member, including those it does not use, and writes them back unchanged; app-specific data
 * goes in `extra` (any JSON with integer numbers only, within ±2^53 so JavaScript reads them exactly).
 */
export interface WalletPayload {
  format: 1;
  wallet: { name: string; network: Network; created: string; birth_height: number | null; id: string };
  hd: null | { scheme: string; entropy: string | null; master: string; passphrase: boolean };
  next: { receive: number; change: number };
  imported: { seed: string; label: string }[];
  labels: Record<string, string>;
  address_book: Record<string, string>;
  multisig: { name: string; descriptor: string }[];
  pending: { name: string; pending: string }[];
  settings: Record<string, string>;
  extra: Record<string, unknown>;
}

/** One key of a wallet, in wallet order (the first is the default address). */
export interface WalletKey {
  seed: Uint8Array;
  lockData: Uint8Array;
  origin: "receive" | "change" | "imported";
  /** The derivation index, or the place among the imported keys. */
  index: number;
}

/** The public header of a `.neuwallet` file, readable before the password. */
export interface WalletHeader {
  network: Network;
  kdf: KdfCosts;
}

/** Derivation chains (the wallet rules). */
export const CHAIN_RECEIVE = 0;
export const CHAIN_CHANGE = 1;
const NETWORK_CODE: Record<Network, number> = { mainnet: 0, testnet: 1, regtest: 2 };

/** A password or passphrase as the wallet file uses it: the UTF-8 bytes of its NFKC form. */
function secretText(text: string): Uint8Array {
  return encoder.encode(text.normalize("NFKC"));
}

/** The exports of `nb_wasm.wasm` (a C ABI: pointers and lengths into the module's memory). */
interface Exports {
  memory: WebAssembly.Memory;
  nb_alloc(len: number): number;
  nb_free(ptr: number, len: number): void;
  nb_out_ptr(): number;
  nb_out_len(): number;
  nb_version(): number;
  nb_key_from_seed(p: number, l: number): number;
  nb_lock_of_key(p: number, l: number): number;
  nb_address_of(pp: number, pl: number, lockType: number, dp: number, dl: number): number;
  nb_lock_of_address(pp: number, pl: number, ap: number, al: number): number;
  nb_build_tx(ip: number, il: number, op: number, ol: number): number;
  nb_txid(p: number, l: number): number;
  nb_decode_tx(p: number, l: number): number;
  nb_sighash(tp: number, tl: number, cp: number, cl: number, index: number, sp: number, sl: number): number;
  nb_witness_single(sp: number, sl: number, mp: number, ml: number, rp: number, rl: number): number;
  nb_sign(sp: number, sl: number, mp: number, ml: number, rp: number, rl: number): number;
  nb_verify(pp: number, pl: number, mp: number, ml: number, sp: number, sl: number): number;
  nb_multisig_lock(m: number, kp: number, kl: number): number;
  nb_multisig_witness(m: number, kp: number, kl: number, mp: number, ml: number, sp: number, sl: number): number;
  nb_set_witness(tp: number, tl: number, index: number, wp: number, wl: number): number;
  nb_check_witness(tp: number, tl: number, cp: number, cl: number, index: number, sp: number, sl: number): number;
  nb_out_wipe(): void;
  nb_phrase_new(ep: number, el: number): number;
  nb_phrase_check(pp: number, pl: number): number;
  nb_phrase_master(pp: number, pl: number, sp: number, sl: number): number;
  nb_derive_seed(mp: number, ml: number, network: number, account: number, chain: number, index: number): number;
  nb_wallet_from_phrase(pp: number, pl: number, sp: number, sl: number, op: number, ol: number): number;
  nb_wallet_check(pp: number, pl: number): number;
  nb_wallet_seal(pp: number, pl: number, wp: number, wl: number, sp: number, sl: number): number;
  nb_wallet_open(fp: number, fl: number, wp: number, wl: number, allowTest: number): number;
  nb_wallet_detect(fp: number, fl: number): number;
  nb_wallet_header(fp: number, fl: number): number;
  nb_wallet_read(fp: number, fl: number, wp: number, wl: number, op: number, ol: number): number;
  nb_wallet_keys(pp: number, pl: number): number;
}

/** An error the core reported (a malformed argument, a refused witness, an unknown address type, …). */
export class CoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CoreError";
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

function le32(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, true);
  return b;
}

function le64(n: bigint): Uint8Array {
  if (n < 0n || n > 0xffff_ffff_ffff_ffffn) throw new CoreError("an amount must fit in 64 bits");
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function need(b: Uint8Array, len: number, what: string): void {
  if (b.length !== len) throw new CoreError(`${what} must be ${len} bytes, not ${b.length}`);
}

/** The bytes of a spent output as the core takes them: amount (LE64) | lock type | lock data. */
function outputRecord(o: Output): Uint8Array {
  need(o.lockData, 32, "lock data");
  return concat([le64(o.amount), Uint8Array.of(o.lockType), o.lockData]);
}

/** Hex of bytes (lower case). */
export function toHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** Bytes of hex (even length, 0-9a-f). */
export function fromHex(h: string): Uint8Array {
  if (h.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(h)) throw new CoreError("not hex");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return out;
}

/** Parses a NEU amount ("12.5") into base units, refusing more than 8 decimals. */
export function parseNeu(text: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,8}))?$/.exec(text.trim());
  if (!m) throw new CoreError("an amount is digits with at most 8 decimals");
  return BigInt(m[1]) * COIN + BigInt((m[2] ?? "").padEnd(8, "0"));
}

/** Formats base units as NEU with 8 decimals. */
export function formatNeu(units: bigint): string {
  const sign = units < 0n ? "-" : "";
  const a = units < 0n ? -units : units;
  return `${sign}${a / COIN}.${(a % COIN).toString().padStart(8, "0")}`;
}

/** The loaded core. Create it with `loadCore`. */
export class Core {
  private constructor(private readonly x: Exports) {}

  /** Instantiates the module from its bytes or a compiled module. */
  static async instantiate(source: BufferSource | WebAssembly.Module): Promise<Core> {
    const instance =
      source instanceof WebAssembly.Module
        ? await WebAssembly.instantiate(source, {})
        : (await WebAssembly.instantiate(source, {})).instance;
    const x = instance.exports as unknown as Exports;
    if (x.nb_version() !== INTERFACE_VERSION) {
      throw new CoreError(`nb_wasm interface ${x.nb_version()}, this wrapper expects ${INTERFACE_VERSION}`);
    }
    return new Core(x);
  }

  /** Copies `args` into the module, runs `f` with their (pointer, length) pairs, and returns the output bytes. */
  private call(args: Uint8Array[], f: (pl: number[]) => number): Uint8Array {
    const held: [number, number][] = [];
    try {
      const pl: number[] = [];
      for (const a of args) {
        const p = this.x.nb_alloc(a.length);
        held.push([p, a.length]);
        new Uint8Array(this.x.memory.buffer, p, a.length).set(a);
        pl.push(p, a.length);
      }
      const status = f(pl);
      // Read after the call: the memory may have grown, so a fresh view is taken.
      const out = new Uint8Array(this.x.memory.buffer, this.x.nb_out_ptr(), this.x.nb_out_len()).slice();
      // The output may be a secret (a seed, a phrase, a wallet payload): the module's copy is wiped once read.
      this.x.nb_out_wipe();
      if (status !== 0) throw new CoreError(decoder.decode(out));
      return out;
    } finally {
      for (const [p, l] of held) {
        // Seeds and other secrets are wiped from the module's memory before the buffer is returned.
        new Uint8Array(this.x.memory.buffer, p, l).fill(0);
        this.x.nb_free(p, l);
      }
    }
  }

  /** A new random 32-byte seed (the only secret a key needs; keep it in the vault). */
  newSeed(): Uint8Array {
    return randomBytes(32);
  }

  /** The public key and type-3 lock data of the key with `seed`. */
  keyFromSeed(seed: Uint8Array): { publicKey: Uint8Array; lockData: Uint8Array } {
    need(seed, 32, "a seed");
    const out = this.call([seed], ([p, l]) => this.x.nb_key_from_seed(p, l));
    return { publicKey: out.slice(0, MLDSA65_PK_BYTES), lockData: out.slice(MLDSA65_PK_BYTES) };
  }

  /** The type-3 lock data of a public key. */
  lockOfKey(publicKey: Uint8Array): Uint8Array {
    return this.call([publicKey], ([p, l]) => this.x.nb_lock_of_key(p, l));
  }

  /** The address of a lock on `network`. */
  address(network: Network, lock: Lock): string {
    const prefix = encoder.encode(NETWORKS[network].prefix);
    const out = this.call([prefix, lock.lockData], ([pp, pl, dp, dl]) =>
      this.x.nb_address_of(pp, pl, lock.lockType, dp, dl),
    );
    return decoder.decode(out);
  }

  /** The lock of an address on `network` (checksum, prefix and type all checked). */
  lockOfAddress(network: Network, address: string): Lock {
    const prefix = encoder.encode(NETWORKS[network].prefix);
    const out = this.call([prefix, encoder.encode(address.trim())], ([pp, pl, ap, al]) =>
      this.x.nb_lock_of_address(pp, pl, ap, al),
    );
    return { lockType: out[0], lockData: out.slice(1) };
  }

  /** Whether `address` is a valid address on `network`. */
  isAddress(network: Network, address: string): boolean {
    try {
      this.lockOfAddress(network, address);
      return true;
    } catch {
      return false;
    }
  }

  /** An unsigned version-1 transaction spending `inputs` and paying `outputs`, encoded as the chain encodes it. */
  buildTx(inputs: Outpoint[], outputs: Output[]): Uint8Array {
    const ins = concat(
      inputs.map((i) => {
        need(i.txid, 32, "a txid");
        return concat([i.txid, le32(i.index)]);
      }),
    );
    const outs = concat(outputs.map(outputRecord));
    return this.call([ins, outs], ([ip, il, op, ol]) => this.x.nb_build_tx(ip, il, op, ol));
  }

  /** The fields of an encoded transaction, read by the chain's own decoder (non-canonical bytes are refused). */
  decodeTx(tx: Uint8Array): DecodedTx {
    const d = this.call([tx], ([p, l]) => this.x.nb_decode_tx(p, l));
    const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
    let at = 0;
    const version = d[at];
    at += 1;
    const nIn = v.getUint32(at, true);
    at += 4;
    const inputs: DecodedTx["inputs"] = [];
    for (let i = 0; i < nIn; i++) {
      const txid = d.slice(at, at + 32);
      const index = v.getUint32(at + 32, true);
      const wl = v.getUint32(at + 36, true);
      const witness = d.slice(at + 40, at + 40 + wl);
      inputs.push({ txid, index, witness });
      at += 40 + wl;
    }
    const nOut = v.getUint32(at, true);
    at += 4;
    const outputs: Output[] = [];
    for (let i = 0; i < nOut; i++) {
      outputs.push({ amount: v.getBigUint64(at, true), lockType: d[at + 8], lockData: d.slice(at + 9, at + 41) });
      at += 41;
    }
    if (at !== d.length) throw new CoreError("the decoder's output has an unexpected length");
    return { version, inputs, outputs };
  }

  /** The txid of an encoded transaction (witnesses excluded). */
  txid(tx: Uint8Array): Uint8Array {
    return this.call([tx], ([p, l]) => this.x.nb_txid(p, l));
  }

  /** The message input `index` signs, given the chain id (`getinfo.chainid`) and the output it spends. */
  sighash(tx: Uint8Array, chainId: Uint8Array, index: number, spent: Output): Uint8Array {
    need(chainId, 32, "the chain id");
    return this.call([tx, chainId, outputRecord(spent)], ([tp, tl, cp, cl, sp, sl]) =>
      this.x.nb_sighash(tp, tl, cp, cl, index, sp, sl),
    );
  }

  /** Signs input `index` of `tx` with the key of `seed` (a type-3 spend) and returns the transaction. */
  signSingle(tx: Uint8Array, chainId: Uint8Array, index: number, spent: Output, seed: Uint8Array): Uint8Array {
    const msg = this.sighash(tx, chainId, index, spent);
    const witness = this.call([seed, msg, randomBytes(32)], ([sp, sl, mp, ml, rp, rl]) =>
      this.x.nb_witness_single(sp, sl, mp, ml, rp, rl),
    );
    return this.setWitness(tx, index, witness);
  }

  /** One signer's ML-DSA-65 signature over `message` (a multisig signer's part). */
  sign(seed: Uint8Array, message: Uint8Array): Uint8Array {
    return this.call([seed, message, randomBytes(32)], ([sp, sl, mp, ml, rp, rl]) =>
      this.x.nb_sign(sp, sl, mp, ml, rp, rl),
    );
  }

  /** Whether `signature` is `publicKey`'s signature of `message`. */
  verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
    const out = this.call([publicKey, message, signature], ([pp, pl, mp, ml, sp, sl]) =>
      this.x.nb_verify(pp, pl, mp, ml, sp, sl),
    );
    return out[0] === 1;
  }

  /** The type-4 lock data of an m-of-n multisig over `publicKeys` (the order is part of the lock). */
  multisigLock(m: number, publicKeys: Uint8Array[]): Uint8Array {
    return this.call([concat(publicKeys)], ([kp, kl]) => this.x.nb_multisig_lock(m, kp, kl));
  }

  /**
   * The type-4 witness from m signatures, each `{ index, signature }` with `index` the signer's place in
   * `publicKeys`. Every signature is checked against `message` first.
   */
  multisigWitness(
    m: number,
    publicKeys: Uint8Array[],
    message: Uint8Array,
    signatures: { index: number; signature: Uint8Array }[],
  ): Uint8Array {
    const sigs = concat(signatures.map((s) => concat([Uint8Array.of(s.index), s.signature])));
    return this.call([concat(publicKeys), message, sigs], ([kp, kl, mp, ml, sp, sl]) =>
      this.x.nb_multisig_witness(m, kp, kl, mp, ml, sp, sl),
    );
  }

  /** The transaction with input `index`'s witness set. */
  setWitness(tx: Uint8Array, index: number, witness: Uint8Array): Uint8Array {
    return this.call([tx, witness], ([tp, tl, wp, wl]) => this.x.nb_set_witness(tp, tl, index, wp, wl));
  }

  /** Throws `CoreError` unless input `index`'s witness spends `spent` as the chain requires. */
  checkWitness(tx: Uint8Array, chainId: Uint8Array, index: number, spent: Output): void {
    this.call([tx, chainId, outputRecord(spent)], ([tp, tl, cp, cl, sp, sl]) =>
      this.x.nb_check_witness(tp, tl, cp, cl, index, sp, sl),
    );
  }

  // ---- The recovery phrase and the .neuwallet file (nb-keystore, the wallet rules) ----------------------------------

  /** A new 24-word recovery phrase from 32 bytes of `crypto.getRandomValues`. Show it once; never store it in clear. */
  newPhrase(): string {
    const entropy = randomBytes(32);
    try {
      return this.phraseFromEntropy(entropy);
    } finally {
      entropy.fill(0);
    }
  }

  /** The 24 words of 32 bytes of entropy (BIP 39 English words and checksum). */
  phraseFromEntropy(entropy: Uint8Array): string {
    need(entropy, 32, "the entropy");
    return decoder.decode(this.call([entropy], ([p, l]) => this.x.nb_phrase_new(p, l)));
  }

  /** The entropy of a phrase; throws `CoreError` naming a wrong word count, an unknown word or a bad checksum. */
  checkPhrase(phrase: string): Uint8Array {
    return this.call([encoder.encode(phrase)], ([p, l]) => this.x.nb_phrase_check(p, l));
  }

  /** Whether `phrase` is a valid 24-word phrase. */
  isPhrase(phrase: string): boolean {
    try {
      this.checkPhrase(phrase).fill(0);
      return true;
    } catch {
      return false;
    }
  }

  /** The master secret of a phrase and an optional passphrase (with one, Argon2id 64 MiB runs: about a second). */
  phraseMaster(phrase: string, passphrase = ""): Uint8Array {
    return this.call([encoder.encode(phrase), secretText(passphrase)], ([p, l, s, sl]) =>
      this.x.nb_phrase_master(p, l, s, sl),
    );
  }

  /** The ML-DSA-65 seed of key `index` on `chain` (0 receive, 1 change) for `network`. */
  deriveSeed(master: Uint8Array, network: Network, chain: number, index: number, account = 0): Uint8Array {
    need(master, 32, "the master secret");
    return this.call([master], ([p, l]) => this.x.nb_derive_seed(p, l, NETWORK_CODE[network], account, chain, index));
  }

  /**
   * A phrase wallet. `restore` derives 20 receive and 20 change keys (the gap to scan), a new wallet one receive key.
   */
  walletFromPhrase(
    phrase: string,
    o: { network: Network; name?: string; passphrase?: string; created?: string; restore?: boolean },
  ): WalletPayload {
    const options = JSON.stringify({
      network: o.network,
      name: o.name ?? "",
      created: o.created ?? new Date().toISOString(),
      receive: o.restore ? 20 : 1,
      change: o.restore ? 20 : 0,
    });
    const out = this.call([encoder.encode(phrase), secretText(o.passphrase ?? ""), encoder.encode(options)], (a) =>
      this.x.nb_wallet_from_phrase(a[0], a[1], a[2], a[3], a[4], a[5]),
    );
    return parsePayload(out);
  }

  /** Checks a payload by the rules of the file (throws `CoreError`) and returns it as the file would hold it. */
  checkWallet(payload: WalletPayload): WalletPayload {
    return parsePayload(this.call([encodePayload(payload)], ([p, l]) => this.x.nb_wallet_check(p, l)));
  }

  /**
   * Seals a wallet into a `.neuwallet` v1 file (text to save as is). A fresh salt and nonce are drawn for every save;
   * `salt` and `nonce` are for test vectors only. The password is NFKC-normalised.
   */
  sealWallet(
    payload: WalletPayload,
    password: string,
    o: { kdf?: KdfCosts; allowTestKdf?: boolean; salt?: Uint8Array; nonce?: Uint8Array } = {},
  ): string {
    const kdf = o.kdf ?? WALLET_KDF;
    const salt = o.salt ?? randomBytes(16);
    const nonce = o.nonce ?? randomBytes(24);
    need(salt, 16, "the salt");
    need(nonce, 24, "the nonce");
    const params = concat([
      salt,
      nonce,
      le32(kdf.memoryKiB),
      le32(kdf.passes),
      le32(kdf.lanes),
      Uint8Array.of(o.allowTestKdf ? 1 : 0),
    ]);
    const out = this.call([encodePayload(payload), secretText(password), params], (a) =>
      this.x.nb_wallet_seal(a[0], a[1], a[2], a[3], a[4], a[5]),
    );
    return decoder.decode(out);
  }

  /** Opens a `.neuwallet` v1 file. A wrong password and a modified file throw the same `CoreError`. */
  openWallet(file: string, password: string, o: { allowTestKdf?: boolean } = {}): WalletPayload {
    const out = this.call([encoder.encode(file), secretText(password)], ([f, fl, w, wl]) =>
      this.x.nb_wallet_open(f, fl, w, wl, o.allowTestKdf ? 1 : 0),
    );
    return parsePayload(out);
  }

  /** The kind of a wallet file (v1, or one of the older formats `readWallet` converts). Throws for anything else. */
  detectWallet(file: string): WalletFormat {
    return decoder.decode(this.call([encoder.encode(file)], ([p, l]) => this.x.nb_wallet_detect(p, l))) as WalletFormat;
  }

  /** The network and KDF costs of a v1 file, without the password. */
  walletHeader(file: string): WalletHeader {
    const h = JSON.parse(decoder.decode(this.call([encoder.encode(file)], ([p, l]) => this.x.nb_wallet_header(p, l))));
    return { network: h.network, kdf: { memoryKiB: h.kdf.memory_kib, passes: h.kdf.passes, lanes: h.kdf.lanes } };
  }

  /**
   * Reads any wallet file NeuralBlock's programs write or wrote (v1, the CLI's key lines and encrypted file, the web
   * wallet's vault, NEU Treasury's signer vault) and returns it as a v1 wallet, to save with `sealWallet`. `network`
   * is needed for files that do not name it and must match those that do.
   */
  readWallet(
    file: string,
    o: { password?: string; network?: Network; created?: string; allowTestKdf?: boolean } = {},
  ): { format: WalletFormat; wallet: WalletPayload } {
    const options = JSON.stringify({
      password: o.password !== undefined,
      network: o.network ?? null,
      created: o.created ?? new Date().toISOString(),
      allow_test: o.allowTestKdf ?? false,
    });
    const out = this.call([encoder.encode(file), secretText(o.password ?? ""), encoder.encode(options)], (a) =>
      this.x.nb_wallet_read(a[0], a[1], a[2], a[3], a[4], a[5]),
    );
    const cut = out.indexOf(10);
    if (cut < 0) throw new CoreError("unexpected output of nb_wallet_read");
    return { format: decoder.decode(out.subarray(0, cut)) as WalletFormat, wallet: parsePayload(out.subarray(cut + 1)) };
  }

  /** The wallet's keys in order: receive keys, change keys, then imported keys. Seeds are secrets. */
  walletKeys(payload: WalletPayload): WalletKey[] {
    const out = this.call([encodePayload(payload)], ([p, l]) => this.x.nb_wallet_keys(p, l));
    const origins = ["receive", "change", "imported"] as const;
    const keys: WalletKey[] = [];
    const v = new DataView(out.buffer, out.byteOffset, out.byteLength);
    for (let at = 0; at + 69 <= out.length; at += 69) {
      keys.push({
        seed: out.slice(at, at + 32),
        lockData: out.slice(at + 32, at + 64),
        origin: origins[out[at + 64]],
        index: v.getUint32(at + 65, true),
      });
    }
    out.fill(0);
    return keys;
  }
}

/** The payload as the module takes it (JSON; the module re-checks and canonicalises it). */
function encodePayload(payload: WalletPayload): Uint8Array {
  return encoder.encode(JSON.stringify(payload));
}

/** A payload from the module's output; the output buffer (it holds secrets) is wiped. */
function parsePayload(out: Uint8Array): WalletPayload {
  try {
    return JSON.parse(decoder.decode(out)) as WalletPayload;
  } finally {
    out.fill(0);
  }
}

/**
 * Loads the core. `source` is the module's URL (browsers fetch it), its bytes, or a compiled module; in Node and
 * Electron's main process pass the bytes (for example `fs.readFileSync(require.resolve("@neuralblock/core/nb_wasm.wasm"))`).
 */
export async function loadCore(source: string | URL | BufferSource | WebAssembly.Module): Promise<Core> {
  if (typeof source === "string" || source instanceof URL) {
    const res = await fetch(source);
    if (!res.ok) throw new CoreError(`cannot fetch the wallet core: HTTP ${res.status}`);
    return Core.instantiate(await res.arrayBuffer());
  }
  return Core.instantiate(source);
}
