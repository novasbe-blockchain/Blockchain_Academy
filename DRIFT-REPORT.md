# Portuguese (pt-PT) Locale Parity — Drift Report

Brings `src/locales/pt/**` to full parity with `src/locales/en/**` for the NOVA SBE
Blockchain Academy courseware. Scope was **locale JSON only** — no `.tsx`/`.ts`,
config, or README files were touched.

## What was done

1. **Missing keys** — every key present in an EN file but absent from its PT
   counterpart was added and translated to pt-PT (100 keys across 3 files).
2. **New file** — `src/locales/pt/mock-exam.json` was created by translating all
   50 keys of `src/locales/en/mock-exam.json`.
3. **Stale / untranslated** — PT values that were still byte-identical English
   (left over from EN edits that were never re-translated) were translated to
   pt-PT (~1.6k strings).
4. **Orphan keys** — 92 keys that existed in PT but no longer exist in EN (e.g. the
   old `metamask.*` block superseded by `wallet.rabby.*`/`wallet.zerion.*`) were
   removed. Every PT file was rebuilt from the EN structure, so key **set, order and
   array shape now mirror EN exactly**.

## Method (deterministic, reproducible)

Rather than hand-edit large JSON files, PT files were regenerated from the EN
structure: each leaf is filled with its existing good PT translation, a new
translation of the delta, or (for code/number/non-string leaves) the EN value
verbatim. This guarantees key parity and ordering mechanically. Only the genuine
deltas (missing + stale-prose) were translated; proper nouns, code, URLs, tickers
and interpolation tokens were preserved.

## Per-file summary

| File | New? | Keys added | Stale keys removed | Strings (re)translated | Left intentionally identical |
|---|---|---:|---:|---:|---:|
| `blockchain-check.json` |  | 1 | 0 | 0 | 1 |
| `blockchain-fundamentals/home.json` |  | 0 | 0 | 0 | 1 |
| `blockchain-fundamentals/prologue.json` |  | 29 | 0 | 29 | 18 |
| `blockchain-fundamentals/section-1.json` |  | 70 | 16 | 57 | 30 |
| `blockchain-fundamentals/section-2.json` |  | 0 | 66 | 177 | 33 |
| `blockchain-fundamentals/section-3.json` |  | 0 | 0 | 310 | 46 |
| `blockchain-platforms/conclusion.json` |  | 0 | 0 | 0 | 1 |
| `blockchain-platforms/home.json` |  | 0 | 0 | 0 | 1 |
| `blockchain-platforms/section-0.json` |  | 0 | 0 | 111 | 6 |
| `blockchain-platforms/section-1.json` |  | 0 | 0 | 111 | 21 |
| `blockchain-platforms/section-2.json` |  | 0 | 0 | 140 | 77 |
| `blockchain-platforms/section-3.json` |  | 0 | 10 | 117 | 45 |
| `blockchain-platforms/section-4.json` |  | 0 | 0 | 91 | 35 |
| `common.json` |  | 0 | 0 | 4 | 7 |
| `mock-exam.json` | **yes** | 50 | 0 | 49 | 1 |
| `smart-contracts/first-transaction.json` |  | 0 | 0 | 0 | 2 |
| `smart-contracts/section-1.json` |  | 0 | 0 | 1 | 3 |
| `smart-contracts/section-2.json` |  | 0 | 0 | 14 | 49 |
| `smart-contracts/section-3.json` |  | 0 | 0 | 301 | 40 |
| `smart-contracts/section-4.json` |  | 0 | 0 | 17 | 12 |
| `smart-contracts/section-5.json` |  | 0 | 0 | 0 | 13 |
| `smart-contracts/section-6.json` |  | 0 | 0 | 9 | 24 |
| `smart-contracts/section-7.json` |  | 0 | 0 | 110 | 11 |
| `swipe-quiz.json` |  | 0 | 0 | 0 | 1 |
| **TOTAL** | | **150** | **92** | **~1646** | **480** |

> "Keys added" = 100 missing keys + 50 keys in the new `mock-exam.json`.
> "Strings (re)translated" counts leaves whose value changed from English to
> pt-PT (including translations of the newly-added keys).
> "Left intentionally identical" = leaves whose EN value is a proper noun, code,
> URL, ticker, pure interpolation token, or an established English term — correctly
> kept byte-identical per the translation rules.

## Why strings were left identical (representative reasons)

- **Established English protocol terms** kept per existing PT convention: `smart
  contract`, `gas`, `staking`, `hash`/`hashing`, `Proof of Work` / `Proof of
  Stake`, `Layer 2`, `rollup`, `token`, `DeFi`, `NFT`, `Web3`, `EVM`, `mainnet`/
  `testnet`, `DAO`, `blockchain`.
- **Proper nouns / brands / people:** Ethereum, Bitcoin, Satoshi Nakamoto, Vitalik
  Buterin, Nick Szabo, Rabby, Zerion, Hyperledger Fabric, The DAO, Uniswap, Aave,
  Tornado Cash, Bank of America, IBM Food Trust, Cosmos / Polkadot, etc.
- **Verbatim quotes:** the genesis-block headline *"The Times 03/Jan/2009 Chancellor
  on brink of second bailout for banks"*, *A Cypherpunk's Manifesto*, "In code we trust".
- **Code / formulas / tickers / identifiers:** `x · y = k`, `txid = double-SHA256`,
  `keccak256(public key)`, `ERC-20`, `BTC`/`ETH`/`USDC`, SVG diagram labels like
  `LAYER 2`, `BITCOIN L1`.
- **Pure interpolation tokens:** e.g. `{{n}}. {{title}} — {{what}}`, `{{count}} tokens`.
- **"hood" technical-shorthand chips** (dense English term lists the courseware
  deliberately keeps in English, e.g. `BIP-39 seed · secp256k1 key pair · …`).

## Terminology / register conventions applied

- European Portuguese spelling throughout: `utilizador` (not "usuário"),
  `transação`, `função`, `ação`, `atual`, `ecrã`, `ficheiro`, `equipa`, `projeto`,
  `secção`, `ligação`, `cêntimos`.
- Core term mapping matched to existing PT: user→utilizador, wallet→carteira,
  mining→mineração, miner→mineiro, network→rede, block→bloco, transaction→transação,
  ledger (prose)→livro-razão, node→nó, decentralization→descentralização,
  oracle→oráculo.
- Register: informal **"tu"** throughout, matching the established courseware voice
  (e.g. "o teu contrato", "arrasta", "já conheces") — confirmed against the
  pre-existing PT files per file.
- One cross-file inconsistency reconciled: the UI chip "under the hood →" is now
  consistently **"por dentro →"** everywhere (previously English in `common.json`,
  translated in the section files).
- European number/currency style used where the existing PT files already did
  (e.g. `13,6%`, `17 000+`, `50 $`).

## Validation (all passing)

Flattened-key parity (order-sensitive) for every EN↔PT file pair, and
interpolation-token / URL / HTML-tag / markdown-target preservation across all
string pairs:

```
===== KEY/ORDER PARITY =====
Files checked: 32 | parse errors: 0 | key/order mismatches: 0
RESULT: 0 mismatches

===== TOKEN PRESERVATION =====
String pairs checked: 9625 | token issues: 0
TOKENS OK
```

All 32 PT JSON files parse successfully (`JSON.parse`). No npm lint/typecheck/i18n
script exists in `package.json` (only a full `vite build`), so none was run per scope.
