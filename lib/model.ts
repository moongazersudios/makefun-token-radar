// Token Launch Radar valuation engine and farm playbook synthesizer.
// Pure standard-library erasable TypeScript (Node 22+), deterministic on snapshot bytes.
// No protocol name or slug is ever special-cased: every figure derives from snapshot.json.

export interface RawProtocol {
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

export interface SnapshotDoc {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: RawProtocol[];
  watchlist: string[];
}

export interface ModelParams {
  version: string;
  tvl_exponent: number;
  market_median_ratio: number;
  live_comp_count: number;
  prior_weight: number;
  empirical_blend: number;
  growth_pos_weight: number;
  growth_neg_weight: number;
  growth_floor_pct: number;
  growth_cap_pct: number;
  maturity_min: number;
  maturity_span: number;
  maturity_cap_days: number;
  maturity_half_days: number;
  unknown_age_days: number;
  chain_bonus_per_doubling: number;
  chain_max_doublings: number;
}

export interface CategoryBenchmark {
  category: string;
  live_count: number;
  live_median_ratio: number | null;
  structural_prior: number;
  applied_multiplier: number;
  source: 'empirical+prior' | 'category-prior';
}

export interface FactorBreakdown {
  effective_tvl_usd: number;
  scale_dampening: number;
  market_ratio: number;
  base_value_usd: number;
  category_multiplier: number;
  category_source: 'empirical+prior' | 'category-prior';
  category_live_comps: number;
  growth_clamped_pct: number;
  growth_multiplier: number;
  age_days: number | null;
  age_effective_days: number;
  maturity_multiplier: number;
  chain_count: number;
  chain_multiplier: number;
  implied_fdv_to_tvl: number;
}

export interface StructuredStep {
  phase: string;
  action: string;
  cost: string;
  time: string;
  text: string;
}

export interface FarmPlanMeta {
  capital_min_usd: number;
  capital_max_usd: number;
  est_gas_usd: string;
  hold_days: number;
  primary_chain: string;
  secondary_chain: string | null;
  steps: StructuredStep[];
}

export interface RankedBoardRow {
  rank: number;
  slug: string;
  name: string;
  cohort: 'watchlist' | 'early';
  token_status: 'no-token-recorded';
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  launch_signal: number;
  factors: FactorBreakdown;
  farm_steps: string[];
}

export interface DashboardRow {
  rank: number;
  slug: string;
  name: string;
  cohort: 'watchlist' | 'early';
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  launch_signal: number;
  factors: FactorBreakdown;
  farm_plan: FarmPlanMeta;
}

export interface LiveBenchmarkRow {
  slug: string;
  name: string;
  symbol: string | null;
  category: string;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  mcap_to_tvl: number;
  change_7d: number | null;
  listed_at: string | null;
}

export interface RadarPayload {
  as_of: string;
  source: string;
  floor_usd: number;
  snapshot_total: number;
  watchlist_total: number;
  watchlist_covered: number;
  early_total: number;
  excluded_pre_token_total: number;
  live_total: number;
  total_pre_token_tvl_usd: number;
  total_implied_value_usd: number;
  params: ModelParams;
  category_benchmarks: CategoryBenchmark[];
  rows: DashboardRow[];
  live: LiveBenchmarkRow[];
}

const MS_PER_DAY = 86_400_000;
const MAX_IMPLIED_USD = 100_000_000_000_000;
const LIVE_DISPLAY_CAP = 60;

const VERSION_SUFFIX_RE = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_OR_STAKED_RE = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX_RE = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

const EXCLUDED_INFRA_CATEGORIES = new Set<string>([
  'CEX',
  'Bridge',
  'Canonical Bridge',
  'Cross Chain Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
]);

// Category-level DeFi token-capture priors (no protocol names; pure protocol-type economics).
const CATEGORY_PRIORS: Record<string, number> = {
  Dexs: 1.22,
  Derivatives: 1.22,
  'Prediction Market': 1.2,
  'Options Vault': 1.18,
  'Interest Rate Derivatives': 1.18,
  Privacy: 1.16,
  'OTC Marketplace': 1.12,
  'Basis Trading': 1.12,
  'Collateral Markets': 1.08,
  Restaking: 1.08,
  Yield: 1.06,
  'Yield Aggregator': 1.06,
  'Leveraged Farming': 1.06,
  Chain: 1.05,
  Lending: 1.04,
  'Uncollateralized Lending': 1.04,
  CDP: 1.04,
  'CDP Manager': 1.02,
  Farm: 1.02,
  RWA: 0.96,
  'Governance Incentives': 0.96,
  Indexes: 0.95,
  Payments: 0.94,
  Insurance: 0.94,
  'Dual-Token Stablecoin': 0.92,
  'Crypto Card Issuer': 0.88,
  'Stablecoin Wrapper': 0.85,
  'Decentralized BTC': 0.84,
  'Liquidity Manager': 0.82,
  CeDeFi: 0.82,
  'Anchor BTC': 0.82,
  'Risk Curators': 0.8,
  'Onchain Capital Allocator': 0.8,
  'Staking Pool': 0.78,
};

interface ChainProfile {
  gasToken: string;
  txGas: string;
  weeklyGas: string;
  bridgeTime: string;
  bridgeRoute: string;
  gasBudgetLow: number;
  gasBudgetHigh: number;
}

const CHAIN_PROFILES: Record<string, ChainProfile> = {
  Ethereum: {
    gasToken: 'ETH',
    txGas: '$4-$10',
    weeklyGas: '$4-$8',
    bridgeTime: '8-15 min',
    bridgeRoute: 'direct L1 transfer or exchange withdrawal',
    gasBudgetLow: 15,
    gasBudgetHigh: 35,
  },
  Arbitrum: {
    gasToken: 'ETH',
    txGas: '$0.10-$0.35',
    weeklyGas: '$0.25-$0.60',
    bridgeTime: '3-8 min',
    bridgeRoute: 'Arbitrum native bridge or fast L2 bridge',
    gasBudgetLow: 2,
    gasBudgetHigh: 5,
  },
  Base: {
    gasToken: 'ETH',
    txGas: '$0.05-$0.25',
    weeklyGas: '$0.15-$0.40',
    bridgeTime: '2-6 min',
    bridgeRoute: 'Base bridge or low-fee exchange withdrawal',
    gasBudgetLow: 2,
    gasBudgetHigh: 4,
  },
  Optimism: {
    gasToken: 'ETH',
    txGas: '$0.05-$0.25',
    weeklyGas: '$0.15-$0.45',
    bridgeTime: '3-7 min',
    bridgeRoute: 'Superchain bridge or fast L2 bridge',
    gasBudgetLow: 2,
    gasBudgetHigh: 4,
  },
  Solana: {
    gasToken: 'SOL',
    txGas: '$0.01-$0.05',
    weeklyGas: '$0.05-$0.15',
    bridgeTime: '1-3 min',
    bridgeRoute: 'native Solana transfer or USDC CCTP',
    gasBudgetLow: 1,
    gasBudgetHigh: 3,
  },
  Binance: {
    gasToken: 'BNB',
    txGas: '$0.10-$0.30',
    weeklyGas: '$0.25-$0.60',
    bridgeTime: '2-5 min',
    bridgeRoute: 'BNB Chain transfer or cross-chain bridge',
    gasBudgetLow: 2,
    gasBudgetHigh: 5,
  },
  Avalanche: {
    gasToken: 'AVAX',
    txGas: '$0.10-$0.40',
    weeklyGas: '$0.25-$0.70',
    bridgeTime: '2-5 min',
    bridgeRoute: 'Avalanche C-Chain bridge or CCTP',
    gasBudgetLow: 2,
    gasBudgetHigh: 6,
  },
  Polygon: {
    gasToken: 'POL',
    txGas: '$0.02-$0.10',
    weeklyGas: '$0.10-$0.25',
    bridgeTime: '3-6 min',
    bridgeRoute: 'Polygon PoS bridge or USDC CCTP',
    gasBudgetLow: 1,
    gasBudgetHigh: 3,
  },
  Bitcoin: {
    gasToken: 'BTC',
    txGas: '$2-$8',
    weeklyGas: '$2-$6',
    bridgeTime: '20-40 min',
    bridgeRoute: 'on-chain BTC UTXO funding (3 confirmations)',
    gasBudgetLow: 8,
    gasBudgetHigh: 22,
  },
  'Hyperliquid L1': {
    gasToken: 'USDC / HYPE',
    txGas: '$0.01-$0.10',
    weeklyGas: '$0.05-$0.20',
    bridgeTime: '2-5 min',
    bridgeRoute: 'Arbitrum USDC deposit into Hyperliquid L1',
    gasBudgetLow: 1,
    gasBudgetHigh: 4,
  },
  Monad: {
    gasToken: 'MON',
    txGas: '$0.02-$0.15',
    weeklyGas: '$0.10-$0.35',
    bridgeTime: '3-6 min',
    bridgeRoute: 'canonical Monad bridge',
    gasBudgetLow: 1,
    gasBudgetHigh: 4,
  },
  Berachain: {
    gasToken: 'BERA',
    txGas: '$0.05-$0.20',
    weeklyGas: '$0.15-$0.45',
    bridgeTime: '3-7 min',
    bridgeRoute: 'Berachain bridge',
    gasBudgetLow: 2,
    gasBudgetHigh: 5,
  },
  Sonic: {
    gasToken: 'S',
    txGas: '$0.02-$0.10',
    weeklyGas: '$0.10-$0.25',
    bridgeTime: '2-5 min',
    bridgeRoute: 'Sonic Gateway bridge',
    gasBudgetLow: 1,
    gasBudgetHigh: 3,
  },
  'Plume Mainnet': {
    gasToken: 'PLUME',
    txGas: '$0.03-$0.15',
    weeklyGas: '$0.10-$0.30',
    bridgeTime: '3-6 min',
    bridgeRoute: 'Plume canonical bridge',
    gasBudgetLow: 1,
    gasBudgetHigh: 4,
  },
  Tron: {
    gasToken: 'TRX',
    txGas: '$0.40-$1.50',
    weeklyGas: '$0.80-$2.00',
    bridgeTime: '2-4 min',
    bridgeRoute: 'TRC-20 transfer with staked TRX energy',
    gasBudgetLow: 4,
    gasBudgetHigh: 10,
  },
  Stellar: {
    gasToken: 'XLM',
    txGas: '$0.01-$0.05',
    weeklyGas: '$0.05-$0.10',
    bridgeTime: '1-3 min',
    bridgeRoute: 'native Stellar USDC transfer',
    gasBudgetLow: 1,
    gasBudgetHigh: 2,
  },
  Bittensor: {
    gasToken: 'TAO',
    txGas: '$0.05-$0.25',
    weeklyGas: '$0.15-$0.50',
    bridgeTime: '3-8 min',
    bridgeRoute: 'native TAO wallet funding',
    gasBudgetLow: 2,
    gasBudgetHigh: 5,
  },
  Unichain: {
    gasToken: 'ETH',
    txGas: '$0.03-$0.15',
    weeklyGas: '$0.10-$0.30',
    bridgeTime: '2-5 min',
    bridgeRoute: 'Superchain bridge to Unichain',
    gasBudgetLow: 1,
    gasBudgetHigh: 4,
  },
  Flare: {
    gasToken: 'FLR',
    txGas: '$0.02-$0.10',
    weeklyGas: '$0.10-$0.25',
    bridgeTime: '2-5 min',
    bridgeRoute: 'Flare bridge or exchange withdrawal',
    gasBudgetLow: 1,
    gasBudgetHigh: 3,
  },
  Plasma: {
    gasToken: 'XPL / ETH',
    txGas: '$0.03-$0.15',
    weeklyGas: '$0.10-$0.30',
    bridgeTime: '3-6 min',
    bridgeRoute: 'Plasma canonical bridge',
    gasBudgetLow: 1,
    gasBudgetHigh: 4,
  },
};

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function medianOf(values: number[]): number {
  if (values.length === 0) return 0.25;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function parseSnapshotText(rawText: string): SnapshotDoc {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('snapshot.json is not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('snapshot.json root must be a JSON object');
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(obj.as_of)) {
    throw new Error('snapshot.json missing YYYY-MM-DD as_of');
  }
  if (typeof obj.source !== 'string' || obj.source.trim().length === 0) {
    throw new Error('snapshot.json missing source');
  }
  if (typeof obj.floor_usd !== 'number' || !Number.isSafeInteger(obj.floor_usd) || obj.floor_usd <= 0) {
    throw new Error('snapshot.json missing positive integer floor_usd');
  }
  if (!Array.isArray(obj.protocols)) {
    throw new Error('snapshot.json missing protocols array');
  }
  if (!Array.isArray(obj.watchlist) || obj.watchlist.some((x) => typeof x !== 'string')) {
    throw new Error('snapshot.json missing watchlist string array');
  }

  const protocols: RawProtocol[] = obj.protocols.map((entry, idx) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error(`snapshot.json protocols[${idx}] is not an object`);
    }
    const p = entry as Record<string, unknown>;
    if (
      typeof p.slug !== 'string' ||
      p.slug.length === 0 ||
      typeof p.name !== 'string' ||
      p.name.length === 0 ||
      typeof p.tvl_usd !== 'number' ||
      !Number.isFinite(p.tvl_usd)
    ) {
      throw new Error(`snapshot.json protocols[${idx}] missing slug, name, or finite tvl_usd`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' && p.category.trim().length > 0 ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string' && c.length > 0) : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });

  return {
    as_of: obj.as_of,
    source: obj.source,
    floor_usd: obj.floor_usd,
    protocols,
    watchlist: [...(obj.watchlist as string[])],
  };
}

export function recordsNoToken(p: RawProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

export function isCleanEarlyCandidate(p: RawProtocol, floorUsd: number): boolean {
  if (!recordsNoToken(p)) return false;
  if (p.tvl_usd >= floorUsd) return false;
  if (p.category !== null && EXCLUDED_INFRA_CATEGORIES.has(p.category)) return false;
  if (VERSION_SUFFIX_RE.test(p.name)) return false;
  if (WRAPPED_OR_STAKED_RE.test(p.name)) return false;
  if (EXCHANGE_PREFIX_RE.test(p.name)) return false;
  return true;
}

export function computeAgeDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const end = Date.parse(`${asOf}T00:00:00Z`);
  const start = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(end) || !Number.isFinite(start)) return null;
  return Math.max(0, Math.floor((end - start) / MS_PER_DAY));
}

