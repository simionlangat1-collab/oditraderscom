import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api_base } from '@/external/bot-skeleton';
import { doUntilDone, getLastDigitForList } from '@/external/bot-skeleton/services/tradeEngine/utils/helpers';
import { useApiBase } from '@/hooks/useApiBase';
import { getVolatilityMarketCandidates } from '@/utils/safety-market-hunter';
import { getStrategySixSignal } from './strategy-six-engine';
import StrategyLabDemo from './strategy-lab-demo';
import './strategy-lab.scss';

type TickPoint = { epoch: number; quote: number; digit: number };
type BacktestTrade = { id: number; resultIndex: number; entryDigit: number; contract: 'OVER 2' | 'UNDER 7'; won: boolean };
type ReplaySpeed = '1' | '5' | '10' | '25' | '50' | '100' | 'MAX';
type AnalysisTickCount = 30 | 60 | 120 | 1000;

const MARKETS = [
    { label: 'Volatility 10 Index', value: 'R_10' },
    { label: 'Volatility 15 Index', value: 'R_15' },
    { label: 'Volatility 25 Index', value: 'R_25' },
    { label: 'Volatility 30 Index', value: 'R_30' },
    { label: 'Volatility 50 Index', value: 'R_50' },
    { label: 'Volatility 75 Index', value: 'R_75' },
    { label: 'Volatility 90 Index', value: 'R_90' },
    { label: 'Volatility 100 Index', value: 'R_100' },
    { label: 'Volatility 10 (1s) Index', value: '1HZ10V' },
    { label: 'Volatility 15 (1s) Index', value: '1HZ15V' },
    { label: 'Volatility 25 (1s) Index', value: '1HZ25V' },
    { label: 'Volatility 30 (1s) Index', value: '1HZ30V' },
    { label: 'Volatility 50 (1s) Index', value: '1HZ50V' },
    { label: 'Volatility 75 (1s) Index', value: '1HZ75V' },
    { label: 'Volatility 100 (1s) Index', value: '1HZ100V' },
];

const ANALYSIS_TICK_OPTIONS: AnalysisTickCount[] = [30, 60, 120, 1000];

const buildStrategySixTrades = (ticks: TickPoint[]): BacktestTrade[] => {
    const trades: BacktestTrade[] = [];

    // Evaluate the same shared Strategy #6 signal engine used by Demo Live.
    // The historical result tick is the one-tick contract outcome.
    for (let resultIndex = 26; resultIndex < ticks.length; resultIndex += 1) {
        const signal = getStrategySixSignal(ticks.slice(resultIndex - 26, resultIndex));
        if (!signal) continue;

        const outcomeDigit = ticks[resultIndex].digit;
        trades.push({
            id: trades.length + 1,
            resultIndex,
            entryDigit: outcomeDigit,
            contract: signal.contract,
            won: signal.contract === 'OVER 2' ? outcomeDigit > 2 : outcomeDigit < 7,
        });
    }

    return trades;
};

