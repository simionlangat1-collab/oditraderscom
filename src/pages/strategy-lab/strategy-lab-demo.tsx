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

    const connectionRef = useRef<StrategyLabDemoConnection | null>(null);
    const connectingRef = useRef(false);
    const unsubscribeTicksRef = useRef<(() => void) | null>(null);
    const unsubscribeContractRef = useRef<(() => void) | null>(null);
    const settlementPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
    const settlementPollBusyRef = useRef(false);
    const historyRef = useRef<TickPoint[]>([]);
    const runningRef = useRef(false);
    const busyRef = useRef(false);
    const openContractRef = useRef(false);
    const stopRequestedRef = useRef(false);
    const lastSignalEpochRef = useRef<number | null>(null);
    const netProfitRef = useRef(0);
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
            finishRun('LOSS LIMIT HIT', `Maximum Demo loss reached: -$${Math.abs(netProfitRef.current).toFixed(2)}. No more entries.`);
            return;
        }
        if (stopRequestedRef.current || !runningRef.current) {
            setStatus('STOPPED');
            setMessage('Current contract settled. Demo connection closed safely.');
            closeConnection();
            return;
        }
        setMessage('Contract settled using Deriv result. Monitoring the next Strategy #6 setup.');
        setTimeout(() => void evaluateRef.current(), 0);
    }, [targetProfit, maxLoss, finishRun, closeConnection]);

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
        const stakeAmount = Number(stake);
        if (!connection || !runningRef.current || !Number.isFinite(stakeAmount) || stakeAmount <= 0) return;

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
    }, [stake, finishRun]);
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
        if (runningRef.current || connectingRef.current) return;
        const connection = connectionRef.current;
        if (!connection?.connected) {
            setError('Demo account is not connected yet. Wait for automatic connection or use Reconnect Demo.');
            return;
        }
        const stakeAmount = Number(stake);
        const targetAmount = Number(targetProfit);
        const lossAmount = Number(maxLoss);
        if (!Number.isFinite(stakeAmount) || stakeAmount <= 0) {
            setError('Enter a valid positive Demo stake.');
            return;
        }
        if (!Number.isFinite(targetAmount) || targetAmount <= 0 || !Number.isFinite(lossAmount) || lossAmount <= 0) {
            setError('Target profit and maximum loss must both be greater than zero.');
            return;
        }

        runMarketRef.current = market;
        runMarketLabelRef.current = marketLabel;
        setError('');
        setStatus('CONNECTING');
        setMessage('Verifying Demo account and opening a dedicated Strategy Lab connection…');
        setBalance(null);
        setNetProfit(0);
        netProfitRef.current = 0;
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
            const history = await connection.loadTickHistory(runMarketRef.current, 1000);
            const pipSize = history.pipSize;
            historyRef.current = history.times.map((epoch, index) => {
                const quote = Number(history.prices[index]);
                return {
                    epoch: Number(epoch),
                    quote,
                    digit: Number(getLastDigitForList(quote, pipSize)),
                };
            }).filter(tick => Number.isFinite(tick.epoch) && Number.isFinite(tick.quote) && Number.isInteger(tick.digit) && tick.digit >= 0 && tick.digit <= 9).slice(-26);

            if (historyRef.current.length < 26) {
                throw new Error('At least 26 valid Demo market ticks are required before Strategy #6 can start.');
            }

            // Establish the private tick stream before the first signal evaluation.
            unsubscribeTicksRef.current = await connection.subscribeTicks(runMarketRef.current, message => {
                const tick = message.tick;
                if (!tick || !Number.isFinite(Number(tick.quote)) || !Number.isFinite(Number(tick.epoch))) return;
                if (historyRef.current[historyRef.current.length - 1]?.epoch === Number(tick.epoch)) return;
                const quote = Number(tick.quote);
                const pip = Number(tick.pip_size || history.pipSize);
                const digit = Number(getLastDigitForList(quote, pip));
                if (!Number.isInteger(digit) || digit < 0 || digit > 9) return;
                historyRef.current = [...historyRef.current, { epoch: Number(tick.epoch), quote, digit }].slice(-26);
                setLastDigit(String(digit));
                if (runningRef.current && !openContractRef.current) void evaluateRef.current();
            });

            runningRef.current = true;
            setStatus('RUNNING');
            setMessage(`Demo account verified. Strategy #6 is monitoring ${runMarketLabelRef.current} at real market tick speed.`);
            void evaluateRef.current();
        } catch (startError) {
            const reason = startError instanceof Error ? startError.message : 'Could not start Demo execution.';
            setError(reason);
            runningRef.current = false;
            closeConnection();
            setStatus('ERROR');
            setMessage('Demo connection was closed. No live-money trading is permitted.');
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
                <select value={market} onChange={event => onMarketChange(event.target.value)} disabled={active}>
                    {markets.map(item => <option value={item.value} key={item.value}>{item.label}</option>)}
                </select>
            </label>
            <div className='strategy-lab__demo-config'>
                <label><span>Demo stake ({currency})</span><input type='number' min='0.35' step='0.01' value={stake} onChange={event => setStake(event.target.value)} disabled={active} /></label>
                <label><span>Target profit ({currency})</span><input type='number' min='0.01' step='0.01' value={targetProfit} onChange={event => setTargetProfit(event.target.value)} disabled={active} /></label>
                <label><span>Maximum loss ({currency})</span><input type='number' min='0.01' step='0.01' value={maxLoss} onChange={event => setMaxLoss(event.target.value)} disabled={active} /></label>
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
                    <button type='button' onClick={startRun}>RUN STRATEGY #6</button>
                ) : !active && status !== 'READY' ? (
                    <button type='button' onClick={() => void connectDemo()} disabled={status === 'CONNECTING'}>RECONNECT DEMO</button>
                ) : status === 'RUNNING' || status === 'STOPPING' || status === 'CONNECTING' ? (
                    <button type='button' className='strategy-lab__secondary' onClick={stopRun} disabled={status !== 'RUNNING'}>STOP DEMO</button>
                ) : null}
                <span>Demo connects automatically when this page opens with a Demo account selected. RUN is always manual; connecting never places a trade.</span>
            </div>
        </section>
    );
};

export default StrategyLabDemo;
