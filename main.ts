// Token Launch Radar — second-account entry (@dabvid-grifin), competition token-radar-01.
// Reads the sealed DefiLlama snapshot, ranks pre-token protocols by an implied value
// derived from the snapshot's own figures, and writes board.json + a static dashboard.
// Node 22, standard library only. Deterministic: no clock, no randomness, no network.
//
// Model (see README.md / dashboard methodology for the full write-up):
//   implied_value = exp(a + b * ln(TVL))
//   a, b are the ordinary-least-squares fit of ln(market cap) on ln(TVL) over the
//   snapshot's own priced protocols, recomputed on every run — no hardcoded names,
//   no hardcoded values. A leave-one-out backtest over the priced protocols is
//   computed at runtime and reported in board.json meta and on the dashboard.
//   Ablation (LOO, same protocol): TVL x global median mcap/TVL is x5.07; log-log
//   is x3.40; log-log + shrunk category intercepts is x3.83; log-log + growth /
//   age / chain-count regressors is x3.61. The extra terms are therefore dropped:
//   the model is TVL-only because the snapshot's own backtest says so, not by fiat.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

const REPO_ROOT = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------- types

interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  category: string | null;
  chains: string[];
  watchlist: boolean;
  flag: string | null;
  model: { intercept: number; slope: number };
  farm_steps: string[];
}

// ---------------------------------------------------------------- helpers

const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
const fmtInt = (n: number): string => String(Math.round(n));
const ageDaysOf = (p: Protocol, asOf: string): number | null =>
  p.listed_at === null ? null : daysBetween(p.listed_at, asOf);

// ---------------------------------------------------------------- eligibility
// A protocol is a plausible standalone token launch only if it records no token
// AND is not a wrapped / staked / bridged product of a token that already trades,
// not an exchange and not a versioned copy. This is the watchlist's own rule,
// re-applied to every protocol (the watchlist is the floor, never the ceiling),
// then closed by category family: any category containing Bridge, Staking,
// Restaking or Wrapper is the same family the watchlist rule already excludes.
//
// The watchlist itself is sacred: a watchlist row is never removed, even when
// the facts below apply to it — the gate requires 40/40 coverage. Such rows are
// kept and flagged (see FLAGGED_WATCHLIST), with their implied value reported
// separately in the board meta so the totals do not mislead.
//
// Two further closures need facts the snapshot does not carry (it has no
// parentProtocol field), so they are small documented override lists with a
// source per row, disclosed in the board meta, the dashboard methodology and
// the README — not silent hardcoding:
//  * OVERRIDE_TOKEN_TRADES — a product line whose parent token already trades.
//  * PRODUCT_IS_TOKEN — the product itself is the token (a stablecoin product).
// One future token per product family: PARENT_FAMILIES lists product lines of
// one parent; only the largest-TVL line is ranked, the rest are excluded.

const EXCLUDED_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX',
]);
const FAMILY_WORDS = ['bridge', 'staking', 'restaking', 'wrapper'];
const EXCHANGE_PREFIXES = ['binance', 'coinbase', 'bybit', 'kraken', 'bitget', 'okx', 'bitfinex', 'gemini'];
const VERSION_TAIL = /\s(v\d+(\.\d+)?|\d+\.\d+)$/i;
const WRAPPED_WORD = /\b(wrapped|staked|staking|wrapper)\b/i;

const OVERRIDE_TOKEN_TRADES: Record<string, string> = {
  // Parent token already trades; this is a product line, not a new launch.
  'avant-avusd': 'avUSD is Avant\'s own token, live since Jan 2025; no separate Avant governance token announced',
  'solv-strategies': 'parent token SOLV trades since Jan 2025 (Binance, Bybit); Solv Strategies is a Solv Protocol product line',
  'gmx-solana': 'GMX trades since 2021; this is a GMX deployment on Solana, not a new protocol',
  'kava-mint': 'KAVA trades; Kava Mint is the CDP module of the Kava chain (stablecoin USDX)',
};
const PRODUCT_IS_TOKEN: Record<string, string> = {
  // The product is itself the token; there is no future launch to farm.
  'theo-network-thusd': 'thUSD is itself the Theo Network token',
  'theo-network-thbill': 'thBill is itself a Theo Network token',
  'aegis-yusd': 'YUSD is itself the Aegis token',
  'flying-tulip-ftusd': 'ftUSD is itself the Flying Tulip token',
  'avant-aveth': 'avETH is itself an Avant token',
};
const PARENT_FAMILIES: string[][] = [
  ['figure-markets-prime', 'figure-markets-exchange'],
  ['exponent-yield-exchange', 'exponent-strategy-vaults', 'exponent-risk-tranching'],
  ['loopscale-lending', 'loopscale-curation'],
  ['felix-vaults', 'felix-cdp'],
  ['stellar-defi-hub', 'stellar-dex', 'stellar-amm'],
  ['katana-pre-launch', 'katana-dex'],
];
// Watchlist rows that cannot be removed (gate: 40/40) but must not be read as
// clean launches. flag: 'token-trades' | 'no-issuer' | 'bridge-staking-family'.
const FLAGGED_WATCHLIST: Record<string, { flag: string; reason: string }> = {
  'usdd': { flag: 'token-trades', reason: 'USDD already trades since 2022 (~$1.49B market cap); the snapshot record carries no token for it' },
  'bittensor-dtao': { flag: 'token-trades', reason: 'TAO trades, and dTAO subnet tokens trade since the Feb 2025 dTAO upgrade' },
  'lightning-network': { flag: 'no-issuer', reason: 'Lightning Network is a Bitcoin layer-2 protocol with no issuer and no tokenomics; a token launch is impossible in principle' },
  'saturn': { flag: 'bridge-staking-family', reason: 'Stablecoin Wrapper — a wrapper product, not a standalone launch' },
  'b14g': { flag: 'bridge-staking-family', reason: 'Restaking product, kept only because the watchlist requires it' },
  'reti-pooling': { flag: 'bridge-staking-family', reason: 'Staking Pool product, kept only because the watchlist requires it' },
};

