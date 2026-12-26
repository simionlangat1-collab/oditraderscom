export type MatchesTick = { quote: number; epoch: number; digit: number };
export type VolatilityMarket = { symbol: string; display_name: string };
export type DigitAnalysis = {
    digit: number;
    trainingCount: number;
    trainingRate: number;
    recentRate: number;
    priorRate: number;
    momentum: number;
    validationCount: number;
    validationRate: number;
    validationLowerBound: number;
    adjustedPValue: number;
    breakEvenProbability: number | null;
    askPrice: number | null;
    payout: number | null;
};
export type MarketAnalysis = {
    symbol: string;
    displayName: string;
    tickCount: number;
    candidate: DigitAnalysis;
    qualified: boolean;
    score: number;
    reason: string;
};

const TRAINING_RATIO = 0.7;
const BASELINE = 0.1;
const MIN_TICKS = 500;
const MIN_VALIDATION_MATCHES = 35;
const NORMAL_Z = 1.96;

export const isVolatilityMarket = (item: any): boolean => {
    const name = String(item?.display_name || '');
    const symbol = String(item?.symbol || '');
    const market = String(item?.market || '').toLowerCase();
    return /^Volatility\\b/i.test(name) &&
        (!market || market.includes('synthetic')) &&
        Boolean(symbol);
};

export const sortVolatilityMarkets = (items: any[]): VolatilityMarket[] =>
    (items || [])
        .filter(isVolatilityMarket)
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
    const p = successes / total;
    const z2 = z * z;
    const denominator = 1 + z2 / total;
    const centre = p + z2 / (2 * total);
    const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total);
    return Math.max(0, (centre - margin) / denominator);
};

const logCombination = (n: number, k: number): number => {
    if (k < 0 || k > n) return Number.NEGATIVE_INFINITY;
    let value = 0;
    for (let i = 1; i <= k; i += 1) value += Math.log(n - k + i) - Math.log(i);
    return value;
};

const binomialUpperTail = (successes: number, total: number, probability = BASELINE): number => {
    if (successes <= 0) return 1;
    let tail = 0;
    for (let k = successes; k <= total; k += 1) {
        const logProbability = logCombination(total, k) +
            k * Math.log(probability) + (total - k) * Math.log(1 - probability);
        tail += Math.exp(logProbability);
    }
    return Math.min(1, tail);
};

export const analyzeMarketTicks = (
    market: VolatilityMarket,
    ticks: MatchesTick[],
    totalComparisons: number,
    breakEvenProbability: number | null = null,
    askPrice: number | null = null,
    payout: number | null = null
): MarketAnalysis | null => {
    const validTicks = ticks.filter(tick => Number.isInteger(tick.digit) && tick.digit >= 0 && tick.digit <= 9);
    if (validTicks.length < MIN_TICKS) return null;

    const splitIndex = Math.floor(validTicks.length * TRAINING_RATIO);
    const training = validTicks.slice(0, splitIndex);
    const validation = validTicks.slice(splitIndex);
    if (!validation.length) return null;

    const trainingCounts = countDigits(training);
    const validationCounts = countDigits(validation);
    const recent = training.slice(-Math.min(100, training.length));
    const prior = training.slice(-Math.min(400, training.length), -Math.min(100, training.length));
    const recentCounts = countDigits(recent);
    const priorCounts = countDigits(prior);

    const candidates = Array.from({ length: 10 }, (_, digit) => {
        const trainingRate = trainingCounts[digit] / training.length;
        const recentRate = recent.length ? recentCounts[digit] / recent.length : 0;
        const priorRate = prior.length ? priorCounts[digit] / prior.length : BASELINE;
        const momentum = recentRate - priorRate;
        // Select on the training segment only. Validation ticks never influence digit selection.
        const selectionScore = (trainingRate - BASELINE) + momentum * 0.35;
        return { digit, trainingCount: trainingCounts[digit], trainingRate, recentRate, priorRate, momentum, selectionScore };
    }).sort((a, b) => b.selectionScore - a.selectionScore);

    const selected = candidates[0];
    const validationCount = validationCounts[selected.digit];
    const validationRate = validationCount / validation.length;
    const validationLowerBound = wilsonLowerBound(validationCount, validation.length);
    const benchmark = breakEvenProbability && breakEvenProbability > 0 && breakEvenProbability < 1
        ? breakEvenProbability
        : BASELINE;
    const rawPValue = binomialUpperTail(validationCount, validation.length, benchmark);
    const adjustedPValue = Math.min(1, rawPValue * Math.max(1, totalComparisons));
    const quoteVerified = askPrice !== null && payout !== null && askPrice > 0 && payout > askPrice;
    const qualified = quoteVerified &&
        validationCount >= MIN_VALIDATION_MATCHES &&
        validationRate > benchmark &&
        validationLowerBound > benchmark &&
        adjustedPValue < 0.05;

    const score = Math.max(0, (validationLowerBound - benchmark) * 1000) +
        Math.max(0, selected.momentum * 100) * 0.15;
    const reason = qualified
        ? 'Out-of-sample match rate cleared the live contract break-even and multiple-comparison quality gates.'
        : !quoteVerified
            ? 'A live DIGITMATCH price quote was unavailable; economic edge cannot be verified.'
            : 'Insufficient independent evidence to beat the live contract break-even after statistical correction.';

    return {
        symbol: market.symbol,
        displayName: market.display_name,
        tickCount: validTicks.length,
        candidate: {
            digit: selected.digit,
            trainingCount: selected.trainingCount,
            trainingRate: selected.trainingRate,
            recentRate: selected.recentRate,
            priorRate: selected.priorRate,
            momentum: selected.momentum,
            validationCount,
            validationRate,
            validationLowerBound,
            adjustedPValue,
            breakEvenProbability: quoteVerified ? askPrice / payout : null,
            askPrice: quoteVerified ? askPrice : null,
            payout: quoteVerified ? payout : null,
        },
        qualified,
        score,
        reason,
    };
};

export const rankMarketAnalyses = (analyses: MarketAnalysis[]): MarketAnalysis[] =>
    [...analyses].sort((a, b) =>
        Number(b.qualified) - Number(a.qualified) ||
        b.score - a.score ||
        b.candidate.validationRate - a.candidate.validationRate
    );
