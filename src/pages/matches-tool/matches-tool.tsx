import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api_base } from '@/external/bot-skeleton';
import {
    analyzeMarketTicks,
    getLastDigit,
    rankMarketAnalyses,
    sortVolatilityMarkets,
    type MarketAnalysis,
    type MatchesTick,
    type VolatilityMarket,
} from './matches-scanner-engine';
import './matches-tool.scss';

type ScanState = 'idle' | 'connecting' | 'scanning' | 'complete' | 'error';

const HISTORY_TICKS = 5000;

const REQUEST_TIMEOUT_MS = 15000;
const SCAN_BATCH_SIZE = 4;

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
            if (!eligibleMarkets.length) {
                throw new Error('No tradable Volatility markets were returned by Deriv.');
            }
            if (!mounted.current) return;
            setMarkets(eligibleMarkets);
            marketsLoaded.current = true;
            setScanState('scanning');
            setScanMessage(`Collecting up to ${HISTORY_TICKS.toLocaleString()} historical ticks from each of ${eligibleMarkets.length} Volatility markets.`);

            const precisionMap = (api_base.pip_sizes || {}) as Record<string, number>;
            const symbolMetadata = new Map<string, any>((activeSymbols || []).map((item: any) => [String(item.symbol || item.underlying_symbol || ''), item]));
            let ranked: MarketAnalysis[] = [];
            let scanRound = 0;
            do {
                scanRound += 1;
                const analyses: MarketAnalysis[] = [];
                setProgress(0);
                setScanMessage(`Scan cycle ${scanRound}: continuously checking all ${eligibleMarkets.length} Volatility markets…`);

                for (let offset = 0; offset < eligibleMarkets.length; offset += SCAN_BATCH_SIZE) {
                    if (!mounted.current || cancelScan.current) break;
                    const batch = eligibleMarkets.slice(offset, offset + SCAN_BATCH_SIZE);
                    setCurrentMarket(batch.map(item => item.display_name).join(' · '));

                    const batchResults = await Promise.all(batch.map(async market => {
                        if (!mounted.current || cancelScan.current) return null;
                        try {
                            const historyResponse = unwrapApiResponse(await sendWithTimeout(sharedApi, {
                                ticks_history: market.symbol,
                                adjust_start_time: 1,
                                count: HISTORY_TICKS,
                                end: 'latest',
                                style: 'ticks',
                            }, cancellation));
                            if (historyResponse?.error) throw new Error(historyResponse.error.message || 'Historical ticks unavailable.');

                            const prices: (number | string)[] = historyResponse?.history?.prices || [];
                            const times: number[] = historyResponse?.history?.times || [];
                            const metadata = symbolMetadata.get(market.symbol);
                            const pipSize = Number(metadata?.pip_size || metadata?.pip);
                            const metadataPrecision = Number.isFinite(pipSize) && pipSize > 0
                                ? Math.max(0, Math.round(-Math.log10(pipSize)))
                                : undefined;
                            const precision = precisionMap[market.symbol] ?? precisionMap[metadata?.underlying_symbol] ?? metadataPrecision;
                            const ticks: MatchesTick[] = prices.map((price, tickIndex) => ({
                                quote: Number(price),
                                epoch: Number(times[tickIndex] || 0),
                                digit: getLastDigit(price, precision),
                            })).filter(tick => Number.isFinite(tick.quote) && Number.isFinite(tick.epoch) && tick.digit >= 0 && tick.digit <= 9);

                            // One digit is selected per market on training data, then independently validated; count one comparison per market, not ten.
                            const preliminary = analyzeMarketTicks(market, ticks, eligibleMarkets.length);
                            if (!preliminary) return null;

                            let askPrice: number | null = null;
                            let payout: number | null = null;
                            try {
                                const quoteResponse = unwrapApiResponse(await sendWithTimeout(sharedApi, {
                                    proposal: 1,
                                    amount: 1,
                                    basis: 'stake',
                                    contract_type: 'DIGITMATCH',
                                    currency: String((api_base.account_info as any)?.currency || 'USD'),
                                    duration: 1,
                                    duration_unit: 't',
                                    underlying_symbol: market.symbol,
                                    barrier: preliminary.candidate.digit,
                                }, cancellation));
                                if (quoteResponse?.error) throw new Error(quoteResponse.error.message || 'Quote unavailable.');
                                const quote = quoteResponse?.proposal;
                                const quotedAsk = Number(quote?.ask_price);
                                const quotedPayout = Number(quote?.payout);
                                if (!quote?.id || !Number.isFinite(quotedAsk) || quotedAsk <= 0 ||
                                    !Number.isFinite(quotedPayout) || quotedPayout <= quotedAsk) {
                                    throw new Error('Invalid live quote.');
                                }
                                askPrice = quotedAsk;
                                payout = quotedPayout;
                            } catch (quoteError: any) {
                                console.warn(`Matches quote unavailable for ${market.symbol}:`, quoteError?.message || quoteError);
                            }

                            return analyzeMarketTicks(
                                market,
                                ticks,
                                eligibleMarkets.length,
                                askPrice !== null && payout !== null ? askPrice / payout : null,
                                askPrice,
                                payout
                            ) || preliminary;
                        } catch (marketError: any) {
                            // One slow or unavailable market must not block the rest of the scan.
                            console.warn(`Matches scanner skipped ${market.symbol}:`, marketError?.message || marketError);
                            return null;
                        }
                    }));

                    if (!mounted.current || cancelScan.current) break;
                    analyses.push(...batchResults.filter((item): item is MarketAnalysis => Boolean(item)));
                    const checked = Math.min(offset + batch.length, eligibleMarkets.length);
                    setProgress(Math.round((checked / eligibleMarkets.length) * 100));
                    ranked = rankMarketAnalyses(analyses);
                    setResults(ranked);
                }

                if (!mounted.current || cancelScan.current) break;
                ranked = rankMarketAnalyses(analyses);
                setResults(ranked);
                if (ranked.some(item => item.qualified)) break;
                setCurrentMarket('');
                setScanMessage(`Cycle ${scanRound} complete. Continuing to scan for a statistically validated match…`);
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
                        <div><b>Historical tick validation</b><span>Up to 1,000 real ticks per market</span></div>
                    </div>
                    <div className='matches-tool__feature'>
                        <div className='matches-tool__feature-icon'>🔟</div>
                        <div><b>All ten Match digits</b><span>Digits 0–9 ranked; strongest candidate independently validated</span></div>
                    </div>
                    <div className='matches-tool__feature'>
                        <div className='matches-tool__feature-icon'>🛡️</div>
                        <div><b>Live break-even validation</b><span>Independent holdout tested against the live contract break-even</span></div>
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