function calibrateFromSnapshot(snapshot: SnapshotDoc): {
  params: ModelParams;
  categoryMap: Map<string, CategoryBenchmark>;
  liveBenchmarks: LiveBenchmarkRow[];
} {
  const liveComps = snapshot.protocols.filter(
    (p) => !recordsNoToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.category !== 'CEX',
  );

  const allRatios = liveComps.map((p) => p.mcap_usd! / p.tvl_usd);
  const marketMedian = round4(medianOf(allRatios));

  const ratiosByCategory = new Map<string, number[]>();
  for (const p of liveComps) {
    const cat = p.category ?? 'Uncategorized';
    const arr = ratiosByCategory.get(cat);
    if (arr !== undefined) arr.push(p.mcap_usd! / p.tvl_usd);
    else ratiosByCategory.set(cat, [p.mcap_usd! / p.tvl_usd]);
  }

  const params: ModelParams = {
    version: 'radar-v2-comps',
    tvl_exponent: 0.86,
    market_median_ratio: marketMedian,
    live_comp_count: liveComps.length,
    prior_weight: 6,
    empirical_blend: 0.6,
    growth_pos_weight: 0.45,
    growth_neg_weight: 0.55,
    growth_floor_pct: -60,
    growth_cap_pct: 120,
    maturity_min: 0.72,
    maturity_span: 0.48,
    maturity_cap_days: 900,
    maturity_half_days: 90,
    unknown_age_days: 180,
    chain_bonus_per_doubling: 0.08,
    chain_max_doublings: 3,
  };

  const allCats = new Set<string>([
    ...Object.keys(CATEGORY_PRIORS),
    ...ratiosByCategory.keys(),
    ...snapshot.protocols.map((p) => p.category ?? 'Uncategorized'),
  ]);

  const categoryMap = new Map<string, CategoryBenchmark>();
  for (const cat of [...allCats].sort(compareText)) {
    const vals = ratiosByCategory.get(cat) ?? [];
    const structural = CATEGORY_PRIORS[cat] ?? 1.0;
    if (vals.length >= 3) {
      const rawMed = medianOf(vals);
      const winsorized = clamp(rawMed, 0.08, 0.75);
      const shrunk = (vals.length * winsorized + params.prior_weight * marketMedian) / (vals.length + params.prior_weight);
      const empiricalMult = clamp(shrunk / marketMedian, 0.75, 1.35);
      const blended = clamp(params.empirical_blend * empiricalMult + (1 - params.empirical_blend) * structural, 0.75, 1.35);
      categoryMap.set(cat, {
        category: cat,
        live_count: vals.length,
        live_median_ratio: round4(rawMed),
        structural_prior: structural,
        applied_multiplier: round4(blended),
        source: 'empirical+prior',
      });
    } else {
      categoryMap.set(cat, {
        category: cat,
        live_count: vals.length,
        live_median_ratio: vals.length > 0 ? round4(medianOf(vals)) : null,
        structural_prior: structural,
        applied_multiplier: round4(structural),
        source: 'category-prior',
      });
    }
  }

  const liveBenchmarks: LiveBenchmarkRow[] = liveComps
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      symbol: p.symbol,
      category: p.category ?? 'Uncategorized',
      chains: [...p.chains],
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      mcap_to_tvl: round4(p.mcap_usd! / p.tvl_usd),
      change_7d: p.change_7d,
      listed_at: p.listed_at,
    }))
    .sort((a, b) => b.mcap_usd - a.mcap_usd || b.tvl_usd - a.tvl_usd || compareText(a.slug, b.slug))
    .slice(0, LIVE_DISPLAY_CAP);

  return { params, categoryMap, liveBenchmarks };
}

