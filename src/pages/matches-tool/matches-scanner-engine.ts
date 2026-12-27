export type MatchesTick = { quote: number; epoch: number; digit: number };
export type VolatilityMarket = { symbol: string; display_name: string };
export type DigitAnalysis = {
    digit: number; trainingCount: number; trainingRate: number; recentRate: number; priorRate: number;
    momentum: number; validationCount: number; validationRate: number; validationLowerBound: number;
    adjustedPValue: number; breakEvenProbability: number | null; askPrice: number | null; payout: number | null;
};
export type MarketAnalysis = {
    symbol: string; displayName: string; tickCount: number; candidate: DigitAnalysis;
    qualified: boolean; score: number; reason: string;
};

const TRAINING_RATIO = 0.6;
const BASELINE = 0.1;
export const MIN_TICKS = 2500;
export const MIN_VALIDATION_MATCHES = 80;
const NORMAL_Z = 1.96;

export const isVolatilityMarket = (item: any): boolean => {
    const name = String(item?.display_name || '');
    const symbol = String(item?.symbol || '');
    const market = String(item?.market || '').toLowerCase();
    return /^Volatility\\b/i.test(name) && (!market || market.includes('synthetic')) && Boolean(symbol);
};

export const sortVolatilityMarkets = (items: any[]): VolatilityMarket[] =>
    (items || []).filter(isVolatilityMarket)
        .map(item => ({ symbol: String(item.symbol), display_name: String(item.display_name || item.symbol) }))
        .sort((a, b) => a.display_name.localeCompare(b.display_name, undefined, { numeric: true, sensitivity: 'base' }));

export const getLastDigit = (quote: number | string, precision?: number): number => {
    const numericQuote = Number(quote);
    if (!Number.isFinite(numericQuote)) return -1;
    const quoteText = Number.isFinite(precision) ? numericQuote.toFixed(Number(precision)) : String(quote);
    const digits = quoteText.replace(/\\D/g, '');
    return digits.length ? Number(digits[digits.length - 1]) : -1;
};

const countDigits = (ticks: MatchesTick[]) => {
    const counts = Array(10).fill(0);
    ticks.forEach(tick => {
        if (Number.isInteger(tick.digit) && tick.digit >= 0 && tick.digit <= 9) counts[tick.digit] += 1;
    });
    return counts;
};

const wilsonLowerBound = (successes: number, total: number, z = NORMAL_Z): number => {
    if (!total) return 0;
    const p = successes / total, z2 = z * z;
    const denominator = 1 + z2 / total;
    const centre = p + z2 / (2 * total);
    const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total);
    return Math.max(0, (centre - margin) / denominator);
};

// O(n) upper-tail calculation using the binomial PMF recurrence, avoiding repeated
// O(n) log-combination calculations for every tail term.
const binomialUpperTail = (successes: number, total: number, probability = BASELINE): number => {
    if (successes <= 0) return 1;
    if (successes > total) return 0;
    if (probability <= 0) return 0;
    if (probability >= 1) return 1;
    const k = Math.min(successes, total - successes);
    let logCombination = 0;
    for (let i = 1; i <= k; i += 1) {
        logCombination += Math.log(total - k + i) - Math.log(i);
    }
    const logMass = logCombination + successes * Math.log(probability) +
        (total - successes) * Math.log1p(-probability);
    let mass = Math.exp(logMass);
    let tail = mass;
    for (let x = successes; x < total; x += 1) {
        mass *= ((total - x) / (x + 1)) * (probability / (1 - probability));
        tail += mass;
        if (mass === 0) break;
    }
    return Math.min(1, tail);
};

export const selectTrainingCandidate = (trainingTicks: MatchesTick[]) => {
    const validTraining = trainingTicks.filter(tick => Number.isInteger(tick.digit) && tick.digit >= 0 && tick.digit <= 9);
    if (!validTraining.length) return null;
    const counts = countDigits(validTraining);
    const recent = validTraining.slice(-Math.min(100, validTraining.length));
    const prior = validTraining.slice(-Math.min(400, validTraining.length), -Math.min(100, validTraining.length));
    const recentCounts = countDigits(recent), priorCounts = countDigits(prior);
    return Array.from({ length: 10 }, (_, digit) => {
        const trainingRate = counts[digit] / validTraining.length;
        const recentRate = recent.length ? recentCounts[digit] / recent.length : 0;
        const priorRate = prior.length ? priorCounts[digit] / prior.length : BASELINE;
        const momentum = recentRate - priorRate;
        return { digit, trainingCount: counts[digit], trainingRate, recentRate, priorRate, momentum,
            selectionScore: (trainingRate - BASELINE) + momentum * 0.35 };
    }).sort((a, b) => b.selectionScore - a.selectionScore)[0];
};

