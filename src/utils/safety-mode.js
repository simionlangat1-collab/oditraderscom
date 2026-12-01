/**
 * Safety Mode protects the purchase boundary using market-data readiness.
 * The score measures data freshness/continuity, not the probability of a win.
 */
const STORAGE_KEY = 'oditraders:safety-mode';
const CHANGE_EVENT = 'odt-safety-mode-change';
const MIN_TICK_SAMPLE = 30;
const MAX_TICK_AGE_SECONDS = 10;
const SAMPLE_WINDOW = 100;

const readStoredMode = () => {
    if (typeof window === 'undefined') return false;
    try {
        return window.localStorage.getItem(STORAGE_KEY) === 'true';
    } catch {
        return false;
    }
};

let safetyModeEnabled = readStoredMode();
let safetyMarketState = {
    enabled: safetyModeEnabled,
    ready: false,
    symbol: null,
    market: null,
    score: 0,
};
const safetyMarketWaiters = new Set();

export const getSafetyModeEnabled = () => safetyModeEnabled;

export const getSafetyMarketState = () => ({ ...safetyMarketState });

export const setSafetyMarketState = state => {
    safetyMarketState = {
        ...safetyMarketState,
        ...state,
        enabled: state?.enabled !== undefined ? Boolean(state.enabled) : safetyModeEnabled,
        ready: Boolean(state?.ready),
    };

    if (safetyMarketState.ready || !safetyMarketState.enabled) {
        safetyMarketWaiters.forEach(resolve => resolve({ ...safetyMarketState }));
        safetyMarketWaiters.clear();
    }

    return { ...safetyMarketState };
};

export const waitForSafetyMarket = (timeoutMs = 300000) => {
    if (!safetyModeEnabled || safetyMarketState.ready) {
        return Promise.resolve({ ...safetyMarketState, enabled: safetyModeEnabled });
    }

    return new Promise(resolve => {
        let timer;
        const finish = state => {
            if (timer) clearTimeout(timer);
            safetyMarketWaiters.delete(finish);
            resolve(state);
        };

        safetyMarketWaiters.add(finish);
        timer = setTimeout(
            () =>
                finish({
                    ...safetyMarketState,
                    enabled: safetyModeEnabled,
                    ready: false,
                }),
            timeoutMs
        );
    });
};

export const setSafetyModeEnabled = enabled => {
    safetyModeEnabled = Boolean(enabled);
    if (!safetyModeEnabled) {
        setSafetyMarketState({ enabled: false, ready: false, symbol: null, market: null, score: 0 });
    } else {
        setSafetyMarketState({ enabled: true, ready: false, symbol: null, market: null, score: 0 });
    }

    if (typeof window !== 'undefined') {
        try {
            window.localStorage.setItem(STORAGE_KEY, String(safetyModeEnabled));
        } catch {
            // Keep the in-memory setting active if browser storage is unavailable.
        }

        if (typeof window.CustomEvent === 'function') {
            window.dispatchEvent(new window.CustomEvent(CHANGE_EVENT, { detail: { enabled: safetyModeEnabled } }));
        }
    }

    return safetyModeEnabled;
};

export const normalizeSafetyTick = tick => {
    const source = tick?.tick && typeof tick.tick === 'object' ? tick.tick : tick;
    const quote = Number(source?.quote ?? source?.price ?? source?.value);
    let epoch = Number(source?.epoch ?? source?.time ?? source?.timestamp);

    // Deriv uses seconds; tolerate millisecond timestamps from adapters.
    if (Number.isFinite(epoch) && epoch > 1e12) epoch /= 1000;

    if (!Number.isFinite(quote) || quote <= 0 || !Number.isFinite(epoch)) return null;
    return { quote, epoch };
};

const median = values => {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

const getBand = score => {
    if (score >= 87) return 'ENTER';
    if (score >= 64) return 'WAIT';
    if (score >= 42) return 'RECHECK';
    return 'BLOCK';
};

const blocked = (reason, metrics = {}) => ({
    allowed: false,
    score: 0,
    band: 'BLOCK',
    reason,
    metrics,
});

export const assessSafetyEntry = (ticks, nowSeconds = Date.now() / 1000) => {
    if (!Array.isArray(ticks)) {
        return blocked('insufficient_tick_history', { sampleSize: 0 });
    }

    const recentTicks = ticks.slice(-SAMPLE_WINDOW).map(normalizeSafetyTick).filter(Boolean);

    if (recentTicks.length < MIN_TICK_SAMPLE) {
        return blocked('insufficient_tick_history', { sampleSize: recentTicks.length });
    }
    let previousEpoch = -Infinity;

    for (const tick of recentTicks) {
        const epoch = Number(tick?.epoch);
        const quote = Number(tick?.quote);

        if (!Number.isFinite(epoch) || !Number.isFinite(quote) || quote <= 0 || epoch < previousEpoch) {
            return blocked('invalid_tick_data', { sampleSize: recentTicks.length });
        }

        previousEpoch = epoch;
    }

    const latestTick = recentTicks[recentTicks.length - 1];
    const ageSeconds = nowSeconds - Number(latestTick.epoch);

    if (!Number.isFinite(ageSeconds) || ageSeconds < -2) {
        return blocked('invalid_tick_timestamp', { ageSeconds });
    }

    if (ageSeconds > MAX_TICK_AGE_SECONDS) {
        return blocked('stale_tick_data', { ageSeconds, sampleSize: recentTicks.length });
    }

    const movements = recentTicks.slice(1).map((tick, index) =>
        Math.abs(Number(tick.quote) - Number(recentTicks[index].quote))
    );
    const previousMovements = movements.slice(0, -1);
    const baselineMovement = median(previousMovements.filter(movement => movement > 0));
    const latestMovement = movements[movements.length - 1];

    let stabilityScore = 100;
    if (baselineMovement === 0 && latestMovement > 0) {
        stabilityScore = 85;
    } else if (baselineMovement > 0) {
        const movementRatio = latestMovement / baselineMovement;
        if (movementRatio > 8) stabilityScore = 35;
        else if (movementRatio > 5) stabilityScore = 65;
        else if (movementRatio > 3) stabilityScore = 85;
    }

    const sampleScore = recentTicks.length >= SAMPLE_WINDOW ? 100 : recentTicks.length >= 60 ? 90 : 80;
    const freshnessScore = ageSeconds <= 2 ? 100 : ageSeconds <= 5 ? 90 : 70;
    const score = Math.round(sampleScore * 0.2 + freshnessScore * 0.2 + 100 * 0.2 + stabilityScore * 0.4);
    const band = getBand(score);

    return {
        allowed: band === 'ENTER',
        score,
        band,
        reason: band === 'ENTER' ? 'market_data_ready' : 'market_conditions_need_recheck',
        metrics: {
            sampleSize: recentTicks.length,
            ageSeconds,
            baselineMovement,
            latestMovement,
            stabilityScore,
        },
    };
};
