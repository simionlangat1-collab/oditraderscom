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
 * Build valid Over/Under entries and pair every entry with a recovery digit
 * from that contract's winning side. Recovery digits intentionally stay in
 * the supported 1–8 range used by ODI Traders' recovery controls.
 *
 * When recovering after a loss, the previous recovery digit becomes the next
 * contract barrier; a fresh recovery digit is then selected from the new
 * contract's winning side.
 */
export const getSafetyContractChoices = (ticks, pipSize = 2, recoveryBarrier = null) => {
    const recentDigits = (Array.isArray(ticks) ? ticks.slice(-100) : [])
        .map(tick => {
            const quote = Number(tick?.quote);
            if (!Number.isFinite(quote)) return null;
            const digit = Number(quote.toFixed(pipSize).slice(-1));
            return Number.isInteger(digit) && digit >= 0 && digit <= 9 ? digit : null;
        })
        .filter(digit => digit !== null);

    if (!recentDigits.length) return [];

    const counts = Array(10).fill(0);
    recentDigits.forEach(digit => {
        if (digit >= 1 && digit <= 8) counts[digit] += 1;
    });

    const isRecovery = Number.isInteger(Number(recoveryBarrier)) &&
        Number(recoveryBarrier) >= 1 && Number(recoveryBarrier) <= 8;
    const barriers = isRecovery ? [Number(recoveryBarrier)] : [1, 2, 3, 4, 5, 6, 7, 8];
    const choices = [];

    barriers.forEach(barrier => {
        ['DIGITOVER', 'DIGITUNDER'].forEach(contractType => {
            // These edge barriers have no valid recovery digit in the agreed
            // 1–8 recovery range, so never offer them to the autonomous selector.
            if (
                (contractType === 'DIGITOVER' && barrier === 8) ||
                (contractType === 'DIGITUNDER' && barrier === 1)
            ) return;

            const recoveryCandidates = Array.from({ length: 8 }, (_, index) => index + 1).filter(digit =>
                contractType === 'DIGITOVER' ? digit > barrier : digit < barrier
            );
            if (!recoveryCandidates.length) return;

            const recoveryDigit = recoveryCandidates.reduce((best, digit) =>
                counts[digit] < counts[best] ? digit : best
            , recoveryCandidates[0]);
            const hits = recentDigits.filter(digit =>
                contractType === 'DIGITOVER' ? digit > barrier : digit < barrier
            ).length;

            choices.push({
                contractType,
                barrier,
                recoveryDigit,
                hitRate: hits / recentDigits.length,
                recoveryDigitFrequency: counts[recoveryDigit],
            });
        });
    });

    return choices.sort((a, b) =>
        Math.abs(a.hitRate - 0.5) - Math.abs(b.hitRate - 0.5) ||
        a.recoveryDigitFrequency - b.recoveryDigitFrequency ||
        a.barrier - b.barrier ||
        a.contractType.localeCompare(b.contractType)
    );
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