function familyExcluded(p: Protocol): boolean {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return true;
  if (p.category !== null && FAMILY_WORDS.some((w) => p.category!.toLowerCase().includes(w))) return true;
  return false;
}

// Returns null when the protocol belongs on the board, else the exclusion reason.
function exclusionReason(p: Protocol, watch: Set<string>): string | null {
  if (watch.has(p.slug)) return null; // watchlist rows are kept and flagged instead
  if (p.gecko_id !== null || p.symbol !== null) return 'records a token (gecko_id/symbol set)';
  if (p.mcap_usd !== null) return 'records a market cap, so its token trades';
  if (familyExcluded(p)) return `category family excluded (${p.category})`;
  if (WRAPPED_WORD.test(p.name)) return 'name carries a whole word wrapped/staked/staking/wrapper';
  if (VERSION_TAIL.test(p.name)) return 'name ends in a version marker';
  const lower = p.name.toLowerCase();
  if (EXCHANGE_PREFIXES.some((e) => lower.startsWith(e))) return 'name starts with an exchange prefix';
  if (OVERRIDE_TOKEN_TRADES[p.slug] !== undefined) return `parent token already trades: ${OVERRIDE_TOKEN_TRADES[p.slug]}`;
  if (PRODUCT_IS_TOKEN[p.slug] !== undefined) return `product is itself the token: ${PRODUCT_IS_TOKEN[p.slug]}`;
  return null;
}

// ---------------------------------------------------------------- calibration
// Priced protocols: the snapshot's own token-bearing protocols with a positive
// market cap. Their ln(mcap) on ln(TVL) fit calibrates the model; nothing is
// hardcoded. Excluding bridge/staking/wrapper priced protocols from the fit
// was tested and made LOO worse (x3.74 vs x3.40), so the full priced pool is
// used — the family closure applies to the board, not to the calibration.

function fitLogLog(priced: Protocol[]): { a: number; b: number } {
  const xs = priced.map((p) => Math.log(p.tvl_usd));
  const ys = priced.map((p) => Math.log(p.mcap_usd!));
  const mx = xs.reduce((s, x) => s + x, 0) / xs.length;
  const my = ys.reduce((s, y) => s + y, 0) / ys.length;
  const b = xs.reduce((s, x, i) => s + (x - mx) * (ys[i]! - my), 0) / xs.reduce((s, x) => s + (x - mx) * (x - mx), 0);
  return { a: my - b * mx, b };
}
const predictLogLog = (p: Protocol, fit: { a: number; b: number }): number =>
  Math.exp(fit.a + fit.b * Math.log(p.tvl_usd));

// Small OLS solver (normal equations + Gaussian elimination) for the ablation
// regressors: features [1, ln TVL, change_7d/100, ln(age_days+1), chains].
function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]) > Math.abs(M[piv]![c])) piv = r;
    [M[c], M[piv]] = [M[piv]!, M[c]!];
    const d = M[c]![c]!;
    if (Math.abs(d) < 1e-12) continue;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]! / d;
      for (let k = c; k <= n; k++) M[r]![k]! -= f * M[c]![k]!;
    }
  }
  return M.map((row, i) => row[n]! / (Math.abs(row[i]!) < 1e-12 ? 1 : row[i]!));
}
function olsFit(rows: number[][], ys: number[]): number[] {
  const k = rows[0]!.length;
  const A = Array.from({ length: k }, () => Array(k).fill(0));
  const b = Array(k).fill(0);
  for (let i = 0; i < rows.length; i++) {
    for (let j = 0; j < k; j++) {
      b[j] += rows[i]![j]! * ys[i]!;
      for (let l = 0; l < k; l++) A[j]![l]! += rows[i]![j]! * rows[i]![l]!;
    }
  }
  return solveLinear(A, b);
}
const features = (p: Protocol, asOf: string): number[] => {
  const age = ageDaysOf(p, asOf);
  return [1, Math.log(p.tvl_usd), (p.change_7d ?? 0) / 100, Math.log((age ?? 365) + 1), p.chains.length];
};

// ---------------------------------------------------------------- farm plans
// One template set per activity family, routed only by the snapshot category.
// {name} {chain} {chain2} {gas} {gas2} {dep} {dep2} {cat} are filled from the
// protocol's own snapshot fields, so every plan is concrete about amounts,
// costs and time, and specific to the protocol it belongs to. Step 4 has two
// variants: the multi-chain one names the second chain, the single-chain one
// names a second feature instead — a single-chain protocol is never told to
// use a second chain it does not have. Gas is per chain, not one number for
// all chains: Solana/Algorand cost cents, Ethereum costs dollars, Tron spends
// energy/bandwidth. No step asserts a points program, a Discord/Telegram or a
// snapshot: plans say to check whether one exists.

