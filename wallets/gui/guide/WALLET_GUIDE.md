# NEU GUI Wallet: wallet guide

## Requirements

- macOS, Windows or Linux (64-bit).
- **About 3.4 GB of free memory** for the embedded ledger node (S6 model), plus disk for the
  chain and the network's lane file. Or a node of your own (Options → Node → Connect to my own node).

## First start

The app starts its ledger node on the network chosen under Options (testnet by default). On the
first start it downloads the network's lane file (it resumes if interrupted, and is checked
against its pinned SHA-256), then the node syncs. The status pill at the top shows the block height
and "syncing" until the node has caught up with its peers; below a ledger sync point the model's
weights are not installed yet, which does not affect payments.

## Wallets

*Wallets* → **Create a wallet**: a name, the network, a password. The wallet's **24 words** are then
shown **once**: write them on paper, in order. The app asks for four of them to check. The words
are the wallet: anyone who has them can spend, and with them you can restore the wallet anywhere.
An optional passphrase (when restoring) makes another wallet from the same words.

Also: **Restore from 24 words** (with the block height to scan from, 0 if unsure), **Import an
nb-wallet key** (`mldsa65:…`), **Open a backup file** (`.neuwallet`). **Back up** writes the
encrypted wallet and its labels to a `.neuwallet` file; it opens with the wallet's password.

A wallet locks itself after 10 minutes without activity and when the computer locks or sleeps.
Its balance and history stay visible while locked; sending, new addresses and signing need it
unlocked.

> The words and the wallet file are the shared ones (the wallet rules): a `.neuwallet` file of this app opens in the
> command-line wallet and the web wallet, and theirs open here. A wallet made by a pre-release build is converted to
> this format at its first unlock with the same keys and addresses (the old file is kept as `<id>.pre-v1.neuwallet`);
> its earlier words no longer restore it, so save a new backup or move the funds to a new wallet, as the app offers.

## Overview, Receive, Send, Activity

- **Overview**: spendable, pending (in the mempool) and immature (mining rewards, spendable after
  200 blocks), and recent activity.
- **Receive**: a new address with a label, a payment request (`neu:` link with an amount and a
  message) and its QR code. `neu:` links clicked elsewhere open the app on Send.
- **Send**: one or more recipients (at least 0.00016023 NEU each), a fee rate (1 base unit per
  byte is the minimum; the fee is never below 0.0001 NEU), optional **coin control**, **Review**,
  then **Sign and send**: a system dialog shows the amounts and the fee before anything is signed.
  Each input carries a 5,261-byte signature, so a payment from many small coins is large; one
  transaction holds at most 100,000 bytes.
- **Activity**: every transaction of the wallet, with filters, details and CSV export.
- **Address book** and **Sign / verify** (see [signed messages](SIGNED_MESSAGES.md)).

## Node and model

*Node* shows the node's information (with the proxy in use), **peers** (full or ledger, height, ping,
bytes sent and received; right-click or ⋯ to disconnect, ban for an hour, a day, a week or a year,
or copy the address), **banned peers** (unban, clear all), **network traffic** (received and sent
bytes per second over the last 10 minutes, with totals), the node's log, and an **RPC console**
(`help` lists the methods; read-only unless Options allows all: `setban`, `clearbanned` and
`disconnectnode` need that switch in the console, while the buttons of the Peers tab ask first).
Peers can be added (host:port, the node restarts).

**Proxy** (Options): a SOCKS5 proxy, `socks5://host:port`, is passed to the node (`--proxy`, for its
outbound peers, with names resolved by the proxy) and also carries the app's own downloads (the
lane file, the update check). The RPC to the local node never uses it.
*Model* shows the chain's model and lets you ask it questions; answers are computed by your node.

## Multisig

The Multisig section is the former NEU Treasury: see the [user guide](USER_GUIDE.md) and the
[ceremony runbook](CEREMONY_RUNBOOK.md). Treasuries on the node's network read the chain through
the wallet's node; others through a chain API URL.