function scoreProtocol(
  p: RawProtocol,
  asOf: string,
  floorUsd: number,
  params: ModelParams,
  categoryMap: Map<string, CategoryBenchmark>,
  isWatchlist: boolean,
): { implied: number; launchSignal: number; factors: FactorBreakdown } {
  const cat = p.category ?? 'Uncategorized';
  const catInfo = categoryMap.get(cat) ?? {
    category: cat,
    live_count: 0,
    live_median_ratio: null,
    structural_prior: 1.0,
    applied_multiplier: 1.0,
    source: 'category-prior' as const,
  };

  const tvlRatio = Math.max(1, p.tvl_usd) / floorUsd;
  const effectiveTvl = floorUsd * Math.pow(tvlRatio, params.tvl_exponent);
  const scaleDampening = effectiveTvl / Math.max(1, p.tvl_usd);
  const baseValue = effectiveTvl * params.market_median_ratio;

  const growthClamped = clamp(p.change_7d ?? 0, params.growth_floor_pct, params.growth_cap_pct);
  const growthMult =
    growthClamped >= 0
      ? 1 + (growthClamped / 100) * params.growth_pos_weight
      : 1 + (growthClamped / 100) * params.growth_neg_weight;

  const ageDays = computeAgeDays(asOf, p.listed_at);
  const ageEff = ageDays ?? params.unknown_age_days;
  const maturityNorm =
    Math.log1p(Math.min(ageEff, params.maturity_cap_days) / params.maturity_half_days) /
    Math.log1p(params.maturity_cap_days / params.maturity_half_days);
  const maturityMult = params.maturity_min + params.maturity_span * maturityNorm;

  const chainCount = Math.max(1, p.chains.length);
  const chainMult = 1 + params.chain_bonus_per_doubling * Math.min(Math.log2(chainCount), params.chain_max_doublings);

  const rawImplied = baseValue * catInfo.applied_multiplier * growthMult * maturityMult * chainMult;
  const implied = Math.min(MAX_IMPLIED_USD, Math.max(1, Math.round(rawImplied)));

  // Non-TVL launch readiness score (0..100): maturity (34), category capture (24), momentum (20), chains (14), watchlist (8).
  const matPts = maturityNorm * 34;
  const catPts = clamp((catInfo.applied_multiplier - 0.75) / 0.55, 0, 1) * 24;
  const momPts = clamp((growthClamped + 30) / 90, 0, 1) * 20;
  const chainPts = (Math.min(Math.log2(chainCount), 3) / 3) * 14;
  const wlPts = isWatchlist ? 8 : 0;
  const launchSignal = Math.round(clamp(matPts + catPts + momPts + chainPts + wlPts, 1, 99));

  return {
    implied,
    launchSignal,
    factors: {
      effective_tvl_usd: Math.round(effectiveTvl),
      scale_dampening: round4(scaleDampening),
      market_ratio: params.market_median_ratio,
      base_value_usd: Math.round(baseValue),
      category_multiplier: catInfo.applied_multiplier,
      category_source: catInfo.source,
      category_live_comps: catInfo.live_count,
      growth_clamped_pct: round4(growthClamped),
      growth_multiplier: round4(growthMult),
      age_days: ageDays,
      age_effective_days: ageEff,
      maturity_multiplier: round4(maturityMult),
      chain_count: chainCount,
      chain_multiplier: round4(chainMult),
      implied_fdv_to_tvl: round4(implied / Math.max(1, p.tvl_usd)),
    },
  };
}

