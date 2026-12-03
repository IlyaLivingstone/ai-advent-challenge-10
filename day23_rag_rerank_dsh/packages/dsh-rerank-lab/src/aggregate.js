import { INDEX_IDS, VARIANT_IDS } from './state.js';

const HIT_KEYS = Object.freeze([
  'hit_at_1',
  'hit_at_3',
  'hit_at_5',
  'hit_at_post_top_k',
  'coverage_at_1',
  'coverage_at_3',
  'coverage_at_5',
  'coverage_at_post_top_k',
]);

export function round6(value) {
  return Math.round(value * 1e6) / 1e6;
}

function number(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function emptyMetrics() {
  return {
    planned: 0,
    evaluated: 0,
    errors: 0,
    hit_at_1: 0,
    hit_at_3: 0,
    hit_at_5: 0,
    hit_at_post_top_k: 0,
    coverage_at_1: 0,
    coverage_at_3: 0,
    coverage_at_5: 0,
    coverage_at_post_top_k: 0,
    mrr_sum: 0,
    mrr: 0,
    noise_count_total: 0,
    noise_ratio_mean: 0,
    returned_mean: 0,
    filtered_out_mean: 0,
    duration_ms_total: 0,
  };
}

export function emptyAggregate(variant, index, strategy = null, planned = 0) {
  return {
    variant,
    index,
    strategy,
    ...emptyMetrics(),
    planned,
  };
}

export function aggregateKey(variant, index) {
  return `${variant}\u0000${index}`;
}

/** Weighted mean across evaluated items; means-of-means are never merged. */
function weightedMean(baseMean, baseCount, deltaMean, deltaCount) {
  const total = baseCount + deltaCount;
  if (total === 0) return 0;
  return round6(((baseMean * baseCount) + (deltaMean * deltaCount)) / total);
}

export function addAggregate(base, delta) {
  const next = {
    ...base,
    planned: base.planned + number(delta.planned),
    evaluated: base.evaluated + number(delta.evaluated),
    errors: base.errors + number(delta.errors),
    mrr_sum: base.mrr_sum + number(delta.mrr_sum),
    noise_count_total: base.noise_count_total + number(delta.noise_count_total),
    duration_ms_total: base.duration_ms_total + number(delta.duration_ms_total),
  };
  for (const key of HIT_KEYS) {
    next[key] = number(base[key]) + number(delta[key]);
  }
  next.noise_ratio_mean = weightedMean(
    number(base.noise_ratio_mean),
    number(base.evaluated),
    number(delta.noise_ratio_mean),
    number(delta.evaluated),
  );
  next.returned_mean = weightedMean(
    number(base.returned_mean),
    number(base.evaluated),
    number(delta.returned_mean),
    number(delta.evaluated),
  );
  next.filtered_out_mean = weightedMean(
    number(base.filtered_out_mean),
    number(base.evaluated),
    number(delta.filtered_out_mean),
    number(delta.evaluated),
  );
  next.mrr = next.evaluated > 0 ? round6(next.mrr_sum / next.evaluated) : 0;
  if (!next.strategy && delta.strategy) next.strategy = delta.strategy;
  return next;
}

function sortAggregates(aggregates) {
  return [...aggregates].sort((a, b) => {
    const variantDelta = VARIANT_IDS.indexOf(a.variant) - VARIANT_IDS.indexOf(b.variant);
    if (variantDelta !== 0) return variantDelta;
    return INDEX_IDS.indexOf(a.index) - INDEX_IDS.indexOf(b.index);
  });
}

/** Merge batch aggregates by (variant, index), summing mrr_sum exactly. */
export function mergeAggregates(aggregates) {
  if (!Array.isArray(aggregates)) {
    throw new TypeError('aggregates должен быть массивом');
  }
  const map = new Map();
  for (const delta of aggregates) {
    if (!delta || typeof delta !== 'object' || Array.isArray(delta)) {
      throw new TypeError('aggregate должен быть объектом');
    }
    if (!VARIANT_IDS.includes(delta.variant) || !INDEX_IDS.includes(delta.index)) {
      throw new TypeError(`неизвестный aggregate ${String(delta.variant)}/${String(delta.index)}`);
    }
    const key = aggregateKey(delta.variant, delta.index);
    const base = map.get(key)
      ?? emptyAggregate(delta.variant, delta.index, delta.strategy ?? null);
    map.set(key, addAggregate(base, delta));
  }
  return sortAggregates([...map.values()]);
}

/** Find an aggregate or return a zero row for rendering/comparison. */
export function getAggregate(aggregates, variant, index) {
  return aggregates.find((entry) => entry.variant === variant && entry.index === index)
    ?? emptyAggregate(variant, index, null, 0);
}

function compareNumbers(a, b, better) {
  if (a === b) return 0;
  return better === 'higher' ? (a > b ? 1 : -1) : (a < b ? 1 : -1);
}

function formatNumber(value) {
  return Number.isInteger(value) ? String(value) : String(round6(value));
}

/**
 * Lexicographic S1/S2 comparison for one variant (contract §8.3):
 * hit@postK, coverage@postK, MRR (1e-9 tolerance), lower noise, fewer errors,
 * then deterministic s1 tie-break.
 */
export function compareVariant(aggregates, variant) {
  const s1 = getAggregate(aggregates, variant, 's1');
  const s2 = getAggregate(aggregates, variant, 's2');

  let order = compareNumbers(s1.hit_at_post_top_k, s2.hit_at_post_top_k, 'higher');
  if (order !== 0) {
    return {
      winner: order > 0 ? 's1' : 's2',
      reason: `hit ${formatNumber(s1.hit_at_post_top_k)} vs ${formatNumber(s2.hit_at_post_top_k)}`,
    };
  }

  order = compareNumbers(s1.coverage_at_post_top_k, s2.coverage_at_post_top_k, 'higher');
  if (order !== 0) {
    return {
      winner: order > 0 ? 's1' : 's2',
      reason: `coverage ${formatNumber(s1.coverage_at_post_top_k)} vs ${formatNumber(s2.coverage_at_post_top_k)}`,
    };
  }

  const mrrDelta = round6(s1.mrr - s2.mrr);
  if (Math.abs(mrrDelta) > 1e-9) {
    return {
      winner: mrrDelta > 0 ? 's1' : 's2',
      reason: `mrr ${round6(s1.mrr)} vs ${round6(s2.mrr)}`,
    };
  }

  order = compareNumbers(s1.noise_ratio_mean, s2.noise_ratio_mean, 'lower');
  if (order !== 0) {
    return {
      winner: order > 0 ? 's1' : 's2',
      reason: `noise ${round6(s1.noise_ratio_mean)} vs ${round6(s2.noise_ratio_mean)}`,
    };
  }

  order = compareNumbers(s1.errors, s2.errors, 'lower');
  if (order !== 0) {
    return {
      winner: order > 0 ? 's1' : 's2',
      reason: `errors ${formatNumber(s1.errors)} vs ${formatNumber(s2.errors)}`,
    };
  }

  return { winner: 's1', reason: 'tie-break s1' };
}

function totals(aggregates, variantList, index) {
  let hit = 0;
  let coverage = 0;
  let mrrSum = 0;
  let noise = 0;
  for (const variant of variantList) {
    const entry = getAggregate(aggregates, variant, index);
    hit += entry.hit_at_post_top_k;
    coverage += entry.coverage_at_post_top_k;
    mrrSum += entry.mrr_sum;
    noise += entry.noise_count_total;
  }
  return { hit, coverage, mrrSum: round6(mrrSum), noise };
}

function compareOverall(aggregates, variantList) {
  let order = compareNumbers(
    totals(aggregates, variantList, 's1').hit,
    totals(aggregates, variantList, 's2').hit,
    'higher',
  );
  if (order !== 0) return { index: order > 0 ? 's1' : 's2', metric: 'hit' };

  order = compareNumbers(
    totals(aggregates, variantList, 's1').coverage,
    totals(aggregates, variantList, 's2').coverage,
    'higher',
  );
  if (order !== 0) return { index: order > 0 ? 's1' : 's2', metric: 'coverage' };

  const s1Mrr = totals(aggregates, variantList, 's1').mrrSum;
  const s2Mrr = totals(aggregates, variantList, 's2').mrrSum;
  if (Math.abs(round6(s1Mrr - s2Mrr)) > 1e-9) {
    return { index: s1Mrr > s2Mrr ? 's1' : 's2', metric: 'mrr_sum' };
  }

  order = compareNumbers(
    totals(aggregates, variantList, 's1').noise,
    totals(aggregates, variantList, 's2').noise,
    'lower',
  );
  if (order !== 0) return { index: order > 0 ? 's1' : 's2', metric: 'noise' };

  return { index: 's1', metric: 'tie-break' };
}

/**
 * Compute per-variant and overall chunking-strategy winners. `variants` and
 * `indexes` come from the run config, so one-index runs report "only <id>".
 */
export function computeWinner(aggregates, { indexes, variants }) {
  if (!Array.isArray(indexes) || indexes.length === 0) {
    throw new Error('computeWinner: indexes обязательны');
  }
  if (!Array.isArray(variants) || variants.length === 0) {
    throw new Error('computeWinner: variants обязательны');
  }

  if (indexes.length === 1) {
    const only = indexes[0];
    const byVariant = {};
    for (const variant of variants) {
      byVariant[variant] = { winner: only, reason: `only ${only} selected` };
    }
    const wins = { s1: 0, s2: 0 };
    wins[only] = variants.length;
    return {
      by_variant: byVariant,
      overall: only,
      wins,
      reason: `only ${only} selected`,
    };
  }

  const byVariant = {};
  const wins = { s1: 0, s2: 0 };
  for (const variant of variants) {
    const result = compareVariant(aggregates, variant);
    byVariant[variant] = result;
    wins[result.winner] += 1;
  }

  let overall;
  let reason;
  if (wins.s1 !== wins.s2) {
    overall = wins.s1 > wins.s2 ? 's1' : 's2';
    reason = `${overall} wins ${wins[overall]} of ${variants.length} variant comparisons`;
  } else {
    const tieBreak = compareOverall(aggregates, variants);
    overall = tieBreak.index;
    reason = tieBreak.metric === 'tie-break'
      ? `tie-break ${overall}`
      : `${overall} wins aggregate tie-break (${tieBreak.metric})`;
  }

  return { by_variant: byVariant, overall, wins, reason };
}
