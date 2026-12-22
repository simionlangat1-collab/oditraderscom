import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { manualTradeService } from '../manual-trader/services/manual-trade-service';
import './matches-tool.scss';

const DIGITS = Array.from({ length: 10 }, (_, digit) => digit);
const TICK_OPTIONS = [1, 2, 3, 5, 10];
const TICK_WINDOW = 1000;
type Market = { symbol: string; display_name: string };
type LiveTick = { quote: number; epoch: number; digit: number };
type Proposal = { id: string; ask_price: number; payout: number };

const getLastDigit = (quote: number | string, precision?: number) => {
    const numericQuote = Number(quote);
    const quoteText = Number.isFinite(precision) ? numericQuote.toFixed(precision) : String(quote);
    const decimals = quoteText.split('.')[1] || '';
    return Number((decimals || quoteText).slice(-1));
};

const MatchesTool = () => {
    const [markets, setMarkets] = useState<Market[]>([]);
    const [symbol, setSymbol] = useState('');
    const [ticks, setTicks] = useState<LiveTick[]>([]);
    const [selectedTicks, setSelectedTicks] = useState(5);
    const [selectedDigit, setSelectedDigit] = useState(5);
    const [stake, setStake] = useState(1);
    const [socketReady, setSocketReady] = useState(false);
    const [socketGeneration, setSocketGeneration] = useState(0);
    const [proposal, setProposal] = useState<Proposal | null>(null);
    const [quoteLoading, setQuoteLoading] = useState(false);
    const [buying, setBuying] = useState(false);
    const [continuousRunning, setContinuousRunning] = useState(false);
    const [continuousStopping, setContinuousStopping] = useState(false);
    const [continuousStats, setContinuousStats] = useState({ trades: 0, wins: 0, losses: 0 });
    const [lastRunDigit, setLastRunDigit] = useState<number | null>(null);
    const runRef = useRef<any>(null);
    const runSequence = useRef(0);
    const [message, setMessage] = useState('');
    const [lastResult, setLastResult] = useState('');
    const latestTickRef = useRef<LiveTick | null>(null);
    const socketRef = useRef<{ api: any; ready: boolean }>({ api: null, ready: false });
    const loadingMarketsRef = useRef(false);
    const buyLock = useRef(false);
    const currency = String((api_base.account_info as any)?.currency || 'USD');
    const accountId = String((api_base.account_info as any)?.loginid || '');

    useEffect(() => {
        const sync = () => {
            const api = api_base.api;
            const ready = api?.connection?.readyState === 1;
            const previous = socketRef.current;
            setSocketReady(ready);
            if (ready && (!previous.ready || previous.api !== api)) {
                setSocketGeneration(value => value + 1);
            }
            socketRef.current = { api, ready };
        };
        sync();
        const timer = window.setInterval(sync, 500);
        return () => window.clearInterval(timer);
    }, []);

    useEffect(() => {
        let active = true;
        const load = async () => {
            const currentApi = api_base.api;
            if (!active || !socketReady || !currentApi || currentApi.connection?.readyState !== 1 || loadingMarketsRef.current) return;
            loadingMarketsRef.current = true;
            try {
                // Match the proven Manual Trader flow: use the populated cache,
                // otherwise call APIBase directly. Do not wait on an internal
                // initialization promise, which can leave this loader locked.
                const available = api_base.has_active_symbols && api_base.active_symbols.length
                    ? api_base.active_symbols
                    : await api_base.getActiveSymbols();
                if (!active) return;
                const list = (available || [])
                    .filter((item: any) => /^Volatility\b/i.test(String(item.display_name || '')) &&
                        item.exchange_is_open !== false && item.is_trading_suspended !== true)
                    .map((item: any) => ({ symbol: String(item.symbol), display_name: String(item.display_name || item.symbol) }))
                    .sort((a: Market, b: Market) => a.display_name.localeCompare(b.display_name, undefined, { numeric: true, sensitivity: 'base' }));
                if (!list.length) {
                    throw new Error(`Deriv returned ${available?.length || 0} active symbols, but none matched the tradable Volatility market list.`);
                }
                setMarkets(list);
                setSymbol(current => list.some((item: Market) => item.symbol === current) ? current : list[0].symbol);
                setMessage('');
            } catch (error: any) {
                if (active) setMessage(error?.message || 'Unable to load markets from Deriv.');
            } finally {
                loadingMarketsRef.current = false;
            }
        };
        void load();
        // Retry like Manual Trader: the socket can open before the symbol cache is ready.
        const retry = window.setInterval(() => { void load(); }, 1500);
        return () => { active = false; window.clearInterval(retry); };
    }, [socketReady, socketGeneration, markets.length]);

    useEffect(() => {
        const api = api_base.api as any;
        if (!symbol || !socketReady || !api || api.connection?.readyState !== 1) {
            setTicks([]);
            latestTickRef.current = null;
            return undefined;
        }
        let active = true;
        let subscriptionId = '';
        const precision = (api_base.pip_sizes as Record<string, number>)?.[symbol];
        latestTickRef.current = null;
        setTicks([]);
        setMessage('Connecting to live market ticks…');
        const onTick = (tick: any) => {
            if (!active || tick?.symbol !== symbol) return;
            const quote = Number(tick.quote);
            const epoch = Number(tick.epoch);
            if (!Number.isFinite(quote) || !Number.isFinite(epoch)) return;
            const next = { quote, epoch, digit: getLastDigit(tick.quote, precision) };
            latestTickRef.current = next;
            setTicks(previous => {
                const last = previous[previous.length - 1];
                if (last?.epoch === epoch && last?.quote === quote) return previous;
                return [...previous, next].slice(-TICK_WINDOW);
            });
            setMessage('');
        };
        const listener = api.onMessage().subscribe(({ data }: { data: any }) => {
            if (data?.msg_type === 'tick') onTick(data.tick);
        });
        const start = async () => {
            try {
                const response: any = await api.send({
                    ticks_history: symbol, adjust_start_time: 1, count: TICK_WINDOW,
                    end: 'latest', style: 'ticks', subscribe: 1,
                });
                if (!active) return;
                if (response?.error) throw new Error(response.error.message || 'Deriv rejected the tick subscription.');
                const history = response?.history;
                const historical: LiveTick[] = (history?.prices || []).map((price: number | string, index: number) => ({
                    quote: Number(price),
                    epoch: Number(history?.times?.[index] || 0),
                    digit: getLastDigit(price, precision),
                })).filter((item: LiveTick) => Number.isFinite(item.quote) && Number.isFinite(item.epoch));
                setTicks(historical.slice(-TICK_WINDOW));
                if (historical.length) latestTickRef.current = historical[historical.length - 1];
                subscriptionId = String(response?.subscription?.id || '');
                if (!subscriptionId) throw new Error('Deriv did not confirm the live tick subscription.');
                if (response?.tick) onTick(response.tick);
                setMessage('');
            } catch (error: any) {
                if (active) setMessage(error?.message || 'Live tick subscription failed.');
            }
        };
        void start();
        return () => {
            active = false;
            listener?.unsubscribe?.();
            if (subscriptionId && api.connection?.readyState === 1) void api.send({ forget: subscriptionId });
        };
    }, [symbol, socketReady, socketGeneration]);

    const probabilities = useMemo(() => {
        const counts = Array(10).fill(0);
        ticks.forEach(tick => { counts[tick.digit] += 1; });
        return counts.map(count => ticks.length ? (count / ticks.length) * 100 : null);
    }, [ticks]);
    const bestDigit = useMemo(() => {
        if (!ticks.length) return null;
        return probabilities.reduce((best, value, digit) =>
            value !== null && (probabilities[best] === null || value > (probabilities[best] as number)) ? digit : best, 0);
    }, [probabilities, ticks.length]);
    const latestTick = ticks[ticks.length - 1];

    useEffect(() => {
        let active = true;
        const amount = Number(stake);
        if (!socketReady || !api_base.is_authorized || !symbol || !Number.isFinite(amount) || amount <= 0) {
            setProposal(null);
            return () => { active = false; };
        }
        setQuoteLoading(true);
        setProposal(null);
        manualTradeService.getProposal({
            symbol, contractType: 'DIGITMATCH', amount, currency,
            duration: selectedTicks, prediction: selectedDigit,
        }).then(result => {
            if (active) setProposal({ id: result.id, ask_price: result.ask_price, payout: result.payout });
        }).catch(error => {
            if (active) setMessage(error instanceof Error ? error.message : 'Unable to get a live DIGITMATCH quote.');
        }).finally(() => {
            if (active) setQuoteLoading(false);
        });
        return () => { active = false; };
    }, [socketReady, symbol, selectedTicks, selectedDigit, stake, currency, accountId]);

    const executeMatch = async () => {
        if (buyLock.current || buying) return;
        buyLock.current = true;
        setBuying(true);
        setMessage('');
        setLastResult('');
        try {
            if (!api_base.api || !api_base.is_authorized) throw new Error('Connect and authorize your Deriv account first.');
            if (!symbol) throw new Error('Select a Volatility market.');
            const amount = Number(stake);
            if (!Number.isFinite(amount) || amount <= 0) throw new Error('Enter a valid stake.');
            // Request a fresh one-time quote immediately before buying.
            const freshQuote = await manualTradeService.getProposal({
                symbol, contractType: 'DIGITMATCH', amount, currency,
                duration: selectedTicks, prediction: selectedDigit,
            });
            const purchase = await manualTradeService.buy(freshQuote.id, freshQuote.ask_price);
            const contractId = Number(purchase.contract_id);
            if (!Number.isFinite(contractId) || contractId <= 0) throw new Error('Deriv did not return a valid contract ID.');
            setLastResult(`DIGITMATCH opened · Contract #${contractId} · Stake ${Number(purchase.buy_price ?? freshQuote.ask_price).toFixed(2)} ${currency}`);
            setMessage('Contract purchased. Waiting for Deriv settlement…');
            void manualTradeService.observeContract(contractId, contract => {
                const status = String(contract.status || 'open');
                if (['won', 'lost', 'sold'].includes(status)) {
                    const profit = Number(contract.profit);
                    setMessage(`Contract ${status.toUpperCase()} · ${Number.isFinite(profit) ? `${profit >= 0 ? '+' : ''}${profit.toFixed(2)} ${currency}` : 'settled by Deriv'}`);
                }
            }).catch(error => {
                setMessage(error instanceof Error ? `Contract purchased; monitoring error: ${error.message}` : 'Contract purchased; live monitoring failed.');
            });
        } catch (error: any) {
            setMessage(error?.message || 'Deriv rejected the trade.');
        } finally {
            buyLock.current = false;
            setBuying(false);
        }
    };


    const withTradeRequestTimeout = <T,>(request: Promise<T>, label: string): Promise<T> => {
        let timeoutId: number;
        const timeout = new Promise<T>((_, reject) => {
            timeoutId = window.setTimeout(() => reject(new Error(label)), 20000);
        });
        return Promise.race([request, timeout]).finally(() => window.clearTimeout(timeoutId));
    };

    // Wait for the purchased DIGITMATCH contract to reach a terminal Deriv status.
    // observeContract() resolves with its cleanup function when subscription setup
    // completes, so settlement is deliberately awaited through this Promise.
    const waitForMatchSettlement = (contractId: number, run: any) => new Promise<any>((resolve, reject) => {
        let settled = false;
        let cleanup: (() => void) | null = null;
        const finish = (callback: (value: any) => void, value: any) => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timeout);
            if (cleanup) cleanup();
            if (run.cleanup === cleanup) run.cleanup = null;
            if (run.cancelWait) run.cancelWait = null;
            callback(value);
        };
        const timeout = window.setTimeout(() => {
            finish(reject, new Error('Contract settlement was not received within 60 seconds. Continuous execution stopped safely; no further purchase was made.'));
        }, 60000);

        run.cancelWait = () => finish(reject, new Error('Contract monitoring was interrupted. Continuous execution stopped safely.'));
        manualTradeService.observeContract(contractId, contract => {
            const status = String(contract?.status || 'open').toLowerCase();
            if (['won', 'lost', 'sold'].includes(status)) finish(resolve, contract);
        }).then(unsubscribe => {
            cleanup = unsubscribe;
            if (settled) unsubscribe();
            else run.cleanup = unsubscribe;
        }).catch(error => finish(reject, error));
    });

    const startContinuousMatch = async () => {
        if (runRef.current || continuousRunning || continuousStopping) return;
        if (!api_base.api || !api_base.is_authorized || api_base.api.connection?.readyState !== 1) {
            setMessage('Connect and authorize your Deriv account before starting continuous execution.');
            return;
        }
        if (!symbol) {
            setMessage('Select a Volatility market first.');
            return;
        }
        if (!ticks.length) {
            setMessage('Wait for live ticks before starting the run.');
            return;
        }
        const amount = Number(stake);
        if (!Number.isFinite(amount) || amount <= 0) {
            setMessage('Enter a valid stake before starting.');
            return;
        }

        const run = {
            id: ++runSequence.current,
            stopRequested: false,
            symbol,
            digit: selectedDigit,
            duration: selectedTicks,
            amount,
            currency,
            accountId,
            cleanup: null as null | (() => void),
            cancelWait: null as null | (() => void),
        };
        runRef.current = run;
        setContinuousRunning(true);
        setContinuousStopping(false);
        setContinuousStats({ trades: 0, wins: 0, losses: 0 });
        setLastRunDigit(run.digit);
        setLastResult('');
        setMessage(`RUNNING · Market locked · Prediction digit ${run.digit}. Waiting for each contract to settle…`);

        let trades = 0;
        let wins = 0;
        let losses = 0;
        try {
            while (!run.stopRequested) {
                const activeApi = api_base.api;
                if (!activeApi || !api_base.is_authorized || activeApi.connection?.readyState !== 1) {
                    throw new Error('Deriv connection or authorization was lost. Continuous execution stopped; reconnect before restarting.');
                }
                if (String((api_base.account_info as any)?.loginid || '') !== run.accountId) {
                    throw new Error('The active Deriv account changed. Continuous execution stopped safely.');
                }

                const quote = await withTradeRequestTimeout(manualTradeService.getProposal({
                    symbol: run.symbol,
                    contractType: 'DIGITMATCH',
                    amount: run.amount,
                    currency: run.currency,
                    duration: run.duration,
                    prediction: run.digit,
                }), 'Deriv proposal request timed out. Continuous execution stopped without placing another trade.');
                // STOP pressed while the quote was loading: do not send a BUY.
                if (run.stopRequested) break;
                if (api_base.api !== activeApi || !api_base.is_authorized || activeApi.connection?.readyState !== 1) {
                    throw new Error('Deriv connection changed before purchase. No further trade was sent.');
                }

                const purchase = await withTradeRequestTimeout(
                    manualTradeService.buy(quote.id, quote.ask_price),
                    'Deriv did not confirm the BUY request within 20 seconds. Execution stopped; check Open Contracts before restarting because the purchase may still have reached Deriv.'
                );
                const contractId = Number(purchase.contract_id);
                if (!Number.isFinite(contractId) || contractId <= 0) {
                    throw new Error('Deriv did not return a valid contract ID. Continuous execution stopped.');
                }

                setLastResult(`RUN · ${run.symbol} · Digit ${run.digit} · Contract #${contractId} · Stake ${Number(purchase.buy_price ?? quote.ask_price).toFixed(2)} ${run.currency}`);
                setMessage(`Contract #${contractId} is open. Waiting for its final result before the next purchase…`);
                const result = await waitForMatchSettlement(contractId, run);
                const status = String(result?.status || '').toLowerCase();
                const profit = Number(result?.profit);
                trades += 1;

                if (status === 'won' && Number.isFinite(profit) && profit > 0) {
                    wins += 1;
                    setContinuousStats({ trades, wins, losses });
                    run.stopRequested = true;
                    setMessage(`PROFIT HIT · Digit ${run.digit} · +${profit.toFixed(2)} ${run.currency}. Continuous execution stopped automatically.`);
                    break;
                }

                if (status === 'lost' && Number.isFinite(profit)) {
                    losses += 1;
                    setContinuousStats({ trades, wins, losses });
                    if (run.stopRequested) {
                        setMessage(`STOPPED · Last contract settled as a loss (${profit.toFixed(2)} ${run.currency}). No further purchase will be made.`);
                        break;
                    }
                    setMessage(`Contract lost (${profit.toFixed(2)} ${run.currency}). Repeating digit ${run.digit} after settlement…`);
                    continue;
                }

                if (status === 'won') {
                    wins += 1;
                    setContinuousStats({ trades, wins, losses });
                    throw new Error('Deriv reported a win without a confirmed positive profit. Stopping safely instead of continuing.');
                }
                throw new Error(`Contract settled with status "${status || 'unknown'}". Continuous execution stopped safely.`);
            }

            if (run.stopRequested) {
                setMessage(current => (current.startsWith('PROFIT HIT') || current.startsWith('STOPPED')) ? current : 'STOPPED · No further purchases will be made.');
            }
        } catch (error: any) {
            setMessage(error?.message || 'Continuous execution stopped because of an unexpected trading or monitoring error.');
        } finally {
            if (run.cleanup) run.cleanup();
            if (runRef.current?.id === run.id) runRef.current = null;
            setContinuousRunning(false);
            setContinuousStopping(false);
        }
    };

    const stopContinuousMatch = () => {
        const run = runRef.current;
        if (!run || run.stopRequested) return;
        run.stopRequested = true;
        setContinuousStopping(true);
        setMessage('STOP REQUESTED · Any already-purchased contract will settle first. No new purchase will be started.');
        // If a contract is currently being monitored, keep that subscription alive
        // until settlement; the loop checks stopRequested before any next purchase.
    };

    useEffect(() => () => {
        const run = runRef.current;
        if (run) {
            run.stopRequested = true;
            run.cancelWait?.();
            run.cleanup?.();
            runRef.current = null;
        }
    }, []);

    const connected = socketReady && api_base.is_authorized;
    return (
        <main className='matches-tool'>
            <div className='matches-tool__shell'>
                <header className='matches-tool__brand-row' aria-label='ODI Traders Matches Tool'>
                    <img src='/logo.svg' alt='ODI Traders logo' />
                    <div className='matches-tool__brand-title' aria-current='page'>⊕&nbsp; Matches Tool</div>
                    <img src='/logo.svg' alt='ODI Traders logo' />
                </header>

                <section className='matches-tool__panel matches-tool__market'>
                    <div className='matches-tool__section-heading'>
                        <span className='matches-tool__section-icon matches-tool__section-icon--market'>▥</span>
                        <h2>Market</h2>
                        <span className='matches-tool__live'><i /> {connected ? 'LIVE' : 'OFFLINE'}</span>
                    </div>
                    <select className='matches-tool__market-card' aria-label='Select Volatility market' value={symbol} onChange={event => setSymbol(event.target.value)} disabled={!markets.length || continuousRunning || continuousStopping}>
                        {markets.length ? markets.map(market => <option key={market.symbol} value={market.symbol}>{market.display_name}</option>) : <option value=''>{socketReady ? 'Loading Deriv markets…' : 'Waiting for Deriv connection…'}</option>}
                    </select>
                    <div className='matches-tool__market-price'>
                        <strong>{latestTick ? latestTick.quote.toFixed((api_base.pip_sizes as Record<string, number>)?.[symbol] ?? 2) : '— — —'}</strong>
                        <small>{latestTick ? `Last digit: ${latestTick.digit}` : 'Awaiting live tick'} · {ticks.length} ticks</small>
                    </div>
                </section>

                <section className='matches-tool__panel matches-tool__probability'>
                    <div className='matches-tool__section-heading'>
                        <span className='matches-tool__section-icon matches-tool__section-icon--probability'>◕</span>
                        <h2>Probability Board</h2>
                        <span className='matches-tool__updated'>{ticks.length ? `Observed · ${ticks.length} ticks` : 'Waiting for live data'} <span>⟳</span></span>
                    </div>
                    <div className='matches-tool__digit-grid'>
                        {DIGITS.map(digit => {
                            const probability = probabilities[digit];
                            const hot = bestDigit !== null && digit === bestDigit;
                            return (
                                <div className={`matches-tool__digit-card matches-tool__digit-card--tone-${digit % 4}${hot ? ' is-hot' : ''}${latestTick?.digit === digit ? ' is-current' : ''}`} key={digit}>
                                    {hot && <span className='matches-tool__hot'>🔥 TOP</span>}
                                    <strong>{digit}</strong>
                                    {latestTick?.digit === digit && <span className='matches-tool__tick-cursor' aria-label='Latest live tick' />}
                                    <b>{probability === null ? '—' : `${probability.toFixed(1)}%`}</b>
                                    <span className='matches-tool__probability-track'><i style={{ width: `${probability === null ? 0 : probability}%` }} /></span>
                                </div>
                            );
                        })}
                    </div>
                    <div className='matches-tool__best-match'>
                        <span className='matches-tool__trophy'>🏆</span>
                        <span className='matches-tool__best-copy'><small>Best Match · observed frequency</small><strong>{bestDigit === null ? 'Collecting ticks' : <>Digit {bestDigit} <b>{(probabilities[bestDigit] as number).toFixed(1)}%</b></>}</strong></span>
                        <span className='matches-tool__highest'>Historical only <i>›</i></span>
                    </div>
                </section>

                <section className='matches-tool__panel matches-tool__setup'>
                    <div className='matches-tool__section-heading'>
                        <span className='matches-tool__section-icon matches-tool__section-icon--setup'>☷</span>
                        <h2>Trade Setup</h2>
                    </div>
                    <div className='matches-tool__field'>
                        <label>Ticks</label>
                        <div className='matches-tool__tick-options'>
                            {TICK_OPTIONS.map(tick => <button type='button' className={selectedTicks === tick ? 'is-selected' : ''} onClick={() => setSelectedTicks(tick)} disabled={continuousRunning || continuousStopping} key={tick}>{tick}</button>)}
                        </div>
                    </div>
                    <div className='matches-tool__field'>
                        <label>Prediction Digit</label>
                        <div className='matches-tool__prediction-options'>
                            {DIGITS.map(digit => <button type='button' className={selectedDigit === digit ? 'is-selected' : ''} onClick={() => setSelectedDigit(digit)} disabled={continuousRunning || continuousStopping} key={digit}>{digit}</button>)}
                        </div>
                    </div>
                    <div className='matches-tool__money-row'>
                        <div className='matches-tool__field matches-tool__stake'>
                            <label>Stake ({currency})</label>
                            <div className='matches-tool__stake-control'>
                                <button type='button' aria-label='Decrease stake' onClick={() => setStake(value => Math.max(0.35, Number((value - 0.5).toFixed(2))))} disabled={continuousRunning || continuousStopping}>−</button>
                                <strong>{currency} {stake.toFixed(2)}</strong>
                                <button type='button' aria-label='Increase stake' onClick={() => setStake(value => Number((value + 0.5).toFixed(2)))} disabled={continuousRunning || continuousStopping}>＋</button>
                            </div>
                        </div>
                        <div className='matches-tool__field matches-tool__payout'>
                            <label>Live Deriv payout</label>
                            <div className='matches-tool__payout-value'><strong>{proposal ? `${currency} ${proposal.payout.toFixed(2)}` : quoteLoading ? 'Loading…' : '—'}</strong><b>↑</b></div>
                        </div>
                    </div>
                    <div className='matches-tool__continuous-controls'>
                        <button
                            className='matches-tool__run'
                            type='button'
                            disabled={!connected || continuousRunning || continuousStopping || !symbol || !ticks.length || buying}
                            onClick={() => void startContinuousMatch()}
                        >
                            {continuousStopping ? 'STOPPING…' : continuousRunning ? 'RUNNING…' : '▶ RUN CONTINUOUS'}
                        </button>
                        <button
                            className='matches-tool__stop'
                            type='button'
                            disabled={!continuousRunning || continuousStopping}
                            onClick={stopContinuousMatch}
                        >
                            {continuousStopping ? 'STOPPING…' : '■ STOP'}
                        </button>
                    </div>
                    {(continuousRunning || continuousStopping || continuousStats.trades > 0) && (
                        <p className='matches-tool__stage-note' role='status'>
                            Locked: {symbol} · Digit {runRef.current?.digit ?? lastRunDigit ?? selectedDigit} · Trades {continuousStats.trades} · Wins {continuousStats.wins} · Losses {continuousStats.losses}
                        </p>
                    )}
                    <button className='matches-tool__buy' type='button' disabled={!connected || !proposal || buying || quoteLoading || !symbol || continuousRunning || continuousStopping} onClick={() => void executeMatch()}>
                        <span>{buying ? 'PROCESSING…' : '◎ MATCHES'}</span>
                        <strong>{proposal ? `${(proposal.payout / proposal.ask_price).toFixed(2)}x` : '—'}</strong>
                    </button>
                    <div className='matches-tool__summary'>
                        <div><span>◎</span><small>Prediction Digit<strong>{selectedDigit}</strong></small></div>
                        <div><span>◷</span><small>Contract Duration<strong>{selectedTicks} Ticks</strong></small></div>
                        <div><span>%</span><small>Observed Frequency<strong>{probabilities[selectedDigit] === null ? '—' : `${(probabilities[selectedDigit] as number).toFixed(1)}%`}</strong></small></div>
                    </div>
                    <p className='matches-tool__stage-note'>{message || (connected ? 'Live Deriv data · DIGITMATCH · Manual purchase only' : 'Connect and authorize Deriv to load real market data and trading quotes.')}</p>
                    {lastResult && <p className='matches-tool__stage-note' role='status'>{lastResult}</p>}
                </section>
            </div>
        </main>
    );
};

export default MatchesTool;