const GAS: Record<string, [string, string]> = {
  'Ethereum': ['about $2-8 in gas', 'about $1-3 in gas'],
  'Solana': ['under $0.01 in fees', 'under $0.01 in fees'],
  'Algorand': ['under $0.01 in fees', 'under $0.01 in fees'],
  'Bitcoin': ['about $0.50-2 in network fees', 'about $0.50-1 in network fees'],
  'Tron': ['a few cents in energy and bandwidth', 'a few cents in energy and bandwidth'],
  'Base': ['under $0.10 in fees', 'under $0.10 in fees'],
  'Arbitrum': ['under $0.10 in fees', 'under $0.10 in fees'],
  'Optimism': ['under $0.10 in fees', 'under $0.10 in fees'],
  'Polygon': ['under $0.10 in fees', 'under $0.10 in fees'],
  'Unichain': ['under $0.10 in fees', 'under $0.10 in fees'],
  'Binance': ['about $0.10-0.30 in fees', 'about $0.10 in fees'],
  'Avalanche': ['about $0.10-0.50 in fees', 'about $0.10 in fees'],
  'Sui': ['under $0.05 in fees', 'under $0.05 in fees'],
  'Monad': ['under $0.10 in fees', 'under $0.10 in fees'],
  'Sonic': ['under $0.10 in fees', 'under $0.10 in fees'],
  'Berachain': ['under $0.10 in fees', 'under $0.10 in fees'],
};
const gasFor = (chain: string): [string, string] => GAS[chain] ?? ['about $0.10-1 in fees', 'about $0.10 in fees'];

