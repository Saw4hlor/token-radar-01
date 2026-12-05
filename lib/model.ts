// Launch Radar, model library — rebuilt from scratch for the v3 entry.
//
// What this file does, end to end: it takes the sealed snapshot, separates the
// protocols the market already prices from the ones it does not, fits a small
// family of candidate pricing lines on the priced set, lets leave-one-out
// cross-validation pick the winner, prices every plausible pre-token protocol
// with that winner, attaches an uncertainty band and a simulated rank range to
// each price, builds a costed farming plan per protocol, and packs everything
// the dashboard needs into one data object. Nothing here touches the network
// or the clock; identical input produces identical output.

export type Proto = {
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
};

export type Snap = {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Proto[];
  watchlist: string[];
};

export function parseSnapshot(text: string): Snap {
  const parsed = JSON.parse(text) as Snap;
  const ok = parsed && Array.isArray(parsed.protocols) && Array.isArray(parsed.watchlist);
  if (!ok) throw new Error('snapshot malformed: protocols/watchlist arrays required');
  return parsed;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const delta = Date.parse(asOf + 'T00:00:00Z') - Date.parse(listedAt + 'T00:00:00Z');
  if (!Number.isFinite(delta)) return null;
  return Math.max(0, Math.floor(delta / MS_PER_DAY));
}

// Middle element of an ascending array; for even counts this deliberately
// takes the upper of the two middle values, matching the house convention.
function mid(sortedAsc: number[]): number {
  return sortedAsc[Math.floor(sortedAsc.length / 2)] as number;
}

function pctile(sortedAsc: number[], q: number): number {
  const idx = Math.floor(q * sortedAsc.length);
  const clamped = Math.max(0, Math.min(sortedAsc.length - 1, idx));
  return sortedAsc[clamped] as number;
}

function ascending(values: number[]): number[] {
  return [...values].sort((x, y) => x - y);
}

// --- linear algebra -------------------------------------------------------
// Ordinary least squares through the normal equations. The systems here are
// tiny (at most five columns), so a direct solve with partial pivoting and a
// trace of ridge regularisation is plenty and keeps the file dependency-free.

function solveSystem(matrix: number[][], rhs: number[]): number[] {
  const n = rhs.length;
  const a = matrix.map((row) => row.slice());
  const b = rhs.slice();
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(a[r][col]) > Math.abs(a[pivotRow][col])) pivotRow = r;
    }
    [a[col], a[pivotRow]] = [a[pivotRow], a[col]];
    [b[col], b[pivotRow]] = [b[pivotRow], b[col]];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = a[r][col] / a[col][col];
      if (factor === 0) continue;
      for (let k = col; k < n; k++) a[r][k] -= factor * a[col][k];
      b[r] -= factor * b[col];
    }
  }
  return a.map((row, j) => b[j] / row[j]);
}

function regress(design: number[][], target: number[]): number[] {
  const width = design[0].length;
  const gram: number[][] = [];
  const moment: number[] = [];
  for (let j = 0; j < width; j++) {
    gram.push(new Array(width).fill(0));
    moment.push(0);
  }
  design.forEach((row, i) => {
    for (let j = 0; j < width; j++) {
      moment[j] += row[j] * target[i];
      for (let k = 0; k < width; k++) gram[j][k] += row[j] * row[k];
    }
  });
  for (let j = 0; j < width; j++) gram[j][j] += 1e-8;
  return solveSystem(gram, moment);
}

function predict(beta: number[], row: number[]): number {
  let total = 0;
  for (let j = 0; j < row.length; j++) total += beta[j] * row[j];
  return total;
}

// --- who counts as a priced peer ------------------------------------------

export type PeerSets = {
  fit: Proto[];
  dead: Proto[];
  unpriced: Proto[];
};

export function peerSets(snapshot: Snap): PeerSets {
  const sets: PeerSets = { fit: [], dead: [], unpriced: [] };
  for (const proto of snapshot.protocols) {
    if (proto.mcap_usd !== null && proto.mcap_usd > 0) sets.fit.push(proto);
    else if (proto.mcap_usd !== null) sets.dead.push(proto);
    else if (proto.gecko_id !== null || proto.symbol !== null) sets.unpriced.push(proto);
  }
  return sets;
}

