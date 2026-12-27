import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api_base } from '@/external/bot-skeleton';
import {
    analyzeMarketSamples,
    selectTrainingCandidate,
    getLastDigit,
    rankMarketAnalyses,
    sortVolatilityMarkets,
    type MarketAnalysis,
    type MatchesTick,
    type VolatilityMarket,
} from './matches-scanner-engine';
import './matches-tool.scss';

type ScanState = 'idle' | 'connecting' | 'scanning' | 'complete' | 'error';

const TRAINING_TICKS = 3000;
const LIVE_VALIDATION_TICKS = 500;
const REQUEST_TIMEOUT_MS = 15000;
const LIVE_TICK_INACTIVITY_TIMEOUT_MS = 60000;

const sendWithTimeout = async (api: any, payload: Record<string, unknown>, cancellation: Promise<void>) => {
    let timeoutId: number | undefined;
    try {
        return await Promise.race([
            Promise.resolve(api.send(payload)),
            cancellation.then(() => { throw new Error('Scan cancelled.'); }),
            new Promise<never>((_, reject) => {
                timeoutId = window.setTimeout(() => reject(new Error('Market request timed out.')), REQUEST_TIMEOUT_MS);
            }),
        ]);
    } finally {
        if (timeoutId !== undefined) window.clearTimeout(timeoutId);
    }
};

const unwrapApiResponse = (response: any) => response?.data ?? response?.message ?? response;

