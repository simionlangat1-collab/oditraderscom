import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getLastDigitForList } from '@/external/bot-skeleton/services/tradeEngine/utils/helpers';
import { getStrategySixSignal } from './strategy-six-engine';
import { StrategyLabDemoConnection } from './strategy-lab-demo-connection';
import { isDemoAccount } from '@/utils/account-helpers';

type TickPoint = { epoch: number; quote: number; digit: number };
type DemoContractUpdate = {
    contract_id?: number;
    is_sold?: number;
    status?: string;
    profit?: number;
    payout?: number;
    buy_price?: number;
    exit_tick?: number;
    exit_tick_display_value?: string;
};
type DemoStatus = 'DISCONNECTED' | 'CONNECTING' | 'READY' | 'RUNNING' | 'STOPPING' | 'TARGET HIT' | 'LOSS LIMIT HIT' | 'STOPPED' | 'ERROR';

type MarketScanSummary = {
    symbol: string;
    label: string;
    trades: number;
    wins: number;
    losses: number;
    winRate: number;
    maxLosingStreak: number;
    score: number;
};

type AutoMarketCandidate = MarketScanSummary & { ticks: TickPoint[]; pipSize: number };

const MARTINGALE_ENABLED = false;
const MAX_MARTINGALE_LEVEL = 3;
const MIN_MARTINGALE_MULTIPLIER = 1;
const MAX_MARTINGALE_MULTIPLIER = 2.5;
const MIN_AUTO_SCAN_TRADES = 30;
const MIN_AUTO_SCAN_WIN_RATE = 55;

const parseMarketHistory = (history: { times: number[]; prices: number[]; pipSize: number }): TickPoint[] =>
    history.times.map((epoch, index) => {
        const quote = Number(history.prices[index]);
        return {
            epoch: Number(epoch),
            quote,
            digit: Number(getLastDigitForList(quote, history.pipSize)),
        };
    }).filter(tick =>
        Number.isFinite(tick.epoch) &&
        Number.isFinite(tick.quote) &&
        Number.isInteger(tick.digit) &&
        tick.digit >= 0 &&
        tick.digit <= 9
    );

const analyseMarketHistory = (symbol: string, label: string, ticks: TickPoint[], pipSize: number): AutoMarketCandidate | null => {
    let trades = 0;
    let wins = 0;
    let losses = 0;
    let losingStreak = 0;
    let maxLosingStreak = 0;

    for (let resultIndex = 26; resultIndex < ticks.length; resultIndex += 1) {
        const signal = getStrategySixSignal(ticks.slice(resultIndex - 26, resultIndex).map(tick => ({ digit: tick.digit })));
        if (!signal) continue;

        trades += 1;
        const outcomeDigit = ticks[resultIndex].digit;
        const won = signal.contract === 'OVER 2' ? outcomeDigit > 2 : outcomeDigit < 7;
        if (won) {
            wins += 1;
            losingStreak = 0;
        } else {
            losses += 1;
            losingStreak += 1;
            maxLosingStreak = Math.max(maxLosingStreak, losingStreak);
        }
    }

    if (trades < MIN_AUTO_SCAN_TRADES) return null;

    const winRate = (wins / trades) * 100;
    if (winRate < MIN_AUTO_SCAN_WIN_RATE) return null;
    // A light Bayesian adjustment prevents a small sample from dominating the ranking.
    const adjustedWinRate = ((wins + 10) / (trades + 20)) * 100;
    const score = adjustedWinRate - Math.min(maxLosingStreak, 10) * 0.35 + Math.min(trades, 200) * 0.015;

    return { symbol, label, trades, wins, losses, winRate, maxLosingStreak, score, ticks, pipSize };
};

type Props = {
    market: string;
    marketLabel: string;
    markets: { label: string; value: string }[];
    onMarketChange: (market: string) => void;
    onActiveChange: (active: boolean) => void;
};