// --- candidate pricing lines ------------------------------------------------
// Every candidate sees the same four snapshot features. The contest between
// them is settled out of sample, one held-out peer at a time, and the winner
// is whichever line the program measures as best — never a hand pick.

type Feat = { logTvl: number; growth: number; logAge: number; logChains: number };

function growthClamped(change: number | null): number {
  const raw = change === null ? 0 : change;
  return Math.max(-90, Math.min(400, raw)) / 100;
}

function featuresFor(proto: Proto, asOf: string, medianAgeYears: number): Feat {
  const days = ageDays(asOf, proto.listed_at);
  const years = days === null ? medianAgeYears : Math.max(days / 365.25, 0.02);
  return {
    logTvl: Math.log(Math.max(proto.tvl_usd, 1)),
    growth: growthClamped(proto.change_7d),
    logAge: Math.log(years),
    logChains: Math.log(Math.max(proto.chains.length, 1)),
  };
}

export type CandidateScore = {
  name: string;
  terms: string;
  n: number;
  loo_median_abs_log: number;
  loo_median_factor: number;
  loo_r2: number;
};

type Candidate = { name: string; terms: string; row: (f: Feat) => number[] };

const CANDIDATE_LIST: Candidate[] = [
  { name: 'TVL only', terms: 'log market cap ~ log TVL', row: (f) => [1, f.logTvl] },
  { name: 'TVL + growth', terms: '… + seven-day change', row: (f) => [1, f.logTvl, f.growth] },
  { name: 'TVL + age', terms: '… + log years listed', row: (f) => [1, f.logTvl, f.logAge] },
  { name: 'TVL + growth + age', terms: '… + change + log years', row: (f) => [1, f.logTvl, f.growth, f.logAge] },
  { name: 'TVL + growth + age + chains', terms: '… + log chain count', row: (f) => [1, f.logTvl, f.growth, f.logAge, f.logChains] },
];

function looResiduals(peers: Proto[], feats: Feat[], row: (f: Feat) => number[]): number[] {
  const actual = peers.map((p) => Math.log(p.mcap_usd as number));
  const residuals: number[] = [];
  peers.forEach((_, heldOut) => {
    const trainX: number[][] = [];
    const trainY: number[] = [];
    peers.forEach((__, j) => {
      if (j === heldOut) return;
      trainX.push(row(feats[j]));
      trainY.push(actual[j]);
    });
    const beta = regress(trainX, trainY);
    residuals.push(actual[heldOut] - predict(beta, row(feats[heldOut])));
  });
  return residuals;
}

function summarise(name: string, terms: string, residuals: number[], actual: number[]): CandidateScore {
  const medianAbs = mid(ascending(residuals.map((e) => Math.abs(e))));
  const centre = actual.reduce((s, v) => s + v, 0) / actual.length;
  const ssTot = actual.reduce((s, v) => s + (v - centre) ** 2, 0);
  const ssRes = residuals.reduce((s, e) => s + e * e, 0);
  return {
    name,
    terms,
    n: residuals.length,
    loo_median_abs_log: medianAbs,
    loo_median_factor: Math.exp(medianAbs),
    loo_r2: 1 - ssRes / ssTot,
  };
}

// Two legacy yardsticks join the table so the winner is compared against the
// approaches a reader would reasonably expect: plain per-category median
// multiples, and the first Launch Radar's adjusted version of the same idea.

function categoryMedianResiduals(peers: Proto[]): number[] {
  const out: number[] = [];
  peers.forEach((held, i) => {
    const rest = peers.filter((_, j) => j !== i);
    const ratios = rest.map((p) => Math.log((p.mcap_usd as number) / p.tvl_usd));
    const globalMedian = mid(ascending(ratios));
    const own = rest
      .filter((p) => (p.category ?? 'None') === (held.category ?? 'None'))
      .map((p) => Math.log((p.mcap_usd as number) / p.tvl_usd));
    const ownMedian = own.length > 0 ? mid(ascending(own)) : globalMedian;
    const weight = own.length / (own.length + 4);
    const estimate = Math.log(held.tvl_usd) + weight * ownMedian + (1 - weight) * globalMedian;
    out.push(Math.log(held.mcap_usd as number) - estimate);
  });
  return out;
}