const MatchesTool = () => {
    const [markets, setMarkets] = useState<VolatilityMarket[]>([]);
    const [results, setResults] = useState<MarketAnalysis[]>([]);
    const [scanState, setScanState] = useState<ScanState>('idle');
    const [progress, setProgress] = useState(0);
    const [currentMarket, setCurrentMarket] = useState('');
    const [scanMessage, setScanMessage] = useState('Connect your Deriv account to scan Volatility markets.');
    const [connectionReady, setConnectionReady] = useState(false);
    const scanLock = useRef(false);
    const mounted = useRef(true);
    const marketsLoaded = useRef(false);
    const cancelScan = useRef(false);
    const cancelPendingRequests = useRef<(() => void) | null>(null);

    useEffect(() => {
        mounted.current = true;
        const syncConnection = () => {
            const ready = Boolean(api_base.api && api_base.api.connection?.readyState === 1);
            setConnectionReady(ready);
            if (ready && !marketsLoaded.current) {
                const cached = api_base.has_active_symbols && api_base.active_symbols.length
                    ? api_base.active_symbols
                    : [];
                if (cached.length) {
                    setMarkets(sortVolatilityMarkets(cached));
                    marketsLoaded.current = true;
                }
            }
        };
        syncConnection();
        const interval = window.setInterval(syncConnection, 750);
        return () => {
            mounted.current = false;
            window.clearInterval(interval);
        };
    }, []);

    const scanMarkets = useCallback(async () => {
        if (scanLock.current) return;
        const sharedApi = api_base.api as any;
        if (!sharedApi || sharedApi.connection?.readyState !== 1) {
            setScanState('error');
            setScanMessage('Deriv connection is not ready. Please reconnect your account and try again.');
            return;
        }
        if (!api_base.is_authorized) {
            setScanState('error');
            setScanMessage('Please authorize your Deriv account first. The scanner needs live DIGITMATCH quotes to calculate each contract break-even.');
            return;
        }
        if (typeof sharedApi.onMessage !== 'function') {
            setScanState('error');
            setScanMessage('Live tick streaming is unavailable. Please reconnect Deriv and try again.');
            return;
        }

        scanLock.current = true;
        cancelScan.current = false;
        let resolveCancellation!: () => void;
        const cancellation = new Promise<void>(resolve => { resolveCancellation = resolve; });
        cancelPendingRequests.current = resolveCancellation;
        setScanState('connecting');
        setProgress(0);
        setCurrentMarket('');
        setResults([]);
        setScanMessage('Discovering tradable Volatility markets…');

        try {
            const activeSymbols = api_base.has_active_symbols && api_base.active_symbols.length
                ? api_base.active_symbols
                : await api_base.getActiveSymbols();
            const eligibleMarkets = sortVolatilityMarkets(activeSymbols || []);
            if (!eligibleMarkets.length) throw new Error('No tradable Volatility markets were returned by Deriv.');
            if (!mounted.current) return;
            setMarkets(eligibleMarkets);
            marketsLoaded.current = true;
            setScanState('scanning');

            const precisionMap = (api_base.pip_sizes || {}) as Record<string, number>;
            const symbolMetadata = new Map<string, any>((activeSymbols || []).map((item: any) =>
                [String(item.symbol || item.underlying_symbol || ''), item]));
            let ranked: MarketAnalysis[] = [];
            let scanRound = 0;

            do {
                scanRound += 1;
                const analyses: MarketAnalysis[] = [];
                const subscriptions = new Map<string, {
                    market: VolatilityMarket; ticks: MatchesTick[]; resolve: (ticks: MatchesTick[]) => void;
                    reject: (error: Error) => void; settled: boolean; timeout: number;
                }>();
                let completedMarkets = 0;
                let receivedTicks = 0;
                setCurrentMarket(`All ${eligibleMarkets.length} markets running concurrently`);
                setProgress(0);
                setScanMessage(`Cycle ${scanRound}: selecting candidates from ${TRAINING_TICKS.toLocaleString()} historical ticks, then validating with ${LIVE_VALIDATION_TICKS.toLocaleString()} fresh live ticks per market…`);

                const liveObserver = sharedApi.onMessage().subscribe(({ data }: any) => {
                    // Deriv places the stream identifier on the subscription object,
                    // not on the tick payload itself.
                    if (data?.msg_type !== 'tick' || !data.tick) return;
                    const subscriptionId = data.subscription?.id;
                    if (subscriptionId === undefined || subscriptionId === null) return;
                    const record = subscriptions.get(String(subscriptionId));
                    if (!record || record.settled) return;
                    const tick = data.tick;
                    const quote = Number(tick.quote);
                    const epoch = Number(tick.epoch);
                    const metadata = symbolMetadata.get(record.market.symbol);
                    const pipSize = Number(metadata?.pip_size || metadata?.pip);
                    const metadataPrecision = Number.isFinite(pipSize) && pipSize > 0
                        ? Math.max(0, Math.round(-Math.log10(pipSize))) : undefined;
                    const precision = precisionMap[record.market.symbol] ??
                        precisionMap[metadata?.underlying_symbol] ?? metadataPrecision;
                    const digit = getLastDigit(quote, precision);
                    if (!Number.isFinite(quote) || !Number.isFinite(epoch) || digit < 0 || digit > 9) return;
                    record.ticks.push({ quote, epoch, digit });
                    // Reset the inactivity watchdog on every accepted live tick. A
                    // one-second market can therefore take several minutes to fill
                    // the sample without being mistaken for a stalled subscription.
                    window.clearTimeout(record.timeout);
                    record.timeout = window.setTimeout(() => {
                        if (!record.settled) {
                            record.settled = true;
                            record.reject(new Error('Live tick stream became inactive before validation completed.'));
                        }
                    }, LIVE_TICK_INACTIVITY_TIMEOUT_MS);
                    receivedTicks += 1;
                    if (receivedTicks % 25 === 0 && mounted.current) {
                        setProgress(Math.min(99, Math.round(receivedTicks /
                            (eligibleMarkets.length * LIVE_VALIDATION_TICKS) * 100)));
                    }
                    if (record.ticks.length >= LIVE_VALIDATION_TICKS) {
                        record.settled = true;
                        window.clearTimeout(record.timeout);
                        record.resolve(record.ticks.slice(0, LIVE_VALIDATION_TICKS));
                    }
                });

                const inspectMarket = async (market: VolatilityMarket): Promise<MarketAnalysis | null> => {
                    let subscriptionId: string | null = null;
                    let record: {
                        market: VolatilityMarket; ticks: MatchesTick[]; resolve: (ticks: MatchesTick[]) => void;
                        reject: (error: Error) => void; settled: boolean; timeout: number;
                    } | null = null;
                    try {
                        if (!mounted.current || cancelScan.current) return null;
                        const historyResponse = unwrapApiResponse(await sendWithTimeout(sharedApi, {
                            ticks_history: market.symbol,
                            adjust_start_time: 1,
                            count: TRAINING_TICKS,
                            end: 'latest',
                            style: 'ticks',
                            subscribe: 1,
                        }, cancellation));
                        if (historyResponse?.error) throw new Error(historyResponse.error.message || 'Historical ticks unavailable.');
                        const prices: (number | string)[] = historyResponse?.history?.prices || [];
                        const times: number[] = historyResponse?.history?.times || [];
                        const metadata = symbolMetadata.get(market.symbol);
                        const pipSize = Number(metadata?.pip_size || metadata?.pip);
                        const metadataPrecision = Number.isFinite(pipSize) && pipSize > 0
                            ? Math.max(0, Math.round(-Math.log10(pipSize))) : undefined;
                        const precision = precisionMap[market.symbol] ??
                            precisionMap[metadata?.underlying_symbol] ?? metadataPrecision;
                        const trainingTicks: MatchesTick[] = prices.map((price, index) => ({
                            quote: Number(price), epoch: Number(times[index] || 0),
                            digit: getLastDigit(price, precision),
                        })).filter(t => Number.isFinite(t.quote) && Number.isFinite(t.epoch) && t.digit >= 0 && t.digit <= 9);
                        if (trainingTicks.length < TRAINING_TICKS) {
                            throw new Error(`Only ${trainingTicks.length} historical ticks received.`);
                        }
                        const candidate = selectTrainingCandidate(trainingTicks);
                        if (!candidate) return null;
                        subscriptionId = historyResponse?.subscription?.id
                            ? String(historyResponse.subscription.id) : null;
                        if (!subscriptionId) throw new Error('Deriv did not provide a live tick subscription.');

                        let resolveValidation!: (ticks: MatchesTick[]) => void;
                        let rejectValidation!: (error: Error) => void;
                        const validationPromise = new Promise<MatchesTick[]>((resolve, reject) => {
                            resolveValidation = resolve;
                            rejectValidation = reject;
                        });
                        record = {
                            market, ticks: [], resolve: resolveValidation, reject: rejectValidation,
                            settled: false, timeout: 0,
                        };
                        record.timeout = window.setTimeout(() => {
                            if (record && !record.settled) {
                                record.settled = true;
                                record.reject(new Error('Live validation timed out while waiting for fresh ticks.'));
                            }
                        }, LIVE_TICK_INACTIVITY_TIMEOUT_MS);
                        subscriptions.set(subscriptionId, record);

                        const validationTicks = await Promise.race([
                            validationPromise,
                            cancellation.then(() => { throw new Error('Scan cancelled.'); }),
                        ]);

                        // Request the proposal after collecting the holdout so the
                        // break-even calculation uses a fresh, current contract quote.
                        const quoteResponse = unwrapApiResponse(await sendWithTimeout(sharedApi, {
                            proposal: 1, amount: 1, basis: 'stake', contract_type: 'DIGITMATCH',
                            currency: String((api_base.account_info as any)?.currency || 'USD'),
                            duration: 1, duration_unit: 't', underlying_symbol: market.symbol,
                            barrier: candidate.digit,
                        }, cancellation));
                        if (quoteResponse?.error) throw new Error(quoteResponse.error.message || 'Live contract quote unavailable.');
                        const quote = quoteResponse?.proposal;
                        const askPrice = Number(quote?.ask_price);
                        const payout = Number(quote?.payout);
                        if (!quote?.id || !Number.isFinite(askPrice) || askPrice <= 0 ||
                            !Number.isFinite(payout) || payout <= askPrice) {
                            throw new Error('Deriv returned an invalid live DIGITMATCH quote.');
                        }
                        return analyzeMarketSamples(market, trainingTicks, validationTicks,
                            Math.ceil(eligibleMarkets.length * (Math.PI * Math.PI / 6) * scanRound * scanRound),
                            askPrice / payout, askPrice, payout);
                    } catch (error: any) {
                        if (!cancelScan.current) {
                            console.warn(`Matches scanner skipped ${market.symbol}:`, error?.message || error);
                        }
                        return null;
                    } finally {
                        if (record) {
                            record.settled = true;
                            window.clearTimeout(record.timeout);
                        }
                        if (subscriptionId) {
                            subscriptions.delete(subscriptionId);
                            try { await sharedApi.forget(subscriptionId); } catch (error) {
                                console.warn(`Could not close Matches tick stream for ${market.symbol}:`, error);
                            }
                        }
                        completedMarkets += 1;
                        if (mounted.current && !cancelScan.current) {
                            setProgress(Math.min(99, Math.round(completedMarkets / eligibleMarkets.length * 100)));
                            setCurrentMarket(`Validated ${completedMarkets}/${eligibleMarkets.length} markets`);
                        }
                    }
                };

                try {
                    // All markets collect independent future ticks concurrently; no repeated
                    // overlapping historical holdout is treated as a new experiment.
                    const marketResults = await Promise.all(eligibleMarkets.map(inspectMarket));
                    if (!mounted.current || cancelScan.current) break;
                    ranked = rankMarketAnalyses(marketResults.filter((item): item is MarketAnalysis => Boolean(item)));
                    setResults(ranked);
                } finally {
                    liveObserver.unsubscribe();
                    subscriptions.forEach((record, id) => {
                        record.settled = true;
                        window.clearTimeout(record.timeout);
                        try { void sharedApi.forget(id); } catch { /* best-effort stream cleanup */ }
                    });
                    subscriptions.clear();
                }

                if (!mounted.current || cancelScan.current) break;
                if (ranked.some(item => item.qualified)) break;
                setCurrentMarket('');
                setProgress(100);
                setScanMessage(`Cycle ${scanRound} complete. No candidate passed; restarting with a fresh training snapshot and new live validation ticks…`);
                await new Promise(resolve => window.setTimeout(resolve, 1200));
            } while (mounted.current && !cancelScan.current);

            if (!mounted.current) return;
            setCurrentMarket('');
            if (cancelScan.current) {
                setScanState('idle');
                setScanMessage('Continuous scan stopped. Tap Scan when you are ready to resume.');
            } else {
                setScanState('complete');
                const qualifiedCount = ranked.filter(item => item.qualified).length;
                setProgress(100);
                setScanMessage(`Found ${qualifiedCount} validated match candidate(s) after ${scanRound} scan cycle(s). Scanner stopped.`);
            }
        } catch (error: any) {
            if (!mounted.current) return;
            setScanState('error');
            setScanMessage(error?.message || 'The Volatility market scan could not be completed.');
        } finally {
            cancelPendingRequests.current = null;
            scanLock.current = false;
        }
    }, []);

    const bestQualified = results.find(result => result.qualified);
    const isBusy = scanState === 'connecting' || scanState === 'scanning';

    return (
        <main className='matches-tool'>
            <div className='matches-tool__shell'>
                <div className='matches-tool__logos' aria-label='ODI Traders'>
                    <div className='matches-tool__logo'><small>♛</small><span>B</span></div>
                    <div className='matches-tool__logo'><small>♛</small><span>B</span></div>
                </div>

                <nav className='matches-tool__tabs' aria-label='Trading sections'>
                    <span className='matches-tool__tab'>🤖 Free Bots</span>
                    <span className='matches-tool__tab'>📊 Trade Center</span>
                    <span className='matches-tool__tab matches-tool__tab--active' aria-current='page'>🎯 Matches Tool</span>
                </nav>

                <header className='matches-tool__heading'>
                    <h1>Market <span>Scanner</span></h1>
                    <div className='matches-tool__status'>
                        <i aria-hidden='true' />
                        {connectionReady ? 'DERIV CONNECTED' : 'WAITING FOR DERIV'}
                        <b>•</b> MATCHES ONLY
                    </div>
                </header>

                <section className='matches-tool__scanner' aria-label='Volatility Matches market scanner'>
                    <div className='matches-tool__radar-wrap'>
                        <div className='matches-tool__wave matches-tool__wave--one' />
                        <div className='matches-tool__wave matches-tool__wave--two' />
                        <div className='matches-tool__wave matches-tool__wave--three' />
                        <div className='matches-tool__radar'>
                            <div className='matches-tool__radar-glow' />
                            {isBusy ? (
                                <>
                                    <b>SCANNING</b>
                                    <p>{progress}% COMPLETE</p>
                                    <small>✦ &nbsp; ✦ &nbsp; ✦</small>
                                </>
                            ) : bestQualified ? (
                                <>
                                    <b style={{ fontSize: 'clamp(.72rem, 3.2vw, 1rem)', letterSpacing: '.035em', lineHeight: 1.25, maxWidth: '90%', overflowWrap: 'anywhere', textAlign: 'center' }}>
                                        {bestQualified.displayName}
                                    </b>
                                    <p style={{ margin: '.5rem 0 .15rem', fontSize: '.62rem' }}>MATCH DIGIT</p>
                                    <strong style={{ position: 'relative', zIndex: 1, fontSize: '3.1rem', lineHeight: 1, fontWeight: 900, color: '#fff0a6', textShadow: '0 0 18px rgb(245 197 66 / 75%)' }}>
                                        {bestQualified.candidate.digit}
                                    </strong>
                                </>
                            ) : scanState === 'complete' ? (
                                <>
                                    <b style={{ fontSize: '1.35rem' }}>NO TRADE</b>
                                    <p>NO VALIDATED MATCH</p>
                                    <small>✦ &nbsp; ✦ &nbsp; ✦</small>
                                </>
                            ) : (
                                <>
                                    <b>MATCHES AI</b>
                                    <p>VOLATILITY RADAR</p>
                                    <small>✦ &nbsp; ✦ &nbsp; ✦</small>
                                </>
                            )}
                        </div>
                    </div>
                    <div className='matches-tool__scan-row'>
                        <span>📶 VOLATILITY MARKETS</span>
                        <span>{markets.length ? `${markets.length} FOUND` : connectionReady ? 'DISCOVERING' : 'OFFLINE'}</span>
                    </div>
                    <div className='matches-tool__progress'><i style={{ width: `${progress}%` }} /></div>
                    <button className='matches-tool__scan-button' type='button' onClick={() => {
                        if (isBusy) {
                            cancelScan.current = true;
                            cancelPendingRequests.current?.();
                            return;
                        }
                        void scanMarkets();
                    }} disabled={!connectionReady && !isBusy}>
                        {isBusy ? '✋ STOP CONTINUOUS SCAN' : '🎯 SCAN ALL MATCHES MARKETS'}
                    </button>
                    <p className='matches-tool__preview-note' role='status'>{scanMessage}</p>
                    {currentMarket && <p className='matches-tool__preview-note'>Currently checking: <strong>{currentMarket}</strong></p>}
                </section>

                <section className='matches-tool__info-card'>
                    <h2>📊 Matches <span>Intelligence</span></h2>
                    <div className='matches-tool__feature'>
                        <div className='matches-tool__feature-icon'>📄</div>
                        <div><b>Historical tick validation</b><span>3,000 historical training ticks + 500 fresh live validation ticks</span></div>
                    </div>
                    <div className='matches-tool__feature'>
                        <div className='matches-tool__feature-icon'>🔟</div>
                        <div><b>All ten Match digits</b><span>Digits 0–9 ranked; strongest candidate independently validated</span></div>
                    </div>
                    <div className='matches-tool__feature'>
                        <div className='matches-tool__feature-icon'>🛡️</div>
                        <div><b>Live break-even validation</b><span>Fresh, non-overlapping live ticks tested against the live contract break-even</span></div>
                    </div>
                </section>

                <section className='matches-tool__matrix'>
                    <small>▦ MATCHES CONTRACT INTELLIGENCE</small>
                    <h2>{bestQualified ? 'Best Validated Match' : scanState === 'complete' ? 'NO TRADE' : 'Awaiting Scan'}</h2>
                    {bestQualified ? (
                        <>
                            <p><strong>{bestQualified.displayName}</strong> · Prediction digit <strong>{bestQualified.candidate.digit}</strong></p>
                            <p>Validation: {(bestQualified.candidate.validationRate * 100).toFixed(2)}% · Break-even: {((bestQualified.candidate.breakEvenProbability || 0) * 100).toFixed(2)}%</p>
                        </>
                    ) : (
                        <p>Only a candidate that passes independent statistical validation can be recommended. No guaranteed wins.</p>
                    )}
                    <div className='matches-tool__cube' aria-hidden='true'>🎯</div>
                </section>

                {results.some(result => result.qualified) && (
                    <section className='matches-tool__info-card matches-tool__results'>
                        <h2>🏆 Validated <span>Markets</span></h2>
                        {results.filter(result => result.qualified).map(result => (
                            <div className='matches-tool__feature' key={result.symbol}>
                                <div className='matches-tool__feature-icon'>🏆</div>
                                <div>
                                    <b>{result.displayName} · Digit {result.candidate.digit}</b>
                                    <span>
                                        Validation {(result.candidate.validationRate * 100).toFixed(1)}% ·
                                        Break-even {result.candidate.breakEvenProbability !== null ? (result.candidate.breakEvenProbability * 100).toFixed(1) + '%' : 'N/A'} ·
                                        PASSED
                                    </span>
                                </div>
                            </div>
                        ))}
                    </section>
                )}
            </div>
        </main>
    );
};

export default MatchesTool;