function getChainProfile(chain: string): ChainProfile {
  return (
    CHAIN_PROFILES[chain] ?? {
      gasToken: `${chain} native gas`,
      txGas: '$0.05-$0.35',
      weeklyGas: '$0.15-$0.50',
      bridgeTime: '3-8 min',
      bridgeRoute: `canonical ${chain} bridge`,
      gasBudgetLow: 2,
      gasBudgetHigh: 6,
    }
  );
}

function selectPrimaryChains(chains: string[]): { primary: string; secondary: string | null } {
  if (chains.length === 0) return { primary: 'Ethereum', secondary: null };
  // Prefer lower-gas execution chain when a multi-chain protocol spans Ethereum + an L2/alt-L1,
  // while still honoring the protocol's actual listed chains deterministically.
  const lowFeePreferred = ['Base', 'Arbitrum', 'Optimism', 'Solana', 'Hyperliquid L1', 'Unichain', 'Monad', 'Sonic', 'Avalanche', 'Binance', 'Polygon'];
  let primary = chains[0]!;
  if (chains.length > 1 && primary === 'Ethereum') {
    const cheaper = chains.find((c) => lowFeePreferred.includes(c));
    if (cheaper !== undefined) primary = cheaper;
  }
  const secondary = chains.find((c) => c !== primary) ?? null;
  return { primary, secondary };
}

