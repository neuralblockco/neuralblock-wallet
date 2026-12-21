<!-- Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0. -->
# @neuralblock/gui-desktop

The NEU GUI Wallet desktop app (Electron 45, React 18, electron-vite, electron-builder). Build,
test and packaging commands are in `../../README.md`.

| path | contents |
| --- | --- |
| `src/main/index.ts` | hardened window, CSP, single instance, user-data directory, loading the wallet core |
| `src/main/ipc.ts` | one validated handler per channel; activity allowlist for the auto-lock; native dialogs for signing and key reveal |
| `src/main/services/` | `core` (loads `nb_wasm.wasm`), `vaultStore` (signers), `session` (auto-lock), `treasuryStore`, `ceremony`, `proposalStore`, `wallet` (chain API, chain id pinning, proposals), `settings`, `fileStore` (atomic writes, 0600) |
| `src/preload/index.ts` | `window.nbt`, nothing else |
| `src/renderer/` | screens: Home, Overview, New payment, Proposals, Ceremony, Signers, Chain API, Unlock; `styles/neu-theme.css` is the repository's theme, copied unchanged |
| `src/shared/` | the IPC contract, payload guards, brand constants |
| `branding/` | the repository's logo (`icon.png` = `assets/neu-black.png`) and favicons |
| `scripts/` | `dist.mjs` (stage the wallet core, bundle, package), `signing.mjs`, `sign-dmg.mjs`, `verify-authenticode.ps1` |
| `test/` | services end to end on three "machines" with the mock chain API, session and guards, branding |

User data (per OS user): `signers/*.neuwallet` (vault files), `treasuries/*.neutreasury`, `proposals/*.neupay` (JSON records holding the pending files; earlier `.json` names are renamed at start),
`settings/`. `NB_GUI_USER_DATA` points the app at another directory.