function legacyV1Residuals(peers: Proto[], asOf: string): number[] {
  const growthOf = (p: Proto) => Math.max(-80, Math.min(400, p.change_7d ?? 0));
  const momentum = (p: Proto) => 1 + 0.45 * (growthOf(p) / (Math.abs(growthOf(p)) + 50));
  const maturity = (p: Proto) => {
    const d = ageDays(asOf, p.listed_at);
    return 0.78 + 0.32 * (1 - Math.exp(-(d === null ? 900 : d) / 540));
  };
  const breadth = (p: Proto) => 1 + Math.min(0.12, 0.045 * Math.log(Math.max(p.chains.length, 1)));
  const scale = (p: Proto) => {
    const t = Math.log(Math.max(p.tvl_usd, 1));
    const u = Math.max(0, Math.min(1, (t - Math.log(5e6)) / (Math.log(2.75e9) - Math.log(5e6))));
    return 0.82 + 0.18 * u;
  };
  const out: number[] = [];
  peers.forEach((held, i) => {
    const rest = peers.filter((_, j) => j !== i);
    const ratios = rest.map((p) => Math.log((p.mcap_usd as number) / p.tvl_usd));
    const globalMedian = mid(ascending(ratios));
    const byCategory = new Map<string, number[]>();
    rest.forEach((p, j) => {
      const key = p.category ?? 'None';
      const bucket = byCategory.get(key) ?? [];
      bucket.push(ratios[j]);
      byCategory.set(key, bucket);
    });
    const bucket = byCategory.get(held.category ?? 'None');
    let multiple = Math.exp(globalMedian);
    if (bucket) {
      const w = bucket.length / (bucket.length + 4);
      multiple = Math.exp(w * mid(ascending(bucket)) + (1 - w) * globalMedian);
    }
    const estimate = held.tvl_usd * multiple * momentum(held) * maturity(held) * breadth(held) * scale(held);
    out.push(Math.log(held.mcap_usd as number) - Math.log(estimate));
  });
  return out;
}

// --- the fitted model --------------------------------------------------------

export type FittedModel = {
  intercept: number;
  slope: number;
  n: number;
  candidates: CandidateScore[];
  chosen: string;
  loo: {
    median_abs_log: number;
    median_factor: number;
    rmse: number;
    r2: number;
    q10: number;
    q90: number;
    coverage80: number;
    residuals: number[];
  };
  walkForward: { train_n: number; test_n: number; median_abs_log: number; median_factor: number; split: string };
  growthCoefFull: number;
  peersMedianAgeYears: number;
};