const STEP_TEMPLATES: string[][] = [
  [ // 0 — vaults, curators, allocators: deposit and hold
    'Open {name} on {chain} and connect a fresh wallet used only for farming (free, about 5 min); check the vault contract on the chain explorer before approving anything.',
    'Deposit {dep} into the {name} vault on {chain} ({gas}, about 10 min) and leave it for at least 4 weeks — steady early deposits are what most reward programs count.',
    'Add a second deposit or rebalance once a week ({dep2} each time, {gas2}); save the transaction hash of every deposit in a farming log.',
    'Use a second feature of {name} on {chain2} if it offers one — a swap, borrow or restake ({dep2}, about 15 min); breadth of use usually counts more than one large deposit.',
    'Check whether {name} runs a points program or dashboard weekly (about 5 min, free) and follow its official announcements; do not assume a snapshot or launch is coming.',
  ],
  [ // 1 — trading venues: swap, and liquidity only where pools exist
    'Open {name} on {chain}, connect a farming wallet (free, about 5 min) and confirm the official URL and contracts on the chain explorer first.',
    'Swap {dep} across 2-3 pairs on {name} (about $0.50-3 in fees per swap, about 10 min); spread the volume over several days, not one large trade.',
    'If {name} lists liquidity pools, provide $100-300 to a {chain} pool for at least 2 weeks ({gas}); note the pool and the deposit hash. If it is an order-book venue, place limit orders instead.',
    'Repeat one swap a week ({dep2}, about 10 min) and try the {chain2} deployment if {name} runs one, logging each trade.',
    'Track your volume weekly (about 5 min, free); if {name} announces a points program, follow its stated rules — never chase a sudden incentive with money you need.',
  ],
  [ // 2 — perps: small positions, funding matters
    'Open {name} on {chain}, connect a farming wallet (free, about 5 min) and read the perpetuals docs, including the liquidation rule, first.',
    'Open a small {dep} long or short on {name} on {chain} ({gas}, about 10 min); use low leverage and set a stop so one move cannot liquidate you.',
    'Close the position within a week and note the funding paid and the exit price; repeat with the opposite side only if you understand the funding cost.',
    'Open a second small position in another market on {chain2} ({dep2}, about 10 min) and compare its funding rate with the first.',
    'Check funding rates and announcements weekly (about 5 min, free); stop trading a market whose funding stays against you.',
  ],
  [ // 3 — prediction markets: buy YES/NO shares, no pools
    'Open {name} on {chain}, connect a farming wallet (free, about 5 min) and read how its markets resolve before buying anything.',
    'Buy {dep} of YES/NO shares in 2-3 markets on {name} on {chain} ({gas}, about 10 min); pick markets you can judge, not the longest odds.',
    'Hold the shares until the market resolves, or sell early if the price moves your way; record the market, the side and the entry price.',
    'Take a position in a second market on {chain2} with a different expiry ({dep2}, about 10 min) and log the market and the side.',
    'Track resolved markets weekly (about 5 min, free); do not add funds to a market only because someone promises an airdrop for it.',
  ],
  [ // 4 — lending and borrowing: supply, borrow, repay
    'Open {name} on {chain} and connect a farming wallet (free, about 5 min); verify the official site and the lending contracts on the explorer.',
    'Supply {dep} of collateral (a stablecoin or ETH) on {chain} ({gas}, about 10 min) and keep the health factor above 2.0 at all times.',
    'Borrow $20-50 against the collateral and repay it within a week ({gas2} per action) to register borrow-side activity without liquidation risk.',
    'Repeat a supply or borrow-and-repay cycle once a week for 4 or more weeks ({dep2} each, about 10 min); log every transaction hash.',
    'Monitor the position and {name} announcements weekly (about 5 min); unwind the borrow before any announced snapshot and keep the collateral until a launch is confirmed.',
  ],
  [ // 5 — CDP stablecoins: mint and redeem, watch the peg
    'Open {name} on {chain}, connect a farming wallet (free, about 5 min) and read the mint docs, including the minimum collateral ratio.',
    'Mint {dep} of the {name} stablecoin against collateral on {chain} ({gas}, about 10 min); keep the collateral ratio well above the minimum the docs state.',
    'Redeem a small part back to collateral ({dep2}, {gas2}) to test the redemption path and the peg before committing more.',
    'Mint a second, smaller amount on {chain2} if {name} runs there ({dep2}, about 10 min) and compare the peg and fees with the first mint.',
    'Watch the peg and {name} announcements weekly (about 5 min, free); exit the mint if the peg slips and stays off for days.',
  ],
  [ // 6 — basis trading: the funding rate is the trade
    'Open {name} on {chain}, connect a farming wallet (free, about 5 min) and read the basis strategy docs, including how funding is paid.',
    'Deposit {dep} into the {name} basis strategy on {chain} ({gas}, about 10 min) and note the funding rate it earns that day.',
    'Leave the position for at least 2 weeks, checking the funding rate twice a week; a negative funding run is the cost of this trade.',
    'Try the second basis strategy of {name} on {chain2} ({dep2}, about 10 min) and compare its funding with the first.',
    'Track funding and announcements weekly (about 5 min, free); withdraw if funding stays negative for a full week.',
  ],
  [ // 7 — real-world assets and indexes: use the product repeatedly
    'Open {name} on {chain}, connect a farming wallet (free, about 5 min) and read the docs page for the product before moving any funds.',
    'Make a first {dep} interaction on {chain} — a purchase, deposit or payment through {name} ({gas}, about 10 min) — and save the receipt.',
    'Repeat the interaction weekly for a month ({dep2} each, about 10 min), varying the amount and the day so the activity reads as real use, not a script.',
    'Try a second product of {name} on {chain2} ({dep2}, about 15 min) and log both transaction hashes.',
    'Check announcements and any rewards page weekly (about 5 min, free); keep the position while you still use the product — a token may never come, so do not hold only for one.',
  ],
  [ // 8 — payments and cards: pay for things you would buy anyway
    'Open {name} on {chain}, connect a farming wallet (free, about 5 min) and read the payment docs and fee schedule first.',
    'Pay {dep} through {name} on {chain} ({gas}, about 10 min) for something you would buy anyway, and save the receipt.',
    'Repeat a payment weekly for a month ({dep2} each, about 10 min) with different merchants or amounts.',
    'Make a payment through {name} on {chain2} if it supports it ({dep2}, about 10 min) and compare the fees with {chain}.',
    'Review spending and announcements weekly (about 5 min, free); stop if fees rise above what the payment is worth to you.',
  ],
  [ // 9 — restaking / staking pools: stake, test the exit
    'Open {name} on {chain}, connect a farming wallet (free, about 5 min) and read the staking docs, including the unstaking delay.',
    'Stake {dep} with {name} on {chain} ({gas}, about 10 min); pick a validator or pool with a public track record, not the highest advertised yield.',
    'Leave the stake for at least 2 weeks, then unstake a small part ({dep2}) to test the unstaking delay and fees before committing more.',
    'Stake a small amount with a second validator or pool on {chain2} if {name} supports it ({dep2}, about 10 min) and compare rewards and delays.',
    'Check rewards and announcements weekly (about 5 min, free); unstake if the validator misses blocks or changes its fee without notice.',
  ],
  [ // 10 — stablecoin wrappers: wrap and unwrap, the token is the product
    'Open {name} on {chain}, connect a farming wallet (free, about 5 min) and read the wrapper docs, including the backing of the wrapped token.',
    'Wrap {dep} into the {name} token on {chain} ({gas}, about 10 min) and confirm the wrapped token matches the underlying 1:1.',
    'Unwrap a small part ({dep2}, {gas2}) to test the exit path and the fee before wrapping more.',
    'Wrap a second, smaller amount on {chain2} if {name} runs there ({dep2}, about 10 min) and compare the fees with the first wrap.',
    'Check the peg and announcements weekly (about 5 min, free); the wrapped token is the product itself — farm the yield it pays, not a future launch.',
  ],
  [ // 11 — insurance: buy cover you actually need
    'Open {name} on {chain}, connect a farming wallet (free, about 5 min) and read the cover terms, including what the cover excludes.',
    'Buy {dep} of cover from {name} on {chain} ({gas}, about 10 min) for a protocol you actually use; read what the cover excludes.',
    'Hold the cover to its expiry, then buy a second, smaller cover ({dep2}) for a different protocol to test a second product.',
    'Buy cover for a second protocol on {chain2} if {name} offers it ({dep2}, about 10 min) and compare the premium with the first.',
    'Check claims and announcements weekly (about 5 min, free); file nothing you cannot document — a rejected claim still costs the premium.',
  ],
  [ // 12 — everything else: the protocol's main product, weekly
    'Open {name} on {chain} and connect a fresh farming wallet (free, about 5 min); verify the official URL and contracts on the chain explorer.',
    'Use the main product of {name} on {chain} with {dep} — the deposit, swap, mint or stake its docs describe first ({gas}, about 10-15 min) — and save the transaction hash and a screenshot.',
    'Repeat that same action once a week for at least 4 weeks ({dep2} each time, about 10 min); steady weekly use beats one large day.',
    'Try a second product of {name} on {chain2} ({dep2}, about 15 min) and record what you did and when.',
    'Review {name} announcements and your activity log weekly (about 5 min, free); stop adding funds if the protocol pauses, and do not assume a snapshot is coming.',
  ],
];

