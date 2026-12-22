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
                // APIBase may already be fetching active symbols during socket initialization.
                let available = api_base.active_symbols || [];
                if (!(api_base.has_active_symbols && available.length)) {
                    // Wait for APIBase's in-flight request if present, but fall back
                    // to a fresh request if that initialization request failed.
                    if (api_base.active_symbols_promise) {
                        try { await api_base.active_symbols_promise; } catch { /* retry below */ }
                    }
                    if (!active) return;
                    available = api_base.active_symbols?.length
                        ? api_base.active_symbols
                        : await api_base.getActiveSymbols();
                }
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
                    <select className='matches-tool__market-card' aria-label='Select Volatility market' value={symbol} onChange={event => setSymbol(event.target.value)} disabled={!markets.length}>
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
                                <div className={`matches-tool__digit-card matches-tool__digit-card--tone-${digit % 4}${hot ? ' is-hot' : ''}`} key={digit}>
                                    {hot && <span className='matches-tool__hot'>🔥 TOP</span>}
                                    <strong>{digit}</strong>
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
                            {TICK_OPTIONS.map(tick => <button type='button' className={selectedTicks === tick ? 'is-selected' : ''} onClick={() => setSelectedTicks(tick)} key={tick}>{tick}</button>)}
                        </div>
                    </div>
                    <div className='matches-tool__field'>
                        <label>Prediction Digit</label>
                        <div className='matches-tool__prediction-options'>
                            {DIGITS.map(digit => <button type='button' className={selectedDigit === digit ? 'is-selected' : ''} onClick={() => setSelectedDigit(digit)} key={digit}>{digit}</button>)}
                        </div>
                    </div>
                    <div className='matches-tool__money-row'>
                        <div className='matches-tool__field matches-tool__stake'>
                            <label>Stake ({currency})</label>
                            <div className='matches-tool__stake-control'>
                                <button type='button' aria-label='Decrease stake' onClick={() => setStake(value => Math.max(0.35, Number((value - 0.5).toFixed(2))))}>−</button>
                                <strong>{currency} {stake.toFixed(2)}</strong>
                                <button type='button' aria-label='Increase stake' onClick={() => setStake(value => Number((value + 0.5).toFixed(2)))}>＋</button>
                            </div>
                        </div>
                        <div className='matches-tool__field matches-tool__payout'>
                            <label>Live Deriv payout</label>
                            <div className='matches-tool__payout-value'><strong>{proposal ? `${currency} ${proposal.payout.toFixed(2)}` : quoteLoading ? 'Loading…' : '—'}</strong><b>↑</b></div>
                        </div>
                    </div>
                    <button className='matches-tool__buy' type='button' disabled={!connected || !proposal || buying || quoteLoading || !symbol} onClick={() => void executeMatch()}>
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