function capitalBandFor(tvlUsd: number): { min: number; max: number; core: number; secondary: number } {
  if (tvlUsd >= 1_000_000_000) return { min: 250, max: 500, core: 300, secondary: 75 };
  if (tvlUsd >= 250_000_000) return { min: 150, max: 300, core: 200, secondary: 50 };
  if (tvlUsd >= 50_000_000) return { min: 100, max: 200, core: 125, secondary: 40 };
  return { min: 50, max: 125, core: 75, secondary: 25 };
}

function holdWindowFor(ageDays: number | null): { days: number; rationale: string } {
  if (ageDays === null) return { days: 45, rationale: 'listing date is unreported, so span two monthly snapshot windows' };
  if (ageDays >= 450) return { days: 30, rationale: `${ageDays} days without a recorded token suggests mature eligibility checkpoints` };
  if (ageDays >= 180) return { days: 45, rationale: `${ageDays} days live warrants covering at least two consecutive points epochs` };
  return { days: 60, rationale: `early ${ageDays}-day cohort rewards sustained retention through initial TVL ramp` };
}

function formatStepString(phase: string, action: string, cost: string, time: string): string {
  const cleanAction = action.trim().replace(/\.+$/, '');
  let out = `[${phase}] ${cleanAction}. Cost: ${cost}. Time: ${time}.`;
  if (out.length > 595) out = `${out.slice(0, 591)}...`;
  if (out.length < 24) out = `${out} Verify on-chain receipt before exiting.`;
  return out;
}

function makeStep(phase: string, action: string, cost: string, time: string): StructuredStep {
  const cleanAction = `${action.trim().replace(/\.+$/, '')}.`;
  return {
    phase,
    action: cleanAction,
    cost,
    time,
    text: formatStepString(phase, cleanAction, cost, time),
  };
}