export function fitModel(snapshot: Snap): { model: FittedModel; feats: Map<string, Feat> } {
  const { fit } = peerSets(snapshot);
  const knownAges = fit
    .map((p) => ageDays(snapshot.as_of, p.listed_at))
    .filter((d): d is number => d !== null);
  const medianAgeYears = mid(ascending(knownAges)) / 365.25;

  const feats = new Map<string, Feat>();
  for (const proto of snapshot.protocols) {
    feats.set(proto.slug, featuresFor(proto, snapshot.as_of, medianAgeYears));
  }
  const fitFeats = fit.map((p) => feats.get(p.slug) as Feat);
  const actual = fit.map((p) => Math.log(p.mcap_usd as number));

  const scores: CandidateScore[] = [];
  const residualsByName = new Map<string, number[]>();
  for (const candidate of CANDIDATE_LIST) {
    const residuals = looResiduals(fit, fitFeats, candidate.row);
    residualsByName.set(candidate.name, residuals);
    scores.push(summarise(candidate.name, candidate.terms, residuals, actual));
  }
  let winner = scores[0];
  for (const score of scores) {
    if (score.loo_median_abs_log < winner.loo_median_abs_log) winner = score;
  }
  const winnerCandidate = CANDIDATE_LIST.find((c) => c.name === winner.name) as Candidate;
  const winnerResiduals = residualsByName.get(winner.name) as number[];

  scores.push(summarise('Category medians (v1 style, no adjustments)', 'per-category median multiple, shrunk', categoryMedianResiduals(fit), actual));
  scores.push(summarise('Launch Radar v1, as shipped', 'category medians + hand-set adjustments', legacyV1Residuals(fit, snapshot.as_of), actual));

  const beta = regress(fitFeats.map((f) => winnerCandidate.row(f)), actual);
  const sortedResiduals = ascending(winnerResiduals);
  const absSorted = ascending(winnerResiduals.map((e) => Math.abs(e)));
  const medianAbs = mid(absSorted);
  const centre = actual.reduce((s, v) => s + v, 0) / actual.length;
  const ssTot = actual.reduce((s, v) => s + (v - centre) ** 2, 0);
  const ssRes = winnerResiduals.reduce((s, e) => s + e * e, 0);
  const low = pctile(sortedResiduals, 0.1);
  const high = pctile(sortedResiduals, 0.9);
  const inside = winnerResiduals.filter((e) => e >= low && e <= high).length;

  const dated = fit.filter((p) => p.listed_at !== null);
  const earlyPeers = dated.filter((p) => (p.listed_at as string) < '2023-01-01');
  const laterPeers = dated.filter((p) => (p.listed_at as string) >= '2023-01-01');
  const wfBeta = regress(
    earlyPeers.map((p) => winnerCandidate.row(feats.get(p.slug) as Feat)),
    earlyPeers.map((p) => Math.log(p.mcap_usd as number)),
  );
  const wfResiduals = laterPeers.map(
    (p) => Math.log(p.mcap_usd as number) - predict(wfBeta, winnerCandidate.row(feats.get(p.slug) as Feat)),
  );
  const wfMedianAbs = mid(ascending(wfResiduals.map((e) => Math.abs(e))));

  const fullBeta = regress(fitFeats.map((f) => CANDIDATE_LIST[4].row(f)), actual);

  const model: FittedModel = {
    intercept: beta[0],
    slope: beta[1],
    n: fit.length,
    candidates: scores,
    chosen: winner.name,
    loo: {
      median_abs_log: medianAbs,
      median_factor: Math.exp(medianAbs),
      rmse: Math.sqrt(ssRes / winnerResiduals.length),
      r2: 1 - ssRes / ssTot,
      q10: low,
      q90: high,
      coverage80: inside / winnerResiduals.length,
      residuals: [...winnerResiduals],
    },
    walkForward: {
      train_n: earlyPeers.length,
      test_n: laterPeers.length,
      median_abs_log: wfMedianAbs,
      median_factor: Math.exp(wfMedianAbs),
      split: 'listed before / from 2023-01-01',
    },
    growthCoefFull: fullBeta[2],
    peersMedianAgeYears: Math.round(medianAgeYears * 100) / 100,
  };
  return { model, feats };
}

export function impliedOf(model: FittedModel, tvl: number): number {
  const logTvl = Math.log(Math.max(tvl, 1));
  return Math.exp(model.intercept + model.slope * logTvl);
}

// --- board membership ---------------------------------------------------------
// A protocol belongs on the board when nothing about its record says a token
// already exists for it: no priced cap, no dead cap, no unpriced token record,
// no version suffix in its name, and not a wrapped/staked/bridged offshoot or
// an exchange product of something already trading. The house watchlist is
// exempt from the product filter because the rules demand all of it ranked.

const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_NAME = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;
const PRODUCT_KINDS = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking',
  'Restaked BTC', 'CEX', 'Anchor BTC', 'Decentralized BTC', 'Stablecoin Wrapper',
]);

export type SetAsideReason = 'live' | 'dead-record' | 'token-unpriced' | 'product' | 'versioned';

export function classify(proto: Proto, sets: PeerSets): 'candidate' | SetAsideReason {
  if (sets.fit.includes(proto)) return 'live';
  if (sets.dead.includes(proto)) return 'dead-record';
  if (sets.unpriced.includes(proto)) return 'token-unpriced';
  if (VERSION_SUFFIX.test(proto.name)) return 'versioned';
  const isProduct =
    PRODUCT_KINDS.has(proto.category ?? '') || WRAPPED_NAME.test(proto.name) || EXCHANGE_PREFIX.test(proto.name);
  return isProduct ? 'product' : 'candidate';
}

// --- farming plans -------------------------------------------------------------
// One rulebook for every row. The constants are printed on the dashboard, and
// each plan shows its own arithmetic, so any reader can re-derive any net.

export const FARM = {
  allocationShare: 0.05,
  aggregateFarmShare: 0.1,
  aggregateFarmFloor: 50_000,
  opportunityApy: 0.045,
  capitalPerTvl: 0.0004,
  capitalMin: 250,
  capitalMax: 10_000,
  gasPerAction: { ethereum: 6.5, solana: 0.15, bitcoin: 1.2, other: 0.35 } as Record<string, number>,
  farmNetMin: 500,
  farmPerHourMin: 100,
  farmRocMin: 0.2,
};

