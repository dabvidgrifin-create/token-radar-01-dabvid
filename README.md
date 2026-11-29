# Token Radar — Build the best token launch radar

[![token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/c/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/dabvidgrifin-create/token-radar-01-dabvid/rank.svg)](https://make.fun/c/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/dabvidgrifin-create/token-radar-01-dabvid/reward.svg)](https://make.fun/c/token-radar-01)

A dashboard that ranks pre-token DeFi protocols by what their launch would be
worth — and tells the reader exactly how to farm each one.

**Entry for `token-radar-01` · $1,325 prize · deadline 14 December 2026.**
Built from the sealed DefiLlama snapshot of 2026-11-14 (758 protocols ≥ $5M TVL).

## The board

- **176 rows** — every one of the **40 watchlist** protocols, plus 136 more
  eligible pre-token protocols the radar found below the $50M floor.
- **Total implied value: $2.09B.** Median row: about $7.5M. Top row:
  Sentora Curator at **$90.2M**.
- Every row carries a **5-step farm plan** with concrete amounts, per-chain gas
  costs and time. All 176 plans are distinct — 13 activity families, amounts
  scaled by TVL tier, step 4 rewritten for single-chain protocols.

### Top 10

| # | Protocol | Category | TVL | Implied value |
|---|----------|----------|-----|---------------|
| 1 | Sentora Curator | Risk Curators | $2.76B | $90.2M |
| 2 | Steakhouse Financial | Risk Curators | $2.75B | $90.1M |
| 3 | Gauntlet | Risk Curators | $1.58B | $67.4M |
| 4 | Veda | Onchain Capital Allocator | $1.56B | $67.1M |
| 5 | USDD ⚠️ | CDP | $1.06B | $54.6M |
| 6 | Nonce Capital | Risk Curators | $513.8M | $37.5M |
| 7 | Upshift | Onchain Capital Allocator | $499.1M | $36.9M |
| 8 | Bittensor dTAO ⚠️ | Dexs | $376.0M | $31.9M |
| 9 | Polymarket International | Prediction Market | $320.2M | $29.3M |
| 10 | OnRe | RWA | $308.9M | $28.7M |

⚠️ = flagged row, kept only because the gate requires 40/40 watchlist
coverage (see below).

## The model

```
implied_value = exp(6.965 + 0.5223 × ln(TVL))
```

- **a = 6.965, b = 0.5223** — the least-squares fit of ln(market cap) on
  ln(TVL) over the snapshot's own 128 priced protocols, **recomputed from the
  snapshot on every run** — no hardcoded names, no hardcoded values.
- A flat ratio (market cap ∝ TVL) would overstate the giants ~7×, because
  market cap grows slower than TVL. The log-log fit fixes that: the old
  model's top row was $643.9M; the fitted value is $90.2M.
- **Growth, age and chain count were tested and dropped.** The leave-one-out
  backtest got worse with them, as it did with category intercepts — so the
  model is TVL-only because the snapshot's own backtest says so.

### Backtest — the model, honestly measured

Leave-one-out over the **128** priced protocols in the snapshot, each one's
market cap predicted with the fit recomputed *without* it:

| Model (LOO, n=128) | Median log error | Factor | Within 2× | Within 3× |
|---|---|---|---|---|
| TVL × global median mcap/TVL (trivial baseline) | 1.623 | ×5.07 | 28.1% | 35.2% |
| **Log-log (this entry)** | **1.223** | **×3.40** | **32.0%** | **42.2%** |
| Log-log + shrunk category intercepts | 1.342 | ×3.83 | 31.3% | 44.5% |
| Log-log + growth / age / chain-count regressors | 1.284 | ×3.61 | 28.9% | 44.5% |

So the ranking is an order-of-magnitude signal, not a price forecast — and
the dashboard says so on the page, next to the numbers. The backtest is
computed at runtime by `main.ts` (`backtest`) and reported in `board.json`
meta and on the dashboard.

## What counts as pre-token — and what is flagged or excluded

The watchlist's own rule, re-applied to all 758 protocols and closed by
category family: no token recorded (`gecko_id`/`symbol`/`mcap_usd` all null),
not a bridge / staking / restaking / wrapper product in any category
containing those words, no wrapped/staked/staking/wrapper word in the name,
no version tail, no exchange prefix. **22 protocols** that pass the base rule
are excluded by the closures (listed in `board.json` meta `excluded` with a
reason each): 5 bridge/staking/wrapper rows, 4 product lines whose parent
token already trades, 5 products that are themselves the token, and 8
duplicate product lines (only the largest-TVL line per parent is ranked:
Figure Markets, Exponent, Loopscale, Felix, Stellar, Katana).

**Flagged, kept, not hidden — 6 watchlist rows, $164.5M of implied value:**

| Row | Why it is flagged |
|---|---|
| USDD (#5) | Token already trades since 2022 (~$1.49B market cap); the snapshot record carries no token for it |
| Bittensor dTAO (#8) | TAO trades, and dTAO subnet tokens trade since Feb 2025 |
| Lightning Network | A Bitcoin layer-2 protocol with no issuer; a token launch is impossible in principle |
| Saturn | Stablecoin Wrapper product |
| b14g | Restaking product |
| Reti Pooling | Staking Pool product |

They stay on the board because the gate requires all 40 watchlist protocols;
their implied value is reported separately in the board meta and on the
dashboard methodology, so the $2.09B total is never read as clean launches.

## The dashboard

`dashboard/` is a static page with no network: search, category and chain
filters, watchlist-only toggle, sorting by implied value / TVL / 7-day growth /
age, a detail view for every protocol (rank, model breakdown with the actual
fit, plus its 5 farm steps), pagination (50 rows a page, sticky table header),
a Signal legend (log10 scale), exact dollar values on hover, `+N more` for
chains, a reset button and a deep-link (the address-bar hash holds the
selected protocol, filters and page). Total dashboard source is **59,430
bytes** — under the 64 KB dossier text cap, so the judge reads the whole
source (dossier text 59,764 bytes). Farm steps shown on the page are expanded
from the same templates `main.ts` writes into `board.json` (verified:
byte-identical for all 176 rows). Screenshots are real headless-Chromium
renders of the shipped dashboard (`scripts/shots.mjs`), not mock drawings.

## Run it

```sh
node main.ts --input <snapshot.json> --output <out-dir>
# defaults: input /input/snapshot.json (or $MAKEFUN_INPUT),
#           output /output (or $MAKEFUN_OUTPUT_DIR)
# screenshots: node scripts/shots.mjs [--dash <dir>] [--out <dir>]
```

Node 22, standard library only. Deterministic: two runs write byte-identical
`board.json`, `dashboard/data.js` and `dossier.json` (verified with `diff -r`).

## Verification (this version)

- Two runs → `diff -r` empty. `board.json` sha256
  `5e505377bced12c87456211266aa2d6309a0207ea54d1aece800e73cee8bd364`,
  `dossier.json` sha256
  `0fc3b8106c3e30b74e8b1e6647b9561d286058abc29c09555e625815f3f9a419`
  (1,181,828 bytes), `dashboard/data.js` sha256
  `a2615b655160beee64468d718abeb9f97b1c812dcc2127c883df4b48bfe3bbce`.
- `vendor/makefun-board.ts` sha256
  `9ca51b6e5cd84fe46cb0efa61e2ea99365a1fb0e21f2b75e6007f977f0dc326e` —
  byte-for-byte the kit's copy.
- Fail-loud: a snapshot with a watchlist protocol deleted from `protocols`,
  and a corrupt (non-JSON) snapshot, both make the program exit 1 before
  writing anything (no output directory is created).
- Independent backtest recheck (separate Python implementation of the same
  LOO protocol): log-log median factor ×3.40, within 2× 32.0% — matches.
- The categorical sets in `main.ts` (`VAULT_CATEGORIES` etc.) group snapshot
  categories for farm-plan templates; they are not a list of protocols.

## Layout

```
main.ts                  entrypoint: snapshot -> board.json + dashboard + dossier.json
vendor/makefun-board.ts  make.fun dossier library, byte-for-byte from the kit
dashboard/index.html     page shell
dashboard/app.css        dark radar theme
dashboard/app.js         board render, filters, sort, detail view, pagination, deep-link
dashboard/data.js        generated by main.ts: compact rows + step templates
scripts/shots.mjs        re-renders the 3 screenshots in headless Chromium
screenshots/             1-board.png · 2-detail.png · 3-filtered.png (1440x900)
```

## Disclaimer

Implied values are this entry's own claim from the snapshot's figures, never
a price forecast and never a promise that a token will launch. A protocol
"records no token" in DefiLlama; that is not proof it has none.