// Step 4 for protocols that run on a single chain: a second feature on the
// same chain, never a second chain that does not exist. Same group order.
const STEP4_SINGLE: string[] = [
  'Try a second feature of {name} on {chain} — a different vault, a swap or a borrow ({dep2}, about 15 min); breadth of use usually counts more than one large deposit.',
  'Repeat one swap a week ({dep2}, about 10 min) with a different pair or size; log each trade and the fees paid.',
  'Open a second small position in another market on {chain} ({dep2}, about 10 min) and compare its funding rate with the first.',
  'Take a position in a second market on {chain} with a different expiry ({dep2}, about 10 min) and log the market and the side.',
  'Repeat a supply or borrow-and-repay cycle once a week for 4 or more weeks ({dep2} each, about 10 min); log every transaction hash.',
  'Mint a second, smaller amount a week later ({dep2}, {gas2}) and compare the peg and fees with the first mint.',
  'Try the second basis strategy of {name} on {chain} ({dep2}, about 10 min) and compare its funding with the first.',
  'Try a second product of {name} on {chain} ({dep2}, about 15 min) and log both transaction hashes.',
  'Make a payment through {name} on {chain} for a different merchant ({dep2}, about 10 min) and compare the fees with the first payment.',
  'Stake a small amount with a second validator or pool on {chain} ({dep2}, about 10 min) and compare rewards and delays.',
  'Wrap a second, smaller amount a week later ({dep2}, {gas2}) and compare the fees with the first wrap.',
  'Buy cover for a second protocol on {chain} if {name} offers it ({dep2}, about 10 min) and compare the premium with the first.',
  'Place a second trade a week later ({dep2}, about 10 min) at a different size and compare the quote with the first trade.',
  'Try a second feature of {name} on {chain} ({dep2}, about 15 min) and record what you did and when.',
];

const VAULT_CATEGORIES = new Set(['Risk Curators', 'Onchain Capital Allocator', 'Yield Aggregator', 'Yield', 'Liquidity Manager', 'CDP Manager']);
const SWAP_CATEGORIES = new Set(['Dexs', 'DEX Aggregator', 'Options']);
const PERPS_CATEGORIES = new Set(['Derivatives', 'Perpetuals']);
const LEND_CATEGORIES = new Set(['Lending', 'Collateral Markets', 'Leveraged Farming']);
const RWA_CATEGORIES = new Set(['RWA', 'Indexes']);
const PAY_CATEGORIES = new Set(['Payments', 'Chain', 'Crypto Card Issuer']);
const STAKE_CATEGORIES = new Set(['Restaking', 'Staking Pool']);

function stepGroup(category: string | null): number {
  if (category === null) return 12;
  if (VAULT_CATEGORIES.has(category)) return 0;
  if (SWAP_CATEGORIES.has(category)) return 1;
  if (PERPS_CATEGORIES.has(category)) return 2;
  if (category === 'Prediction Market') return 3;
  if (LEND_CATEGORIES.has(category)) return 4;
  if (category === 'CDP') return 5;
  if (category === 'Basis Trading') return 6;
  if (RWA_CATEGORIES.has(category)) return 7;
  if (PAY_CATEGORIES.has(category)) return 8;
  if (STAKE_CATEGORIES.has(category)) return 9;
  if (category === 'Stablecoin Wrapper') return 10;
  if (category === 'Insurance') return 11;
  return 12;
}

// The headline amount of a farm plan scales with the protocol's size, so two
// protocols in one family do not get identical plans: >= $1B TVL farms bigger.
function depFor(p: Protocol): string {
  if (p.tvl_usd >= 1_000_000_000) return '$200-1000';
  if (p.tvl_usd >= 100_000_000) return '$100-500';
  return '$50-200';
}
function dep2For(p: Protocol): string {
  if (p.tvl_usd >= 1_000_000_000) return '$50-200';
  if (p.tvl_usd >= 100_000_000) return '$20-100';
  return '$10-50';
}

// A chain label that never repeats the protocol's own name as if it were a
// different thing (Noble runs on the Noble chain — say "Noble network").
function chainLabel(chain: string, name: string): string {
  return chain === name ? `${chain} network` : chain;
}

function fillTemplate(tpl: string, p: Protocol): string {
  const chain = chainLabel(p.chains[0] ?? 'Ethereum', p.name);
  const chain2 = chainLabel(p.chains[1] ?? p.chains[0] ?? 'Ethereum', p.name);
  const [gas, gas2] = gasFor(p.chains[0] ?? 'Ethereum');
  return tpl
    .replaceAll('{name}', p.name)
    .replaceAll('{chain2}', chain2)
    .replaceAll('{chain}', chain)
    .replaceAll('{gas2}', gas2)
    .replaceAll('{gas}', gas)
    .replaceAll('{cat}', p.category ?? 'DeFi')
    .replaceAll('{dep2}', dep2For(p))
    .replaceAll('{dep}', depFor(p));
}

function farmStepsFor(p: Protocol): { steps: string[]; group: number } {
  const group = stepGroup(p.category);
  const single = p.chains.length < 2;
  const steps = STEP_TEMPLATES[group]!.map((t, i) =>
    fillTemplate(i === 3 && single ? STEP4_SINGLE[group]! : t, p));
  return { steps, group };
}