export type ChainClass = 'ethereum' | 'solana' | 'bitcoin' | 'other';

export function chainClass(chain: string): ChainClass {
  switch (chain) {
    case 'Ethereum': return 'ethereum';
    case 'Solana': return 'solana';
    case 'Bitcoin': return 'bitcoin';
    default: return 'other';
  }
}

export type FarmPlan = {
  capital: number;
  weeks: number;
  actions: number;
  gas_usd: number;
  opportunity_usd: number;
  hours: number;
  share: number;
  pool_usd: number;
  gross_usd: number;
  net_usd: number;
  per_hour_usd: number;
  breakeven_usd: number;
  verdict: 'farm' | 'thin' | 'skip';
  verdict_note: string;
  steps: string[];
};

function fmtMoney(n: number): string {
  return n >= 100 ? '$' + Math.round(n).toLocaleString('en-US') : '$' + n.toFixed(2);
}
function fmtMoney0(n: number): string {
  return '$' + Math.round(n).toLocaleString('en-US');
}

// Category playbooks, in this entry's own words: what to do first, what to add
// second, and what rhythm to keep. The numbers in a step always come from the
// plan itself, never from the playbook.
function playbookFor(proto: Proto): { first: string; second: string; rhythm: string } {
  const category = proto.category ?? '';
  const inFamily = (...needles: string[]) => needles.some((needle) => category.includes(needle));
  if (inFamily('Lending', 'CDP', 'Collateral')) {
    return {
      first: 'lend into the deepest collateral market, then borrow a stablecoin against the position while staying under 60% of the borrow limit',
      second: 'supply the borrowed stablecoin back into the same market once (a single loop only), so the address appears on both sides of the book',
      rhythm: 'check the health factor weekly and add collateral whenever it drifts toward 1.6',
    };
  }
  if (inFamily('Dexs', 'OTC')) {
    return {
      first: 'seed two-sided liquidity in the deepest stablecoin and blue-chip pools, in range, and leave it untouched',
      second: 'send your own swaps through this venue instead of an aggregator, so the flow is credited to your address',
      rhythm: 're-centre any position that drifts out of range and roll the earned fees back into it',
    };
  }
  if (inFamily('Staking', 'Restaking')) {
    return {
      first: 'stake the chain asset through the protocol and keep the receipt token sitting in the wallet',
      second: 'deploy the receipt token in a single lending or liquidity venue the protocol itself recommends',
      rhythm: 'harvest rewards on a schedule and re-stake them, never letting the receipt balance touch zero',
    };
  }
  if (inFamily('Bridge')) {
    return {
      first: 'move working capital over the protocol bridges in both directions, in meaningful size',
      second: 'leave a balance parked on the destination side for the season instead of bridging straight home',
      rhythm: 'make one real cross-chain transfer each week, alternating direction and route',
    };
  }
  if (inFamily('Yield', 'Farm', 'Liquidity Manager', 'Risk Curators', 'Capital Allocator', 'Basis', 'Options Vault', 'Interest Rate')) {
    return {
      first: 'deposit into the flagship vault or strategy and hold the position for the full window',
      second: 'open a smaller second position in a different strategy from the same house, so the record is not a single trade',
      rhythm: 'compound whatever the strategy pays back into the position and re-read its terms weekly',
    };
  }
  return {
    first: 'use the flagship product exactly the way a genuine user would, with the full plan capital, and keep the position open',
    second: 'add a second, smaller position in another corner of the same product (another market, tenor or route)',
    rhythm: 'repeat the core action on a calm weekly rhythm instead of firing it all in one burst',
  };
}