function coreActionFor(p: RawProtocol, cat: string, primary: string, coreUsd: number, cp: ChainProfile): StructuredStep {
  const c = cat.toLowerCase();
  const n = p.name;
  if (c.includes('risk curator') || c.includes('allocator') || c.includes('liquidity manager')) {
    return makeStep(
      'Deposit',
      `Deposit $${coreUsd} USDC or native blue-chip collateral into ${n}'s flagship curated vault on ${primary}, confirm receipt vault shares in wallet, and verify whether receipt tokens earn boosted points`,
      `$${coreUsd} principal + ${cp.txGas} approve/deposit gas`,
      '10-15 min',
    );
  }
  if (c.includes('dex')) {
    return makeStep(
      'Swap & LP',
      `Execute two organic spot swaps ($${Math.round(coreUsd * 0.4)} each) on ${n} on ${primary}, then provide $${coreUsd} in a major stable or native liquidity pool with a sensible fee range`,
      `$${coreUsd} LP capital + 0.05%-0.30% swap fees + ${cp.txGas} gas`,
      '15-20 min',
    );
  }
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('options')) {
    return makeStep(
      'Margin & Volume',
      `Deposit $${coreUsd} USDC as cross-margin on ${n} (${primary}) and run low-leverage (1x-2x) maker limit orders on BTC/ETH pairs to generate qualifying open interest and volume without liquidation risk`,
      `$${coreUsd} margin + 0.02%-0.05% maker/taker fees + ${cp.txGas} gas`,
      '15-25 min',
    );
  }
  if (c.includes('lend') || c.includes('collateral market')) {
    return makeStep(
      'Supply & Borrow',
      `Supply $${coreUsd} USDC or blue-chip collateral into ${n} on ${primary} and optionally borrow 25%-30% LTV against it while keeping health factor strictly above 2.0`,
      `$${coreUsd} collateral + net borrow spread + ${cp.txGas} gas`,
      '12-18 min',
    );
  }
  if (c.includes('rwa')) {
    return makeStep(
      'Mint RWA',
      `Complete ${n}'s wallet eligibility check on ${primary}, mint or subscribe $${coreUsd} of its yield-bearing RWA instrument, and keep the position unstaked or in the approved rewards pool`,
      `$${coreUsd} subscription + 0%-0.10% mint fee + ${cp.txGas} gas`,
      '15-30 min (plus KYC if required)',
    );
  }
  if (c.includes('cdp') || c.includes('stablecoin')) {
    return makeStep(
      'Mint & Pool',
      `Lock $${Math.round(coreUsd * 1.4)} of blue-chip collateral on ${n} (${primary}) to mint ~$${coreUsd} of the protocol stablecoin (healthy >160% collateral ratio), then stake it in the stability or yield pool`,
      `$${Math.round(coreUsd * 1.4)} collateral + mint fee + ${cp.txGas} gas`,
      '15-20 min',
    );
  }
  if (c.includes('basis trading')) {
    return makeStep(
      'Stake Synthetic',
      `Mint or swap into $${coreUsd} of ${n}'s delta-neutral yield asset on ${primary} and stake it into the active reward tranche while noting any unstaking cooldown window`,
      `$${coreUsd} principal + 0.05%-0.15% slippage + ${cp.txGas} gas`,
      '10-15 min',
    );
  }
  if (c.includes('restak') || c.includes('staking pool') || c.includes('anchor btc') || c.includes('decentralized btc')) {
    return makeStep(
      'Delegate Stake',
      `Deposit $${coreUsd} of the accepted base or BTC-pegged asset into ${n} on ${primary} and delegate to an active curated operator set rather than leaving funds idle`,
      `$${coreUsd} principal + ${cp.txGas} gas`,
      '12-18 min',
    );
  }
  if (c.includes('prediction')) {
    return makeStep(
      'Market Liquidity',
      `Fund $${coreUsd} USDC on ${n} (${primary}) and place balanced limit orders across two high-volume markets with tight spreads to earn maker liquidity and volume credit`,
      `$${coreUsd} working capital + market spread + ${cp.txGas} gas`,
      '15-20 min',
    );
  }
  if (c.includes('payment') || c.includes('card')) {
    return makeStep(
      'Payment Flow',
      `Load $${coreUsd} on ${n} (${primary}) and execute recurring real payment channels or settlement transfers across distinct counterparties rather than single self-transfers`,
      `$${coreUsd} working balance + ${cp.txGas} settlement fee`,
      '15-20 min',
    );
  }
  if (c.includes('chain')) {
    return makeStep(
      'Ecosystem Activity',
      `Bridge $${coreUsd} onto ${n}'s native network (${primary}), interact with two core native apps (swap + liquidity/stake), and maintain non-zero native gas balance`,
      `$${coreUsd} capital + ${cp.txGas} native gas`,
      '20-30 min',
    );
  }
  if (c.includes('insurance') || c.includes('governance')) {
    return makeStep(
      'Protocol Participation',
      `Commit $${coreUsd} into ${n}'s active underwriting or governance-incentive pool on ${primary} and participate in one live epoch vote or cover term`,
      `$${coreUsd} principal + ${cp.txGas} gas`,
      '15-20 min',
    );
  }
  return makeStep(
    'Core Yield Vault',
    `Deposit $${coreUsd} USDC or major yield-bearing collateral into ${n}'s flagship ${cat.toLowerCase()} strategy on ${primary} and confirm active points or share accrual`,
    `$${coreUsd} principal + ${cp.txGas} approve/deposit gas`,
    '10-15 min',
  );
}

function depthStepFor(
  p: RawProtocol,
  cat: string,
  primary: string,
  secondary: string | null,
  secUsd: number,
  primaryProfile: ChainProfile,
): StructuredStep {
  if (secondary !== null) {
    const secProfile = getChainProfile(secondary);
    return makeStep(
      'Multi-Chain Depth',
      `Deploy a secondary $${secUsd} slice on ${p.name}'s ${secondary} deployment (via ${secProfile.bridgeRoute}) so the wallet registers across both ${primary} and ${secondary} for multi-chain snapshots`,
      `$${secUsd} secondary principal + ${secProfile.txGas} gas on ${secondary}`,
      `10-15 min (${secProfile.bridgeTime} bridge)`,
    );
  }
  const c = cat.toLowerCase();
  if (c.includes('dex') || c.includes('derivative')) {
    return makeStep(
      'Volume Breadth',
      `Spread activity across at least two distinct pairs or vaults on ${p.name} (${primary}) and claim or compound accrued fees once every two weeks to log non-Sybil contract diversity`,
      `${primaryProfile.txGas} per interaction`,
      '10 min bi-weekly',
    );
  }
  if (c.includes('lend') || c.includes('cdp')) {
    return makeStep(
      'Credit Hygiene',
      `Perform one small borrow-and-repay cycle ($${secUsd}) on ${p.name} (${primary}) after 7 days to record both lender and borrower contract interactions while keeping LTV conservative`,
      `$0.50-$2.00 interest + ${primaryProfile.txGas} gas`,
      '10 min',
    );
  }
  return makeStep(
    'Secondary Touchpoint',
    `Interact with a second pool, vault, or governance module inside ${p.name} on ${primary} using $${secUsd} so on-chain scoring sees multi-contract usage rather than a single deposit`,
    `$${secUsd} rebalanced slice + ${primaryProfile.txGas} gas`,
    '10-12 min',
  );
}

