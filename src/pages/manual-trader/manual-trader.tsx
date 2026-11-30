import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';

import { manualTradeService } from './services/manual-trade-service';
import { TradeControls } from './components/trade-controls';
import { TradeHistory } from './components/trade-history';
import { ManualTraderAnalysisDashboard } from './components/analysis-dashboard';
import { ManualTraderDistributionPanels } from './components/distribution-dashboard';
import { ManualContractType, ManualMarketSymbol, ManualTradeRecord } from './types';
import './manual-trader.scss';

const TICK_WINDOW = 1000;
type TDigitTick = { quote: number; epoch: number; digit: number };
type TradeSide = 'over' | 'under';
type PayoutQuotes = { over: number | null; under: number | null };
type TradeResultHighlight = { digit: number; status: 'won' | 'lost'; profit: number; currency: string; key: string };
type TradeNotification = { status: 'won' | 'lost'; profit: number; currency: string; key: string };

const getLastDigit = (quote: number | string, precision?: number) => {
    const numericQuote = Number(quote);
    const quoteText = Number.isFinite(precision) ? numericQuote.toFixed(precision) : String(quote);
    const decimals = quoteText.split('.')[1] || '';
    return Number((decimals || quoteText).slice(-1));
};

const ManualTrader = () => {
    const [symbols, setSymbols] = useState<ManualMarketSymbol[]>([]);
    const [symbol, setSymbol] = useState('');
    const [contractType, setContractType] = useState<ManualContractType>('DIGITOVER');
    const [duration, setDuration] = useState(1);
    const [stake, setStake] = useState('0.00');
    const [prediction, setPrediction] = useState(5);
    const [digitTicks, setDigitTicks] = useState<TDigitTick[]>([]);
    const [selectedAnalysisWindow, setSelectedAnalysisWindow] = useState(1000);
    const analysisTicks = useMemo(() => digitTicks.slice(-selectedAnalysisWindow), [digitTicks, selectedAnalysisWindow]);
    const [tickConnection, setTickConnection] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
    const [socketReady, setSocketReady] = useState(false);
    const [socketGeneration, setSocketGeneration] = useState(0);
    const [tickError, setTickError] = useState('');
    const [payoutQuotes, setPayoutQuotes] = useState<PayoutQuotes>({ over: null, under: null });
    const [buyingSide, setBuyingSide] = useState<TradeSide | null>(null);
    const [tradeError, setTradeError] = useState('');
    const [tradeResultHighlight, setTradeResultHighlight] = useState<TradeResultHighlight | null>(null);
    const [tradeNotification, setTradeNotification] = useState<TradeNotification | null>(null);
    const notificationTimer = useRef<number | null>(null);
    const completedContracts = useRef(new Set<number>());
    const recoveryStartedContracts = useRef(new Set<number>());
    const latestDigitTickRef = useRef<TDigitTick | null>(null);
    const lastLiveTickAtRef = useRef(0);
    const loadingSymbolsRef = useRef(false);
    const lastSocketRef = useRef<{ api: any; ready: boolean }>({ api: null, ready: false });
    const buyLock = useRef(false);
    const accountKey = String((api_base.account_info as any)?.loginid || 'guest');
    const historyStorageKey = `gtraders_manual_trader_history_${accountKey}`;
    const [trades, setTrades] = useState<ManualTradeRecord[]>(() => {
        try {
            return JSON.parse(window.sessionStorage.getItem(historyStorageKey) || '[]') as ManualTradeRecord[];
        } catch {
            return [];
        }
    });
    const [connection, setConnection] = useState(api_base.getConnectionStatus());
    const currency = String((api_base.account_info as any)?.currency || 'USD');

    const loadSymbols = useCallback(async () => {
        if (loadingSymbolsRef.current) return;
        loadingSymbolsRef.current = true;
        try {
            // The shared API can be created/replaced asynchronously. Only
            // discover symbols once its current socket is actually open.
            const currentApi = api_base.api;
            if (!currentApi || currentApi.connection?.readyState !== 1) return;

            const available = api_base.has_active_symbols && api_base.active_symbols.length
                ? api_base.active_symbols
                : await api_base.getActiveSymbols();

            const orderedMarkets = (available || [])
                .filter((item: any) =>
                    /^Volatility\b/i.test(String(item.display_name || '')) &&
                    item.exchange_is_open !== false &&
                    item.is_trading_suspended !== true
                )
                .map((item: any) => ({
                    symbol: item.symbol,
                    display_name: item.display_name || item.symbol,
                    market: item.market,
                    exchange_is_open: item.exchange_is_open,
                    is_trading_suspended: item.is_trading_suspended,
                }))
                .sort((a: ManualMarketSymbol, b: ManualMarketSymbol) =>
                    a.display_name.localeCompare(b.display_name, undefined, { numeric: true, sensitivity: 'base' })
                );

            if (!orderedMarkets.length) {
                throw new Error(`The Deriv connection returned ${available?.length || 0} symbols, but none matched the tradable Volatility Index list.`);
            }

            setSymbols(orderedMarkets);
            setSymbol(current => orderedMarkets.some(item => item.symbol === current) ? current : orderedMarkets[0].symbol);
            setTickError('');
        } catch (error: any) {
            setTickError(error?.message || 'Unable to load Volatility markets from the Deriv connection.');
        } finally {
            loadingSymbolsRef.current = false;
        }
    }, []);

    // Track the actual API object, not only the global status event. APIBase
    // can replace its socket during reconnect; this polling detects that
    // replacement and restarts this page's own tick subscription.
    useEffect(() => {
        const syncConnection = () => {
            const currentApi = api_base.api;
            const ready = currentApi?.connection?.readyState === 1;
            const previous = lastSocketRef.current;
            setConnection(api_base.getConnectionStatus());
            setSocketReady(ready);

            if (ready && (!previous.ready || previous.api !== currentApi)) {
                setSocketGeneration(generation => generation + 1);
            }
            lastSocketRef.current = { api: currentApi, ready };

            if (ready && symbols.length === 0) {
                void loadSymbols();
            }
        };

        syncConnection();
        const interval = window.setInterval(syncConnection, 500);
        return () => window.clearInterval(interval);
    }, [loadSymbols, symbols.length]);

    useEffect(() => {
        if (!socketReady) {
            setTickConnection(symbol ? 'connecting' : 'disconnected');
        }
    }, [socketReady, symbol]);

    useEffect(() => {
        const sharedApi = api_base.api as any;
        if (!symbol || !socketReady || !sharedApi || sharedApi.connection?.readyState !== 1) {
            setTickConnection(symbol ? 'connecting' : 'disconnected');
            if (!symbol) setDigitTicks([]);
            return undefined;
        }

        let active = true;
        let subscriptionId = '';
        let retryTimer: number | null = null;
        let subscriptionInFlight = false;
        const precision = (api_base.pip_sizes as Record<string, number>)?.[symbol];
        latestDigitTickRef.current = null;
        lastLiveTickAtRef.current = Date.now();
        setDigitTicks([]);
        setTickError('');
        setTickConnection('connecting');

        const handleTick = (tick: any) => {
            if (!active || tick?.symbol !== symbol) return;
            const quote = Number(tick.quote);
            const epoch = Number(tick.epoch);
            if (!Number.isFinite(quote) || !Number.isFinite(epoch)) return;

            const nextTick = { quote, epoch, digit: getLastDigit(tick.quote, precision) };
            latestDigitTickRef.current = nextTick;
            lastLiveTickAtRef.current = Date.now();
            setTickConnection('connected');
            setTickError('');
            setDigitTicks(previous => {
                const last = previous[previous.length - 1];
                if (last?.epoch === nextTick.epoch && last?.quote === nextTick.quote) return previous;
                return [...previous, nextTick].slice(-TICK_WINDOW);
            });
        };

        const messageSubscription = sharedApi.onMessage().subscribe(({ data }: { data: any }) => {
            if (data?.msg_type === 'tick') handleTick(data.tick);
        });

        const startSubscription = async () => {
            if (!active || subscriptionInFlight || api_base.api !== sharedApi || sharedApi.connection?.readyState !== 1) return;
            subscriptionInFlight = true;
            try {
                const response = await sharedApi.send({
                    ticks_history: symbol,
                    adjust_start_time: 1,
                    count: TICK_WINDOW,
                    end: 'latest',
                    style: 'ticks',
                    subscribe: 1,
                });
                if (!active) return;
                if (response?.error) {
                    throw new Error(response.error.message || response.error.code || 'Deriv rejected the tick request.');
                }

                const history = response?.history;
                const prices: (number | string)[] = history?.prices || [];
                const times: number[] = history?.times || [];
                const historicalTicks = prices.map((price, index) => ({
                    quote: Number(price),
                    epoch: Number(times[index] || 0),
                    digit: getLastDigit(price, precision),
                })).filter(tick => Number.isFinite(tick.quote) && Number.isFinite(tick.epoch));

                if (historicalTicks.length) {
                    setDigitTicks(historicalTicks.slice(-TICK_WINDOW));
                    latestDigitTickRef.current = historicalTicks[historicalTicks.length - 1];
                }

                subscriptionId = String(response?.subscription?.id || '');
                if (!subscriptionId) {
                    throw new Error('Deriv returned history but did not confirm a live tick subscription.');
                }
                if (response?.tick) handleTick(response.tick);
                setTickError('');
                setTickConnection('connected');
                lastLiveTickAtRef.current = Date.now();
            } catch (error: any) {
                if (!active) return;
                setTickError(error?.message || 'Unable to subscribe to live ticks through the shared Deriv connection.');
                setTickConnection('disconnected');
                retryTimer = window.setTimeout(() => {
                    void startSubscription();
                }, 2000);
            } finally {
                subscriptionInFlight = false;
            }
        };

        void startSubscription();
        const watchdog = window.setInterval(() => {
            if (!active || subscriptionInFlight || Date.now() - lastLiveTickAtRef.current < 15000) return;
            if (subscriptionId && sharedApi.connection?.readyState === 1) {
                try {
                    void sharedApi.send({ forget: subscriptionId });
                } catch {
                    // A reconnect will be detected by the API-object watcher.
                }
            }
            subscriptionId = '';
            lastLiveTickAtRef.current = Date.now();
            void startSubscription();
        }, 5000);

        return () => {
            active = false;
            window.clearInterval(watchdog);
            if (retryTimer !== null) window.clearTimeout(retryTimer);
            messageSubscription?.unsubscribe?.();
            if (subscriptionId && sharedApi?.connection?.readyState === 1) {
                try {
                    void sharedApi.send({ forget: subscriptionId });
                } catch {
                    // The shared API may already be reconnecting.
                }
            }
        };
    }, [symbol, socketReady, socketGeneration]);

    useEffect(() => {
        let active = true;
        const amount = Number(stake);
        if (!socketReady || !api_base.api || !api_base.is_authorized || !symbol || !Number.isFinite(amount) || amount <= 0) {
            setPayoutQuotes({ over: null, under: null });
            return () => { active = false; };
        }

        setPayoutQuotes({ over: null, under: null });
        const quoteTypes: Record<string, { over: ManualContractType; under: ManualContractType }> = {
            DIGITOVER: { over: 'DIGITOVER', under: 'DIGITUNDER' },
            DIGITEVEN: { over: 'DIGITEVEN', under: 'DIGITODD' },
            DIGITMATCH: { over: 'DIGITMATCH', under: 'DIGITDIFF' },
            CALL: { over: 'CALL', under: 'PUT' },
        };
        const group = contractType === 'DIGITUNDER' ? 'DIGITOVER'
            : contractType === 'DIGITODD' ? 'DIGITEVEN'
                : contractType === 'DIGITDIFF' ? 'DIGITMATCH'
                    : contractType === 'PUT' ? 'CALL' : contractType;
        const types = quoteTypes[group] || quoteTypes.DIGITOVER;
        const options = (side: TradeSide) => ({
            symbol,
            contractType: types[side],            amount,
            currency,
            duration,
            prediction,
        });

        Promise.all([
            manualTradeService.getProposal(options('over')),
            manualTradeService.getProposal(options('under')),
        ]).then(([over, under]) => {
            if (active) setPayoutQuotes({ over: over.payout, under: under.payout });
        }).catch(() => {
            if (active) setPayoutQuotes({ over: null, under: null });
        });

        return () => { active = false; };
    }, [socketReady, symbol, contractType, stake, currency, duration, prediction]);

    useEffect(() => {
        try {
            window.sessionStorage.setItem(historyStorageKey, JSON.stringify(trades));
        } catch {
            // Keep the live workspace usable if browser storage is unavailable.
        }
    }, [historyStorageKey, trades]);

    const selectedSymbol = useMemo(() => symbols.find(item => item.symbol === symbol), [symbols, symbol]);

    const clearTradeResultHighlight = useCallback((key: string) => {
        setTradeResultHighlight(current => current?.key === key ? null : current);
    }, []);

    useEffect(() => () => {
        if (notificationTimer.current !== null) window.clearTimeout(notificationTimer.current);
    }, []);

    const executeTrade = useCallback(async (side: TradeSide) => {
        if (buyLock.current) return;
        buyLock.current = true;
        setBuyingSide(side);
        setTradeError('');
        const amount = Number(stake);        let tradeStage: 'proposal' | 'purchase' | 'monitoring' = 'proposal';

        try {
            if (!api_base.api || !api_base.is_authorized) {
                throw new Error('Please connect and authorize your Deriv account first.');
            }
            if (!symbol) throw new Error('Please select a Volatility market.');
            if (!Number.isFinite(amount) || amount <= 0) throw new Error('Please set a stake greater than zero.');

            const quoteTypes: Record<string, { over: ManualContractType; under: ManualContractType }> = {
                DIGITOVER: { over: 'DIGITOVER', under: 'DIGITUNDER' },
                DIGITEVEN: { over: 'DIGITEVEN', under: 'DIGITODD' },
                DIGITMATCH: { over: 'DIGITMATCH', under: 'DIGITDIFF' },
                CALL: { over: 'CALL', under: 'PUT' },
            };
            const group = contractType === 'DIGITUNDER' ? 'DIGITOVER'
                : contractType === 'DIGITODD' ? 'DIGITEVEN'
                    : contractType === 'DIGITDIFF' ? 'DIGITMATCH'
                        : contractType === 'PUT' ? 'CALL' : contractType;
            const selectedContract = quoteTypes[group]?.[side];
            if (!selectedContract) throw new Error('This contract selection is not supported.');

            const proposal = await manualTradeService.getProposal({
                symbol,
                contractType: selectedContract,
                amount,
                currency,
                duration,
                prediction,
            });
            tradeStage = 'purchase';

            // Over 2 safeguard: recheck the newest received market tick after
            // the proposal round-trip and immediately before submitting the buy.
            // This is a client-side strategy filter; Deriv still determines the
            // contract's actual entry and settlement ticks on its servers.
            if (selectedContract === 'DIGITOVER' && prediction === 2) {
                const latestTick = latestDigitTickRef.current;
                if (!latestTick) {
                    throw new Error('Over 2 purchase rejected: waiting for a live market tick. Please try again.');
                }
                if (latestTick.digit >= 3) {
                    throw new Error(`Over 2 purchase rejected: the latest live digit is ${latestTick.digit}. Wait for a digit from 0 to 2.`);
                }
            }

            const purchase = await manualTradeService.buy(proposal.id, proposal.ask_price);
            const contractId = Number(purchase.contract_id);
            const record: ManualTradeRecord = {
                contract_id: contractId,
                contract_type: selectedContract,
                symbol,
                symbol_name: selectedSymbol?.display_name || symbol,
                buy_price: Number(purchase.buy_price ?? proposal.ask_price),
                stake_amount: amount,
                payout: proposal.payout,
                currency,
                status: 'open',
                purchase_time: Date.now(),
            };
            setContractType(selectedContract);
            setTrades(previous => [record, ...previous]);
            tradeStage = 'monitoring';
            void manualTradeService.observeContract(contractId, contract => {
                const contractStatus = String(contract.status || 'open');
                const status: ManualTradeRecord['status'] =
                    contractStatus === 'won' ? 'won'
                        : contractStatus === 'lost' ? 'lost'
                            : contractStatus === 'sold' ? 'sold' : 'open';
                const profit = Number(contract.profit);
                setTrades(previous => previous.map(item => item.contract_id === contractId ? {
                    ...item,
                    status,
                    ...(Number.isFinite(profit) ? { profit } : {}),
                    ...(contract.entry_spot !== undefined ? { entry_tick: contract.entry_spot } : contract.entry_tick !== undefined ? { entry_tick: contract.entry_tick } : {}),
                    ...(contract.exit_spot !== undefined ? { exit_tick: contract.exit_spot } : contract.exit_tick !== undefined ? { exit_tick: contract.exit_tick } : {}),
                } : item));

                const resultSpot = contract.exit_spot ?? contract.exit_tick ?? contract.current_spot;
                if ((status === 'won' || status === 'lost') && Number.isFinite(profit) && resultSpot !== undefined && !completedContracts.current.has(contractId)) {
                    completedContracts.current.add(contractId);
                    const exitPrecision = (api_base.pip_sizes as Record<string, number>)?.[symbol];
                    const resultDigit = getLastDigit(resultSpot, exitPrecision);
                    const resultKey = `${contractId}-${status}-${String(resultSpot)}-${Date.now()}`;
                    const result = { digit: resultDigit, status, profit, currency, key: resultKey } as TradeResultHighlight;
                    setTradeResultHighlight(result);
                    setTradeNotification({ status, profit, currency, key: resultKey });
                    if (notificationTimer.current !== null) window.clearTimeout(notificationTimer.current);
                    notificationTimer.current = window.setTimeout(() => setTradeNotification(null), 5000);
                }

                // One-step 1.5x recovery is limited to the exact Over 2 / Under 7 pair.
                // A losing manual Over 2 buys one Under 7; a losing manual Under 7 buys one Over 2.
                // Recovery contracts are explicitly marked and can never trigger another recovery.
                const isRecoveryPair =
                    !record.is_recovery &&
                    ((selectedContract === 'DIGITOVER' && prediction === 2) ||
                        (selectedContract === 'DIGITUNDER' && prediction === 7));
                if (status === 'lost' && isRecoveryPair && !recoveryStartedContracts.current.has(contractId)) {
                    recoveryStartedContracts.current.add(contractId);
                    const recoveryContractType: ManualContractType =
                        selectedContract === 'DIGITOVER' ? 'DIGITUNDER' : 'DIGITOVER';
                    const recoveryPrediction = selectedContract === 'DIGITOVER' ? 7 : 2;
                    const recoveryAmount = Number((amount * 1.5).toFixed(2));
                    const recoverySide: TradeSide = selectedContract === 'DIGITOVER' ? 'under' : 'over';

                    void (async () => {
                        buyLock.current = true;
                        setBuyingSide(recoverySide);
                        setTradeError('');
                        try {
                            if (!api_base.api || !api_base.is_authorized) {
                                throw new Error('Deriv authorization was lost before the recovery purchase.');
                            }
                            const recoveryProposal = await manualTradeService.getProposal({
                                symbol,
                                contractType: recoveryContractType,
                                amount: recoveryAmount,
                                currency,
                                duration,
                                prediction: recoveryPrediction,
                            });
                            const recoveryPurchase = await manualTradeService.buy(
                                recoveryProposal.id,
                                recoveryProposal.ask_price
                            );
                            const recoveryContractId = Number(recoveryPurchase.contract_id);
                            const recoveryRecord: ManualTradeRecord = {
                                contract_id: recoveryContractId,
                                contract_type: recoveryContractType,
                                symbol,
                                symbol_name: selectedSymbol?.display_name || symbol,
                                buy_price: Number(recoveryPurchase.buy_price ?? recoveryProposal.ask_price),
                                stake_amount: recoveryAmount,
                                payout: recoveryProposal.payout,
                                currency,
                                status: 'open',
                                purchase_time: Date.now(),
                                is_recovery: true,
                                recovery_for: contractId,
                            };

                            // Reflect the automatically selected opposite contract in the controls.
                            setContractType(recoveryContractType);
                            setPrediction(recoveryPrediction);
                            setTrades(previous => [recoveryRecord, ...previous]);

                            void manualTradeService.observeContract(recoveryContractId, recoveryContract => {
                                const recoveryStatusText = String(recoveryContract.status || 'open');
                                const recoveryStatus: ManualTradeRecord['status'] =
                                    recoveryStatusText === 'won' ? 'won'
                                        : recoveryStatusText === 'lost' ? 'lost'
                                            : recoveryStatusText === 'sold' ? 'sold' : 'open';

                                // Once the single recovery contract settles, restore the
                                // original contract and barrier selected for the manual trade.
                                if (recoveryStatus === 'won' || recoveryStatus === 'lost') {
                                    setContractType(selectedContract);                                    setPrediction(prediction);
                                }

                                const recoveryProfit = Number(recoveryContract.profit);
                                setTrades(previous => previous.map(item => item.contract_id === recoveryContractId ? {
                                    ...item,
                                    status: recoveryStatus,
                                    ...(Number.isFinite(recoveryProfit) ? { profit: recoveryProfit } : {}),
                                    ...(recoveryContract.entry_spot !== undefined ? { entry_tick: recoveryContract.entry_spot } : recoveryContract.entry_tick !== undefined ? { entry_tick: recoveryContract.entry_tick } : {}),
                                    ...(recoveryContract.exit_spot !== undefined ? { exit_tick: recoveryContract.exit_spot } : recoveryContract.exit_tick !== undefined ? { exit_tick: recoveryContract.exit_tick } : {}),
                                } : item));

                                const recoveryResultSpot = recoveryContract.exit_spot ?? recoveryContract.exit_tick ?? recoveryContract.current_spot;
                                if ((recoveryStatus === 'won' || recoveryStatus === 'lost') &&
                                    Number.isFinite(recoveryProfit) &&
                                    recoveryResultSpot !== undefined &&
                                    !completedContracts.current.has(recoveryContractId)) {
                                    completedContracts.current.add(recoveryContractId);
                                    const exitPrecision = (api_base.pip_sizes as Record<string, number>)?.[symbol];
                                    const resultDigit = getLastDigit(recoveryResultSpot, exitPrecision);
                                    const resultKey = `${recoveryContractId}-${recoveryStatus}-${String(recoveryResultSpot)}-${Date.now()}`;
                                    setTradeResultHighlight({
                                        digit: resultDigit,
                                        status: recoveryStatus,
                                        profit: recoveryProfit,
                                        currency,
                                        key: resultKey,
                                    });
                                    setTradeNotification({
                                        status: recoveryStatus,
                                        profit: recoveryProfit,
                                        currency,
                                        key: resultKey,
                                    });
                                    if (notificationTimer.current !== null) window.clearTimeout(notificationTimer.current);
                                    notificationTimer.current = window.setTimeout(() => setTradeNotification(null), 5000);
                                }
                            }).catch(error => {
                                setTradeError(error instanceof Error
                                    ? `Recovery contract opened, but its updates could not be received: ${error.message}`
                                    : 'Recovery contract opened, but its updates could not be received.');
                            });
                        } catch (error: any) {
                            const message = error?.error?.message || error?.message || 'Deriv rejected the recovery purchase.';
                            setTradeError(`Automatic recovery failed: ${message}`);
                        } finally {
                            buyLock.current = false;
                            setBuyingSide(null);
                        }
                    })();
                }
            }).catch(error => {
                setTradeError(error instanceof Error ? error.message : 'Trade opened, but contract updates could not be received.');
            });
        } catch (error: any) {
            const apiMessage =
                (typeof error === 'string' && error) ||
                error?.error?.message ||
                error?.data?.error?.message ||
                error?.message ||
                error?.data?.message ||
                (error?.code ? `${error.code}: ${error?.message || 'Request rejected'}` : '');
            const fallback = 'Deriv returned an unexpected response. Please try again.';            setTradeError(`${tradeStage === 'proposal' ? 'Quote request' : tradeStage === 'purchase' ? 'Purchase request' : 'Contract monitoring'} failed: ${apiMessage || fallback}`);
        } finally {
            buyLock.current = false;
            setBuyingSide(null);
        }
    }, [stake, symbol, contractType, currency, duration, prediction, selectedSymbol]);

    return (
        <main className='manual-trader'>
            {tradeNotification && (
                <div
                    className={`manual-trader__trade-notification manual-trader__trade-notification--${tradeNotification.status}`}
                    role='status'
                    aria-live='polite'
                >
                    {tradeNotification.status === 'won' ? '+' : '-'} {Math.abs(tradeNotification.profit).toFixed(2)} {tradeNotification.currency} {tradeNotification.status === 'won' ? 'Win' : 'Loss'}
                </div>
            )}

            <header className='manual-trader__header'>
                <div><h2>Manual Trader</h2><p>Trade Volatility Indices with digit contracts and tick durations.</p></div>
                <span className={`manual-trader__connection ${connection === CONNECTION_STATUS.OPENED ? 'is-ready' : ''}`}>{connection === CONNECTION_STATUS.OPENED ? 'Deriv connected' : connection}</span>
            </header>

            <div className='manual-trader__layout'>
                <div className='manual-trader__column'>
                    <ManualTraderAnalysisDashboard
                        ticks={analysisTicks}
                        selectedWindow={selectedAnalysisWindow}
                        onWindowChange={setSelectedAnalysisWindow}
                        marketName={selectedSymbol?.display_name || symbol}
                        tickConnection={tickConnection}
                        tickError={tickError}
                        tradeResultHighlight={tradeResultHighlight}
                        onTradeResultAnimationEnd={clearTradeResultHighlight}
                        barrierDigit={prediction}
                    />
                    <TradeControls
                        symbols={symbols}
                        symbol={symbol}
                        contractType={contractType}
                        duration={duration}
                        stake={stake}
                        prediction={prediction}
                        currency={currency}
                        overPayout={payoutQuotes.over}
                        underPayout={payoutQuotes.under}
                        buyingSide={buyingSide}
                        buyDisabled={!socketReady || !api_base.is_authorized || !symbol || Number(stake) <= 0}
                        tradeError={tradeError}
                        onBuy={executeTrade}
                        onSymbolChange={setSymbol}
                        onContractChange={setContractType}
                        onDurationChange={setDuration}
                        onStakeChange={setStake}
                        onPredictionChange={setPrediction}
                    />
                    <ManualTraderDistributionPanels ticks={analysisTicks} />
                    <TradeHistory trades={trades} currency={currency} />
                </div>
            </div>
        </main>
    );
};

export default ManualTrader;