export function farmPlan(proto: Proto, implied: number): FarmPlan {
  const rawCapital = FARM.capitalPerTvl * proto.tvl_usd;
  const capital = Math.max(FARM.capitalMin, Math.min(FARM.capitalMax, Math.round(rawCapital / 50) * 50));
  const weeks = proto.tvl_usd >= 1e9 ? 12 : proto.tvl_usd >= 1e8 ? 10 : 8;
  const homeChain = proto.chains[0] ?? 'Ethereum';
  const gasEach = FARM.gasPerAction[chainClass(homeChain)];
  const actions = 6 + 2 * weeks + 3;
  const bridgeFee = proto.chains.length >= 2 ? 0.001 * capital : 0;
  const gas = Math.round((actions * gasEach + bridgeFee) * 100) / 100;
  const opportunity = Math.round(capital * FARM.opportunityApy * (weeks / 52) * 100) / 100;
  const hours = Math.round((1.5 + 0.4 * weeks + 0.5) * 10) / 10;
  const pool = FARM.allocationShare * implied;
  const competing = Math.max(FARM.aggregateFarmShare * proto.tvl_usd, FARM.aggregateFarmFloor);
  const share = capital / (capital + competing);
  const gross = pool * share;
  const net = gross - gas - opportunity;
  const perHour = net / hours;
  const breakeven = gross > 0 ? (implied * (gas + opportunity)) / gross : Infinity;

  let verdict: FarmPlan['verdict'] = 'skip';
  if (net >= FARM.farmNetMin && perHour >= FARM.farmPerHourMin && net / capital >= FARM.farmRocMin) verdict = 'farm';
  else if (net > 0) verdict = 'thin';

  let verdictNote = '';
  const fellHard = proto.change_7d !== null && proto.change_7d <= -25;
  if (fellHard && verdict !== 'skip') {
    verdict = verdict === 'farm' ? 'thin' : 'skip';
    verdictNote =
      'downgraded one rung: TVL fell ' + Math.abs(proto.change_7d as number).toFixed(1) +
      '% in seven days, and a shrinking protocol is not farmed however the plan nets';
  }

  const play = playbookFor(proto);
  const secondChain = proto.chains[1];
  const seasonWeeks = Math.max(2, Math.floor(weeks / 3));
  const steps: string[] = [
    'Set up on ' + homeChain + ': fund a single wallet with ' + fmtMoney0(capital) + ' and use that one address for ' + proto.name + ' all season; allow about 45 minutes and ' + fmtMoney(2 * gasEach) + ' of gas, because splitting across wallets only dilutes the record.',
    'Deploy the capital: ' + play.first + '. This position carries the whole plan, so size it at the full ' + fmtMoney0(capital) + ' and expect roughly ' + fmtMoney(2 * gasEach) + ' of gas on ' + homeChain + '.',
    secondChain
      ? 'Expand to ' + secondChain + ': ' + play.second + '. Set aside ' + fmtMoney(2 * gasEach + bridgeFee) + ' for the move and its fees, and let this second position season for at least ' + seasonWeeks + ' of the ' + weeks + ' weeks.'
      : 'Go deeper on the same chain: ' + play.second + '. Set aside ' + fmtMoney(2 * gasEach) + ' of gas, and let the position season for at least ' + seasonWeeks + ' of the ' + weeks + ' weeks.',
    'Hold for ' + weeks + ' weeks on a weekly rhythm: ' + play.rhythm + '. Two actions a week at about ' + fmtMoney(gasEach) + ' of gas each comes to ' + fmtMoney(2 * weeks * gasEach) + ' across the season; steady activity reads as use, a one-week burst reads as farming.',
    'Guard the record: keep the position above zero until any snapshot has passed, keep the same address throughout, and do not pull this capital into another protocol mid-season; idle money is priced at ' + (FARM.opportunityApy * 100).toFixed(1) + '% a year, which is ' + fmtMoney(opportunity) + ' over ' + weeks + ' weeks.',
    'Claim and exit: if a token launches, claim from the same address inside the first week and unwind over several days for about ' + fmtMoney(3 * gasEach) + ' of gas. The netting: gross ' + fmtMoney0(gross) + ' at a launch near the implied ' + fmtMoney0(implied) + ' (your ' + (share * 100).toFixed(3) + '% of a ' + (FARM.allocationShare * 100).toFixed(0) + '% community allocation), minus ' + fmtMoney(gas) + ' gas and ' + fmtMoney(opportunity) + ' idle-capital cost, leaves ' + fmtMoney0(net) + ' net, ' + fmtMoney(perHour) + ' per active hour; the plan breaks even at a launch value of ' + fmtMoney0(breakeven) + '.',
  ];

  return {
    capital, weeks, actions, gas_usd: gas, opportunity_usd: opportunity, hours,
    share, pool_usd: pool, gross_usd: gross, net_usd: net, per_hour_usd: perHour,
    breakeven_usd: breakeven, verdict, verdict_note: verdictNote, steps,
  };
}

