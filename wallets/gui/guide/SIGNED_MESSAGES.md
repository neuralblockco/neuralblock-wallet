# Signed messages (proposed for the shared spec)

A signed message proves that the signer holds the key of a NEU address, without spending anything.
NEU GUI Wallet implements this format (`packages/core/src/message.ts`); it is proposed for the
shared specification so that `nb-wallet` and the web wallet can produce and check the same
signatures.

## Message hash

```text
m = SHA-256( "NeuralBlock signed message v1" || 0x00
             || LE32(len(prefix)) || prefix
             || LE32(len(msg))    || msg )
```

- `prefix` is the network's address prefix as ASCII: `neu`, `tneu` or `rneu`. A signature made for
  one network does not verify on another.
- `msg` is the message as UTF-8 bytes, exactly as typed (no trimming, no line-ending changes).
- The tag, the zero byte and the length prefixes make the input unambiguous. No hash of the chain
  (BLAKE3 with the tags `sighash`, `txid`, …) has this shape, so a signed message can never be
  used as a transaction signature, and the reverse.

## Signature

Pure ML-DSA-65 (FIPS 204, empty context, hedged randomness) over `m` by the key of a **type-3**
(single-key, `…1q…`) address. An address holds only a hash of its key, so the signature text carries
the key:

```text
signature = base64( public key (1,952 bytes) || signature (3,309 bytes) )      7,016 characters
```

## Verification

1. Decode the base64; it must be exactly 5,261 bytes.
2. The address must be a type-3 address of the network; the first 1,952 bytes are the public key,
   and its type-3 lock data (`BLAKE3("nb-mldsa65" || public key)`, the core's `lockOfKey`) must be
   the address's lock data.
3. Verify the last 3,309 bytes as the key's ML-DSA-65 signature of `m`.

Multisig (`…1p…`) addresses cannot sign messages in this version.

## Test vector

`packages/core/src/__tests__/wallet.test.ts` signs and verifies with the key of the seed `[3; 32]` on
testnet, and checks that another message, another address and another network fail.
