import React from 'react';
import { createPortal } from 'react-dom';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { observer as globalObserver } from '@/external/bot-skeleton/utils/observer';
import { WS_SERVERS, isProduction } from '@/components/shared/utils/config';
import './super-analysis-tool.scss';

const VOLATILITY_MARKETS = [
    'Volatility 15 (1s) Index',
    'Volatility 30 (1s) Index',
    'Volatility 10 Index',
    'Volatility 10 (1s) Index',
    'Volatility 25 Index',
    'Volatility 25 (1s) Index',
    'Volatility 50 Index',
    'Volatility 50 (1s) Index',
    'Volatility 75 Index',
    'Volatility 75 (1s) Index',
    'Volatility 90 Index',
    'Volatility 90 (1s) Index',
    'Volatility 100 Index',
    'Volatility 100 (1s) Index',
];

const DIGITS = Array.from({ length: 10 }, (_, index) => index);
const MAX_TICKS = 1000;
type AnalysisTick = { quote: number; epoch: number; digit: number };

const getLastDigit = (quote: number | string, precision?: number) => {
    const numericQuote = Number(quote);
    const quoteText = Number.isFinite(precision) ? numericQuote.toFixed(precision) : String(quote);
    const decimals = quoteText.split('.')[1] || '';
    return Number((decimals || quoteText).slice(-1));
};