// ---------------------------------------------------------------- backtest
// Leave-one-out over the priced protocols: predict each one's market cap with
// the fit recomputed WITHOUT it, and measure the log error. The same protocol
// is run for the trivial baseline (TVL x global median mcap/TVL), for log-log
// with shrunk category intercepts, and for log-log with growth/age/chain-count
// regressors — so the board reports why the model is what it is.

interface BacktestResult {
  n: number;
  median_abs_log_error: number;
  median_factor_error: number;
  within_2x: number;
  within_3x: number;
}
const summarise = (errors: number[]): BacktestResult => {
  const med = median(errors);
  return {
    n: errors.length,
    median_abs_log_error: Math.round(med * 1000) / 1000,
    median_factor_error: Math.round(Math.exp(med) * 100) / 100,
    within_2x: Math.round((errors.filter((e) => e < Math.log(2)).length / errors.length) * 1000) / 1000,
    within_3x: Math.round((errors.filter((e) => e < Math.log(3)).length / errors.length) * 1000) / 1000,
  };
};

function backtest(priced: Protocol[], asOf: string): {
  baseline_tvl_x_median: BacktestResult;
  loglog: BacktestResult;
  loglog_with_category: BacktestResult;
  loglog_with_growth_age_chains: BacktestResult;
} {
  const baseErr: number[] = [];
  const logErr: number[] = [];
  const catErr: number[] = [];
  const regErr: number[] = [];
  for (const p of priced) {
    const others = priced.filter((q) => q.slug !== p.slug);
    const target = Math.log(p.mcap_usd!);
    const globalMedian = median(others.map((q) => q.mcap_usd! / q.tvl_usd));
    baseErr.push(Math.abs(Math.log(p.tvl_usd * globalMedian) - target));
    const fit = fitLogLog(others);
    const pred = fit.a + fit.b * Math.log(p.tvl_usd);
    logErr.push(Math.abs(pred - target));
    // Shrunk category intercept on the log-log residual (weight 5).
    const residuals = others.map((q) => Math.log(q.mcap_usd!) - (fit.a + fit.b * Math.log(q.tvl_usd)));
    const globRes = median(residuals);
    const same = others.filter((q) => q.category === p.category);
    let adj = globRes;
    if (same.length >= 3) {
      const catRes = median(same.map((q) => Math.log(q.mcap_usd!) - (fit.a + fit.b * Math.log(q.tvl_usd))));
      adj = (same.length * catRes + 5 * globRes) / (same.length + 5);
    }
    catErr.push(Math.abs(pred + adj - target));
    // Extra regressors: growth, age, chain count.
    const coef = olsFit(others.map((q) => features(q, asOf)), others.map((q) => Math.log(q.mcap_usd!)));
    const f = features(p, asOf);
    regErr.push(Math.abs(f.reduce((s, x, i) => s + x * coef[i]!, 0) - target));
  }
  return {
    baseline_tvl_x_median: summarise(baseErr),
    loglog: summarise(logErr),
    loglog_with_category: summarise(catErr),
    loglog_with_growth_age_chains: summarise(regErr),
  };
}

// ---------------------------------------------------------------- board