function cadenceStepFor(p: RawProtocol, primary: string, cp: ChainProfile): StructuredStep {
  const chg = p.change_7d;
  if (chg !== null && chg >= 10) {
    return makeStep(
      'Momentum Cadence',
      `TVL jumped +${chg.toFixed(1)}% in 7d, raising points dilution on ${p.name}; execute one qualifying top-up, rebalance, or fee harvest weekly on ${primary} to protect epoch rank`,
      `${cp.weeklyGas} weekly gas`,
      '8-10 min / week',
    );
  }
  if (chg !== null && chg <= -5) {
    return makeStep(
      'Contrarian Cadence',
      `TVL fell ${chg.toFixed(1)}% in 7d on ${p.name}, which increases per-dollar share for sticky depositors; check pool withdrawal liquidity first, then log one bi-weekly compound on ${primary}`,
      `${cp.weeklyGas} bi-weekly gas`,
      '10 min every 2 weeks',
    );
  }
  return makeStep(
    'Weekly Cadence',
    `Maintain steady organic footprint on ${p.name} (${primary}) with one scheduled transaction per week (small top-up, yield harvest, or LP range adjustment) across distinct UTC weeks`,
    `${cp.weeklyGas} weekly gas`,
    '8-10 min / week',
  );
}

export function buildFarmPlan(p: RawProtocol, ageDays: number | null): FarmPlanMeta {
  const cat = p.category ?? 'DeFi';
  const { primary, secondary } = selectPrimaryChains(p.chains);
  const cp = getChainProfile(primary);
  const cap = capitalBandFor(p.tvl_usd);
  const hold = holdWindowFor(ageDays);

  const steps: StructuredStep[] = [
    makeStep(
      'Wallet & Bridge',
      `Isolate a dedicated EVM/native farm wallet and fund $${cap.min}-$${cap.max} plus ${cp.gasToken} gas onto ${primary} via ${cp.bridgeRoute}`,
      `${cp.txGas} funding gas (keep $10+ ${cp.gasToken} buffer)`,
      `${cp.bridgeTime} funding`,
    ),
    coreActionFor(p, cat, primary, cap.core, cp),
    depthStepFor(p, cat, primary, secondary, cap.secondary, cp),
    cadenceStepFor(p, primary, cp),
    makeStep(
      'Hold Window',
      `Hold the ${p.name} position on ${primary} uninterrupted for at least ${hold.days} days (${hold.rationale}) and avoid full withdrawals right before epoch cutoffs`,
      `$${cap.core} locked capital (opportunity cost only)`,
      `${hold.days} days`,
    ),
    makeStep(
      'Verify & Unwind',
      `Check ${p.name}'s official points or eligibility portal before unwinding, log tx hashes for tax/basis records, and verify unstaking cooldowns on ${primary} before closing`,
      `$0 to verify; ${cp.txGas} unwind/claim gas`,
      '10-15 min at exit',
    ),
  ];

  return {
    capital_min_usd: cap.min,
    capital_max_usd: cap.max,
    est_gas_usd: `$${cp.gasBudgetLow}-$${cp.gasBudgetHigh} total est.`,
    hold_days: hold.days,
    primary_chain: primary,
    secondary_chain: secondary,
    steps,
  };
}