export const analyzeMarketSamples = (
    market: VolatilityMarket, trainingTicks: MatchesTick[], validationTicks: MatchesTick[],
    totalComparisons: number, breakEvenProbability: number | null = null,
    askPrice: number | null = null, payout: number | null = null
): MarketAnalysis | null => {
    const training = trainingTicks.filter(t => Number.isInteger(t.digit) && t.digit >= 0 && t.digit <= 9);
    const validation = validationTicks.filter(t => Number.isInteger(t.digit) && t.digit >= 0 && t.digit <= 9);
    if (training.length < MIN_TICKS || !validation.length) return null;
    const selected = selectTrainingCandidate(training);
    if (!selected) return null;
    const validationCount = validation.reduce((count, tick) => count + Number(tick.digit === selected.digit), 0);
    const validationRate = validationCount / validation.length;
    const validationLowerBound = wilsonLowerBound(validationCount, validation.length);
    const benchmark = breakEvenProbability && breakEvenProbability > 0 && breakEvenProbability < 1
        ? breakEvenProbability : BASELINE;
    const rawPValue = binomialUpperTail(validationCount, validation.length, benchmark);
    const adjustedPValue = Math.min(1, rawPValue * Math.max(1, totalComparisons));
    const quoteVerified = askPrice !== null && payout !== null && askPrice > 0 && payout > askPrice;
    const qualified = quoteVerified && validationCount >= MIN_VALIDATION_MATCHES &&
        validationRate > benchmark && validationLowerBound > benchmark && adjustedPValue < 0.05;
    const score = Math.max(0, (validationLowerBound - benchmark) * 1000) +
        Math.max(0, selected.momentum * 100) * 0.15;
    return {
        symbol: market.symbol, displayName: market.display_name,
        tickCount: training.length + validation.length,
        candidate: { digit: selected.digit, trainingCount: selected.trainingCount,
            trainingRate: selected.trainingRate, recentRate: selected.recentRate, priorRate: selected.priorRate,
            momentum: selected.momentum, validationCount, validationRate, validationLowerBound, adjustedPValue,
            breakEvenProbability: quoteVerified ? askPrice / payout : null,
            askPrice: quoteVerified ? askPrice : null, payout: quoteVerified ? payout : null },
        qualified, score,
        reason: qualified
            ? 'Fresh out-of-sample ticks cleared the live contract break-even and statistical quality gates.'
            : !quoteVerified
                ? 'A live DIGITMATCH price quote was unavailable; economic edge cannot be verified.'
                : 'Fresh validation evidence did not clear the live contract break-even and statistical quality gates.',
    };
};

// Backward-compatible helper for tests and historical-only analysis. Production scanning
// uses analyzeMarketSamples with a fixed historical training set and fresh live validation.
export const analyzeMarketTicks = (
    market: VolatilityMarket, ticks: MatchesTick[], totalComparisons: number,
    breakEvenProbability: number | null = null, askPrice: number | null = null, payout: number | null = null
): MarketAnalysis | null => {
    const validTicks = ticks.filter(t => Number.isInteger(t.digit) && t.digit >= 0 && t.digit <= 9);
    if (validTicks.length < MIN_TICKS) return null;
    const split = Math.floor(validTicks.length * TRAINING_RATIO);
    return analyzeMarketSamples(market, validTicks.slice(0, split), validTicks.slice(split),
        totalComparisons, breakEvenProbability, askPrice, payout);
};

export const rankMarketAnalyses = (analyses: MarketAnalysis[]): MarketAnalysis[] =>
    [...analyses].sort((a, b) => Number(b.qualified) - Number(a.qualified) ||
        b.score - a.score || b.candidate.validationRate - a.candidate.validationRate);