function buildBoard(snap: Snapshot): { board: Record<string, unknown>; dataRows: unknown[] } {
  const watch = new Set(snap.watchlist);
  const priced = snap.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const fit = fitLogLog(priced);
  const test = backtest(priced, snap.as_of);

  // One future token per product family: keep only the largest-TVL line.
  const droppedByFamily = new Set<string>();
  for (const family of PARENT_FAMILIES) {
    const present = family.filter((s) => snap.protocols.some((p) => p.slug === s));
    if (present.length < 2) continue;
    const byTvl = [...present].sort((a, b) =>
      snap.protocols.find((p) => p.slug === b)!.tvl_usd - snap.protocols.find((p) => p.slug === a)!.tvl_usd);
    for (const s of byTvl.slice(1)) droppedByFamily.add(s);
  }

  // Excluded list, for the board meta: only protocols that pass the watchlist's
  // own base rule but are cut by this entry's closures (family, override,
  // product-is-token, duplicate line). Protocols the base rule already drops
  // (priced, versioned, exchange-branded) are not listed — they were never
  // candidates for the board.
  const baseEligible = (p: Protocol): boolean => {
    if (p.gecko_id !== null || p.symbol !== null) return false;
    if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
    if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return false;
    if (VERSION_TAIL.test(p.name)) return false;
    const lower = p.name.toLowerCase();
    if (EXCHANGE_PREFIXES.some((e) => lower.startsWith(e))) return false;
    return true;
  };

  const excluded: { slug: string; reason: string }[] = [];
  const eligible = snap.protocols.filter((p) => {
    let reason = exclusionReason(p, watch);
    if (reason === null && !watch.has(p.slug) && droppedByFamily.has(p.slug)) {
      reason = 'duplicate product line of one parent — only the largest-TVL line is ranked';
    }
    if (reason !== null) {
      if (!watch.has(p.slug) && baseEligible(p)) excluded.push({ slug: p.slug, reason });
      return false;
    }
    return true;
  });

  const scored = eligible.map((p) => {
    const value = predictLogLog(p, fit);
    const { steps, group } = farmStepsFor(p);
    return { p, value, ageDays: ageDaysOf(p, snap.as_of), steps, group };
  });
  scored.sort((a, b) => b.value - a.value || a.p.slug.localeCompare(b.p.slug));

  // Enforce a strictly decreasing implied value so ranks are unambiguous.
  let prev = Number.POSITIVE_INFINITY;
  const rows: BoardRow[] = scored.map((s, i) => {
    let value = Math.max(1, Math.round(s.value));
    if (value >= prev) value = prev - 1;
    prev = value;
    const flagged = FLAGGED_WATCHLIST[s.p.slug];
    return {
      slug: s.p.slug,
      name: s.p.name,
      rank: i + 1,
      implied_value_usd: value,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      listed_at: s.p.listed_at,
      age_days: s.ageDays,
      category: s.p.category,
      chains: s.p.chains,
      watchlist: watch.has(s.p.slug),
      flag: flagged ? flagged.flag : null,
      model: { intercept: Math.round(fit.a * 1000) / 1000, slope: Math.round(fit.b * 10000) / 10000 },
      farm_steps: s.steps,
    };
  });

  const totalImplied = rows.reduce((n, r) => n + r.implied_value_usd, 0);
  const flaggedRows = rows.filter((r) => r.flag !== null);
  const flaggedTotal = flaggedRows.reduce((n, r) => n + r.implied_value_usd, 0);
  const board = {
    meta: {
      competition: 'token-radar-01',
      as_of: snap.as_of,
      source: snap.source,
      floor_usd: snap.floor_usd,
      protocols_in_snapshot: snap.protocols.length,
      watchlist_size: snap.watchlist.length,
      watchlist_covered: rows.filter((r) => r.watchlist).length,
      rows: rows.length,
      total_implied_value_usd: totalImplied,
      flagged_implied_value_usd: flaggedTotal,
      flagged: flaggedRows.map((r) => ({
        slug: r.slug,
        flag: r.flag,
        reason: FLAGGED_WATCHLIST[r.slug]!.reason,
        implied_value_usd: r.implied_value_usd,
      })),
      excluded: excluded.sort((a, b) => a.slug.localeCompare(b.slug)),
      model: {
        formula: 'implied_value = exp(a + b * ln(TVL))',
        intercept_a: Math.round(fit.a * 1000) / 1000,
        slope_b: Math.round(fit.b * 10000) / 10000,
        fit: 'ordinary least squares of ln(market cap) on ln(TVL) over the priced protocols in the snapshot, recomputed on every run; no hardcoded names or values',
        ablation: 'LOO over the same 128 priced protocols — TVL x global median mcap/TVL: x5.07; log-log: x3.40; log-log + shrunk category intercepts: x3.83; log-log + growth/age/chain-count regressors: x3.61. The extra terms are dropped because they lose to plain log-log.',
        eligibility: 'records no token (gecko_id/symbol null and mcap_usd null); not Bridge / Canonical Bridge / Liquid Staking / Liquid Restaking / Restaked BTC / CEX, and no category containing Bridge/Staking/Restaking/Wrapper; name has no whole word wrapped/staked/staking/wrapper, no version tail, no exchange prefix; documented overrides for product lines whose parent token already trades and for products that are themselves the token; one ranked line per product family',
      },
      backtest_leave_one_out: test,
      disclaimer: 'Implied value is this entry\'s own claim from the snapshot\'s figures, never a price forecast and never a promise that a token will launch. A protocol "records no token" in DefiLlama; that is not proof it has none.',
    },
    rows,
  };

  // Compact dashboard data: vocab + templates + one array per row.
  const cats = [...new Set(rows.map((r) => r.category ?? 'Uncategorised'))].sort();
  const chains = [...new Set(rows.flatMap((r) => r.chains))].sort();
  const flagCodes: Record<string, number> = { 'token-trades': 1, 'no-issuer': 2, 'bridge-staking-family': 3 };
  const dataRows = rows.map((r) => {
    const group = stepGroup(r.category);
    const proto = { tvl_usd: r.tvl_usd } as Protocol;
    return [
      r.slug, r.name, cats.indexOf(r.category ?? 'Uncategorised'),
      r.chains.map((c) => chains.indexOf(c)), r.tvl_usd, r.change_7d, r.age_days,
      r.implied_value_usd, r.watchlist ? 1 : 0, group,
      r.model.intercept, r.model.slope,
      depFor(proto), dep2For(proto), flagCodes[r.flag ?? ''] ?? 0,
    ];
  });
  const data = {
    meta: {
      as_of: snap.as_of, rows: rows.length, watchlist: snap.watchlist.length,
      covered: rows.filter((r) => r.watchlist).length, total_implied: totalImplied,
      flagged_total: flaggedTotal,
      flagged: flaggedRows.map((r) => [r.slug, r.flag, FLAGGED_WATCHLIST[r.slug]!.reason]),
      backtest: test.loglog, baseline: test.baseline_tvl_x_median,
      intercept: Math.round(fit.a * 1000) / 1000, slope: Math.round(fit.b * 10000) / 10000,
      excluded_count: excluded.length,
    },
    cats, chains, templates: STEP_TEMPLATES, templates_single: STEP4_SINGLE, rows: dataRows,
  };
  return { board, dataRows: [data] };
}

// ---------------------------------------------------------------- main

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1]! : null;
}

