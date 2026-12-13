import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { useApiBase } from '@/hooks/useApiBase';
import { manualTradeService } from '../manual-trader/services/manual-trade-service';
import { LogoMark } from '@/components/layout/app-logo/LogoMark';
import './bulk-trader.scss';

type Market = { symbol: string; display_name: string };
type Tick = { quote: number; epoch: number; digit: number };
type BulkContract = { id: number; status: 'OPEN' | 'WON' | 'LOST'; profit: number; buyPrice: number };
type PredictionMode = 'manual' | 'random' | 'anchor';
const MAX_BULK_TRADES = 100;

const lastDigit = (quote: number | string, precision?: number) => {
    const numericQuote = Number(quote);
    const quoteText = Number.isFinite(precision)
        ? numericQuote.toFixed(Math.max(0, Math.min(8, Number(precision))))
        : String(quote);
    const decimals = quoteText.split('.')[1] || '';
    return Number((decimals || quoteText).slice(-1));
};

const BulkTrader = () => {
    const { connectionStatus, isAuthorized } = useApiBase();
    const [markets, setMarkets] = useState<Market[]>([{ symbol: '1HZ100V', display_name: 'Volatility 100 (1s) Index' }]);
    const [marketsLoaded, setMarketsLoaded] = useState(false);
    const [symbol, setSymbol] = useState('1HZ100V');
    const [contract, setContract] = useState<'DIGITMATCH' | 'DIGITDIFF'>('DIGITMATCH');
    const [ticksCount, setTicksCount] = useState('1');
    const [prediction, setPrediction] = useState('4');
    const [predictionMode, setPredictionMode] = useState<PredictionMode>('manual');
    const [stake, setStake] = useState('1.00');
    const [tradeCount, setTradeCount] = useState('30');
    const [windowSize, setWindowSize] = useState(1000);
    const [ticks, setTicks] = useState<Tick[]>([]);
    const [streamStatus, setStreamStatus] = useState<'connecting' | 'live' | 'offline'>('connecting');
    const [status, setStatus] = useState('Connect your Deriv account to begin.');
    const [running, setRunning] = useState(false);
    const [coPilotActive, setCoPilotActive] = useState(false);
    const [autoArmed, setAutoArmed] = useState(false);
    const [autoPlaced, setAutoPlaced] = useState(0);
    const [contracts, setContracts] = useState<BulkContract[]>([]);
    const [error, setError] = useState('');
    const [currency, setCurrency] = useState('USD');
    const [balance, setBalance] = useState<number | null>(null);
    const runLock = useRef(false);
    const contractsRef = useRef(new Map<number, boolean>());
    const coPilotActiveRef = useRef(false);
    const autoArmedRef = useRef(false);
    const autoConfigRef = useRef({ symbol, amount: 1, currency, duration: 1, prediction: 4, target: 1, anchorMission: false, randomDingDong: false });
    const autoPlacedRef = useRef(0);
    const autoExecutingRef = useRef(false);
    const dingDongStageRef = useRef(0);
    const randomAnchorDigitRef = useRef<number | null>(null);
    const randomMiddleDigitRef = useRef<number | null>(null);
    const lastProcessedTickRef = useRef<string | null>(null);
    const placeCoPilotDiffersTradeRef = useRef<() => Promise<void>>(async () => undefined);

    const analysis = useMemo(() => ticks.slice(-windowSize), [ticks, windowSize]);
    const counts = useMemo(() => Array.from({ length: 10 }, (_, digit) => analysis.filter(t => t.digit === digit).length), [analysis]);
    const percentages = useMemo(() => counts.map(count => analysis.length ? count / analysis.length * 100 : 0), [counts, analysis.length]);
    const frequencyRanks = useMemo(() => {
        const distinct = [...new Set(percentages)].sort((a, b) => b - a);
        const top = distinct[0];
        const second = distinct[1];
        const bottom = distinct[distinct.length - 1];
        const secondBottom = distinct[distinct.length - 2];
        return percentages.map(value => ({
            leading: distinct.length > 1 && value === top,
            second: distinct.length > 2 && value === second,
            lowest: distinct.length > 1 && value === bottom,
            secondLowest: distinct.length > 2 && value === secondBottom,
        }));
    }, [percentages]);
    const matches = percentages[Number(prediction)] || 0;
    const differs = Math.max(0, 100 - matches);
    const latest = ticks[ticks.length - 1];
    const latestTickRef = useRef<Tick | undefined>(latest);
    latestTickRef.current = latest;

    useEffect(() => {
        let active = true;
        const load = async () => {
            try {
                const api = api_base.api;
                if (!api || api.connection?.readyState !== 1) return;
                const source = api_base.has_active_symbols && api_base.active_symbols.length
                    ? api_base.active_symbols
                    : await api_base.getActiveSymbols();
                const rows = (source || [])
                    .filter((item: any) => /^Volatility\b/i.test(String(item.display_name || '')) && item.exchange_is_open !== false && item.is_trading_suspended !== true)
                    .map((item: any) => ({ symbol: String(item.symbol), display_name: String(item.display_name || item.symbol) }))
                    .sort((a: Market, b: Market) => a.display_name.localeCompare(b.display_name, undefined, { numeric: true }));
                if (!active) return;
                setMarkets(rows.length ? rows : [{ symbol: '1HZ100V', display_name: 'Volatility 100 (1s) Index' }]);
                if (rows.length) setMarketsLoaded(true);
                if (rows.length) setSymbol(current => rows.some(row => row.symbol === current) ? current : rows[0].symbol);
            } catch (e: any) {
                if (active) setError(e?.message || 'Unable to load Volatility markets.');
            }
        };
        void load();
        const timer = window.setInterval(() => { if (!marketsLoaded) void load(); }, 1200);
        return () => { active = false; window.clearInterval(timer); };
    }, [connectionStatus, marketsLoaded]);

    useEffect(() => {
        const api = api_base.api as any;
        let active = true;
        let subscriptionId = '';
        let starting = false;
        let lastTickAt = Date.now();
        let retryTimer: number | undefined;
        let listener: any;
        const precision = (api_base.pip_sizes as Record<string, number>)?.[symbol];

        const forgetCurrent = () => {
            const id = subscriptionId;
            subscriptionId = '';
            if (id && api?.connection?.readyState === 1) {
                void api.send({ forget: id });
            }
        };

        const start = async () => {
            if (!active || starting || api?.connection?.readyState !== 1 || !symbol) return;
            starting = true;
            try {
                forgetCurrent();
                const response: any = await api.send({
                    ticks_history: symbol,
                    count: 1000,
                    end: 'latest',
                    style: 'ticks',
                    subscribe: 1,
                    adjust_start_time: 1,
                });
                if (!active) {
                    const id = response?.subscription?.id;
                    if (id && api.connection?.readyState === 1) void api.send({ forget: id });
                    return;
                }
                if (response?.error) throw new Error(response.error.message || 'Tick subscription failed.');
                const history = response?.history;
                const initial = (history?.prices || []).map((price: any, index: number) => ({
                    quote: Number(price),
                    epoch: Number(history?.times?.[index] || 0),
                    digit: lastDigit(price, precision),
                })).filter((item: Tick) => Number.isFinite(item.quote) && Number.isFinite(item.epoch));
                if (initial.length) setTicks(initial.slice(-1000));
                subscriptionId = String(response?.subscription?.id || '');
                if (!subscriptionId) throw new Error('Deriv did not confirm a live tick subscription.');
                lastTickAt = Date.now();
                if (response?.tick) {
                    const tick = response.tick;
                    const quote = Number(tick.quote);
                    const epoch = Number(tick.epoch);
                    if (Number.isFinite(quote) && Number.isFinite(epoch)) {
                        setTicks(previous => [...previous, { quote, epoch, digit: lastDigit(tick.quote, precision) }].slice(-1000));
                        lastTickAt = Date.now();
                    }
                }
                setStreamStatus('live');
                setError('');
            } catch (e: any) {
                if (active) {
                    setStreamStatus('connecting');
                    setError(e?.message || 'Reconnecting to live market ticks...');
                }
            } finally {
                starting = false;
            }
        };

        if (!api || api.connection?.readyState !== 1 || !symbol) {
            setStreamStatus('connecting');
        } else {
            setStreamStatus('connecting');
            setTicks([]);
            listener = api.onMessage().subscribe((message: any) => {
                const data = message?.data ?? message;
                if (!active || data?.msg_type !== 'tick' || data.tick?.symbol !== symbol) return;
                const quote = Number(data.tick.quote);
                const epoch = Number(data.tick.epoch);
                if (!Number.isFinite(quote) || !Number.isFinite(epoch)) return;
                lastTickAt = Date.now();
                setTicks(previous => [...previous, { quote, epoch, digit: lastDigit(data.tick.quote, precision) }].slice(-1000));
                setStreamStatus('live');
                setError('');
            });
            void start();
        }

        // Keep the selected market subscribed. If Deriv drops a tick subscription
        // without closing the socket, silently retry it instead of leaving the UI offline.
        retryTimer = window.setInterval(() => {
            if (!active) return;
            if (api?.connection?.readyState !== 1) {
                setStreamStatus('connecting');
                return;
            }
            if (!subscriptionId || Date.now() - lastTickAt > 10000) {
                setStreamStatus('connecting');
                void start();
            }
        }, 3000);

        return () => {
            active = false;
            if (retryTimer !== undefined) window.clearInterval(retryTimer);
            listener?.unsubscribe?.();
            forgetCurrent();
        };
    }, [symbol, connectionStatus]);

    useEffect(() => {
        const info = api_base.account_info as any;
        setCurrency(String(info?.currency || 'USD'));
        const updateBalance = (message: any) => {
            const data = message?.data ?? message;
            if (data?.msg_type === 'balance' && Number.isFinite(Number(data.balance?.balance))) setBalance(Number(data.balance.balance));
        };
        const api = api_base.api as any;
        if (!api) return undefined;
        const sub = api.onMessage().subscribe(updateBalance);
        if (Number.isFinite(Number(info?.balance))) setBalance(Number(info.balance));
        return () => sub?.unsubscribe?.();
    }, [connectionStatus]);

    // Co-Pilot listens only to new live ticks. Auto Anchor and Manual retain
    // their existing fixed-prediction behavior. Auto Random scans all digits for
    // an exact three-tick pattern: X -> one different digit -> X.
    useEffect(() => {
        if (!ticks.length) return;
        const tick = ticks[ticks.length - 1];
        const tickKey = `${tick.epoch}:${tick.quote}`;
        if (lastProcessedTickRef.current === tickKey) return;
        lastProcessedTickRef.current = tickKey;
        if (!autoArmedRef.current || !coPilotActiveRef.current || autoExecutingRef.current) return;

        const config = autoConfigRef.current;
        if (config.randomDingDong) {
            const stage = dingDongStageRef.current;
            if (stage === 0 || randomAnchorDigitRef.current === null) {
                randomAnchorDigitRef.current = tick.digit;
                randomMiddleDigitRef.current = null;
                dingDongStageRef.current = 1;
                return;
            }
            if (stage === 1) {
                if (tick.digit !== randomAnchorDigitRef.current) {
                    randomMiddleDigitRef.current = tick.digit;
                    dingDongStageRef.current = 2;
                }
                return;
            }
            if (tick.digit === randomAnchorDigitRef.current) {
                const matchedAnchor = randomAnchorDigitRef.current;
                const middleDigit = randomMiddleDigitRef.current;
                config.prediction = matchedAnchor;
                setPrediction(String(matchedAnchor));
                dingDongStageRef.current = 0;
                randomAnchorDigitRef.current = null;
                randomMiddleDigitRef.current = null;
                setStatus(`Ding Dong detected: ${matchedAnchor} → ${middleDigit} → ${matchedAnchor}. Executing Differs for digit ${matchedAnchor}.`);
                void placeCoPilotDiffersTradeRef.current();
                return;
            }
            // Slide the three-tick window forward to keep checking consecutive
            // triples, while still requiring exactly one middle digit.
            randomAnchorDigitRef.current = randomMiddleDigitRef.current;
            randomMiddleDigitRef.current = tick.digit;
            dingDongStageRef.current = randomAnchorDigitRef.current === tick.digit ? 1 : 2;
            return;
        }

        const target = config.prediction;
        if (dingDongStageRef.current === 0) {
            if (tick.digit === target) dingDongStageRef.current = 1;
            return;
        }
        if (dingDongStageRef.current === 1) {
            if (tick.digit !== target) dingDongStageRef.current = 2;
            return;
        }
        if (tick.digit === target) {
            dingDongStageRef.current = 0;
            if (!autoExecutingRef.current) void placeCoPilotDiffersTradeRef.current();
        } else {
            dingDongStageRef.current = 0;
        }
    }, [ticks]);

    const placeCoPilotDiffersTrade = async () => {
        if (autoExecutingRef.current || !autoArmedRef.current || !coPilotActiveRef.current) return;
        autoExecutingRef.current = true;
        const config = autoConfigRef.current;
        try {
            const proposal = await manualTradeService.getProposal({
                symbol: config.symbol,
                contractType: 'DIGITDIFF',
                amount: config.amount,
                currency: config.currency,
                duration: config.duration,
                prediction: config.prediction,
            });
            if (!autoArmedRef.current || !coPilotActiveRef.current) return;
            const buy = await manualTradeService.buy(proposal.id, proposal.ask_price);
            const id = Number(buy.contract_id);
            if (!Number.isFinite(id) || id <= 0) throw new Error('Deriv did not return a valid contract ID.');
            const item: BulkContract = {
                id,
                status: 'OPEN',
                profit: 0,
                buyPrice: Number(buy.buy_price || proposal.ask_price),
            };
            contractsRef.current.set(id, true);
            setContracts(rows => [...rows, item]);
            void manualTradeService.observeContract(id, (update: any) => {
                if (!update?.is_sold) return;
                const profit = Number((Number(update.sell_price) - Number(update.buy_price)).toFixed(2));
                if (!Number.isFinite(profit)) return;
                contractsRef.current.delete(id);
                setContracts(rows => rows.map(row => row.id === id
                    ? { ...row, status: profit > 0 ? 'WON' : 'LOST', profit }
                    : row));
            }).catch(() => undefined);

            autoPlacedRef.current += 1;
            setAutoPlaced(autoPlacedRef.current);
            if (autoPlacedRef.current >= config.target) {
                autoArmedRef.current = false;
                setAutoArmed(false);
                dingDongStageRef.current = 0;
                setStatus(`Three Trades Mission completed: all ${config.target} Differs trades were placed. Change the market and arm a new mission.`);
            } else if (config.anchorMission) {
                // Preserve Auto Anchor's existing next-anchor behavior.
                const nextAnchor = latestTickRef.current?.digit;
                if (Number.isInteger(nextAnchor) && nextAnchor >= 0 && nextAnchor <= 9) {
                    config.prediction = nextAnchor;
                    setPrediction(String(nextAnchor));
                    dingDongStageRef.current = 1;
                    setStatus(`Trade ${autoPlacedRef.current}/${config.target} placed. New anchor: ${nextAnchor}. Waiting for ${nextAnchor} → different digit → ${nextAnchor}.`);
                } else {
                    dingDongStageRef.current = 0;
                    setStatus(`Trade ${autoPlacedRef.current}/${config.target} placed. Waiting for the next live digit to become the new anchor.`);
                }
            } else if (config.randomDingDong) {
                // Resume Auto Random from a fresh live tick after this BUY succeeds.
                const nextAnchor = latestTickRef.current?.digit;
                randomAnchorDigitRef.current = Number.isInteger(nextAnchor) && nextAnchor >= 0 && nextAnchor <= 9 ? nextAnchor : null;
                randomMiddleDigitRef.current = null;
                dingDongStageRef.current = randomAnchorDigitRef.current === null ? 0 : 1;
                setStatus(`Trade ${autoPlacedRef.current}/${config.target} placed. Auto Random is listening to digits 0–9 for the next exact X → Y → X pattern.`);
            } else {
                setStatus(`Co-Pilot placed Differs trade ${autoPlacedRef.current}/${config.target}. Waiting for the next Ding Dong signal.`);
            }
        } catch (e: any) {
            setError(e?.message || 'Co-Pilot could not place the Differs trade. It will wait for the next Ding Dong signal.');
            setStatus('Co-Pilot is still monitoring for the next Ding Dong signal.');
        } finally {
            autoExecutingRef.current = false;
        }
    };

    placeCoPilotDiffersTradeRef.current = placeCoPilotDiffersTrade;

    const toggleCoPilot = () => {
        const next = !coPilotActiveRef.current;
        coPilotActiveRef.current = next;
        setCoPilotActive(next);
        if (!next) {
            autoArmedRef.current = false;
            setAutoArmed(false);
            dingDongStageRef.current = 0;
            setStatus('Co-Pilot Deactivated. Manual trading mode is active.');
        } else {
            setStatus('Co-Pilot Activated. Select Differs Buy to arm automatic execution.');
        }
    };

    const startCoPilot = () => {
        if (autoArmedRef.current) return;
        if (!coPilotActiveRef.current) {
            void executeBulk('DIGITDIFF');
            return;
        }
        const count = predictionMode === 'anchor' ? 3 : Number(tradeCount);
        const amount = Number(stake);
        const duration = Number(ticksCount);
        let barrier = Number(prediction);
        if (predictionMode === 'random') {
            // Auto Random discovers the prediction from a live X → Y → X pattern.
            barrier = 0;
        } else if (predictionMode === 'anchor') {
            if (!latest) { setError('Wait for a live tick before using Auto Anchor.'); return; }
            barrier = latest.digit;
        }
        if (!api_base.is_authorized || !api_base.api || api_base.api.connection?.readyState !== 1) {
            setError('Please connect and authorize your Deriv account first.');
            return;
        }
        if (streamStatus !== 'live') { setError('Wait for the live market tick stream.'); return; }
        if (!Number.isInteger(count) || count < 1 || count > MAX_BULK_TRADES) { setError('Number of trades must be between 1 and 100.'); return; }
        if (!Number.isFinite(amount) || amount <= 0 || !Number.isInteger(duration) || duration < 1) { setError('Enter a valid stake and tick duration.'); return; }
        if (predictionMode !== 'random' && (!Number.isInteger(barrier) || barrier < 0 || barrier > 9)) { setError('Prediction must be a digit from 0 to 9.'); return; }
        if (balance !== null && amount * count > balance) {
            setError(`Insufficient balance: ${currency} ${(amount * count).toFixed(2)} is required for this order.`);
            return;
        }
        setPrediction(predictionMode === 'random' ? '—' : String(barrier));
        autoConfigRef.current = { symbol, amount, currency, duration, prediction: barrier, target: count, anchorMission: predictionMode === 'anchor', randomDingDong: predictionMode === 'random' };
        autoPlacedRef.current = 0;
        setAutoPlaced(0);
        setContracts([]);
        setError('');
        randomAnchorDigitRef.current = null;
        randomMiddleDigitRef.current = null;
        // Auto Anchor keeps its existing live-tick anchor. Auto Random begins
        // scanning fresh incoming ticks across all ten digits.
        dingDongStageRef.current = predictionMode === 'anchor' ? 1 : 0;
        lastProcessedTickRef.current = latest ? `${latest.epoch}:${latest.quote}` : null;
        autoArmedRef.current = true;
        setAutoArmed(true);
        setStatus(predictionMode === 'anchor'
            ? `Three Trades Mission armed on ${symbol}. Anchor: ${barrier}. Waiting for ${barrier} → different digit → ${barrier}.`
            : predictionMode === 'random'
              ? `Auto Random armed for ${count} Differs trades on ${symbol}. Listening to digits 0–9 for an exact X → one different digit → X pattern.`
              : `Co-Pilot armed for ${count} Differs trades on manually selected digit ${barrier}. Waiting for ${barrier} → different digit → ${barrier}.`);
    };

    useEffect(() => {
        const api = api_base.api as any;
        if (!api) return undefined;
        const listener = api.onMessage().subscribe(({ data }: any) => {
            if (data?.msg_type !== 'proposal_open_contract') return;
            const item = data.proposal_open_contract;
            if (!item?.is_sold) return;
            const id = Number(item.contract_id);
            if (!contractsRef.current.has(id)) return;
            contractsRef.current.delete(id);
            const profit = Number((Number(item.sell_price) - Number(item.buy_price)).toFixed(2));
            if (!Number.isFinite(profit)) return;
            setContracts(rows => rows.map(row => row.id === id ? { ...row, status: profit > 0 ? 'WON' : 'LOST', profit } : row));
        });
        return () => listener?.unsubscribe?.();
    }, [connectionStatus]);

    const executeBulk = async (selectedContract: 'DIGITMATCH' | 'DIGITDIFF' = contract) => {
        if (runLock.current) return;
        const count = Number(tradeCount);
        const amount = Number(stake);
        const duration = Number(ticksCount);
        const barrier = Number(prediction);
        if (!api_base.is_authorized || !api_base.api || api_base.api.connection?.readyState !== 1) { setError('Please connect and authorize your Deriv account first.'); return; }
        if (streamStatus !== 'live') { setError('Wait for the live market tick stream.'); return; }
        if (!Number.isInteger(count) || count < 1 || count > MAX_BULK_TRADES) { setError('Number of trades must be between 1 and 100.'); return; }
        if (!Number.isFinite(amount) || amount <= 0 || !Number.isInteger(duration) || duration < 1) { setError('Enter a valid stake and tick duration.'); return; }
        if (!Number.isInteger(barrier) || barrier < 0 || barrier > 9) { setError('Prediction must be a digit from 0 to 9.'); return; }
        const total = amount * count;
        if (balance !== null && total > balance) { setError(`Insufficient balance: ${currency} ${total.toFixed(2)} is required for this bulk order.`); return; }

        runLock.current = true;
        setRunning(true);
        setError('');
        setContracts([]);
        setStatus(`Preparing ${count} separate ${selectedContract === 'DIGITMATCH' ? 'Matches' : 'Differs'} contracts for digit ${barrier}...`);
        const created: BulkContract[] = [];
        let failed = 0;
        try {
            // Each order gets its own proposal and BUY. All orders share the exact
            // same market, contract, duration, stake and prediction digit.
            const outcomes = await Promise.all(Array.from({ length: count }, async (_, index) => {
                try {
                    const proposal = await manualTradeService.getProposal({
                        symbol, contractType: selectedContract, amount, currency, duration, prediction: barrier,
                    });
                    const buy = await manualTradeService.buy(proposal.id, proposal.ask_price);
                    return { id: Number(buy.contract_id), status: 'OPEN' as const, profit: 0, buyPrice: Number(buy.buy_price || proposal.ask_price), index };
                } catch (e: any) {
                    failed += 1;
                    return { error: e?.message || `Contract ${index + 1} failed.` };
                }
            }));
            outcomes.forEach((item: any) => {
                if (item?.id) {
                    created.push({ id: item.id, status: item.status, profit: 0, buyPrice: item.buyPrice });
                    contractsRef.current.set(item.id, true);
                }
            });
            // Publish the complete batch before attaching observers. A one-tick
            // contract can settle immediately, so this avoids losing its result
            // to a late initial setState.
            setContracts(created);
            created.forEach(item => {
                void manualTradeService.observeContract(item.id, (update: any) => {
                    if (!update?.is_sold) return;
                    const profit = Number((Number(update.sell_price) - Number(update.buy_price)).toFixed(2));
                    if (!Number.isFinite(profit)) return;
                    contractsRef.current.delete(item.id);
                    setContracts(rows => rows.map(row => row.id === item.id ? { ...row, status: profit > 0 ? 'WON' : 'LOST', profit } : row));
                }).catch(() => undefined);
            });
            const placed = created.length;
            setStatus(failed
                ? `Bulk execution finished: ${placed} contracts placed, ${failed} failed. Each successful contract is monitored separately.`
                : `Bulk execution successful: all ${placed} separate contracts purchased. Results are tracked individually.`);
            if (!placed) setError('No contracts were purchased. Check the account, market and contract availability, then try again.');
        } catch (e: any) {
            setError(e?.message || 'Bulk execution failed.');
            setStatus('Bulk execution failed.');
        } finally {
            runLock.current = false;
            setRunning(false);
        }
    };

    const placed = contracts.length;
    const settled = contracts.filter(item => item.status !== 'OPEN');
    const totalProfit = settled.reduce((sum, item) => sum + item.profit, 0);
    const totalStake = Number(stake || 0) * Number(tradeCount || 0);

    return (
        <section className='bulk-trader'>
            <div className='bt-heading'><div className='bt-heading-title'><span className='bt-eyebrow'>ODI TRADERS</span><h2>Bulk Trader</h2></div><button type='button' className={`bt-brand-mark bt-copilot-toggle${coPilotActive ? ' is-active' : ''}`} aria-label={coPilotActive ? 'Deactivate Co-Pilot' : 'Activate Co-Pilot'} aria-pressed={coPilotActive} onClick={toggleCoPilot}><LogoMark height={32} /><span className='bt-brand-label'>Co-Pilot</span><small>{coPilotActive ? 'ACTIVATED' : 'DEACTIVATED'}</small></button><div className='bt-connection-indicators'><span className={isAuthorized ? 'bt-authorized' : 'bt-unauthorized'}>{isAuthorized ? 'DERIV ACCOUNT CONNECTED' : 'DERIV ACCOUNT NOT CONNECTED'}</span><span className={streamStatus === 'live' ? 'bt-live' : 'bt-offline'}>{streamStatus === 'live' ? '● MARKET LIVE' : '● MARKET OFFLINE'}</span></div></div>
            <div className='bt-select-grid'>
                <label><span>MARKET</span><select value={symbol} disabled={autoArmed} onChange={e => setSymbol(e.target.value)}>{markets.map(item => <option key={item.symbol} value={item.symbol}>{item.display_name}</option>)}</select></label>
                <label><span>CONTRACT TYPE</span><select value={contract} disabled={autoArmed} onChange={e => setContract(e.target.value as any)}><option value='DIGITMATCH'>Matches</option><option value='DIGITDIFF'>Differs</option></select></label>
            </div>
            <div className='bt-input-grid'>
                <label><span>NUMBER OF TICKS</span><input type='number' min='15' max='1000' step='1' disabled={autoArmed} value={windowSize} onChange={e => setWindowSize(Math.max(15, Math.min(1000, Number(e.target.value) || 15)))} /></label>
                <div className='bt-prediction-control'><span>PREDICTION MODE</span><div className='bt-prediction-modes' role='group' aria-label='Co-Pilot prediction mode'><button type='button' className={predictionMode === 'manual' ? 'active' : ''} disabled={autoArmed} aria-pressed={predictionMode === 'manual'} onClick={() => setPredictionMode('manual')}>Manual</button><button type='button' className={predictionMode === 'random' ? 'active' : ''} disabled={autoArmed} aria-pressed={predictionMode === 'random'} onClick={() => setPredictionMode('random')}>Auto Random</button><button type='button' className={predictionMode === 'anchor' ? 'active' : ''} disabled={autoArmed} aria-pressed={predictionMode === 'anchor'} onClick={() => setPredictionMode('anchor')}>Auto Anchor</button></div><span className='bt-prediction-caption'>{predictionMode === 'manual' ? 'Choose a digit below' : predictionMode === 'random' ? 'Scans digits 0–9 for an exact X → one different digit → X pattern' : 'Uses the latest live tick digit when armed'}</span><output className='bt-prediction-value' aria-live='polite'>{prediction}</output></div>
            </div>
            <div className='bt-current'><span>CURRENT TICK</span><strong>{latest ? latest.quote.toFixed((api_base.pip_sizes as any)?.[symbol] ?? 2) : '—'}</strong></div>
            <div className='bt-digit-grid' aria-label='Digit frequency panel'>{percentages.map((percent, digit) => {
                const rank = frequencyRanks[digit];
                const isCurrent = latest?.digit === digit;
                return <button type='button' className={`bt-digit${rank.leading ? ' is-leading' : ''}${rank.second ? ' is-second' : ''}${rank.lowest ? ' is-lowest' : ''}${rank.secondLowest ? ' is-second-lowest' : ''}${isCurrent ? ' is-current' : ''}${prediction === String(digit) ? ' is-selected' : ''}`} key={digit} aria-label={`Select prediction digit ${digit}`} aria-pressed={prediction === String(digit)} disabled={autoArmed} onClick={() => setPrediction(String(digit))}>
                    <span className='bt-ring'>
                        <b>{digit}</b><small>{percent.toFixed(2)}%</small>
                        {isCurrent && <i className='bt-tick-cursor' aria-label='Latest tick' />}
                    </span>
                </button>;
            })}</div>
            <div className='bt-signals' aria-label='Recent prediction signals'>{analysis.slice(-8).map((tick, index) => <span key={tick.epoch + '-' + index} className={tick.digit === Number(prediction) ? 'is-match' : 'is-differ'}>{tick.digit === Number(prediction) ? 'M' : 'D'}</span>)}</div>
            <div className='bt-input-grid bt-order-inputs'>
                <label><span>TICKS</span><input type='number' min='1' disabled={autoArmed} value={ticksCount} onChange={e => setTicksCount(e.target.value)} /></label>
                <label><span>STAKE ({currency})</span><input type='number' min='0.35' step='0.01' disabled={autoArmed} value={stake} onChange={e => setStake(e.target.value)} /></label>
                <label><span>{predictionMode === 'anchor' ? 'MISSION TRADES' : 'NO OF TRADES'}</span><input type='number' min={predictionMode === 'anchor' ? 3 : 1} max={MAX_BULK_TRADES} step='1' disabled={autoArmed || predictionMode === 'anchor'} value={predictionMode === 'anchor' ? '3' : tradeCount} onChange={e => setTradeCount(e.target.value)} /></label>
            </div>
            <div className='bt-match-grid' aria-label='Buy contract type'><button type='button' className={`bt-differs${autoArmed ? ' is-armed' : ''}`} disabled={running || autoExecutingRef.current} onClick={() => { setContract('DIGITDIFF'); startCoPilot(); }}><b>{coPilotActive ? (autoArmed ? 'DING DONG LISTENING' : 'ARM CO-PILOT') : 'BUY DIFFERS'}</b><strong>{differs.toFixed(2)}%</strong></button><button type='button' className='bt-matches' disabled={running} onClick={() => { setContract('DIGITMATCH'); void executeBulk('DIGITMATCH'); }}><b>BUY MATCHES</b><strong>{matches.toFixed(2)}%</strong></button></div>
            <div className='bt-total'><span>ESTIMATED TOTAL STAKE</span><strong>{currency} {Number.isFinite(totalStake) ? totalStake.toFixed(2) : '0.00'}</strong></div>
            {coPilotActive && <p className='bt-copilot-status' role='status'>Co-Pilot {autoArmed ? 'is monitoring live digits' : 'is activated'} · {autoPlaced}/{autoConfigRef.current.target} trades placed</p>}<p className='bt-status'>{status}</p>
            {error && <p className='bt-error' role='alert'>{error}</p>}
            {placed > 0 && <div className='bt-results'><div className='bt-results-head'><b>Bulk execution results</b><span>{settled.length}/{placed} settled</span></div><div className='bt-result-stats'><span>Placed <b>{placed}</b></span><span>Open <b>{placed - settled.length}</b></span><span>Net P/L <b className={totalProfit >= 0 ? 'positive' : 'negative'}>{currency} {totalProfit.toFixed(2)}</b></span></div><div className='bt-contract-list'>{contracts.map((item, index) => <div key={item.id}><span>#{index + 1} · {item.id}</span><b className={item.status === 'OPEN' ? 'open' : item.status === 'WON' ? 'positive' : 'negative'}>{item.status === 'OPEN' ? 'OPEN' : `${item.status} · ${item.profit >= 0 ? '+' : ''}${item.profit.toFixed(2)}`}</b></div>)}</div></div>}
        </section>
    );
};

export default BulkTrader;
