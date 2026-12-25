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
    // Hot Digit measures sustained momentum, not just a short frequency spike.
    // Use three equal rolling samples and score growth, acceleration, consistency,
    // and lift over the selected-window baseline.
    const hotDigitSliceSize = selectedWindow === 30 ? 10 : 20;
    const hotDigitCandidates = React.useMemo(() => {
        if (analysisTicks.length < hotDigitSliceSize * 3) return [];
        const recentTicks = analysisTicks.slice(-hotDigitSliceSize);
        const previousTicks = analysisTicks.slice(-hotDigitSliceSize * 2, -hotDigitSliceSize);
        const earlierTicks = analysisTicks.slice(-hotDigitSliceSize * 3, -hotDigitSliceSize * 2);
        const countIn = (sample: AnalysisTick[], digit: number) =>
            sample.reduce((count, tick) => count + Number(tick.digit === digit), 0);
        const baselineSample = analysisTicks.slice(0, -hotDigitSliceSize);
        return DIGITS.map(digit => {
            const recentPercentage = countIn(recentTicks, digit) / hotDigitSliceSize * 100;
            const previousPercentage = countIn(previousTicks, digit) / hotDigitSliceSize * 100;
            const earlierPercentage = countIn(earlierTicks, digit) / hotDigitSliceSize * 100;
            const growth = recentPercentage - previousPercentage;
            const acceleration = growth - (previousPercentage - earlierPercentage);
            const baselinePercentage = baselineSample.length
                ? countIn(baselineSample, digit) / baselineSample.length * 100
                : 10;
            const lift = recentPercentage - baselinePercentage;
            const positiveTransitions = Number(recentPercentage > previousPercentage) +
                Number(previousPercentage > earlierPercentage);
            const consistency = positiveTransitions * 5;
            const score = growth * 0.35 + acceleration * 0.25 + consistency * 0.25 + lift * 0.15;
            const isAccelerating = growth >= 5 && acceleration >= 5 && positiveTransitions === 2;
            const isRising = growth >= 5 && positiveTransitions >= 1;
            const isBuilding = growth > 0 && lift >= 2 && positiveTransitions >= 1;
            const signal = isAccelerating ? 'ACCELERATING'
                : isRising ? 'RISING'
                    : isBuilding ? 'BUILDING' : 'OBSERVING';
            return {
                digit,
                recentTouches: countIn(recentTicks, digit),
                recentPercentage,
                previousPercentage,
                growth,
                acceleration,
                consistency,
                baselinePercentage,
                score,
                signal,
                qualified: recentPercentage > 10 && growth > 0 && positiveTransitions >= 1,
            };
        }).sort((a, b) =>
            b.score - a.score || b.consistency - a.consistency || b.growth - a.growth || a.digit - b.digit
        );
    }, [analysisTicks, hotDigitSliceSize]);
    // Recommend a manual Entry Point independently for OVER 2 and UNDER 7.
    // For each possible trigger digit, measure the next observed tick's contract
    // outcome. A recommendation is withheld until the sample is meaningful and
    // its observed rate clears the contract's theoretical baseline by a margin.
    const smartEntry = React.useMemo(() => {
        const baseline = 70;
        const minimumSamples = 30;
        const minimumEdge = 4;
        const candidates = DIGITS.map(digit => {
            const following = ticks.slice(0, -1)
                .map((tick, index) => ({ trigger: tick.digit, next: ticks[index + 1].digit }))
                .filter(pair => pair.trigger === digit);
            const overWins = following.filter(pair => pair.next > 2).length;
            const underWins = following.filter(pair => pair.next < 7).length;
            const overRate = following.length ? overWins / following.length * 100 : 0;
            const underRate = following.length ? underWins / following.length * 100 : 0;
            return { digit, samples: following.length, overRate, underRate };
        });
        const rank = (contract: 'over' | 'under') => candidates
            .map(item => ({
                ...item,
                rate: contract === 'over' ? item.overRate : item.underRate,
            }))
            .sort((left, right) => right.rate - left.rate || right.samples - left.samples || left.digit - right.digit);
        const overCandidates = rank('over');
        const underCandidates = rank('under');
        const qualifies = (item: (typeof overCandidates)[number]) =>
            item.samples >= minimumSamples && item.rate >= baseline + minimumEdge;
        return {
            over: overCandidates.find(qualifies) || null,
            under: underCandidates.find(qualifies) || null,
            overCandidates,
            underCandidates,
            ready: ticks.length >= minimumSamples + 1,
            baseline,
        };
    }, [ticks]);

    type StableEntrySignal = { digit: number; samples: number; rate: number };
    const [stableSmartEntry, setStableSmartEntry] = React.useState<{
        over: StableEntrySignal | null;
        under: StableEntrySignal | null;
    }>({ over: null, under: null });
    const stableEntryRefs = React.useRef<{
        over: StableEntrySignal | null;
        under: StableEntrySignal | null;
    }>({ over: null, under: null });
    const entryChallenges = React.useRef<{
        over: { digit: number; confirmations: number } | null;
        under: { digit: number; confirmations: number } | null;
    }>({ over: null, under: null });
    const entryMarketRef = React.useRef(market);

    // Reset both recommendation locks when the selected market changes. The
    // first calculation for the new market is intentionally skipped so stale
    // history from the previous render cannot seed a recommendation.
    React.useEffect(() => {
        if (entryMarketRef.current === market) return;
        entryMarketRef.current = market;
        stableEntryRefs.current = { over: null, under: null };
        entryChallenges.current = { over: null, under: null };
        setStableSmartEntry({ over: null, under: null });
    }, [market]);

    // Re-evaluate on every tick, but require a challenger to remain the best
    // qualified digit for five consecutive ticks and beat the incumbent by at
    // least three percentage points before switching. This adds hysteresis
    // without freezing the recommendation; OVER and UNDER have separate locks.
    React.useEffect(() => {
        if (entryMarketRef.current !== market) return;
        const minimumSamples = 30;
        const minimumRate = smartEntry.baseline + 4;
        const switchMargin = 3;
        const confirmationsRequired = 5;

        (['over', 'under'] as const).forEach(contract => {
            const ranked = contract === 'over' ? smartEntry.overCandidates : smartEntry.underCandidates;
            const qualifies = (item: (typeof ranked)[number]) =>
                item.samples >= minimumSamples && item.rate >= minimumRate;
            const challenger = ranked.find(qualifies) || null;
            let incumbent = stableEntryRefs.current[contract];
            const incumbentCurrent = incumbent
                ? ranked.find(item => item.digit === incumbent!.digit) || null
                : null;

            if (incumbentCurrent) {
                incumbent = {
                    digit: incumbentCurrent.digit,
                    samples: incumbentCurrent.samples,
                    rate: incumbentCurrent.rate,
                };
                stableEntryRefs.current[contract] = incumbent;
            }

            if (!challenger) {
                entryChallenges.current[contract] = null;
                setStableSmartEntry(previous => ({ ...previous, [contract]: null }));
                return;
            }

            const nextSignal = {
                digit: challenger.digit,
                samples: challenger.samples,
                rate: challenger.rate,
            };

            if (!incumbent || challenger.digit === incumbent.digit) {
                stableEntryRefs.current[contract] = nextSignal;
                entryChallenges.current[contract] = null;
                setStableSmartEntry(previous => ({ ...previous, [contract]: nextSignal }));
                return;
            }

            const incumbentStillQualifies = incumbentCurrent !== null && qualifies(incumbentCurrent);
            const hasRequiredImprovement = !incumbentStillQualifies ||
                challenger.rate >= incumbent.rate + switchMargin;

            if (!hasRequiredImprovement) {
                entryChallenges.current[contract] = null;
                setStableSmartEntry(previous => ({
                    ...previous,
                    [contract]: incumbentStillQualifies ? incumbent : null,
                }));
                return;
            }

            const challenge = entryChallenges.current[contract];
            if (challenge?.digit === challenger.digit) {
                challenge.confirmations += 1;
            } else {
                entryChallenges.current[contract] = { digit: challenger.digit, confirmations: 1 };
            }

            if (entryChallenges.current[contract]!.confirmations >= confirmationsRequired) {
                stableEntryRefs.current[contract] = nextSignal;
                entryChallenges.current[contract] = null;
                setStableSmartEntry(previous => ({ ...previous, [contract]: nextSignal }));
            } else {
                setStableSmartEntry(previous => ({
                    ...previous,
                    [contract]: incumbentStillQualifies ? incumbent : null,
                }));
            }
        });
    }, [smartEntry, market]);
    const [hotDigit, setHotDigit] = React.useState<(typeof hotDigitCandidates)[number] | null>(null);
    const hotDigitRef = React.useRef<(typeof hotDigitCandidates)[number] | null>(null);
    const hotDigitChallengeRef = React.useRef<{ digit: number; confirmations: number } | null>(null);
    const hotDigitHoldTicksRef = React.useRef(0);
    const hotDigitEvaluationCounterRef = React.useRef(0);

    // Never mix the previous market's history into a new market's entry analysis.
    React.useEffect(() => {
        setTicks([]);
        setBotLiveTick(null);
    }, [market]);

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

        const strongest = hotDigitCandidates.find(candidate => candidate.qualified);
        const locked = hotDigitRef.current;
        if (!locked) {
            if (!strongest) return;
            hotDigitRef.current = strongest;
            hotDigitHoldTicksRef.current = 0;
            hotDigitEvaluationCounterRef.current = 0;
            setHotDigit(strongest);
            hotDigitChallengeRef.current = null;
            return;
        }

        // Evaluate only after a full sample block has arrived. The recent
        // comparison window therefore advances by a complete block each time.
        hotDigitEvaluationCounterRef.current += 1;
        if (hotDigitEvaluationCounterRef.current < hotDigitSliceSize) return;
        hotDigitEvaluationCounterRef.current = 0;
        hotDigitHoldTicksRef.current += hotDigitSliceSize;

        const incumbent = hotDigitCandidates.find(candidate => candidate.digit === locked.digit);
        if (incumbent) {
            hotDigitRef.current = incumbent;
            setHotDigit(incumbent);
        }

        if (!strongest || strongest.digit === locked.digit) {
            hotDigitChallengeRef.current = null;
            return;
        }

        const currentScore = incumbent?.score ?? locked.score;
        const hasClearMomentum =
            hotDigitHoldTicksRef.current >= 60 &&
            strongest.recentTouches >= Math.max(3, Math.ceil(hotDigitSliceSize * 0.2)) &&
            (strongest.signal === 'ACCELERATING' || strongest.signal === 'RISING') &&
            strongest.score >= currentScore + 12;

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

        // Require two consecutive full-block evaluations to agree before
        // switching, avoiding a reaction to one brief burst of digits.
        if (hotDigitChallengeRef.current.confirmations >= 2) {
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
                                <div className={`super-analysis-tool__hot-digit ${hotDigit ? 'has-signal' : ''}`} role='status' aria-live='polite' aria-label={hotDigit ? `Hot digit ${hotDigit.digit}, ${hotDigit.signal}, recent share ${hotDigit.recentPercentage.toFixed(1)} percent, growth ${hotDigit.growth.toFixed(1)} percentage points, consistency ${hotDigit.consistency} points` : `Hot digit waiting for ${hotDigitSliceSize * 3} ticks`}>
                                    <span className='super-analysis-tool__hot-label'>HOT DIGIT</span>
                                    {hotDigit ? (
                                        <>
                                            <strong className='super-analysis-tool__hot-value'>{hotDigit.digit}</strong>
                                            <span className='super-analysis-tool__hot-growth'>{hotDigit.signal}</span>
                                            <span className='super-analysis-tool__hot-growth'>{hotDigit.recentPercentage.toFixed(0)}% · {hotDigit.growth >= 0 ? '+' : ''}{hotDigit.growth.toFixed(0)} pp</span>
                                        </>
                                    ) : (
                                        <span className='super-analysis-tool__hot-wait'>NEED {hotDigitSliceSize * 3} TICKS</span>
                                    )}
                                </div>
                                <div className={`super-analysis-tool__entry-digit ${stableSmartEntry.over ? 'is-qualified' : ''}`} role='status' aria-label={stableSmartEntry.over ? `OVER 2 suggested entry digit ${stableSmartEntry.over.digit}, observed next tick win rate ${stableSmartEntry.over.rate.toFixed(1)} percent over ${stableSmartEntry.over.samples} samples` : 'OVER 2 entry digit collecting evidence'}>
                                    <span className='super-analysis-tool__entry-label'>OVER 2 ENTRY</span>
                                    {stableSmartEntry.over ? <><strong>{stableSmartEntry.over.digit}</strong><small>{stableSmartEntry.over.rate.toFixed(0)}% · n={stableSmartEntry.over.samples}</small></> : <small>{smartEntry.ready ? 'NO EDGE' : 'COLLECTING'}</small>}
                                </div>
                                <div className={`super-analysis-tool__entry-digit ${stableSmartEntry.under ? 'is-qualified' : ''}`} role='status' aria-label={stableSmartEntry.under ? `UNDER 7 suggested entry digit ${stableSmartEntry.under.digit}, observed next tick win rate ${stableSmartEntry.under.rate.toFixed(1)} percent over ${stableSmartEntry.under.samples} samples` : 'UNDER 7 entry digit collecting evidence'}>
                                    <span className='super-analysis-tool__entry-label'>UNDER 7 ENTRY</span>
                                    {stableSmartEntry.under ? <><strong>{stableSmartEntry.under.digit}</strong><small>{stableSmartEntry.under.rate.toFixed(0)}% · n={stableSmartEntry.under.samples}</small></> : <small>{smartEntry.ready ? 'NO EDGE' : 'COLLECTING'}</small>}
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