const SuperAnalysisTool = () => {
    const [is_open, setIsOpen] = React.useState(false);
    const [market, setMarket] = React.useState('Volatility 100 Index');
    const [selectedWindow, setSelectedWindow] = React.useState(30);
    const analysisWindows = [30, 60, 120, 1000];
    const [ticks, setTicks] = React.useState<AnalysisTick[]>([]);
    const [botLiveTick, setBotLiveTick] = React.useState<{ symbol: string; digit: number; sequence: number } | null>(null);
    const [tickStatus, setTickStatus] = React.useState<'connecting' | 'connected' | 'disconnected'>('disconnected');
    const [tickError, setTickError] = React.useState('');
    const [position, setPosition] = React.useState({ x: 0, y: 0 });
    const panel_ref = React.useRef<HTMLDivElement | null>(null);
    const drag_ref = React.useRef({
        active: false,
        start_x: 0,
        start_y: 0,
        origin_x: 0,
        origin_y: 0,
    });

    const analysisTicks = React.useMemo(() => ticks.slice(-selectedWindow), [ticks, selectedWindow]);
    const frequencies = React.useMemo(() => DIGITS.map(digit => {
        const count = analysisTicks.filter(tick => tick.digit === digit).length;
        return { digit, count, percentage: analysisTicks.length ? count / analysisTicks.length * 100 : 0 };
    }), [analysisTicks]);
    // Match Manual Trader: rank distinct frequency levels so tied digits share
    // the same color, while the live cursor follows the latest tick.
    const rankClassByDigit = React.useMemo(() => {
        const distinctCounts = Array.from(new Set(frequencies.map(item => item.count))).sort((a, b) => b - a);
        const highestCount = distinctCounts[0];
        const secondHighestCount = distinctCounts[1];
        const lowestCount = distinctCounts[distinctCounts.length - 1];
        const secondLowestCount = distinctCounts[distinctCounts.length - 2];

        return new Map(frequencies.map(item => {
            let rankClass = '';
            if (analysisTicks.length && item.count === highestCount) {
                rankClass = 'is-leading';
            } else if (analysisTicks.length && distinctCounts.length > 1 && item.count === secondHighestCount) {
                rankClass = 'is-second';
            } else if (analysisTicks.length && item.count === lowestCount) {
                rankClass = 'is-lowest';
            } else if (analysisTicks.length && distinctCounts.length > 2 && item.count === secondLowestCount) {
                rankClass = 'is-second-lowest';
            }
            return [item.digit, rankClass];
        }));
    }, [frequencies, analysisTicks.length]);
    // Predictive Hot Digit candidates: compare three consecutive 10-tick slices.
    // A separate lock below prevents the displayed digit from chasing every tick.
    const hotDigitCandidates = React.useMemo(() => {
        if (analysisTicks.length < 30) return [];
        const sliceSize = 10;
        const recentTicks = analysisTicks.slice(-sliceSize);
        const previousTicks = analysisTicks.slice(-sliceSize * 2, -sliceSize);
        const earlierTicks = analysisTicks.slice(-sliceSize * 3, -sliceSize * 2);
        return DIGITS.map(digit => {
            const countIn = (sample: AnalysisTick[]) => sample.filter(tick => tick.digit === digit).length;
            const recentPercentage = countIn(recentTicks) / sliceSize * 100;
            const previousPercentage = countIn(previousTicks) / sliceSize * 100;
            const earlierPercentage = countIn(earlierTicks) / sliceSize * 100;
            const velocity = recentPercentage - previousPercentage;
            const acceleration = velocity - (previousPercentage - earlierPercentage);
            const availableWindows = [30, 60, 120].filter(size => analysisTicks.length >= size);
            const baselinePercentages = availableWindows.map(size => {
                const sample = analysisTicks.slice(-size);
                return countIn(sample) / sample.length * 100;
            });
            const baselinePercentage = baselinePercentages.length
                ? baselinePercentages.reduce((sum, value) => sum + value, 0) / baselinePercentages.length
                : 10;
            const lift = recentPercentage - baselinePercentage;
            const score = acceleration * 0.55 + velocity * 0.35 + lift * 0.10;
            const isAccelerating = velocity >= 10 && acceleration >= 10;
            const isRising = velocity >= 10 && acceleration > 0;
            const isBuilding = velocity > 0 && acceleration > 0 && lift >= 2;
            const signal = isAccelerating ? 'ACCELERATING'
                : isRising ? 'RISING'
                    : isBuilding ? 'BUILDING' : 'OBSERVING';
            return {
                digit, recentTouches: countIn(recentTicks), recentPercentage,
                previousPercentage, growth: velocity, acceleration, baselinePercentage,
                score, signal,
            };
        }).sort((a, b) =>
            b.score - a.score || b.acceleration - a.acceleration || b.growth - a.growth || a.digit - b.digit
        );
    }, [analysisTicks]);
    const [hotDigit, setHotDigit] = React.useState<(typeof hotDigitCandidates)[number] | null>(null);
    const hotDigitRef = React.useRef<(typeof hotDigitCandidates)[number] | null>(null);
    const hotDigitChallengeRef = React.useRef<{ digit: number; confirmations: number } | null>(null);
    const hotDigitHoldTicksRef = React.useRef(0);
    const hotDigitEvaluationCounterRef = React.useRef(0);

    // Reset the confirmation engine when the market or analysis window changes.
    React.useEffect(() => {
        hotDigitRef.current = null;
        hotDigitChallengeRef.current = null;
        hotDigitHoldTicksRef.current = 0;
        hotDigitEvaluationCounterRef.current = 0;
        setHotDigit(null);
    }, [market, selectedWindow]);

    React.useEffect(() => {
        if (!hotDigitCandidates.length) {
            hotDigitRef.current = null;
            hotDigitChallengeRef.current = null;
            hotDigitHoldTicksRef.current = 0;
            hotDigitEvaluationCounterRef.current = 0;
            setHotDigit(null);
            return;
        }

        const strongest = hotDigitCandidates[0];
        const locked = hotDigitRef.current;
        if (!locked) {
            hotDigitRef.current = strongest;
            hotDigitHoldTicksRef.current = 0;
            hotDigitEvaluationCounterRef.current = 0;
            setHotDigit(strongest);
            hotDigitChallengeRef.current = null;
            return;
        }

        // Re-evaluate switching decisions once per 10 incoming ticks, not on
        // every tick. This prevents overlapping samples from counting as
        // repeated independent confirmations.
        hotDigitEvaluationCounterRef.current += 1;
        if (hotDigitEvaluationCounterRef.current < 10) return;
        hotDigitEvaluationCounterRef.current = 0;
        hotDigitHoldTicksRef.current += 10;

        const incumbent = hotDigitCandidates.find(candidate => candidate.digit === locked.digit);
        if (incumbent) {
            hotDigitRef.current = incumbent;
            setHotDigit(incumbent);
        }

        if (strongest.digit === locked.digit) {
            hotDigitChallengeRef.current = null;
            return;
        }

        const currentScore = incumbent?.score ?? locked.score;
        const hasClearMomentum =
            hotDigitHoldTicksRef.current >= 60 &&
            strongest.recentTouches >= 3 &&
            (strongest.signal === 'ACCELERATING' || strongest.signal === 'RISING') &&
            strongest.score >= currentScore + 20;

        if (!hasClearMomentum) {
            hotDigitChallengeRef.current = null;
            return;
        }

        const challenge = hotDigitChallengeRef.current;
        if (challenge?.digit === strongest.digit) {
            challenge.confirmations += 1;
        } else {
            hotDigitChallengeRef.current = { digit: strongest.digit, confirmations: 1 };
        }

        // Three separate 10-tick evaluations (30 ticks total) must agree
        // before the displayed digit is allowed to change.
        if (hotDigitChallengeRef.current.confirmations >= 3) {
            hotDigitRef.current = strongest;
            hotDigitHoldTicksRef.current = 0;
            setHotDigit(strongest);
            hotDigitChallengeRef.current = null;
        }
    }, [hotDigitCandidates]);
    const latestTick = analysisTicks.length ? analysisTicks[analysisTicks.length - 1] : null;
    const botTickMarket = botLiveTick
        ? api_base.active_symbols.find((item: any) => String(item.symbol) === botLiveTick.symbol)?.display_name
        : null;
    // Keep the independent Floating Analysis socket as the fallback cursor
    // whenever the bot feed has not delivered a matching market tick yet.
    const botCursorMatchesMarket =
        api_base.is_running &&
        Boolean(botLiveTick) &&
        String(botTickMarket || '').toLowerCase() === market.toLowerCase();
    const cursorDigit = botCursorMatchesMarket
        ? botLiveTick!.digit
        : latestTick?.digit ?? null;

    React.useEffect(() => {
        const onBotLiveTick = (tick: { symbol: string; digit: number; sequence: number }) => {
            if (api_base.is_running) setBotLiveTick(tick);
        };
        const onBotStop = () => setBotLiveTick(null);

        globalObserver.register('bot.live_tick', onBotLiveTick);
        globalObserver.register('bot.stop', onBotStop);
        return () => {
            globalObserver.unregister('bot.live_tick', onBotLiveTick);
            globalObserver.unregister('bot.stop', onBotStop);
        };
    }, []);

    React.useEffect(() => {
        if (!is_open) {
            setTickStatus('disconnected');
            return undefined;
        }

        let active = true;
        let marketSocket: WebSocket | null = null;
        let requestId = 0;
        let subscriptionId = '';
        let reconnectTimer: number | null = null;
        let watchdog: number | null = null;
        let reconnectInFlight = false;
        let lastLiveTickAt = Date.now();
        const pending = new Map<number, { resolve: (value: any) => void; reject: (reason: Error) => void; timeout: number }>();

        // Keep the rolling sample and Hot Digit lock alive while the panel is closed.
        // Reopening only reconnects the feed; it must not reset the analysis state.
        setTickError('');
        setTickStatus('connecting');

        const sendRequest = (payload: Record<string, unknown>) => {
            if (!marketSocket || marketSocket.readyState !== WebSocket.OPEN) {
                return Promise.reject(new Error('Floating Analysis market-data socket is not open.'));
            }
            const id = ++requestId;
            return new Promise<any>((resolve, reject) => {
                const timeout = window.setTimeout(() => {
                    pending.delete(id);
                    reject(new Error('Floating Analysis market-data request timed out.'));
                    try { marketSocket?.close(); } catch { /* already closed */ }
                }, 12000);
                pending.set(id, { resolve, reject, timeout });
                try {
                    marketSocket!.send(JSON.stringify({ ...payload, req_id: id }));
                } catch (error: any) {
                    window.clearTimeout(timeout);
                    pending.delete(id);
                    reject(new Error(error?.message || 'Unable to send Floating Analysis request.'));
                }
            });
        };

        const handleMessage = (event: MessageEvent) => {
            let data: any;
            try { data = JSON.parse(String(event.data)); } catch { return; }

            if (data?.req_id && pending.has(Number(data.req_id))) {
                const request = pending.get(Number(data.req_id))!;
                pending.delete(Number(data.req_id));
                window.clearTimeout(request.timeout);
                if (data.error) request.reject(new Error(data.error.message || data.error.code || 'Deriv request failed.'));
                else request.resolve(data);
            }

            if (data?.msg_type === 'tick' && data.tick?.symbol === activeSymbol) {
                const quote = Number(data.tick.quote);
                const epoch = Number(data.tick.epoch);
                if (Number.isFinite(quote) && Number.isFinite(epoch)) {
                    const precision = (api_base.pip_sizes as Record<string, number>)?.[activeSymbol];
                    setTicks(previous => [...previous, { quote, epoch, digit: getLastDigit(data.tick.quote, precision) }].slice(-MAX_TICKS));
                    lastLiveTickAt = Date.now();
                    setTickStatus('connected');
                }
                if (data.subscription?.id) subscriptionId = String(data.subscription.id);
            }
        };

        let activeSymbol = '';
        const scheduleReconnect = () => {
            if (!active || reconnectTimer !== null) return;
            reconnectTimer = window.setTimeout(() => {
                reconnectTimer = null;
                void connectMarketFeed();
            }, 1200);
        };

        const connectMarketFeed = async () => {
            if (!active || reconnectInFlight) return;
            if (marketSocket?.readyState === WebSocket.OPEN || marketSocket?.readyState === WebSocket.CONNECTING) return;
            reconnectInFlight = true;
            try {
                // Resolve the market over this tool's own public socket. Do not
                // depend on api_base.active_symbols or the authenticated trading
                // socket: Floating Analysis must keep working independently.
                const connectingSocket = new WebSocket(isProduction() ? WS_SERVERS.PRODUCTION : WS_SERVERS.STAGING);
                marketSocket = connectingSocket;
                await new Promise<void>((resolve, reject) => {
                    let settled = false;
                    const finish = (error?: Error) => {
                        if (settled) return;
                        settled = true;
                        window.clearTimeout(openTimeout);
                        connectingSocket.removeEventListener('open', onOpen);
                        connectingSocket.removeEventListener('error', onError);
                        connectingSocket.removeEventListener('close', onClose);
                        if (error) reject(error);
                        else resolve();
                    };
                    const onOpen = () => finish();
                    const onError = () => finish(new Error('Floating Analysis WebSocket failed to open.'));
                    const onClose = () => finish(new Error('Floating Analysis WebSocket closed before connecting.'));
                    const openTimeout = window.setTimeout(() => {
                        try { connectingSocket.close(); } catch { /* already closing */ }
                        finish(new Error('Floating Analysis connection timed out.'));
                    }, 10000);
                    connectingSocket.addEventListener('open', onOpen, { once: true });
                    connectingSocket.addEventListener('error', onError, { once: true });
                    connectingSocket.addEventListener('close', onClose, { once: true });
                });
                if (!active || marketSocket !== connectingSocket) return;

                connectingSocket.addEventListener('message', handleMessage);
                connectingSocket.addEventListener('error', () => {
                    try { connectingSocket.close(); } catch { /* already closing */ }
                });
                connectingSocket.addEventListener('close', () => {
                    if (!active) return;
                    pending.forEach(request => {
                        window.clearTimeout(request.timeout);
                        request.reject(new Error('Floating Analysis socket closed.'));
                    });
                    pending.clear();
                    if (marketSocket === connectingSocket) marketSocket = null;
                    subscriptionId = '';
                    setTickStatus('connecting');
                    scheduleReconnect();
                });

                const symbolsResponse = await sendRequest({ active_symbols: 'brief' });
                const available = symbolsResponse?.active_symbols || [];
                // Deriv's active_symbols response has used both legacy and
                // current field names. Resolve against either schema.
                const normalizeMarketName = (value: unknown) =>
                    String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
                const selected = available.find((item: any) => [
                    item.display_name,
                    item.symbol_display_name,
                    item.underlying_symbol_display_name,
                    item.underlying_symbol_name,
                ].some(name => normalizeMarketName(name) === normalizeMarketName(market)));
                const symbolByDisplayName: Record<string, string> = {
                    'Volatility 10 Index': 'R_10',
                    'Volatility 25 Index': 'R_25',
                    'Volatility 50 Index': 'R_50',
                    'Volatility 75 Index': 'R_75',
                    'Volatility 100 Index': 'R_100',
                    'Volatility 10 (1s) Index': '1HZ10V',
                    'Volatility 15 (1s) Index': '1HZ15V',
                    'Volatility 30 (1s) Index': '1HZ30V',
                    'Volatility 25 (1s) Index': '1HZ25V',
                    'Volatility 50 (1s) Index': '1HZ50V',
                    'Volatility 75 (1s) Index': '1HZ75V',
                    'Volatility 90 (1s) Index': '1HZ90V',
                    'Volatility 100 (1s) Index': '1HZ100V',
                };
                const availableSymbol = (item: any) => String(item.symbol || item.underlying_symbol || '');
                const fallbackSymbol = symbolByDisplayName[market];
                // Use the canonical Deriv symbol as a fallback even if the
                // public active_symbols payload omits it. The history/subscription
                // requests below remain the authoritative availability check.
                const resolvedSymbol = selected ? availableSymbol(selected) : fallbackSymbol || '';
                if (!resolvedSymbol) {
                    throw new Error(`Deriv does not currently list an active symbol for ${market}. Please choose another available Volatility Index.`);
                }
                activeSymbol = resolvedSymbol;

                const historyResponse = await sendRequest({
                    ticks_history: activeSymbol,
                    end: 'latest',
                    count: MAX_TICKS,
                    style: 'ticks',
                });
                if (!active) return;
                const prices: (number | string)[] = historyResponse?.history?.prices || [];
                const times: number[] = historyResponse?.history?.times || [];
                const precision = (api_base.pip_sizes as Record<string, number>)?.[activeSymbol];
                const historyTicks = prices.map((price, index) => ({
                    quote: Number(price),
                    epoch: Number(times[index] || 0),
                    digit: getLastDigit(price, precision),
                })).filter(tick => Number.isFinite(tick.quote) && Number.isFinite(tick.epoch));
                // Merge refreshed history with the retained sample. Deriv history overlaps
                // the last live ticks, so deduplicate by epoch instead of replacing the
                // buffer (which would make the Hot Digit jump on every reopen).
                setTicks(previous => {
                    const byEpoch = new Map<number, AnalysisTick>();
                    [...previous, ...historyTicks].forEach(tick => byEpoch.set(tick.epoch, tick));
                    return Array.from(byEpoch.values())
                        .sort((a, b) => a.epoch - b.epoch)
                        .slice(-MAX_TICKS);
                });

                const subscriptionResponse = await sendRequest({ ticks: activeSymbol, subscribe: 1 });
                if (!active) return;
                subscriptionId = String(subscriptionResponse?.subscription?.id || '');
                if (!subscriptionId) throw new Error('Deriv did not confirm the Floating Analysis live tick subscription.');
                if (subscriptionResponse?.tick) {
                    const tick = subscriptionResponse.tick;
                    const quote = Number(tick.quote);
                    const epoch = Number(tick.epoch);
                    if (Number.isFinite(quote) && Number.isFinite(epoch)) {
                        setTicks(previous => [...previous, { quote, epoch, digit: getLastDigit(tick.quote, precision) }].slice(-MAX_TICKS));
                    }
                }
                lastLiveTickAt = Date.now();
                setTickError('');
                setTickStatus('connected');
            } catch (error: any) {
                if (!active) return;
                setTickError(error?.message || error?.error?.message || 'Unable to start the Floating Analysis live tick feed.');
                setTickStatus('connecting');
                const failedSocket = marketSocket;
                marketSocket = null;
                subscriptionId = '';
                if (failedSocket && failedSocket.readyState !== WebSocket.CLOSED) {
                    try { failedSocket.close(); } catch { /* already closing */ }
                }
                scheduleReconnect();
            } finally {
                reconnectInFlight = false;
            }
        };

        void connectMarketFeed();
        watchdog = window.setInterval(() => {
            if (!active || !subscriptionId || !marketSocket || marketSocket.readyState !== WebSocket.OPEN) return;
            if (Date.now() - lastLiveTickAt > 15000) {
                const staleSocket = marketSocket;
                marketSocket = null;
                subscriptionId = '';
                try { staleSocket.close(); } catch { /* already closed */ }
                setTickStatus('connecting');
                scheduleReconnect();
            }
        }, 5000);

        return () => {
            active = false;
            if (watchdog !== null) window.clearInterval(watchdog);
            if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
            pending.forEach(request => {
                window.clearTimeout(request.timeout);
                request.reject(new Error('Floating Analysis stream stopped.'));
            });
            pending.clear();
            if (marketSocket) {
                marketSocket.removeEventListener('message', handleMessage);
                try { marketSocket.close(); } catch { /* already closed */ }
            }
        };
    }, [is_open, market]);

    const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        drag_ref.current = {
            active: true,
            start_x: event.clientX,
            start_y: event.clientY,
            origin_x: position.x,
            origin_y: position.y,
        };
        event.currentTarget.setPointerCapture?.(event.pointerId);
    };

    const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
        if (!drag_ref.current.active || !panel_ref.current?.parentElement) return;
        const panel = panel_ref.current.getBoundingClientRect();
        const next_x = drag_ref.current.origin_x + event.clientX - drag_ref.current.start_x;
        const next_y = drag_ref.current.origin_y + event.clientY - drag_ref.current.start_y;
        const min_x = -window.innerWidth / 2 + panel.width / 2;
        const max_x = window.innerWidth / 2 - panel.width / 2;
        const min_y = -window.innerHeight / 2 + panel.height / 2;
        const max_y = window.innerHeight / 2 - panel.height / 2;
        setPosition({
            x: Math.min(Math.max(next_x, min_x), max_x),
            y: Math.min(Math.max(next_y, min_y), max_y),
        });
    };

    const stopDragging = (event?: React.PointerEvent<HTMLDivElement>) => {
        drag_ref.current.active = false;
        if (event?.currentTarget.hasPointerCapture?.(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
        }
    };

    const closePanel = () => {
        setIsOpen(false);
        setPosition({ x: 0, y: 0 });
    };

    return (
        <>
            <button
                type='button'
                className='super-analysis-tool__trigger'
                aria-label='Open Super Analysis'
                onClick={() => setIsOpen(true)}
            >
                <span aria-hidden='true'>▥</span>
            </button>

            {is_open &&
                createPortal(
                    <div
                        ref={panel_ref}
                        className='super-analysis-tool__panel'
                        style={{
                            transform: `translate3d(calc(-50% + ${position.x}px), calc(-50% + ${position.y}px), 0)`,
                        }}
                    >
                        <div
                            className='super-analysis-tool__header'
                            onPointerDown={handlePointerDown}
                            onPointerMove={handlePointerMove}
                            onPointerUp={stopDragging}
                            onPointerCancel={stopDragging}
                        >
                            <div className='super-analysis-tool__title-wrap'>
                                <span className='super-analysis-tool__title-icon' aria-hidden='true'>▥</span>
                                <span>VOLATILITY MARKET</span>
                            </div>
                            <button
                                type='button'
                                className='super-analysis-tool__close'
                                aria-label='Close Super Analysis'
                                onPointerDown={event => event.stopPropagation()}
                                onClick={closePanel}
                            >×</button>
                        </div>

                        <div className='super-analysis-tool__body'>
                            <label className='super-analysis-tool__market'>
                                <span>Market:</span>
                                <select value={market} onChange={event => setMarket(event.target.value)}>
                                    {VOLATILITY_MARKETS.map(item => <option key={item} value={item}>{item}</option>)}
                                </select>
                            </label>

                            <div className='super-analysis-tool__window-row' role='group' aria-label='Choose analysis tick window'>
                                {analysisWindows.map(windowSize => (
                                    <button
                                        key={windowSize}
                                        type='button'
                                        className={`super-analysis-tool__window-button ${selectedWindow === windowSize ? 'is-selected' : ''}`}
                                        aria-pressed={selectedWindow === windowSize}
                                        onClick={() => setSelectedWindow(windowSize)}
                                    >{windowSize}</button>
                                ))}
                                <div className={`super-analysis-tool__hot-digit ${hotDigit ? 'has-signal' : ''}`} role='status' aria-live='polite' aria-label={hotDigit ? `Hot digit ${hotDigit.digit}, ${hotDigit.signal}, recent share ${hotDigit.recentPercentage.toFixed(1)} percent, change ${hotDigit.growth.toFixed(1)} percentage points, acceleration ${hotDigit.acceleration.toFixed(1)} points` : 'Hot digit waiting for 30 ticks'}>
                                    <span className='super-analysis-tool__hot-label'>HOT DIGIT</span>
                                    {hotDigit ? (
                                        <>
                                            <strong className='super-analysis-tool__hot-value'>{hotDigit.digit}</strong>
                                            <span className='super-analysis-tool__hot-growth'>{hotDigit.signal}</span>
                                            <span className='super-analysis-tool__hot-growth'>{hotDigit.recentPercentage.toFixed(0)}% · {hotDigit.growth >= 0 ? '+' : ''}{hotDigit.growth.toFixed(0)} pp</span>
                                        </>
                                    ) : (
                                        <span className='super-analysis-tool__hot-wait'>NEED 30 TICKS</span>
                                    )}
                                </div>
                            </div>

                            <div className='super-analysis-tool__stream-status' role='status' aria-live='polite'>
                                <span className={`super-analysis-tool__stream-dot is-${tickStatus}`} />
                                {tickStatus === 'connected' ? `Live tick stream · ${analysisTicks.length}/${selectedWindow} ticks`
                                    : tickStatus === 'connecting' ? 'Connecting to live tick stream…' : 'Tick stream offline'}
                            </div>
                            {tickError && <div className='super-analysis-tool__error' role='alert'>{tickError}</div>}

                            <div className='super-analysis-tool__digits' aria-label='Live digit frequency analysis'>
                                {frequencies.map(item => (
                                    <div
                                        key={item.digit}
                                        className={['super-analysis-tool__digit-card', rankClassByDigit.get(item.digit) || '', cursorDigit === item.digit ? 'is-current' : ''].filter(Boolean).join(' ')}
                                    >
                                        <div className='super-analysis-tool__digit' aria-label={`Digit ${item.digit}, ${item.percentage.toFixed(1)} percent`}>
                                            <span className='super-analysis-tool__digit-number'>{item.digit}</span>
                                            <strong className='super-analysis-tool__digit-percentage'>{item.percentage.toFixed(1)}%</strong>
                                            {cursorDigit === item.digit && <span className='super-analysis-tool__tick-cursor' aria-label='Latest tick' />}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>,
                    document.body
                )}
        </>
    );
};

export default SuperAnalysisTool;