const StrategyLab = () => {
    const { isAuthorized, connectionStatus } = useApiBase();
    const [market, setMarket] = useState('R_100');
    const [demoMarket, setDemoMarket] = useState('R_100');
    const [ticks, setTicks] = useState<TickPoint[]>([]);
    const [trades, setTrades] = useState<BacktestTrade[]>([]);
    const [visibleTrades, setVisibleTrades] = useState<BacktestTrade[]>([]);
    const [cursor, setCursor] = useState(-1);
    const [loading, setLoading] = useState(false);
    const [playing, setPlaying] = useState(false);
    const [replaySpeed, setReplaySpeed] = useState<ReplaySpeed>('10');
    const [analysisTickCount, setAnalysisTickCount] = useState<AnalysisTickCount>(1000);
    const [startingBalance, setStartingBalance] = useState('100');
    const [stake, setStake] = useState('1');
    const [winProfitPercent, setWinProfitPercent] = useState('80');
    const [error, setError] = useState('');
    const [demoActive, setDemoActive] = useState(false);
    const [mode, setMode] = useState<'backtest' | 'demo'>('backtest');
    const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
    const cursorRef = useRef(-1);

    const marketOptions = useMemo(() => {
        const discovered = getVolatilityMarketCandidates(api_base.active_symbols)
            .map(item => ({ label: item.displayName, value: item.symbol }));
        // Keep the complete supported Volatility list visible even while Deriv's
        // active_symbols response is still loading or temporarily incomplete.
        const discoveredSymbols = new Set(discovered.map(item => item.value));
        return [
            ...discovered,
            ...MARKETS.filter(item => !discoveredSymbols.has(item.value)),
        ];
    }, [isAuthorized, connectionStatus]);
    const selectedMarket = marketOptions.find(item => item.value === market)?.label ?? market;
    const selectedDemoMarket = marketOptions.find(item => item.value === demoMarket)?.label ?? demoMarket;
    const currentTick = cursor >= 0 ? ticks[cursor] : undefined;
    const wins = visibleTrades.filter(trade => trade.won).length;
    const losses = visibleTrades.length - wins;
    const winRate = visibleTrades.length ? (wins / visibleTrades.length) * 100 : 0;
    const directionPerformance = useMemo(() => {
        const overTrades = visibleTrades.filter(trade => trade.contract === 'OVER 2');
        const underTrades = visibleTrades.filter(trade => trade.contract === 'UNDER 7');
        const overWins = overTrades.filter(trade => trade.won).length;
        const underWins = underTrades.filter(trade => trade.won).length;
        const overWinRate = overTrades.length ? (overWins / overTrades.length) * 100 : 0;
        const underWinRate = underTrades.length ? (underWins / underTrades.length) * 100 : 0;
        const difference = overTrades.length && underTrades.length ? Math.abs(overWinRate - underWinRate) : 0;
        const leader = overTrades.length && underTrades.length
            ? overWinRate === underWinRate ? 'TIED' : overWinRate > underWinRate ? 'OVER 2' : 'UNDER 7'
            : null;

        return {
            overTrades,
            underTrades,
            overWins,
            underWins,
            overWinRate,
            underWinRate,
            difference,
            leader,
        };
    }, [visibleTrades]);
    // Entry Point ranks digits using the complete loaded history, independently of replay progress.
    // For each candidate anchor digit, measure the next five ticks' share on each contract's winning side.
    const entryPoint = useMemo(() => {
        const horizon = 5;
        const minimumSamples = 5;
        if (ticks.length <= horizon) return null;

        const rankDirection = (contract: 'OVER 2' | 'UNDER 7') => {
            const samples = Array.from({ length: 10 }, () => ({ samples: 0, dominance: 0 }));
            for (let index = 0; index < ticks.length - horizon; index += 1) {
                const anchorDigit = ticks[index].digit;
                if (!Number.isInteger(anchorDigit) || anchorDigit < 0 || anchorDigit > 9) continue;
                let winningSideTicks = 0;
                for (let offset = 1; offset <= horizon; offset += 1) {
                    const nextDigit = ticks[index + offset].digit;
                    if (contract === 'OVER 2' ? nextDigit > 2 : nextDigit < 7) winningSideTicks += 1;
                }
                samples[anchorDigit].samples += 1;
                samples[anchorDigit].dominance += winningSideTicks / horizon;
            }
            return samples
                .map((item, digit) => ({
                    digit,
                    samples: item.samples,
                    dominance: item.samples ? (item.dominance / item.samples) * 100 : 0,
                    contract,
                }))
                .filter(item => item.samples >= minimumSamples)
                .sort((a, b) => b.dominance - a.dominance || b.samples - a.samples)[0] ?? null;
        };

        const over = rankDirection('OVER 2');
        const under = rankDirection('UNDER 7');
        if (!over && !under) return null;

        const allOver = trades.filter(trade => trade.contract === 'OVER 2');
        const allUnder = trades.filter(trade => trade.contract === 'UNDER 7');
        const overRate = allOver.length ? allOver.filter(trade => trade.won).length / allOver.length : null;
        const underRate = allUnder.length ? allUnder.filter(trade => trade.won).length / allUnder.length : null;

        let preferred: 'OVER 2' | 'UNDER 7';
        if (overRate !== null && underRate !== null && overRate !== underRate) {
            preferred = overRate > underRate ? 'OVER 2' : 'UNDER 7';
        } else if (overRate !== null && underRate === null) {
            preferred = 'OVER 2';
        } else if (underRate !== null && overRate === null) {
            preferred = 'UNDER 7';
        } else {
            preferred = (over?.dominance ?? -1) >= (under?.dominance ?? -1) ? 'OVER 2' : 'UNDER 7';
        }

        const selected = preferred === 'OVER 2' ? over : under;
        const fallback = preferred === 'OVER 2' ? under : over;
        const best = selected ?? fallback;
        return best ? { ...best, contract: best.contract, horizon } : null;
    }, [ticks, trades]);

    const balanceInput = Number(startingBalance);
    const stakeInput = Number(stake);
    const profitRateInput = Number(winProfitPercent);
    const safeStartingBalance = Number.isFinite(balanceInput) && balanceInput >= 0 ? balanceInput : 0;
    const safeStake = Number.isFinite(stakeInput) && stakeInput >= 0 ? stakeInput : 0;
    const safeProfitRate = Number.isFinite(profitRateInput) && profitRateInput >= 0 ? profitRateInput : 0;
    const financialAnalysis = useMemo(() => {
        let equity = safeStartingBalance;
        let peak = equity;
        let maxDrawdown = 0;
        let grossWinningProfit = 0;
        let grossLoss = 0;
        const curve = [equity];

        visibleTrades.forEach(trade => {
            if (trade.won) {
                const profit = safeStake * safeProfitRate / 100;
                equity += profit;
                grossWinningProfit += profit;
            } else {
                equity -= safeStake;
                grossLoss += safeStake;
            }
            peak = Math.max(peak, equity);
            maxDrawdown = Math.max(maxDrawdown, peak - equity);
            curve.push(equity);
        });

        const totalStake = visibleTrades.length * safeStake;
        const grossPayout = wins * safeStake * (1 + safeProfitRate / 100);
        const netProfit = equity - safeStartingBalance;
        const maxDrawdownPercent = peak > 0 ? (maxDrawdown / peak) * 100 : 0;
        const profitFactor = grossLoss > 0 ? grossWinningProfit / grossLoss : grossWinningProfit > 0 ? Infinity : 0;
        const minValue = Math.min(...curve);
        const maxValue = Math.max(...curve);
        const range = maxValue - minValue || 1;
        const points = curve.map((value, index) => {
            const x = curve.length > 1 ? (index / (curve.length - 1)) * 600 : 0;
            const y = 120 - ((value - minValue) / range) * 100;
            return `${x},${y}`;
        }).join(' ');
        return { totalStake, grossPayout, netProfit, maxDrawdown, maxDrawdownPercent, profitFactor, equity, points };
    }, [visibleTrades, wins, safeStake, safeProfitRate, safeStartingBalance]);
    const progress = ticks.length ? Math.max(0, ((cursor + 1) / ticks.length) * 100) : 0;

    const stopReplay = () => {
        if (timerRef.current) {
            clearInterval(timerRef.current);
            timerRef.current = null;
        }
        setPlaying(false);
    };

    useEffect(() => () => {
        if (timerRef.current) clearInterval(timerRef.current);
    }, []);

    const fetchHistory = async () => {
        setError('');
        setLoading(true);
        stopReplay();
        setTicks([]);
        setTrades([]);
        setVisibleTrades([]);
        setCursor(-1);
        cursorRef.current = -1;

        try {
            if (!isAuthorized) throw new Error('Please connect your Deriv account first.');
            if (!api_base.api || api_base.api.connection.readyState !== 1) {
                throw new Error('Deriv connection is not ready. Reconnect and try again.');
            }

            // Historical-only request: intentionally no subscribe field.
            const response = await doUntilDone(
                () => api_base.api.send({
                    ticks_history: market,
                    end: 'latest',
                    count: analysisTickCount,
                    style: 'ticks',
                }),
                [],
                api_base
            ) as any;

            if (response?.error) throw new Error(response.error.message || 'Historical tick request failed.');
            const history = response?.history;
            if (!history?.times?.length || !history?.prices?.length) {
                throw new Error('Deriv returned no historical ticks for this market.');
            }

            const pipSizeValue = history.pip_size ?? response.pip_size ?? api_base.pip_sizes?.[market] ?? 2;
            const pipSize = Number.isFinite(Number(pipSizeValue)) ? Number(pipSizeValue) : 2;
            const parsedTicks: TickPoint[] = history.times.map((time: number, index: number) => {
                const quote = Number(history.prices[index]);
                return {
                    epoch: Number(time),
                    quote,
                    digit: Number(getLastDigitForList(quote, pipSize)),
                };
            }).filter((tick: TickPoint) => Number.isFinite(tick.quote) && Number.isFinite(tick.digit));

            if (parsedTicks.length < 27) throw new Error('At least 27 valid ticks are needed to run Strategy #6.');
            setTicks(parsedTicks);
            setTrades(buildStrategySixTrades(parsedTicks));
            setCursor(-1);
            cursorRef.current = -1;
        } catch (requestError: any) {
            setError(requestError?.message || 'Could not load historical ticks.');
        } finally {
            setLoading(false);
        }
    };

    const startReplay = () => {
        if (!ticks.length || playing) return;
        if (cursor >= ticks.length - 1) {
            setCursor(-1);
            cursorRef.current = -1;
            setVisibleTrades([]);
        }
        const tradesByResultIndex = new Map<number, BacktestTrade[]>();
        trades.forEach(trade => {
            const grouped = tradesByResultIndex.get(trade.resultIndex) ?? [];
            grouped.push(trade);
            tradesByResultIndex.set(trade.resultIndex, grouped);
        });
        const isMaxSpeed = replaySpeed === 'MAX';
        const intervalMs = isMaxSpeed ? 16 : Math.max(10, 1000 / Number(replaySpeed));
        const ticksPerUpdate = isMaxSpeed ? 50 : 1;
        setPlaying(true);
        timerRef.current = setInterval(() => {
            let nextCursor = cursorRef.current;
            const settledInBatch: BacktestTrade[] = [];
            for (let step = 0; step < ticksPerUpdate; step += 1) {
                nextCursor += 1;
                if (nextCursor >= ticks.length) break;
                const completedAtTick = tradesByResultIndex.get(nextCursor);
                if (completedAtTick) settledInBatch.push(...completedAtTick);
                if (nextCursor === ticks.length - 1) break;
            }
            if (nextCursor < 0 || nextCursor >= ticks.length) {
                stopReplay();
                return;
            }
            cursorRef.current = nextCursor;
            setCursor(nextCursor);
            if (settledInBatch.length) {
                setVisibleTrades(previous => [...previous, ...settledInBatch]);
            }
            if (nextCursor === ticks.length - 1) stopReplay();
        }, intervalMs);
    };

    const resetReplay = () => {
        stopReplay();
        cursorRef.current = -1;
        setCursor(-1);
        setVisibleTrades([]);
    };

    const handleAnalysisTickCountChange = (nextCount: AnalysisTickCount) => {
        stopReplay();
        setAnalysisTickCount(nextCount);
        setTicks([]);
        setTrades([]);
        setVisibleTrades([]);
        setCursor(-1);
        cursorRef.current = -1;
        setError('');
    };

    const handleMarketChange = (nextMarket: string) => {
        stopReplay();
        setMarket(nextMarket);
        setTicks([]);
        setTrades([]);
        setVisibleTrades([]);
        setCursor(-1);
        cursorRef.current = -1;
        setError('');
    };

    const replayStatus = useMemo(() => {
        if (loading) return 'LOADING HISTORICAL TICKS';
        if (playing) return replaySpeed === 'MAX' ? 'REPLAYING AT MAX SPEED' : `REPLAYING AT ${replaySpeed}× SPEED`;
        if (cursor >= ticks.length - 1 && ticks.length) return 'REPLAY COMPLETE';
        if (ticks.length) return 'READY TO REPLAY';
        return 'WAITING FOR HISTORICAL DATA';
    }, [loading, playing, replaySpeed, cursor, ticks.length]);

    return (
        <main className='strategy-lab'>
            <header className='strategy-lab__header'>
                <div>
                    <span className='strategy-lab__eyebrow'>ODI TRADERS · RESEARCH WORKSPACE</span>
                    <h1>Strategy Lab</h1>
                    <p>Compare historical replay with Demo-only execution using the same Strategy #6 rules.</p>
                </div>
                <span className='strategy-lab__safe-tag'>DEMO ONLY · NO REAL TRADES</span>
            </header>

            <nav className='strategy-lab__mode-switch' aria-label='Strategy Lab mode'>
                <button
                    type='button'
                    className={mode === 'backtest' ? 'is-active' : ''}
                    aria-pressed={mode === 'backtest'}
                    disabled={demoActive && mode === 'demo'}
                    onClick={() => { if (mode === 'demo' && demoActive) return; setMode('backtest'); }}
                >
                    <span>01</span> Back-test Mode
                </button>
                <button
                    type='button'
                    className={mode === 'demo' ? 'is-active' : ''}
                    aria-pressed={mode === 'demo'}
                    disabled={demoActive && mode === 'demo'}
                    onClick={() => { if (mode === 'demo' && demoActive) return; stopReplay(); setMode('demo'); }}
                >
                    <span>05</span> Demo / Real Mode
                </button>
            </nav>

            {mode === 'backtest' && (
                <>
            <section className='strategy-lab__panel strategy-lab__setup'>
                <div className='strategy-lab__section-heading'>
                    <div><span className='strategy-lab__step'>01</span><h2>Strategy #6 · Multi-Window Momentum</h2></div>
                    <span className='strategy-lab__mode'>HISTORICAL BACKTEST</span>
                </div>
                <label className='strategy-lab__field'>
                    <span>Volatility market</span>
                    <select value={market} onChange={event => handleMarketChange(event.target.value)} disabled={loading || playing || demoActive}>
                        {marketOptions.map(item => <option value={item.value} key={item.value}>{item.label}</option>)}
                    </select>
                </label>
                <div className='strategy-lab__rules'>
                    <div><strong>20 ticks</strong><span>Market direction window</span></div>
                    <div><strong>5 ticks</strong><span>Momentum confirmation</span></div>
                    <div><strong>1 tick</strong><span>Final confirmation</span></div>
                    <div><strong>Next tick</strong><span>Simulated contract result</span></div>
                </div>
                <p className='strategy-lab__rule-note'>Direction rule: OVER 2 when the recent 5-tick average rises above the 20-tick average and the final confirmation digit is 5–9. UNDER 7 when the recent average falls below the 20-tick average and the final confirmation digit is 0–4. Flat or conflicting setups are skipped.</p>
                <div className='strategy-lab__actions'>
                    <button type='button' onClick={fetchHistory} disabled={loading || playing || !isAuthorized}>
                        {loading ? 'LOADING…' : 'LOAD HISTORICAL TICKS'}
                    </button>
                    <span>{isAuthorized ? 'Deriv connected' : 'Connect Deriv to load history'} · {connectionStatus}</span>
                </div>
                {error && <p className='strategy-lab__error' role='alert'>{error}</p>}
            </section>

            <section className='strategy-lab__panel strategy-lab__replay'>
                <div className='strategy-lab__section-heading'>
                    <div><span className='strategy-lab__step'>02</span><h2>Historical replay</h2></div>
                    <span className='strategy-lab__status'>{replayStatus}</span>
                </div>
                <div className='strategy-lab__replay-screen'>
                    <div><span>MARKET</span><strong>{selectedMarket}</strong></div>
                    <div><span>LIVE REPLAY DIGIT</span><strong className='strategy-lab__digit'>{currentTick ? currentTick.digit : '—'}</strong></div>
                    <div><span>REPLAY TICK</span><strong>{cursor >= 0 ? cursor + 1 : '—'} / {ticks.length || '—'}</strong></div>
                </div>
                <div className='strategy-lab__progress'><span style={{ width: progress + '%' }} /></div>
                <div className='strategy-lab__replay-controls'>
                    <label className='strategy-lab__speed-field'>
                        <span>Analysis tick count</span>
                        <select
                            value={analysisTickCount}
                            onChange={event => handleAnalysisTickCountChange(Number(event.target.value) as AnalysisTickCount)}
                            disabled={playing || loading}
                        >
                            {ANALYSIS_TICK_OPTIONS.map(count => (
                                <option value={count} key={count}>{count}/{count} · {count === 30 ? 'Quick' : count === 60 ? 'Short' : count === 120 ? 'Medium' : 'Full'}</option>
                            ))}
                        </select>
                    </label>
                    <label className='strategy-lab__speed-field'>
                        <span>Replay speed</span>
                        <select value={replaySpeed} onChange={event => setReplaySpeed(event.target.value as ReplaySpeed)} disabled={playing || loading}>
                            <option value='1'>1× · Normal</option>
                            <option value='5'>5×</option>
                            <option value='10'>10× · Recommended</option>
                            <option value='25'>25×</option>
                            <option value='50'>50×</option>
                            <option value='100'>100×</option>
                            <option value='MAX'>MAX · Accelerated</option>
                        </select>
                    </label>
                    <span className='strategy-lab__speed-note'>{replaySpeed === 'MAX' ? 'Processes up to 50 chronological ticks per screen update.' : `One chronological tick every ${(1000 / Number(replaySpeed) / 1000).toFixed(2)} seconds.`}</span>
                </div>
                <div className='strategy-lab__actions'>
                    <button type='button' onClick={startReplay} disabled={!ticks.length || playing || loading}>
                        {playing ? 'REPLAYING…' : cursor >= ticks.length - 1 && ticks.length ? 'REPLAY AGAIN' : 'START REPLAY'}
                    </button>
                    <button type='button' className='strategy-lab__secondary' onClick={resetReplay} disabled={!ticks.length || loading}>RESET</button>
                    <span>All ticks and settlements remain in chronological order · no live trades</span>
                </div>
            </section>

            <section className='strategy-lab__stats'>
                <article><span>TRADES SETTLED</span><strong>{visibleTrades.length}</strong></article>
                <article><span>WINS</span><strong className='is-win'>{wins}</strong></article>
                <article><span>LOSSES</span><strong className='is-loss'>{losses}</strong></article>
                <article><span>WIN RATE</span><strong>{visibleTrades.length ? winRate.toFixed(1) + '%' : '—'}</strong></article>
            </section>

            <section className='strategy-lab__panel strategy-lab__direction-performance'>
                <div className='strategy-lab__section-heading'>
                    <div><span className='strategy-lab__step'>02A</span><h2>Strategy #6 · Direction Performance</h2></div>
                    <div className='strategy-lab__entry-point' aria-live='polite'>
                        <span>ENTRY POINT</span>
                        <strong>{entryPoint ? entryPoint.digit : '—'}</strong>
                        <small>{entryPoint ? entryPoint.contract + ' · ' + entryPoint.dominance.toFixed(1) + '% dominance' : 'Load history'}</small>
                    </div>
                    <span className='strategy-lab__mode'>CONTRACT BREAKDOWN</span>
                </div>
                <div className='strategy-lab__direction-grid'>
                    <article className={directionPerformance.leader === 'OVER 2' ? 'is-leader' : ''}>
                        <div className='strategy-lab__direction-title'>
                            <span>OVER 2</span>
                            {directionPerformance.leader === 'OVER 2' && <b>STRONGER</b>}
                        </div>
                        <strong className='strategy-lab__direction-rate'>
                            {directionPerformance.overTrades.length ? directionPerformance.overWinRate.toFixed(1) + '%' : '—'}
                        </strong>
                        <span className='strategy-lab__direction-detail'>
                            {directionPerformance.overTrades.length
                                ? directionPerformance.overWins + ' wins · ' + (directionPerformance.overTrades.length - directionPerformance.overWins) + ' losses · ' + directionPerformance.overTrades.length + ' trades'
                                : 'No OVER 2 settlements yet'}
                        </span>
                    </article>
                    <article className={directionPerformance.leader === 'UNDER 7' ? 'is-leader' : ''}>
                        <div className='strategy-lab__direction-title'>
                            <span>UNDER 7</span>
                            {directionPerformance.leader === 'UNDER 7' && <b>STRONGER</b>}
                        </div>
                        <strong className='strategy-lab__direction-rate'>
                            {directionPerformance.underTrades.length ? directionPerformance.underWinRate.toFixed(1) + '%' : '—'}
                        </strong>
                        <span className='strategy-lab__direction-detail'>
                            {directionPerformance.underTrades.length
                                ? directionPerformance.underWins + ' wins · ' + (directionPerformance.underTrades.length - directionPerformance.underWins) + ' losses · ' + directionPerformance.underTrades.length + ' trades'
                                : 'No UNDER 7 settlements yet'}
                        </span>
                    </article>
                </div>
                <div className='strategy-lab__direction-summary'>
                    {directionPerformance.leader ? (
                        <>
                            <strong>{directionPerformance.leader === 'TIED' ? 'OVER 2 & UNDER 7 ARE TIED' : 'BETTER PERFORMER: ' + directionPerformance.leader}</strong>
                            <span>
                                {directionPerformance.leader === 'TIED'
                                    ? 'Both directions are at ' + directionPerformance.overWinRate.toFixed(1) + '%.'
                                    : directionPerformance.leader + ' leads by ' + directionPerformance.difference.toFixed(1) + ' percentage points.'}
                            </span>
                        </>
                    ) : (
                        <span>Run the replay until both contract types have settled to compare their win rates.</span>
                    )}
                </div>
            </section>

            <section className='strategy-lab__panel strategy-lab__results'>
                <div className='strategy-lab__section-heading'><div><span className='strategy-lab__step'>03</span><h2>Replay results</h2></div><span>{visibleTrades.length} / {trades.length} signals settled</span></div>
                {!visibleTrades.length ? (
                    <div className='strategy-lab__empty'>Load historical ticks, then start replay. Signals and outcomes will appear here as the replay reaches each result tick.</div>
                ) : (
                    <div className='strategy-lab__table-wrap'>
                        <table>
                            <thead><tr><th>#</th><th>CONTRACT</th><th>OUTCOME DIGIT</th><th>RESULT</th></tr></thead>
                            <tbody>{visibleTrades.slice().reverse().map(trade => (
                                <tr key={trade.id}>
                                    <td>{trade.id}</td>
                                    <td>{trade.contract}</td>
                                    <td>{trade.entryDigit}</td>
                                    <td><span className={trade.won ? 'is-win' : 'is-loss'}>{trade.won ? 'WIN' : 'LOSS'}</span></td>
                                </tr>
                            ))}</tbody>
                        </table>
                    </div>
                )}
            </section>
            <section className='strategy-lab__panel strategy-lab__analysis'>
                <div className='strategy-lab__section-heading'>
                    <div><span className='strategy-lab__step'>04</span><h2>Profitability &amp; drawdown analysis</h2></div>
                    <span className='strategy-lab__mode'>ASSUMPTION-BASED</span>
                </div>
                <p className='strategy-lab__analysis-note'>Set the same assumptions when comparing markets. These are hypothetical figures, not historical Deriv contract prices or payouts.</p>
                <div className='strategy-lab__assumptions'>
                    <label><span>Starting balance (USD)</span><input type='number' min='0' step='0.01' value={startingBalance} onChange={event => setStartingBalance(event.target.value)} /></label>
                    <label><span>Stake per trade (USD)</span><input type='number' min='0' step='0.01' value={stake} onChange={event => setStake(event.target.value)} /></label>
                    <label><span>Net profit on a WIN (%)</span><input type='number' min='0' step='1' value={winProfitPercent} onChange={event => setWinProfitPercent(event.target.value)} /></label>
                </div>
                <div className='strategy-lab__financial-stats'>
                    <article><span>TOTAL STAKE</span><strong>${financialAnalysis.totalStake.toFixed(2)}</strong></article>
                    <article><span>GROSS PAYOUT</span><strong>${financialAnalysis.grossPayout.toFixed(2)}</strong></article>
                    <article><span>NET P/L</span><strong className={financialAnalysis.netProfit >= 0 ? 'is-win' : 'is-loss'}>{financialAnalysis.netProfit >= 0 ? '+' : '−'}${Math.abs(financialAnalysis.netProfit).toFixed(2)}</strong></article>
                    <article><span>ENDING BALANCE</span><strong>${financialAnalysis.equity.toFixed(2)}</strong></article>
                    <article><span>MAX DRAWDOWN</span><strong className='is-loss'>${financialAnalysis.maxDrawdown.toFixed(2)} ({financialAnalysis.maxDrawdownPercent.toFixed(1)}%)</strong></article>
                    <article><span>PROFIT FACTOR</span><strong>{Number.isFinite(financialAnalysis.profitFactor) ? financialAnalysis.profitFactor.toFixed(2) : '∞'}</strong></article>
                </div>
                <div className='strategy-lab__equity'>
                    <div><strong>Hypothetical balance curve</strong><span>Updates as trades settle during replay</span></div>
                    {visibleTrades.length ? (
                        <svg viewBox='0 0 600 130' role='img' aria-label='Hypothetical account balance curve'>
                            <line x1='0' y1='120' x2='600' y2='120' />
                            <polyline points={financialAnalysis.points} />
                        </svg>
                    ) : <div className='strategy-lab__empty'>The balance curve will appear as replayed trades settle.</div>}
                </div>
                <p className='strategy-lab__analysis-footnote'>Model: a WIN earns the configured net profit percentage of stake; a LOSS loses the full stake. Gross payout includes the returned stake on winning trades. Max drawdown measures the largest peak-to-trough fall in the hypothetical balance.</p>
            </section>

                <p className='strategy-lab__disclaimer'>Backtest mode is simulation only. Demo Live can purchase contracts only on a verified Deriv Demo account; real-money execution is blocked. Historical results do not predict future performance.</p>
                </>
            )}

            {mode === 'demo' && (
                <StrategyLabDemo market={demoMarket} marketLabel={selectedDemoMarket} markets={marketOptions} onMarketChange={setDemoMarket} onActiveChange={setDemoActive} />
            )}
        </main>
    );
};

export default StrategyLab;