export function generateRadar(snapshot: SnapshotDoc): { board: RankedBoardRow[]; payload: RadarPayload } {
  const watchlistSet = new Set<string>(snapshot.watchlist);
  const bySlug = new Map<string, RawProtocol>(snapshot.protocols.map((p) => [p.slug, p]));
  const { params, categoryMap, liveBenchmarks } = calibrateFromSnapshot(snapshot);

  const selected = new Map<string, { protocol: RawProtocol; cohort: 'watchlist' | 'early' }>();

  // 1. Always guarantee 100% coverage of the snapshot's watchlist.
  for (const slug of snapshot.watchlist) {
    const proto = bySlug.get(slug);
    if (proto !== undefined) {
      selected.set(slug, { protocol: proto, cohort: 'watchlist' });
    }
  }

  // 2. Add clean pre-token early protocols below the watchlist floor (excluding CEX, bridges, LST/LRT, versioned/wrapped).
  for (const proto of snapshot.protocols) {
    if (selected.has(proto.slug)) continue;
    if (isCleanEarlyCandidate(proto, snapshot.floor_usd)) {
      selected.set(proto.slug, { protocol: proto, cohort: 'early' });
    }
  }

  const allPreTokenCount = snapshot.protocols.filter((p) => recordsNoToken(p)).length;
  const excludedPreTokenCount = Math.max(0, allPreTokenCount - selected.size);

  const scored = [...selected.values()].map(({ protocol, cohort }) => {
    const res = scoreProtocol(protocol, snapshot.as_of, snapshot.floor_usd, params, categoryMap, cohort === 'watchlist');
    const farmPlan = buildFarmPlan(protocol, res.factors.age_days);
    return { protocol, cohort, ...res, farmPlan };
  });

  scored.sort((a, b) => b.implied - a.implied || compareText(a.protocol.slug, b.protocol.slug));

  const board: RankedBoardRow[] = [];
  const dashRows: DashboardRow[] = [];

  let totalTvl = 0;
  let totalImplied = 0;
  let wlCovered = 0;
  let earlyTotal = 0;

  for (let i = 0; i < scored.length; i++) {
    const item = scored[i]!;
    const rank = i + 1;
    const cat = item.protocol.category ?? 'Uncategorized';
    totalTvl += item.protocol.tvl_usd;
    totalImplied += item.implied;
    if (item.cohort === 'watchlist') wlCovered += 1;
    else earlyTotal += 1;

    board.push({
      rank,
      slug: item.protocol.slug,
      name: item.protocol.name,
      cohort: item.cohort,
      token_status: 'no-token-recorded',
      category: cat,
      chains: [...item.protocol.chains],
      tvl_usd: item.protocol.tvl_usd,
      change_7d: item.protocol.change_7d,
      listed_at: item.protocol.listed_at,
      age_days: item.factors.age_days,
      implied_value_usd: item.implied,
      launch_signal: item.launchSignal,
      factors: item.factors,
      farm_steps: item.farmPlan.steps.map((st) => st.text),
    });

    dashRows.push({
      rank,
      slug: item.protocol.slug,
      name: item.protocol.name,
      cohort: item.cohort,
      category: cat,
      chains: [...item.protocol.chains],
      tvl_usd: item.protocol.tvl_usd,
      change_7d: item.protocol.change_7d,
      listed_at: item.protocol.listed_at,
      age_days: item.factors.age_days,
      implied_value_usd: item.implied,
      launch_signal: item.launchSignal,
      factors: item.factors,
      farm_plan: item.farmPlan,
    });
  }

  // Keep category benchmarks for categories actually represented on the board or with >= 3 live comps.
  const usedCats = new Set(dashRows.map((r) => r.category));
  const categoryBenchmarks = [...categoryMap.values()]
    .filter((b) => usedCats.has(b.category) || b.live_count >= 3)
    .sort((a, b) => b.applied_multiplier - a.applied_multiplier || compareText(a.category, b.category));

  const liveAllCount = snapshot.protocols.filter((p) => !recordsNoToken(p) && p.category !== 'CEX').length;

  const payload: RadarPayload = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    snapshot_total: snapshot.protocols.length,
    watchlist_total: watchlistSet.size,
    watchlist_covered: wlCovered,
    early_total: earlyTotal,
    excluded_pre_token_total: excludedPreTokenCount,
    live_total: liveAllCount,
    total_pre_token_tvl_usd: totalTvl,
    total_implied_value_usd: totalImplied,
    params,
    category_benchmarks: categoryBenchmarks,
    rows: dashRows,
    live: liveBenchmarks,
  };

  return { board, payload };
}

export function validateBoard(board: RankedBoardRow[], snapshot: SnapshotDoc): string | null {
  if (board.length < 100 || board.length > 4000) {
    return `board row count ${board.length} outside [100, 4000]`;
  }
  const snapshotSlugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seenSlugs = new Set<string>();
  const seenRanks = new Set<number>();

  for (let i = 0; i < board.length; i++) {
    const row = board[i]!;
    if (!snapshotSlugs.has(row.slug)) return `unknown slug ${row.slug}`;
    if (seenSlugs.has(row.slug)) return `duplicate slug ${row.slug}`;
    seenSlugs.add(row.slug);

    if (row.name.trim().length === 0) return `empty name for ${row.slug}`;
    if (!Number.isSafeInteger(row.rank) || row.rank < 1 || row.rank > board.length) {
      return `invalid rank ${row.rank} for ${row.slug}`;
    }
    if (seenRanks.has(row.rank)) return `duplicate rank ${row.rank}`;
    seenRanks.add(row.rank);
    if (row.rank !== i + 1) return `expected rank ${i + 1}, got ${row.rank}`;

    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd <= 0 || row.implied_value_usd > MAX_IMPLIED_USD) {
      return `invalid implied_value_usd ${row.implied_value_usd} for ${row.slug}`;
    }
    if (i > 0 && row.implied_value_usd > board[i - 1]!.implied_value_usd) {
      return `non-monotonic implied_value_usd at rank ${row.rank}`;
    }
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `invalid farm_steps count ${row.farm_steps.length} for ${row.slug}`;
    }
    for (const step of row.farm_steps) {
      const trimmed = step.trim();
      if (trimmed.length < 20 || trimmed.length > 600) {
        return `farm step length ${trimmed.length} outside [20, 600] for ${row.slug}`;
      }
    }
  }

  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return 'all rows share identical implied_value_usd';
  }

  const missingWatchlist = snapshot.watchlist.filter((s) => !seenSlugs.has(s));
  if (missingWatchlist.length > 0) {
    return `missing ${missingWatchlist.length} watchlist slugs: ${missingWatchlist.slice(0, 5).join(', ')}`;
  }

  const watchlistSet = new Set(snapshot.watchlist);
  const outsideWatchlist = board.filter((r) => !watchlistSet.has(r.slug)).length;
  if (outsideWatchlist < 60) {
    return `only ${outsideWatchlist} rows outside watchlist (need >= 60)`;
  }

  return null;
}

export function serializeDataScript(payload: RadarPayload): string {
  return `window.RADAR_DATA = ${JSON.stringify(payload)};\n`;
}