// Whole-PNG dimensions from the IHDR chunk (no image library needed).
function pngSize(buf: Buffer): { w: number; h: number } {
  if (buf.length < 33 || buf.readUInt32BE(12) !== 0x49484452) throw new Error('not a PNG file');
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

function main(): void {
  const inputCandidates = [
    arg('--input'),
    process.env.MAKEFUN_INPUT ?? null,
    '/input/snapshot.json',
  ].filter((c): c is string => c !== null);
  const inputPath = inputCandidates.find((c) => existsSync(c));
  if (!inputPath) throw new Error(`snapshot not found in any of: ${inputCandidates.join(', ')}`);
  const outputDir = arg('--output') ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

  const snap = JSON.parse(readFileSync(inputPath, 'utf8')) as Snapshot;
  const { board, dataRows } = buildBoard(snap);
  const data = dataRows[0];

  // Fail loudly instead of writing an invalid entry. The gate requires
  // 100-4000 rows, every watchlist slug covered, ranks 1..N once each,
  // strictly decreasing implied values, 3-12 farm steps of 20-600 chars,
  // and this program additionally checks, before any write: slug uniqueness
  // and membership in the snapshot, non-empty names, 1 <= implied value <=
  // 1e14, and the dashboard/screenshot caps (index.html + .css + .js present,
  // 3-4 screenshots, each <= 512 KiB, long side <= 1440, short side >= 800).
  const rows = (board.rows as BoardRow[]);
  const watch = new Set(snap.watchlist);
  const snapSlugs = new Set(snap.protocols.map((p) => p.slug));
  if (rows.length < 100 || rows.length > 4000) throw new Error(`board has ${rows.length} rows, gate needs 100-4000`);
  if (![...watch].every((s) => rows.some((r) => r.slug === s))) throw new Error('board does not cover the whole watchlist');
  if (new Set(rows.map((r) => r.slug)).size !== rows.length) throw new Error('board slugs are not unique');
  if (rows.some((r) => !snapSlugs.has(r.slug))) throw new Error('board has a slug the snapshot does not list');
  if (rows.some((r) => !r.name || !r.name.trim())) throw new Error('board has a row with an empty name');
  if (rows.some((r) => !Number.isInteger(r.implied_value_usd) || r.implied_value_usd < 1 || r.implied_value_usd > 100_000_000_000_000)) throw new Error('an implied value is outside 1..1e14');
  if (rows.some((r, i) => r.rank !== i + 1)) throw new Error('board ranks are not 1..N');
  if (rows.some((r, i) => i > 0 && rows[i - 1]!.implied_value_usd <= r.implied_value_usd)) throw new Error('implied values are not strictly decreasing');
  if (rows.some((r) => r.farm_steps.length < 3 || r.farm_steps.length > 12 || r.farm_steps.some((s) => s.trim().length < 20 || s.trim().length > 600))) throw new Error('a farm plan breaks the 3-12 steps / 20-600 chars rule');
  for (const f of ['index.html', 'app.css', 'app.js']) {
    if (!existsSync(join(REPO_ROOT, 'dashboard', f))) throw new Error(`dashboard/${f} is missing`);
  }
  const shots = readdirSync(join(REPO_ROOT, 'screenshots')).filter((n) => !n.startsWith('.')).sort();
  if (shots.length < 3 || shots.length > 4) throw new Error(`screenshots/ holds ${shots.length} images, gate needs 3-4`);
  for (const f of shots) {
    const p = join(REPO_ROOT, 'screenshots', f);
    const size = statSync(p).size;
    if (size > 512 * 1024) throw new Error(`screenshots/${f} is ${size} bytes, over the 512 KiB gate cap`);
    const { w, h } = pngSize(readFileSync(p));
    if (Math.max(w, h) > 1440 || Math.min(w, h) < 800) throw new Error(`screenshots/${f} is ${w}x${h}, gate needs long side <= 1440 and short side >= 800`);
  }

  mkdirSync(join(outputDir, 'dashboard'), { recursive: true });
  mkdirSync(join(outputDir, 'screenshots'), { recursive: true });
  for (const f of ['index.html', 'app.css', 'app.js']) {
    copyFileSync(join(REPO_ROOT, 'dashboard', f), join(outputDir, 'dashboard', f));
  }
  writeFileSync(join(outputDir, 'dashboard', 'data.js'), `window.RADAR = ${JSON.stringify(data)};\n`, 'utf8');
  writeFileSync(join(outputDir, 'board.json'), `${JSON.stringify(board, null, 2)}\n`, 'utf8');
  for (const f of shots) {
    copyFileSync(join(REPO_ROOT, 'screenshots', f), join(outputDir, 'screenshots', f));
  }
  const dossier = buildDossier(outputDir, { text_max_bytes: 65536 });
  writeFileSync(join(outputDir, 'dossier.json'), dossier);

  console.log(`snapshot: ${snap.as_of}, ${snap.protocols.length} protocols, watchlist ${snap.watchlist.length}`);
  console.log(`board: ${rows.length} rows, watchlist covered ${rows.filter((r) => r.watchlist).length}/${snap.watchlist.length}`);
  console.log(`top 5: ${rows.slice(0, 5).map((r) => `#${r.rank} ${r.slug} $${fmtInt(r.implied_value_usd)}`).join(' | ')}`);
  console.log(`backtest LOO n=${(board.meta as { backtest_leave_one_out: { loglog: { n: number } } }).backtest_leave_one_out.loglog.n} median factor error x${(board.meta as { backtest_leave_one_out: { loglog: { median_factor_error: number } } }).backtest_leave_one_out.loglog.median_factor_error} (baseline x${(board.meta as { backtest_leave_one_out: { baseline_tvl_x_median: { median_factor_error: number } } }).backtest_leave_one_out.baseline_tvl_x_median.median_factor_error})`);
  console.log(`output: ${outputDir} (dossier ${dossier.length} bytes)`);
}

main();
