import { assessSafetyEntry, normalizeSafetyTick } from './safety-mode';

const VOLATILITY_NAME = /^Volatility\s+\d+(?:\s*\(\s*1s\s*\))?\s+Index$/i;
const VOLATILITY_SYMBOL = /^(?:R_\d+|1HZ\d+V)$/i;

/**
 * Return every active standard and 1-second Volatility Index.
 * Do not require exchange_is_open to be explicitly present: the active-symbols
 * response can omit that flag, and doing so must never make the Hunter blind.
 * The selected symbol is deliberately not used for sorting or preference.
 */
export const getVolatilityMarketCandidates = activeSymbols => {
    if (!Array.isArray(activeSymbols)) return [];

    return activeSymbols
        .filter(item => {
            const displayName = String(item?.display_name || item?.name || item?.symbol_display_name || '');
            const symbol = String(item?.underlying_symbol || item?.symbol || '');
            const isVolatility = VOLATILITY_NAME.test(displayName) || VOLATILITY_SYMBOL.test(symbol);
            const isSuspended = [true, 1, '1'].includes(item?.is_trading_suspended);
            return Boolean(symbol) && isVolatility && !isSuspended;
        })
        .map(item => {
            const displayName = String(item.display_name || item.name || item.symbol_display_name || '');
            return {
                symbol: item.underlying_symbol || item.symbol,
                displayName,
                market: item.market,
                marketDisplayName: item.market_display_name || item.market,
                submarket: item.submarket,
                submarketDisplayName: item.submarket_display_name || item.submarket,
                family: /\(\s*1s\s*\)/i.test(displayName) ? '1-second' : 'standard',
            };
        });
};

const getMovementActivityScore = ticks => {
    if (!Array.isArray(ticks) || ticks.length < 2) return 0;
    const recent = ticks.slice(-100).map(normalizeSafetyTick).filter(Boolean);
    if (recent.length < 2) return 0;
    const movements = recent.slice(1).filter((tick, index) => {
        const current = Number(tick?.quote);
        const previous = Number(recent[index]?.quote);
        return Number.isFinite(current) && Number.isFinite(previous) && current !== previous;
    });
    return Math.round((movements.length / (recent.length - 1)) * 100);
};

/**
 * Rank every discovered market using data readiness, movement activity and
 * stability. This is a market-data suitability score, never a win prediction.
 */
export const rankVolatilityMarkets = (candidates, tickHistoryBySymbol, nowSeconds = Date.now() / 1000) => {
    if (!Array.isArray(candidates)) return [];

    return candidates
        .map(candidate => {
            const ticks = tickHistoryBySymbol?.[candidate.symbol] || [];
            const assessment = assessSafetyEntry(ticks, nowSeconds);
            const movementActivityScore = getMovementActivityScore(ticks);
            const stabilityScore = Number(assessment.metrics?.stabilityScore) || 0;
            const rankingScore = Math.round(
                assessment.score * 0.65 + movementActivityScore * 0.2 + stabilityScore * 0.15
            );

            const reasonDetail = (() => {
                const metrics = assessment.metrics || {};
                if (assessment.reason === 'insufficient_tick_history') {
                    return `Need at least 30 ticks; received ${metrics.sampleSize || 0}.`;
                }
                if (assessment.reason === 'stale_tick_data') {
                    return `Latest tick is ${Number(metrics.ageSeconds || 0).toFixed(1)}s old (limit 10s).`;
                }
                if (assessment.reason === 'invalid_tick_data') {
                    return 'Tick history contains an invalid quote or timestamp.';
                }
                if (assessment.reason === 'invalid_tick_timestamp') {
                    return 'Latest tick timestamp is invalid or from the future.';
                }
                if (assessment.reason === 'market_data_ready' && rankingScore < 87) {
                    return `Data is ready, but combined suitability is ${rankingScore}/100; entry threshold is 87.`;
                }
                if (assessment.reason === 'market_conditions_need_recheck') {
                    return `Data readiness score ${assessment.score}/100; latest movement/stability still needs recheck.`;
                }
                return assessment.reason;
            })();

            return {
                ...candidate,
                score: rankingScore,
                allowed: assessment.allowed && rankingScore >= 87,
                band: assessment.allowed && rankingScore >= 87 ? 'READY' : 'WAITING',
                reason: assessment.reason,
                reasonDetail,
                metrics: {
                    ...assessment.metrics,
                    movementActivityScore,
                    stabilityScore,
                },
            };
        })
        .sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
};