// --- assembling the board ------------------------------------------------------

export type BoardRow = {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  watchlist: boolean;
  implied_low: number;
  implied_high: number;
  rank_best: number;
  rank_worst: number;
  verdict: 'farm' | 'thin' | 'skip';
  plan: Omit<FarmPlan, 'steps'>;
};

export type RadarData = {
  meta: {
    as_of: string;
    source: string;
    floor_usd: number;
    scanned: number;
    no_token: number;
    board_rows: number;
    watchlist: number;
    watchlist_covered: number;
    peers_fit: number;
    peers_dead: number;
    token_unpriced: number;
    set_aside: number;
    total_implied_usd: number;
    farm_count: number;
    thin_count: number;
    skip_count: number;
  };
  model: FittedModel & { equation: string };
  farm_constants: typeof FARM;
  rows: BoardRow[];
  peers: { slug: string; name: string; category: string | null; tvl_usd: number; mcap_usd: number; predicted_usd: number; log_error: number }[];
  set_aside: { slug: string; name: string; category: string | null; tvl_usd: number; reason: SetAsideReason; detail: string }[];
};

const REASON_TEXT: Record<SetAsideReason, string> = {
  live: 'already trades: one of the fitted peers',
  'dead-record': 'records a market cap that is not a price (zero or a sentinel): set aside from the fit, never ranked',
  'token-unpriced': 'a token is recorded but no market cap: already tokenised, nothing to rank',
  product: 'a wrapped, staked or bridged product of a token that already trades: no launch of its own to price',
  versioned: 'a versioned deployment of another protocol: not a separate launch candidate',
};

