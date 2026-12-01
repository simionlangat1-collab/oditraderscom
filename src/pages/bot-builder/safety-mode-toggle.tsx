import React from 'react';
import './safety-mode-toggle.scss';
import {
    getSafetyModeEnabled,
    setSafetyModeEnabled,
    setSafetyMarketState,
} from '../../utils/safety-mode';
import { getVolatilityMarketCandidates, rankVolatilityMarkets } from '../../utils/safety-market-hunter';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';

type SafetyStatus = {
    status: string;
    market?: string;
    reason?: string;
    contract?: string;
    recoveryDigit?: number;
    barrier?: number;
    score?: number;
    scanProgress?: { completed: number; total: number; activeMarkets?: string[] };
    reasonDetail?: string;
    decisionHistory?: Array<{
        market: string;
        status: string;
        score?: number;
        reason?: string;
        reasonDetail?: string;
        contract?: string;
    }>;
};

const SafetyModeToggle = () => {
    const hunter_cleanup_ref = React.useRef<(() => void) | null>(null);
    const hunter_running_ref = React.useRef(false);

    const stopMarketHunter = React.useCallback(() => {
        hunter_running_ref.current = false;
        hunter_cleanup_ref.current?.();
        hunter_cleanup_ref.current = null;
    }, []);

    const startMarketHunter = React.useCallback(async () => {
        stopMarketHunter();
        hunter_running_ref.current = true;
        setSafetyMarketState({ enabled: true, ready: false, symbol: null, market: null, score: 0 });

        const emitStatus = (detail: SafetyStatus & { rankedMarkets?: unknown[] }) => {
            window.dispatchEvent(new CustomEvent('odt-safety-mode-status', { detail }));
        };

        try {
            if (!api_base.api) {
                emitStatus({ status: 'WAITING', reason: 'market_data_connection_unavailable' });
                return;
            }

            const activeSymbols = api_base.active_symbols?.length
                ? api_base.active_symbols
                : await api_base.getActiveSymbols();

            const candidates = getVolatilityMarketCandidates(activeSymbols);
            const history: Record<string, any[]> = {};
            const ranked = () => rankVolatilityMarkets(candidates, history, Date.now() / 1000);

            if (!candidates.length) {
                setSafetyMarketState({ enabled: true, ready: false, symbol: null, market: null, score: 0 });
                emitStatus({ status: 'WAITING', reason: 'no_volatility_markets_available' });
                return;
            }

            emitStatus({
                status: 'SEARCHING',
                reason: 'warming_market_history',
                scanProgress: { completed: 0, total: candidates.length, activeMarkets: [] },
            });

            // Warm every candidate from Deriv's ticks_history endpoint. This is
            // the missing bridge between the Hunter and the live market feed.
            for (let i = 0; i < candidates.length; i += 1) {
                if (!hunter_running_ref.current) return;
                const candidate = candidates[i];
                emitStatus({
                    status: 'SCANNING_MARKET',
                    market: candidate.displayName,
                    reason: 'collecting_tick_history',
                    scanProgress: { completed: i, total: candidates.length, activeMarkets: [candidate.displayName] },
                });

                try {
                    const response = await api_base.api.send({
                        ticks_history: candidate.symbol,
                        end: 'latest',
                        count: 100,
                        style: 'ticks',
                        subscribe: 0,
                    });
                    if (response?.history) {
                        const prices = Array.isArray(response.history.prices) ? response.history.prices : [];
                        const times = Array.isArray(response.history.times) ? response.history.times : [];
                        history[candidate.symbol] = prices
                            .map((quote: unknown, index: number) => ({
                                quote: Number(quote),
                                epoch: Number(times[index]),
                            }))
                            .filter((tick: any) => Number.isFinite(tick.quote) && Number.isFinite(tick.epoch));
                    } else {
                        history[candidate.symbol] = [];
                    }
                } catch (error) {
                    history[candidate.symbol] = [];
                    console.warn('[Safety Mode] History request failed:', candidate.symbol, error);
                }

                const current = ranked().find(item => item.symbol === candidate.symbol);
                // Do not release the bot on the first qualifying market.
                // The Hunter must finish the full scan and choose the best-ranked
                // market before Safety Mode hands control to the trading engine.
                setSafetyMarketState({
                    enabled: true,
                    ready: false,
                    symbol: null,
                    market: null,
                    score: 0,
                });
                emitStatus({
                    status: 'MARKET_CHECKED',
                    market: candidate.displayName,
                    score: current?.score || 0,
                    reason: current?.reason || 'insufficient_tick_history',
                    reasonDetail: current?.reasonDetail,
                    scanProgress: {
                        completed: i + 1,
                        total: candidates.length,
                        activeMarkets: i + 1 < candidates.length ? [candidates[i + 1].displayName] : [],
                    },
                    decisionHistory: ranked().map(item => ({
                        market: item.displayName,
                        status: item.allowed ? 'READY' : 'WAITING',
                        score: item.score,
                        reason: item.reason,
                        reasonDetail: item.reasonDetail,
                    })),
                });
            }

            // Keep each candidate alive with its own Deriv tick stream.
            // Deriv's ticks request is symbol-scoped; do not send an array of
            // symbols and assume the response is a valid subscription.
            const streamSubscriptions = [];
            for (const candidate of candidates) {
                if (!hunter_running_ref.current) return;
                try {
                    const stream = await api_base.api.send({
                        ticks: candidate.symbol,
                        subscribe: 1,
                    });
                    if (stream?.subscription?.id) streamSubscriptions.push(stream.subscription.id);
                } catch (error) {
                    console.warn('[Safety Mode] Live tick subscription failed:', candidate.symbol, error);
                }
            }

            const messageSubscription = api_base.api.onMessage().subscribe(({ data }: any) => {
                if (!hunter_running_ref.current || data?.msg_type !== 'tick' || !data.tick?.symbol) return;
                const symbol = String(data.tick.symbol);
                if (!history[symbol]) return;
                history[symbol] = [
                    ...history[symbol],
                    { quote: Number(data.tick.quote), epoch: Number(data.tick.epoch) },
                ].filter(tick => Number.isFinite(tick.quote) && Number.isFinite(tick.epoch)).slice(-100);

                const ranking = ranked();
                const best = ranking[0];
                if (best) {
                    setSafetyMarketState({
                        enabled: true,
                        ready: Boolean(best.allowed),
                        symbol: best.allowed ? best.symbol : null,
                        market: best.allowed ? best.displayName : null,
                        score: best.allowed ? best.score : 0,
                    });
                    emitStatus({
                        status: best.allowed ? 'ANALYSING' : 'WAITING',
                        market: best.displayName,
                        score: best.score,
                        reason: best.reason,
                        reasonDetail: best.reasonDetail,
                        scanProgress: { completed: candidates.length, total: candidates.length, activeMarkets: [best.displayName] },
                        decisionHistory: ranking.slice(0, 8).map(item => ({
                            market: item.displayName,
                            status: item.allowed ? 'READY' : 'WAITING',
                            score: item.score,
                            reason: item.reason,
                            reasonDetail: item.reasonDetail,
                        })),
                    });
                }
            });

            hunter_cleanup_ref.current = () => {
                try {
                    messageSubscription?.unsubscribe?.();
                    streamSubscriptions.forEach(subscriptionId => {
                        if (subscriptionId) void api_base.api?.send({ forget: subscriptionId });
                    });
                } catch {
                    // Best-effort cleanup; the main API session remains intact.
                }
            };

            const ranking = ranked();
            const best = ranking[0];
            setSafetyMarketState({
                enabled: true,
                ready: Boolean(best?.allowed),
                symbol: best?.allowed ? best.symbol : null,
                market: best?.allowed ? best.displayName : null,
                score: best?.allowed ? best.score : 0,
            });
            emitStatus({
                status: best?.allowed ? 'ANALYSING' : 'WAITING',
                market: best?.displayName,
                score: best?.score || 0,
                reason: best?.reason || 'insufficient_tick_history',
                reasonDetail: best?.reasonDetail,
                scanProgress: { completed: candidates.length, total: candidates.length, activeMarkets: best ? [best.displayName] : [] },
                decisionHistory: ranking.slice(0, 8).map(item => ({
                    market: item.displayName,
                    status: item.allowed ? 'READY' : 'WAITING',
                    score: item.score,
                    reason: item.reason,
                    reasonDetail: item.reasonDetail,
                })),
            });
        } catch (error) {
            console.error('[Safety Mode] Market Hunter failed:', error);
            setSafetyMarketState({ enabled: true, ready: false, symbol: null, market: null, score: 0 });
            emitStatus({ status: 'WAITING', reason: 'market_hunter_error' });
        }
    }, [stopMarketHunter]);
    const [enabled, setEnabled] = React.useState(getSafetyModeEnabled);
    const [status, setStatus] = React.useState<SafetyStatus>({ status: 'IDLE' });

    React.useEffect(() => {
        if (enabled) void startMarketHunter();
        else stopMarketHunter();

        return () => stopMarketHunter();
    }, [enabled, startMarketHunter, stopMarketHunter]);

    React.useEffect(() => {
        const onStatus = (event: Event) =>
            setStatus((event as CustomEvent<SafetyStatus>).detail || { status: 'IDLE' });
        window.addEventListener('odt-safety-mode-status', onStatus);
        return () => window.removeEventListener('odt-safety-mode-status', onStatus);
    }, []);

    const toggleSafetyMode = () => {
        const nextValue = !enabled;
        setSafetyModeEnabled(nextValue);
        setEnabled(nextValue);
        if (nextValue) setStatus({ status: 'SEARCHING' });
        else setStatus({ status: 'RESTORING' });
    };

    const progress = status.scanProgress;
    const decisionHistory = Array.isArray(status.decisionHistory) ? status.decisionHistory.slice(-8) : [];
    const isScanning = enabled && ['SEARCHING', 'SCANNING_MARKET', 'MARKET_CHECKED', 'ANALYSING', 'SWITCHING', 'REJECTED', 'WAITING'].includes(status.status);

    return (
        <div className={`safety-mode-toggle ${enabled ? 'is-enabled' : ''}`}>
            <button
                type='button'
                className='safety-mode-toggle__button'
                role='switch'
                aria-checked={enabled}
                aria-label='Safety Mode'
                onClick={toggleSafetyMode}
            >
                <span className='safety-mode-toggle__icon' aria-hidden='true'>盾</span>
                <span className='safety-mode-toggle__copy'>
                    <strong>SAFETY MODE</strong>
                    <small>{enabled ? `${status.status || 'ON'}${status.market ? ` · ${status.market}` : ' · market hunter active'}${status.contract ? ` · ${status.contract}` : ''}${status.recoveryDigit !== undefined ? ` · Recovery ${status.recoveryDigit}` : ''}` : 'OFF · standard trading'}</small>
                </span>
                <span className='safety-mode-toggle__track' aria-hidden='true'>
                    <span className='safety-mode-toggle__thumb' />
                </span>
            </button>
            {enabled && (
                <section className='safety-mode-toggle__monitor' aria-live='polite'>
                    <div className='safety-mode-toggle__monitor-heading'>
                        <strong>MARKET HUNTER</strong>
                        <span>{isScanning ? 'LIVE SCAN' : status.status}</span>
                    </div>
                    {progress && (
                        <>
                            <div className='safety-mode-toggle__progress-label'>
                                <span>Markets checked</span>
                                <b>{Math.min(progress.completed, progress.total)} / {progress.total}</b>
                            </div>
                            <div className='safety-mode-toggle__progress-track'>
                                <span style={{ width: `${progress.total ? Math.min(100, (progress.completed / progress.total) * 100) : 0}%` }} />
                            </div>
                            {progress.activeMarkets?.length ? (
                                <small className='safety-mode-toggle__active-market'>
                                    Checking: {progress.activeMarkets.join(' · ')}
                                </small>
                            ) : null}
                        </>
                    )}
                    {status.market && <div className='safety-mode-toggle__current-market'>Current market: <b>{status.market}</b></div>}
                    {status.contract && <div className='safety-mode-toggle__contract'>Selected entry: <b>{status.contract}</b></div>}
                    {status.reason && <small className='safety-mode-toggle__reason'>{status.reason.replaceAll('_', ' ')}{status.reasonDetail ? ` · ${status.reasonDetail}` : ''}</small>}
                    {typeof status.score === 'number' && <small className='safety-mode-toggle__score'>Data suitability score: {status.score}/100</small>}
                    {decisionHistory.length > 0 && (
                        <div className='safety-mode-toggle__history'>
                            <strong>Recent market decisions</strong>
                            {decisionHistory.map((decision, index) => (
                                <div className='safety-mode-toggle__history-row' key={`${decision.market}-${index}`}>
                                    <b>{decision.market}</b>
                                    <span>{decision.status}{typeof decision.score === 'number' ? ` · ${decision.score}/100` : ''}</span>
                                    <small>{decision.reasonDetail || decision.reason?.replaceAll('_', ' ') || 'No decision reason reported'}</small>
                                </div>
                            ))}
                        </div>
                    )}
                </section>
            )}
        </div>
    );
};

export default SafetyModeToggle;
