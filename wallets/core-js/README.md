# @neuralblock/core

NeuralBlock's wallet core for JavaScript: the node's own transaction code (`nb-tx`), built for WebAssembly by
`nb-wasm`, with typed wrappers. Keys, addresses (`neu`, `tneu`, `rneu`), unsigned transactions, sighashes,
ML-DSA-65 signing, multisig locks and witnesses, and the chain's witness check: what a wallet signs is exactly what
the chain verifies.

```sh
npm run wasm    # builds nb_wasm.wasm from ../../node (needs Rust and the wasm32-unknown-unknown target)
npm run build   # TypeScript
npm test        # end-to-end spends checked by the chain's own witness check
```

```ts
import { loadCore, LOCK_MLDSA65 } from "@neuralblock/core";
const core = await loadCore(new URL("@neuralblock/core/nb_wasm.wasm", import.meta.url));
const seed = core.newSeed();
const { lockData } = core.keyFromSeed(seed);
const address = core.address("testnet", { lockType: LOCK_MLDSA65, lockData });
```

Seeds are the only secret; keep them in the wallet's encrypted vault. Randomness comes from `crypto.getRandomValues`.

## Wallet files and the recovery phrase

The module also reads and writes `.neuwallet` files (the wallet rules) with the same code as `nb-wallet`, so one file
opens in the CLI, the web wallet and the desktop wallet:

```ts
const phrase = core.newPhrase();                                   // 24 words: show once
const wallet = core.walletFromPhrase(phrase, { network: "testnet", name: "Daily" });
const file = core.sealWallet(wallet, password);                    // Argon2id 64 MiB inside the module, ~0.5-2 s
const again = core.openWallet(file, password);                     // every member back, `extra` included
const { format, wallet: v1 } = core.readWallet(oldFile, { password, network: "testnet" }); // older files
const keys = core.walletKeys(again);                               // seeds and locks, in wallet order
```

Keep every member of the payload when saving, including those your app does not use; put app-only data in
`extra` under your app's name.