const StrategyLabDemo = ({ market, marketLabel, markets, onMarketChange, onActiveChange }: Props) => {
    const [stake, setStake] = useState('1');
    const [targetProfit, setTargetProfit] = useState('5');
    const [maxLoss, setMaxLoss] = useState('5');
    const [martingaleMultiplier, setMartingaleMultiplier] = useState('2');
    const [martingaleLevel, setMartingaleLevel] = useState(0);
    const [nextStake, setNextStake] = useState(1);
    const [status, setStatus] = useState<DemoStatus>('DISCONNECTED');
    const [message, setMessage] = useState('Demo account required. Real accounts are blocked.');
    const [accountId, setAccountId] = useState('');
    const [balance, setBalance] = useState<number | null>(null);
    const [currency, setCurrency] = useState('USD');
    const [netProfit, setNetProfit] = useState(0);
    const [tradeCount, setTradeCount] = useState(0);
    const [wins, setWins] = useState(0);
    const [losses, setLosses] = useState(0);
    const [lastContract, setLastContract] = useState('—');
    const [lastResult, setLastResult] = useState('—');
    const [lastDigit, setLastDigit] = useState('—');
    const [error, setError] = useState('');
    const [selectionMode, setSelectionMode] = useState<'manual' | 'automatic'>('manual');
    const [scanning, setScanning] = useState(false);
    const [scanProgress, setScanProgress] = useState(0);
    const [scanResults, setScanResults] = useState<MarketScanSummary[]>([]);
    const [selectedAutoMarket, setSelectedAutoMarket] = useState('');

    const connectionRef = useRef<StrategyLabDemoConnection | null>(null);
    const connectingRef = useRef(false);
    const unsubscribeTicksRef = useRef<(() => void) | null>(null);
    const unsubscribeContractRef = useRef<(() => void) | null>(null);
    const settlementPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
    const settlementPollBusyRef = useRef(false);
    const historyRef = useRef<TickPoint[]>([]);
    const marketPipSizeRef = useRef(2);
    const runningRef = useRef(false);
    const busyRef = useRef(false);
    const openContractRef = useRef(false);
    const stopRequestedRef = useRef(false);
    const lastSignalEpochRef = useRef<number | null>(null);
    const netProfitRef = useRef(0);
    const baseStakeRef = useRef(1);
    const activeStakeRef = useRef(1);
    const martingaleLevelRef = useRef(0);
    const martingaleMultiplierRef = useRef(2);
    const accountBalanceRef = useRef(0);
    const maxLossRef = useRef(0);
    const runMarketRef = useRef(market);
    const runMarketLabelRef = useRef(marketLabel);
    const evaluateRef = useRef<() => Promise<void>>(async () => undefined);

    const closeConnection = useCallback(() => {
        if (settlementPollRef.current) clearInterval(settlementPollRef.current);
        settlementPollRef.current = null;
        unsubscribeTicksRef.current?.();
        unsubscribeTicksRef.current = null;
        unsubscribeContractRef.current?.();
        unsubscribeContractRef.current = null;
        connectionRef.current?.close();
        connectionRef.current = null;
        openContractRef.current = false;
        busyRef.current = false;
    }, []);

    const finishRun = useCallback((finalStatus: DemoStatus, finalMessage: string) => {
        runningRef.current = false;
        stopRequestedRef.current = true;
        unsubscribeTicksRef.current?.();
        unsubscribeTicksRef.current = null;
        setStatus(finalStatus);
        setMessage(finalMessage);
        if (!openContractRef.current && !busyRef.current) closeConnection();
    }, [closeConnection]);

    const stopRun = useCallback(() => {
        if (!connectionRef.current) return;
        runningRef.current = false;
        stopRequestedRef.current = true;
        unsubscribeTicksRef.current?.();
        unsubscribeTicksRef.current = null;
        if (openContractRef.current) {
            setStatus('STOPPING');
            setMessage('Stopped new entries. Waiting for the current Demo contract to settle safely.');
            return;
        }
        if (busyRef.current) {
            setStatus('STOPPING');
            setMessage('Stopping new entries. Finishing the current purchase request safely.');
            return;
        }
        setStatus('STOPPED');
        setMessage('Demo session stopped. Its private connection has been closed.');
        closeConnection();
    }, [closeConnection]);

    const scanBestMarket = useCallback(async (
        connection: StrategyLabDemoConnection,
        canContinue: () => boolean
    ): Promise<AutoMarketCandidate> => {
        setScanning(true);
        setScanProgress(0);
        setScanResults([]);
        setSelectedAutoMarket('');
        const candidates: AutoMarketCandidate[] = [];
        try {
            for (let index = 0; index < markets.length; index += 1) {
                if (!canContinue()) throw new Error('Automatic market scan was cancelled.');
                const item = markets[index];
                setScanProgress(index + 1);
                setMessage(`Scanning ${item.label} (${index + 1} of ${markets.length}) using up to 1,000 recent ticks…`);
                try {
                    const history = await connection.loadTickHistory(item.value, 1000);
                    const ticks = parseMarketHistory(history);
                    if (ticks.length < 27) continue;
                    const candidate = analyseMarketHistory(item.value, item.label, ticks, history.pipSize);
                    if (candidate) candidates.push(candidate);
                } catch (scanError) {
                    if (!canContinue()) throw scanError;
                    // Skip an unavailable market and continue evaluating the remaining markets.
                }
            }

            if (!canContinue()) throw new Error('Automatic market scan was cancelled.');
            const ranked = candidates.sort((a, b) =>
                b.score - a.score ||
                b.winRate - a.winRate ||
                a.maxLosingStreak - b.maxLosingStreak ||
                b.trades - a.trades
            );
            setScanResults(ranked.map(item => ({
                symbol: item.symbol,
                label: item.label,
                trades: item.trades,
                wins: item.wins,
                losses: item.losses,
                winRate: item.winRate,
                maxLosingStreak: item.maxLosingStreak,
                score: item.score,
            })));

            if (!ranked.length) {
                throw new Error(`No market met the minimum requirements of ${MIN_AUTO_SCAN_TRADES} historical signals and ${MIN_AUTO_SCAN_WIN_RATE}% win rate. Switch to Manual Selection or try scanning again later.`);
            }

            const best = ranked[0];
            setSelectedAutoMarket(best.label);
            return best;
        } finally {
            setScanning(false);
        }
    }, [markets]);

    const subscribeToMarketTicks = useCallback((
        connection: StrategyLabDemoConnection,
        symbol: string,
        pipSize: number
    ) => connection.subscribeTicks(symbol, message => {
        const tick = message.tick;
        if (!tick || !Number.isFinite(Number(tick.quote)) || !Number.isFinite(Number(tick.epoch))) return;
        if (historyRef.current[historyRef.current.length - 1]?.epoch === Number(tick.epoch)) return;
        const quote = Number(tick.quote);
        const pip = Number(tick.pip_size || pipSize || 2);
        const digit = Number(getLastDigitForList(quote, pip));
        if (!Number.isInteger(digit) || digit < 0 || digit > 9) return;
        historyRef.current = [...historyRef.current, { epoch: Number(tick.epoch), quote, digit }].slice(-26);
        setLastDigit(String(digit));
        if (runningRef.current && !openContractRef.current) void evaluateRef.current();
    }), []);

    const handleSettlement = useCallback((contract: DemoContractUpdate) => {
        if (Number(contract.is_sold) !== 1 || !openContractRef.current) return;
        if (settlementPollRef.current) clearInterval(settlementPollRef.current);
        settlementPollRef.current = null;

        const profit = Number(contract.profit ?? 0);
        const safeProfit = Number.isFinite(profit) ? profit : 0;
        netProfitRef.current += safeProfit;
        setNetProfit(netProfitRef.current);
        setLastResult(safeProfit > 0 ? `WIN +$${safeProfit.toFixed(2)}` : safeProfit < 0 ? `LOSS -$${Math.abs(safeProfit).toFixed(2)}` : 'BREAK EVEN');
        setError('');
        if (safeProfit > 0) setWins(previous => previous + 1);
        else if (safeProfit < 0) setLosses(previous => previous + 1);
        openContractRef.current = false;
        busyRef.current = false;
        unsubscribeContractRef.current?.();
        unsubscribeContractRef.current = null;

        if (netProfitRef.current >= Number(targetProfit)) {
            finishRun('TARGET HIT', `Target profit reached: +$${netProfitRef.current.toFixed(2)}. No more Demo entries.`);
            return;
        }
        if (netProfitRef.current <= -Number(maxLoss)) {
            finishRun('LOSS LIMIT HIT', `Maximum Demo loss reached: -${Math.abs(netProfitRef.current).toFixed(2)}. No more entries.`);
            return;
        }
        if (!MARTINGALE_ENABLED || safeProfit >= 0) {
            // Temporary safety switch: keep every Demo entry at the original base stake.
            martingaleLevelRef.current = 0;
            activeStakeRef.current = baseStakeRef.current;
            setMartingaleLevel(0);
            setNextStake(baseStakeRef.current);
        } else if (safeProfit < 0) {
            if (martingaleLevelRef.current >= MAX_MARTINGALE_LEVEL) {
                finishRun('LOSS LIMIT HIT', `Maximum Martingale recovery level (${MAX_MARTINGALE_LEVEL}) lost. No fourth recovery trade will be placed.`);
                return;
            }
            martingaleLevelRef.current += 1;
            const recoveryStake = activeStakeRef.current * martingaleMultiplierRef.current;
            if (!Number.isFinite(recoveryStake) || recoveryStake <= 0) {
                finishRun('ERROR', 'Martingale produced an invalid recovery stake. Trading has been stopped safely.');
                return;
            }
            activeStakeRef.current = recoveryStake;
            setMartingaleLevel(martingaleLevelRef.current);
            setNextStake(recoveryStake);
        }
        if (stopRequestedRef.current || !runningRef.current) {
            setStatus('STOPPED');
            setMessage('Current contract settled. Demo connection closed safely.');
            closeConnection();
            return;
        }
        if (selectionMode === 'automatic') {
            const connection = connectionRef.current;
            if (!connection?.connected) {
                finishRun('ERROR', 'Demo connection was lost after settlement. No further entries will be placed.');
                return;
            }

            busyRef.current = true;
            setMessage('Contract settled. Re-scanning all eligible Volatility markets before the next entry…');
            void scanBestMarket(connection, () => runningRef.current && !stopRequestedRef.current)
                .then(async best => {
                    if (!runningRef.current || stopRequestedRef.current) {
                        busyRef.current = false;
                        setStatus('STOPPED');
                        setMessage('Market scan stopped after settlement. No new contract was opened.');
                        closeConnection();
                        return;
                    }

                    // The previous contract is settled; only now release the old market stream.
                    unsubscribeTicksRef.current?.();
                    unsubscribeTicksRef.current = null;
                    runMarketRef.current = best.symbol;
                    runMarketLabelRef.current = best.label;
                    historyRef.current = best.ticks.slice(-26);
                    marketPipSizeRef.current = best.pipSize;
                    lastSignalEpochRef.current = null;
                    onMarketChange(best.symbol);

                    const nextUnsubscribe = await subscribeToMarketTicks(connection, best.symbol, best.pipSize);
                    if (!runningRef.current || stopRequestedRef.current) {
                        nextUnsubscribe();
                        busyRef.current = false;
                        setStatus('STOPPED');
                        setMessage('Demo stopped safely after the previous contract settled.');
                        closeConnection();
                        return;
                    }
                    unsubscribeTicksRef.current = nextUnsubscribe;
                    busyRef.current = false;
                    setMessage(`Automatic selector chose ${best.label} (${best.winRate.toFixed(1)}% across ${best.trades} historical signals). Monitoring it for the next Strategy #6 setup.`);
                })
                .catch(scanError => {
                    busyRef.current = false;
                    if (!runningRef.current || stopRequestedRef.current) {
                        setStatus('STOPPED');
                        setMessage('Demo stopped safely after the previous contract settled.');
                        closeConnection();
                        return;
                    }
                    const reason = scanError instanceof Error ? scanError.message : 'Automatic market re-scan failed.';
                    setError(reason);
                    finishRun('ERROR', 'Automatic market selection halted safely. No further Demo entries will be placed.');
                });
            return;
        }

        setMessage('Contract settled using Deriv result. Monitoring the next Strategy #6 setup.');
        setTimeout(() => void evaluateRef.current(), 0);
    }, [targetProfit, maxLoss, finishRun, closeConnection, selectionMode, scanBestMarket, onMarketChange, subscribeToMarketTicks]);

    const handleSettlementRef = useRef(handleSettlement);
    handleSettlementRef.current = handleSettlement;

    const evaluateAndTrade = useCallback(async () => {
        if (!runningRef.current || busyRef.current || openContractRef.current) return;
        const windowTicks = historyRef.current.slice(-26);
        if (windowTicks.length < 26) return;
        const signalEpoch = windowTicks[windowTicks.length - 1].epoch;
        if (lastSignalEpochRef.current === signalEpoch) return;
        lastSignalEpochRef.current = signalEpoch;

        const signal = getStrategySixSignal(windowTicks.map(tick => ({ digit: tick.digit })));
        if (!signal) return;

        const connection = connectionRef.current;
        const activeMarket = runMarketRef.current;
        const stakeAmount = activeStakeRef.current;
        if (!connection || !runningRef.current || !Number.isFinite(stakeAmount) || stakeAmount <= 0) return;
        const remainingLossBudget = maxLossRef.current + netProfitRef.current;
        if (stakeAmount > accountBalanceRef.current) {
            finishRun('LOSS LIMIT HIT', 'The next Martingale stake exceeds the verified Demo account balance. No further entry will be placed.');
            return;
        }
        if (stakeAmount > remainingLossBudget) {
            finishRun('LOSS LIMIT HIT', 'The next Martingale stake would exceed the configured maximum-loss budget. No further entry will be placed.');
            return;
        }

        busyRef.current = true;
        setLastContract(signal.contract);
        setMessage('Signal confirmed. Requesting the actual Deriv Demo proposal…');
        try {
            const bought = await connection.buyDigitContract({ symbol: activeMarket, contract: signal.contract, stake: stakeAmount });
            if (!Number.isFinite(bought.contractId) || bought.contractId <= 0) {
                throw new Error('Deriv did not confirm the Demo purchase.');
            }
            openContractRef.current = true;
            setTradeCount(previous => previous + 1);
            setMessage(`Demo contract #${bought.contractId} purchased. Waiting for its one-tick settlement.`);

            try {
                const unsubscribe = await connection.subscribeContract(
                    bought.contractId,
                    contract => handleSettlementRef.current(contract as DemoContractUpdate)
                );
                if (openContractRef.current) unsubscribeContractRef.current = unsubscribe;
                else unsubscribe();
                busyRef.current = false;
            } catch (subscriptionError) {
                // The purchase is already confirmed. Never abandon an open contract:
                // keep the private socket and poll its settlement until Deriv confirms it.
                busyRef.current = false;
                setError(subscriptionError instanceof Error ? subscriptionError.message : 'Settlement stream interrupted; using status polling.');
                setMessage('Demo purchase confirmed. Reconnecting to settlement updates using safe status polling.');
                settlementPollRef.current = setInterval(async () => {
                    if (settlementPollBusyRef.current) return;
                    settlementPollBusyRef.current = true;
                    try {
                        const snapshot = await connection.getContractSnapshot(bought.contractId);
                        handleSettlementRef.current(snapshot as DemoContractUpdate);
                    } catch (pollError) {
                        setError(pollError instanceof Error ? pollError.message : 'Waiting for Deriv contract status…');
                    } finally {
                        settlementPollBusyRef.current = false;
                    }
                }, 1500);
            }

            if (!runningRef.current) {
                setStatus('STOPPING');
                setMessage('No new entries will be placed. Monitoring the confirmed Demo contract until settlement.');
            }
        } catch (tradeError) {
            busyRef.current = false;
            if (!openContractRef.current) {
                const reason = tradeError instanceof Error ? tradeError.message : 'Demo trade failed.';
                setError(reason);
                finishRun('ERROR', 'Demo execution halted. No further entries will be attempted.');
            } else {
                // A confirmed purchase must remain monitored even if a later setup step fails.
                setError(tradeError instanceof Error ? tradeError.message : 'Demo contract monitoring interrupted.');
                setStatus('STOPPING');
                setMessage('A Demo contract is open. The private connection is being retained until settlement.');
            }
        }
    }, [finishRun]);
    evaluateRef.current = evaluateAndTrade;

    const connectDemo = useCallback(async () => {
        if (connectionRef.current?.connected || connectingRef.current || runningRef.current) return;
        const selectedAccount = localStorage.getItem('active_loginid') || '';
        if (!isDemoAccount(selectedAccount)) {
            setStatus('DISCONNECTED');
            setMessage('Select a Deriv Demo account in the account switcher. Strategy Lab will connect automatically when opened with Demo selected.');
            return;
        }
        connectingRef.current = true;
        setError('');
        setStatus('CONNECTING');
        setMessage('Automatically verifying your Demo account and opening the private Strategy Lab connection…');
        setBalance(null);
        const connection = new StrategyLabDemoConnection();
        connectionRef.current = connection;
        try {
            const account = await connection.connect();
            if (connectionRef.current !== connection) { connection.close(); return; }
            setAccountId(account.loginid);
            setBalance(account.balance);
            accountBalanceRef.current = account.balance;
            setCurrency(account.currency);
            setStatus('READY');
            setMessage('Demo account connected and verified. Press RUN when you are ready; no trades have been placed.');
        } catch (connectionError) {
            if (connectionRef.current === connection) {
                connection.close();
                connectionRef.current = null;
            }
            setError(connectionError instanceof Error ? connectionError.message : 'Could not connect the Demo account.');
            setStatus('ERROR');
            setMessage('Automatic Demo connection failed. No trades have been placed.');
        } finally {
            connectingRef.current = false;
        }
    }, []);

    const startRun = async () => {
        if (runningRef.current || connectingRef.current || scanning) return;
        const connection = connectionRef.current;
        if (!connection?.connected) {
            setError('Demo account is not connected yet. Wait for automatic connection or use Reconnect Demo.');
            return;
        }
        const stakeAmount = Number(stake);
        const targetAmount = Number(targetProfit);
        const lossAmount = Number(maxLoss);
        const multiplierAmount = Number(martingaleMultiplier);
        if (!Number.isFinite(stakeAmount) || stakeAmount <= 0) {
            setError('Enter a valid positive Demo stake.');
            return;
        }
        if (!Number.isFinite(targetAmount) || targetAmount <= 0 || !Number.isFinite(lossAmount) || lossAmount <= 0) {
            setError('Target profit and maximum loss must both be greater than zero.');
            return;
        }
        if (stakeAmount > lossAmount) {
            setError('Base stake cannot exceed the configured maximum-loss amount.');
            return;
        }
        if (MARTINGALE_ENABLED && (!Number.isFinite(multiplierAmount) || multiplierAmount < MIN_MARTINGALE_MULTIPLIER || multiplierAmount > MAX_MARTINGALE_MULTIPLIER)) {
            setError(`Martingale multiplier must be between ${MIN_MARTINGALE_MULTIPLIER.toFixed(1)}× and ${MAX_MARTINGALE_MULTIPLIER.toFixed(1)}×.`);
            return;
        }

        setError('');
        setStatus('CONNECTING');
        setMessage(selectionMode === 'automatic'
            ? 'Scanning available Volatility markets against the same Strategy #6 rules. No trade will be placed during scanning.'
            : 'Verifying Demo account and preparing the selected market…');
        setBalance(null);
        setNetProfit(0);
        netProfitRef.current = 0;
        maxLossRef.current = lossAmount;
        baseStakeRef.current = stakeAmount;
        activeStakeRef.current = stakeAmount;
        martingaleLevelRef.current = 0;
        martingaleMultiplierRef.current = multiplierAmount;
        setMartingaleLevel(0);
        setNextStake(stakeAmount);
        setTradeCount(0);
        setWins(0);
        setLosses(0);
        setLastContract('—');
        setLastResult('—');
        setLastDigit('—');
        historyRef.current = [];
        lastSignalEpochRef.current = null;
        stopRequestedRef.current = false;
        runningRef.current = false;
        busyRef.current = false;
        openContractRef.current = false;

        try {
            if (stakeAmount > (balance ?? 0)) throw new Error('Your Demo stake exceeds the verified account balance.');

            let chosenMarket = market;
            let chosenLabel = marketLabel;
            let initialTicks: TickPoint[];

            if (selectionMode === 'automatic') {
                if (!markets.length) throw new Error('No Volatility markets are currently available to scan.');
                setSelectedAutoMarket('');
                const best = await scanBestMarket(connection, () => !stopRequestedRef.current);
                chosenMarket = best.symbol;
                chosenLabel = best.label;
                initialTicks = best.ticks.slice(-26);
                marketPipSizeRef.current = best.pipSize;
                setSelectedAutoMarket(best.label);
                onMarketChange(best.symbol);
                setMessage(`Best eligible market: ${best.label} · historical win rate ${best.winRate.toFixed(1)}% across ${best.trades} signals. Starting Demo on this market.`);
            } else {
                const history = await connection.loadTickHistory(chosenMarket, 1000);
                marketPipSizeRef.current = history.pipSize;
                initialTicks = parseMarketHistory(history).slice(-26);
            }

            if (initialTicks.length < 26) {
                throw new Error('At least 26 valid Demo market ticks are required before Strategy #6 can start.');
            }

            runMarketRef.current = chosenMarket;
            runMarketLabelRef.current = chosenLabel;
            historyRef.current = initialTicks;
            lastSignalEpochRef.current = null;

            // Establish the private tick stream before the first signal evaluation.
            unsubscribeTicksRef.current = await subscribeToMarketTicks(connection, runMarketRef.current, marketPipSizeRef.current);

            runningRef.current = true;
            setStatus('RUNNING');
            setMessage(selectionMode === 'automatic'
                ? `Automatic selection chose ${runMarketLabelRef.current}. The market was selected after a full scan; it will be re-evaluated after settlement, never during an open contract.`
                : `Demo account verified. Strategy #6 is monitoring ${runMarketLabelRef.current} at real market tick speed.`);
            void evaluateRef.current();
        } catch (startError) {
            runningRef.current = false;
            closeConnection();
            if (stopRequestedRef.current) {
                setStatus('STOPPED');
                setMessage('Automatic market scan cancelled. No Demo contract was opened.');
            } else {
                const reason = startError instanceof Error ? startError.message : 'Could not start Demo execution.';
                setError(reason);
                setStatus('ERROR');
                setMessage('Demo execution halted before continuing. No live-money trading is permitted.');
            }
        } finally {
            setScanning(false);
        }
    };

    const active = status === 'RUNNING' || status === 'STOPPING' || status === 'CONNECTING';

    useEffect(() => {
        onActiveChange(active);
    }, [active, onActiveChange]);

    useEffect(() => {
        void connectDemo();
    }, [connectDemo]);

    useEffect(() => () => {
        // On navigation away, stop new entries and release only this component's socket.
        runningRef.current = false;
        closeConnection();
    }, [closeConnection]);

    return (
        <section className='strategy-lab__panel strategy-lab__demo'>
            <div className='strategy-lab__section-heading'>
                <div><span className='strategy-lab__step'>05</span><h2>Demo Live · Strategy #6</h2></div>
                <span className='strategy-lab__mode'>DEMO ACCOUNT ONLY</span>
            </div>
            <p className='strategy-lab__analysis-note'>Uses the same shared Strategy #6 signal engine as Historical Backtest. Demo execution follows real Deriv ticks and actual proposal prices; it is not accelerated replay.</p>
            <label className='strategy-lab__field strategy-lab__demo-market'>
                <span>Market selection</span>
                <select value={market} onChange={event => onMarketChange(event.target.value)} disabled={active || selectionMode === 'automatic'}>
                    {markets.map(item => <option value={item.value} key={item.value}>{item.label}</option>)}
                </select>
            </label>
            <div className='strategy-lab__market-mode'>
                <span>Market selection strategy</span>
                <div className='strategy-lab__market-mode-options'>
                    <button type='button' className={selectionMode === 'manual' ? 'is-active' : ''} onClick={() => setSelectionMode('manual')} disabled={active || scanning}>MANUAL</button>
                    <button type='button' className={selectionMode === 'automatic' ? 'is-active' : ''} onClick={() => setSelectionMode('automatic')} disabled={active || scanning}>AUTOMATIC BEST MARKET</button>
                </div>
                <p>{selectionMode === 'automatic'
                    ? 'Before RUN, Strategy Lab compares recent historical Strategy #6 signals across available Volatility markets and chooses the strongest eligible result. The selector re-scans after each settled contract and switches markets only between contracts.'
                    : 'Choose the Volatility market yourself. Automatic scanning is disabled.'}</p>
            </div>
            {(scanning || scanResults.length > 0) && (
                <div className='strategy-lab__market-scan' aria-live='polite'>
                    <div className='strategy-lab__market-scan-heading'>
                        <strong>{scanning ? 'SCANNING VOLATILITY MARKETS' : 'LAST AUTOMATIC MARKET RANKING'}</strong>
                        <span>{scanProgress} / {markets.length}</span>
                    </div>
                    {scanning && <div className='strategy-lab__progress'><span style={{ width: `${markets.length ? (scanProgress / markets.length) * 100 : 0}%` }} /></div>}
                    {selectedAutoMarket && <p>Selected: <strong>{selectedAutoMarket}</strong></p>}
                    {scanResults.length > 0 && (
                        <div className='strategy-lab__market-scan-list'>
                            {scanResults.slice(0, 5).map((item, index) => (
                                <div key={item.symbol}>
                                    <strong>{index + 1}. {item.label}</strong>
                                    <span>{item.winRate.toFixed(1)}% win rate · {item.trades} signals · max losing streak {item.maxLosingStreak}</span>
                                </div>
                            ))}
                        </div>
                    )}
                    <small>Markets need at least {MIN_AUTO_SCAN_TRADES} historical signals and a {MIN_AUTO_SCAN_WIN_RATE}% historical win rate to qualify. Past results do not predict the next trade.</small>
                </div>
            )}
            <div className='strategy-lab__demo-config'>
                <label><span>Base Demo stake ({currency})</span><input type='number' min='0.35' step='0.01' value={stake} onChange={event => setStake(event.target.value)} disabled={active} /></label>
                <label><span>Target profit ({currency})</span><input type='number' min='0.01' step='0.01' value={targetProfit} onChange={event => setTargetProfit(event.target.value)} disabled={active} /></label>
                <label><span>Maximum loss ({currency})</span><input type='number' min='0.01' step='0.01' value={maxLoss} onChange={event => setMaxLoss(event.target.value)} disabled={active} /></label>
                {MARTINGALE_ENABLED && <label><span>Martingale multiplier (1.0×–2.5×)</span><input type='number' min='1' max='2.5' step='0.1' value={martingaleMultiplier} onChange={event => setMartingaleMultiplier(event.target.value)} disabled={active} /></label>}
            </div>
            <div className='strategy-lab__demo-status'>
                <strong>{MARTINGALE_ENABLED ? `MARTINGALE · LEVEL ${martingaleLevel} / ${MAX_MARTINGALE_LEVEL}` : 'MARTINGALE TEMPORARILY OFF'}</strong>
                <span>Next stake: {currency} {(active ? nextStake : (Number(stake) || 0)).toFixed(2)} · {MARTINGALE_ENABLED ? `Multiplier: ${martingaleMultiplier}× · A winning settlement resets the stake to the base amount.` : 'Every Demo trade uses the original base stake; losses do not increase the next stake.'}</span>
            </div>
            <div className='strategy-lab__demo-account'>
                <div><span>ACCOUNT</span><strong>{accountId || 'Not connected'}</strong></div>
                <div><span>BALANCE AT CONNECT</span><strong>{balance === null ? '—' : balance.toFixed(2)}</strong></div>
                <div><span>NET DEMO P/L</span><strong className={netProfit >= 0 ? 'is-win' : 'is-loss'}>{netProfit >= 0 ? '+' : '−'}{Math.abs(netProfit).toFixed(2)}</strong></div>
                <div><span>TRADES / WINS / LOSSES</span><strong>{tradeCount} / {wins} / {losses}</strong></div>
            </div>
            <div className='strategy-lab__demo-status'>
                <strong>{status}</strong>
                <span>{message}</span>
                <span>Market: {runMarketLabelRef.current} · Last contract: {lastContract} · Latest digit: {lastDigit}</span>
                <span>Last settlement: {lastResult}</span>
            </div>
            {error && <p className='strategy-lab__error' role='alert'>{error}</p>}
            <div className='strategy-lab__actions'>
                {!active && status === 'READY' ? (
                    <button type='button' onClick={startRun} disabled={scanning}>{scanning ? 'SCANNING MARKETS…' : 'RUN STRATEGY #6'}</button>
                ) : !active && status !== 'READY' ? (
                    <button type='button' onClick={() => void connectDemo()} disabled={status === 'CONNECTING'}>RECONNECT DEMO</button>
                ) : status === 'RUNNING' || status === 'STOPPING' || status === 'CONNECTING' ? (
                    <button type='button' className='strategy-lab__secondary' onClick={stopRun} disabled={status !== 'RUNNING' && !scanning}>{scanning && status === 'CONNECTING' ? 'CANCEL SCAN' : 'STOP DEMO'}</button>
                ) : null}
                <span>Demo connects automatically when this page opens with a Demo account selected. RUN is always manual; connecting never places a trade.</span>
            </div>
        </section>
    );
};

export default StrategyLabDemo;
