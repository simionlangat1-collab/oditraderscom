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

const HISTORY_TICKS = 1000;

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
            let ranked: MarketAnalysis[] = [];
            let scanRound = 0;
            do {
                scanRound += 1;
                const analyses: MarketAnalysis[] = [];
                setProgress(0);
                setScanMessage(`Scan cycle ${scanRound}: checking all ${eligibleMarkets.length} Volatility markets for a validated match…`);
                for (let index = 0; index < eligibleMarkets.length; index += 1) {
                if (!mounted.current || cancelScan.current) break;
                const market = eligibleMarkets[index];
                setCurrentMarket(market.display_name);
                try {
                    const response = await sharedApi.send({
                        ticks_history: market.symbol,
                        adjust_start_time: 1,
                        count: HISTORY_TICKS,
                        end: 'latest',
                        style: 'ticks',
                    });
                    if (response?.error) {
                        throw new Error(response.error.message || response.error.code || 'Historical tick request failed.');
                    }
                    const prices: (number | string)[] = response?.history?.prices || [];
                    const times: number[] = response?.history?.times || [];
                    const precision = precisionMap[market.symbol];
                    const ticks: MatchesTick[] = prices.map((price, tickIndex) => ({
                        quote: Number(price),
                        epoch: Number(times[tickIndex] || 0),
                        digit: getLastDigit(price, precision),
                    })).filter(tick =>
                        Number.isFinite(tick.quote) &&
                        Number.isFinite(tick.epoch) &&
                        tick.digit >= 0 &&
                        tick.digit <= 9
                    );

                    const preliminary = analyzeMarketTicks(market, ticks, eligibleMarkets.length * 10);
                    if (preliminary) {
                        let askPrice: number | null = null;
                        let payout: number | null = null;
                        let breakEvenProbability: number | null = null;
                        try {
                            // Quote only: this request never buys or subscribes to a contract.
                            const quoteResponse = await sharedApi.send({
                                proposal: 1,
                                amount: 1,
                                basis: 'stake',
                                contract_type: 'DIGITMATCH',
                                currency: String((api_base.account_info as any)?.currency || 'USD'),
                                duration: 1,
                                duration_unit: 't',
                                underlying_symbol: market.symbol,
                                barrier: preliminary.candidate.digit,
                            });
                            const quoteMessage = quoteResponse?.data ?? quoteResponse;
                            if (quoteMessage?.error) {
                                throw new Error(quoteMessage.error.message || 'Matches quote unavailable.');
                            }
                            const quote = quoteMessage?.proposal;
                            const quotedAsk = Number(quote?.ask_price);
                            const quotedPayout = Number(quote?.payout);
                            if (quoteMessage?.msg_type !== 'proposal' || !quote?.id ||
                                !Number.isFinite(quotedAsk) || quotedAsk <= 0 ||
                                !Number.isFinite(quotedPayout) || quotedPayout <= quotedAsk) {
                                throw new Error('Deriv returned an invalid DIGITMATCH quote.');
                            }
                            askPrice = quotedAsk;
                            payout = quotedPayout;
                            breakEvenProbability = quotedAsk / quotedPayout;
                        } catch (quoteError: any) {
                            console.warn(`Matches quote unavailable for ${market.symbol}:`, quoteError?.message || quoteError);
                        }
                        const validated = analyzeMarketTicks(
                            market,
                            ticks,
                            eligibleMarkets.length * 10,
                            breakEvenProbability,
                            askPrice,
                            payout
                        );
                        analyses.push(validated || preliminary);
                    }
                } catch (marketError: any) {
                    // A single unavailable symbol must not stop the remaining Volatility markets.
                    console.warn(`Matches scanner skipped ${market.symbol}:`, marketError?.message || marketError);
                }
                setProgress(Math.round(((index + 1) / eligibleMarkets.length) * 100));
                }
                if (!mounted.current || cancelScan.current) break;
                ranked = rankMarketAnalyses(analyses);
                setResults(ranked);
                const qualifiedCount = ranked.filter(item => item.qualified).length;
                if (qualifiedCount > 0) break;
                setCurrentMarket('');
                setScanMessage(`Cycle ${scanRound} complete: no validated match yet. Automatically rescanning all Volatility markets…`);
                await new Promise(resolve => window.setTimeout(resolve, 2000));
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
                        <div><b>All ten Match digits</b><span>Digits 0–9 evaluated independently</span></div>
                    </div>
                    <div className='matches-tool__feature'>
                        <div className='matches-tool__feature-icon'>🛡️</div>
                        <div><b>Out-of-sample quality gate</b><span>Validation against the 10% random baseline</span></div>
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

                {results.length > 0 && (
                    <section className='matches-tool__info-card matches-tool__results'>
                        <h2>🏆 Market <span>Rankings</span></h2>
                        {results.map((result, index) => (
                            <div className='matches-tool__feature' key={result.symbol}>
                                <div className='matches-tool__feature-icon'>{result.qualified ? '🏆' : `#${index + 1}`}</div>
                                <div>
                                    <b>{result.displayName} · Digit {result.candidate.digit}</b>
                                    <span>
                                        Validation {(result.candidate.validationRate * 100).toFixed(1)}% ·
                                        Break-even {result.candidate.breakEvenProbability !== null ? (result.candidate.breakEvenProbability * 100).toFixed(1) + '%' : 'N/A'} ·
                                        {result.qualified ? ' PASSED' : result.candidate.breakEvenProbability === null ? ' QUOTE UNAVAILABLE' : ' NOT VALIDATED'}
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
