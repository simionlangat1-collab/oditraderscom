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
    const [running, setRunning] = useState(false);
    const [runDigit, setRunDigit] = useState<number | null>(null);
    const [message, setMessage] = useState('');
    const [lastResult, setLastResult] = useState('');
    const latestTickRef = useRef<LiveTick | null>(null);
    const socketRef = useRef<{ api: any; ready: boolean }>({ api: null, ready: false });
    const loadingMarketsRef = useRef(false);
    const buyLock = useRef(false);
    const runningRef = useRef(false);
    const stopRequestedRef = useRef(false);
    const runDigitRef = useRef<number | null>(null);
    const tickSequenceRef = useRef(0);
    const runStartSequenceRef = useRef(0);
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
            const tickSequence = ++tickSequenceRef.current;
            latestTickRef.current = next;
            if (runningRef.current && tickSequence > runStartSequenceRef.current && next.digit === runDigitRef.current) {
                stopRequestedRef.current = true;
                setMessage(`Match digit ${next.digit} detected on the live tick. No further purchases will be made; waiting for the open contract to settle.`);
            }
            setTicks(previous => {
                const last = previous[previous.length - 1];
                if (last?.epoch === epoch && last?.quote === quote) return previous;
                return [...previous, next].slice(-TICK_WINDOW);
            });
            setMessage('');
        };
        // Listen directly to the WebSocket message event. The API wrapper's
        // onMessage().unsubscribe() can throw during its internal unregister
        // cleanup when Matches Tool mounts/unmounts or changes markets.
        const onSocketMessage = (event: MessageEvent) => {
            try {
                const data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
                if (data?.msg_type === 'tick') onTick(data.tick);
            } catch {
                // Ignore non-JSON or unrelated WebSocket frames.
            }
        };
        api.connection.addEventListener('message', onSocketMessage);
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
            api.connection?.removeEventListener('message', onSocketMessage);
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

    const stopContinuousRun = () => {
        stopRequestedRef.current = true;
        runningRef.current = false;
        setRunning(false);
        setMessage('STOP requested. Any already-purchased contract will settle; no further purchases will be made.');
    };

    const startContinuousRun = async () => {
        if (buyLock.current || runningRef.current) return;
        if (!api_base.api || !api_base.is_authorized) { setMessage('Connect and authorize your Deriv account first.'); return; }
        if (!symbol) { setMessage('Select a Volatility market.'); return; }
        if (bestDigit === null || !latestTickRef.current) { setMessage('Waiting for live ticks before choosing the Best Match digit.'); return; }
        const amount = Number(stake);
        if (!Number.isFinite(amount) || amount <= 0) { setMessage('Enter a valid stake.'); return; }

        // Freeze the Best Match and the starting tick. Only a later live tick
        // matching this digit ends the run; historical ticks do not.
        const lockedDigit = bestDigit;
        runDigitRef.current = lockedDigit;
        runStartSequenceRef.current = tickSequenceRef.current;
        stopRequestedRef.current = false;
        runningRef.current = true;
        setRunDigit(lockedDigit);
        setSelectedDigit(lockedDigit);
        setRunning(true);
        setLastResult('');
        setMessage(`Continuous run started · Digit ${lockedDigit} locked. Waiting for its next live appearance.`);

        try {
            while (runningRef.current && !stopRequestedRef.current) {
                buyLock.current = true;
                setBuying(true);
                try {
                    const quote = await manualTradeService.getProposal({
                        symbol, contractType: 'DIGITMATCH', amount, currency,
                        duration: selectedTicks, prediction: lockedDigit,
                    });
                    // A matching tick may arrive while the quote is in flight.
                    if (!runningRef.current || stopRequestedRef.current) break;
                    const purchase = await manualTradeService.buy(quote.id, quote.ask_price);
                    const contractId = Number(purchase.contract_id);
                    if (!Number.isFinite(contractId) || contractId <= 0) throw new Error('Deriv did not return a valid contract ID.');
                    setLastResult(`DIGITMATCH · Contract #${contractId} · Stake ${Number(purchase.buy_price ?? quote.ask_price).toFixed(2)} ${currency} · Digit ${lockedDigit}`);
                    setMessage(`Contract #${contractId} purchased. Waiting for settlement before the next purchase…`);

                    // Sequential execution: do not request another proposal or
                    // BUY until Deriv reports this contract as settled.
                    await new Promise<void>((resolve, reject) => {
                        let finished = false;
                        const timeout = window.setTimeout(() => {
                            if (finished) return;
                            finished = true;
                            reject(new Error('Timed out waiting for Deriv settlement. Continuous run stopped safely.'));
                        }, 180000);
                        void manualTradeService.observeContract(contractId, contract => {
                            const status = String(contract.status || 'open');
                            if (!['won', 'lost', 'sold'].includes(status) || finished) return;
                            finished = true;
                            window.clearTimeout(timeout);
                            const profit = Number(contract.profit);
                            setMessage(`Contract ${status.toUpperCase()} · ${Number.isFinite(profit) ? `${profit >= 0 ? '+' : ''}${profit.toFixed(2)} ${currency}` : 'settled by Deriv'}${stopRequestedRef.current ? ` · Digit ${lockedDigit} was hit; run stopped.` : ' · Preparing next trade…'}`);
                            resolve();
                        }).catch(error => {
                            if (finished) return;
                            finished = true;
                            window.clearTimeout(timeout);
                            reject(error);
                        });
                    });
                } finally {
                    buyLock.current = false;
                    setBuying(false);
                }
            }
        } catch (error: any) {
            stopRequestedRef.current = true;
            setMessage(error?.message || 'Continuous execution stopped because the Deriv request failed.');
        } finally {
            runningRef.current = false;
            stopRequestedRef.current = false;
            runDigitRef.current = null;
            buyLock.current = false;
            setBuying(false);
            setRunning(false);
            setRunDigit(null);
        }
    };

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
                    <select className='matches-tool__market-card' aria-label='Select Volatility market' value={symbol} onChange={event => setSymbol(event.target.value)} disabled={!markets.length || running}>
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
                            {TICK_OPTIONS.map(tick => <button type='button' disabled={running} className={selectedTicks === tick ? 'is-selected' : ''} onClick={() => setSelectedTicks(tick)} key={tick}>{tick}</button>)}
                        </div>
                    </div>
                    <div className='matches-tool__field'>
                        <label>Prediction Digit</label>
                        <div className='matches-tool__prediction-options'>
                            {DIGITS.map(digit => <button type='button' disabled={running} className={selectedDigit === digit ? 'is-selected' : ''} onClick={() => setSelectedDigit(digit)} key={digit}>{digit}</button>)}
                        </div>
                    </div>
                    <div className='matches-tool__money-row'>
                        <div className='matches-tool__field matches-tool__stake'>
                            <label>Stake ({currency})</label>
                            <div className='matches-tool__stake-control'>
                                <button type='button' aria-label='Decrease stake' disabled={running} onClick={() => setStake(value => Math.max(0.35, Number((value - 0.5).toFixed(2))))}>−</button>
                                <strong>{currency} {stake.toFixed(2)}</strong>
                                <button type='button' aria-label='Increase stake' disabled={running} onClick={() => setStake(value => Number((value + 0.5).toFixed(2)))}>＋</button>
                            </div>
                        </div>
                        <div className='matches-tool__field matches-tool__payout'>
                            <label>Live Deriv payout</label>
                            <div className='matches-tool__payout-value'><strong>{proposal ? `${currency} ${proposal.payout.toFixed(2)}` : quoteLoading ? 'Loading…' : '—'}</strong><b>↑</b></div>
                        </div>
                    </div>
                    <button className={`matches-tool__buy${running ? ' is-running' : ''}`} type='button' disabled={running ? false : (!connected || bestDigit === null || buying || !symbol)} onClick={() => running ? stopContinuousRun() : void startContinuousRun()}>
                        <span>{running ? '■ STOP' : '◎ RUN MATCHES'}</span>
                        <strong>{running ? `LOCKED DIGIT ${runDigit}` : bestDigit === null ? 'WAITING FOR TICKS' : `BEST MATCH ${bestDigit}`}</strong>
                    </button>
                    <div className='matches-tool__summary'>
                        <div><span>◎</span><small>Prediction Digit<strong>{selectedDigit}</strong></small></div>
                        <div><span>◷</span><small>Contract Duration<strong>{selectedTicks} Ticks</strong></small></div>
                        <div><span>%</span><small>Observed Frequency<strong>{probabilities[selectedDigit] === null ? '—' : `${(probabilities[selectedDigit] as number).toFixed(1)}%`}</strong></small></div>
                    </div>
                    <p className='matches-tool__stage-note'>{message || (connected ? 'Live Deriv data · DIGITMATCH · Press RUN to trade the current Best Match until its next live appearance.' : 'Connect and authorize Deriv to load real market data and trading quotes.')}</p>
                    {lastResult && <p className='matches-tool__stage-note' role='status'>{lastResult}</p>}
                </section>
            </div>
        </main>
    );
};

export default MatchesTool;