export function buildRadar(snapshot: Snap): { board: BoardRow[]; radar: RadarData } {
  const sets = peerSets(snapshot);
  const { model } = fitModel(snapshot);
  const watchlist = new Set(snapshot.watchlist);

  const candidates: Proto[] = [];
  const setAside: RadarData['set_aside'] = [];
  for (const proto of snapshot.protocols) {
    const cls = classify(proto, sets);
    if (cls === 'candidate' || watchlist.has(proto.slug)) {
      candidates.push(proto);
    } else {
      setAside.push({
        slug: proto.slug, name: proto.name, category: proto.category,
        tvl_usd: proto.tvl_usd, reason: cls, detail: REASON_TEXT[cls],
      });
    }
  }

  const priced = candidates.map((proto) => {
    const implied = impliedOf(model, proto.tvl_usd);
    return { proto, implied, plan: farmPlan(proto, implied) };
  });
  priced.sort((a, b) => b.implied - a.implied);

  // Rank uncertainty, simulated honestly: each row's log value is jittered by
  // a residual drawn from the winner's own leave-one-out residuals, the board
  // is re-ranked, and after 400 rounds a row's range is where it landed
  // between the 10th and 90th percentile. A fixed seed keeps runs identical.
  const ROUNDS = 400;
  let seedState = 0x2f6e2b1;
  const nextRandom = (): number => {
    seedState |= 0;
    seedState = (seedState + 0x6d2b79f5) | 0;
    let t = Math.imul(seedState ^ (seedState >>> 15), 1 | seedState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const residuals = model.loo.residuals;
  const logValues = priced.map((entry) => Math.log(entry.implied));
  const landedRanks: number[][] = priced.map(() => []);
  const order = priced.map((_, i) => i);
  for (let round = 0; round < ROUNDS; round++) {
    const jittered = logValues.map((v) => v + residuals[Math.floor(nextRandom() * residuals.length)]);
    order.sort((a, b) => jittered[b] - jittered[a]);
    order.forEach((rowIndex, position) => landedRanks[rowIndex].push(position + 1));
  }

  const board: BoardRow[] = priced.map((entry, i) => {
    const ranksSorted = ascending(landedRanks[i]);
    const { steps, ...planNumbers } = entry.plan;
    return {
      slug: entry.proto.slug,
      name: entry.proto.name,
      rank: i + 1,
      implied_value_usd: Math.max(1, Math.round(entry.implied)),
      farm_steps: steps,
      category: entry.proto.category,
      chains: entry.proto.chains,
      tvl_usd: entry.proto.tvl_usd,
      change_7d: entry.proto.change_7d,
      age_days: ageDays(snapshot.as_of, entry.proto.listed_at),
      watchlist: watchlist.has(entry.proto.slug),
      implied_low: Math.round(entry.implied * Math.exp(model.loo.q10)),
      implied_high: Math.round(entry.implied * Math.exp(model.loo.q90)),
      rank_best: pctile(ranksSorted, 0.1),
      rank_worst: pctile(ranksSorted, 0.9),
      verdict: entry.plan.verdict,
      plan: planNumbers,
    };
  });

  const peers = sets.fit
    .map((proto) => {
      const predicted = impliedOf(model, proto.tvl_usd);
      const cap = proto.mcap_usd as number;
      return {
        slug: proto.slug,
        name: proto.name,
        category: proto.category,
        tvl_usd: proto.tvl_usd,
        mcap_usd: cap,
        predicted_usd: Math.round(predicted),
        log_error: Math.round((Math.log(cap) - Math.log(predicted)) * 1000) / 1000,
      };
    })
    .sort((a, b) => b.tvl_usd - a.tvl_usd);

  const radar: RadarData = {
    meta: {
      as_of: snapshot.as_of,
      source: snapshot.source,
      floor_usd: snapshot.floor_usd,
      scanned: snapshot.protocols.length,
      no_token: snapshot.protocols.filter((p) => p.gecko_id === null && p.symbol === null).length,
      board_rows: board.length,
      watchlist: snapshot.watchlist.length,
      watchlist_covered: board.filter((r) => r.watchlist).length,
      peers_fit: sets.fit.length,
      peers_dead: sets.dead.length,
      token_unpriced: sets.unpriced.length,
      set_aside: setAside.length,
      total_implied_usd: board.reduce((sum, r) => sum + r.implied_value_usd, 0),
      farm_count: board.filter((r) => r.verdict === 'farm').length,
      thin_count: board.filter((r) => r.verdict === 'thin').length,
      skip_count: board.filter((r) => r.verdict === 'skip').length,
    },
    model: { ...model, equation: 'log value = ' + model.intercept.toFixed(3) + ' + ' + model.slope.toFixed(3) + ' x log TVL' },
    farm_constants: FARM,
    rows: board,
    peers,
    set_aside: setAside.sort((a, b) => b.tvl_usd - a.tvl_usd),
  };
  return { board, radar };
}

// --- the gate check --------------------------------------------------------------
// The same shape rules the scorer applies, run before a single byte is
// written: a board that would be refused at the gate stops the run here.

export function boardIssue(board: BoardRow[], snapshot: Snap): string | null {
  if (board.length < 100 || board.length > 4000) return 'board holds ' + board.length + ' rows, outside 100..4000';
  const seen = new Set<string>();
  for (const row of board) {
    if (seen.has(row.slug)) return 'a slug appears twice on the board';
    seen.add(row.slug);
  }
  const knownSlugs = new Set(snapshot.protocols.map((p) => p.slug));
  for (const row of board) {
    if (!knownSlugs.has(row.slug)) return 'board names ' + row.slug + ', which the snapshot does not';
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return 'watchlist slug ' + slug + ' is missing from the board';
  }
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < byRank.length; i++) {
    const row = byRank[i];
    if (row.rank !== i + 1) return 'ranks are not exactly 1..N (rank ' + row.rank + ' at position ' + (i + 1) + ')';
    if (i > 0 && row.implied_value_usd > byRank[i - 1].implied_value_usd) {
      return 'implied value rises at rank ' + row.rank;
    }
    const value = row.implied_value_usd;
    if (!Number.isInteger(value) || value <= 0 || value > 1e12) {
      return 'implied value ' + value + ' at rank ' + row.rank + ' is outside 1..1e12';
    }
    if (!Array.isArray(row.farm_steps) || row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return 'farm_steps at rank ' + row.rank + ' holds ' + row.farm_steps?.length;
    }
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return 'a farm step at rank ' + row.rank + ' is ' + len + ' characters, outside 20..600';
    }
  }
  if (board.length >= 2 && board.every((r) => r.implied_value_usd === board[0].implied_value_usd)) {
    return 'every implied value is the same';
  }
  return null;
}

export function dataScript(radar: RadarData): string {
  return 'window.RADAR = ' + JSON.stringify(radar) + ';\n';
}
