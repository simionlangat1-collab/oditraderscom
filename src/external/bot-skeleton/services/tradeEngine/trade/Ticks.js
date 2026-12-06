/* eslint-disable no-promise-executor-return */
import debounce from 'lodash.debounce';
import { getLocalizedErrorMessage } from '@/constants/backend-error-messages';
import { localize } from '@deriv-com/translations';
import { getLast, historyToTicks } from '../../../utils/binary-utils';
import { observer as globalObserver } from '../../../utils/observer';
import { api_base } from '../../api/api-base';
import { getDirection, getLastDigit } from '../utils/helpers';
import { expectPositiveInteger } from '../utils/sanitize';
import * as constants from './state/constants';

let safetyHistoryRequestId = 1;
let liveTickSequence = 0;

export default Engine =>
    class Ticks extends Engine {
        async watchTicks(symbol, shouldCancel = () => false) {
            if (symbol && this.symbol !== symbol) {
                const { ticksService } = this.$scope;
                const previousSymbol = this.symbol;
                const previousListenerKey = this.tickListenerKey;

                // Start the new stream first. Keep the old stream alive until the
                // replacement has delivered its initial history and registered a listener.
                const callback = ticks => {
                    if (this.is_proposal_subscription_required) {
                        this.checkProposalReady();
                    }
                    const lastTick = ticks.slice(-1)[0];
                    if (!lastTick) return;
                    const epoch = Number(lastTick.epoch);
                    const quote = Number(lastTick.quote);
                    const previousEpoch = this.lastObservedTickEpoch;
                    if (
                        !Number.isFinite(epoch) ||
                        !Number.isFinite(quote) ||
                        (previousEpoch !== undefined && epoch < previousEpoch)
                    ) return;
                    this.lastObservedTickEpoch = epoch;
                    this.lastObservedTickQuote = quote;
                    this.entryPointTickSequence = ++liveTickSequence;
                    const digit = Number(getLastDigit(quote.toFixed(this.getPipSize())));
                    this.store.dispatch({ type: constants.NEW_TICK, payload: this.entryPointTickSequence });
                    globalObserver.emit('bot.live_tick', {
                        symbol,
                        quote,
                        epoch,
                        digit,
                        sequence: this.entryPointTickSequence,
                    });
                    // Entry Point consumes the same published live-tick event as the
                    // moving cursor. Keep one authoritative digit/sequence payload.
                };

                const key = await ticksService.monitor({ symbol, callback });

                // A Safety Mode market switch may be cancelled while the new
                // history request is still pending. In that case, remove only
                // the late listener and preserve the previous live stream.
                if (shouldCancel()) {
                    await ticksService.stopMonitor({ symbol, key });
                    return false;
                }

                if (previousSymbol && previousListenerKey) {
                    await ticksService.stopMonitor({
                        symbol: previousSymbol,
                        key: previousListenerKey,
                    });
                }

                this.symbol = symbol;
                this.tickListenerKey = key;
            }
            return true;
        }

        waitForEntryPoint(targetDigit) {
            const digit = Number(targetDigit);
            if (!Number.isInteger(digit) || digit < 0 || digit > 9) return Promise.reject(new Error('Entry Point must be a digit from 0 to 9'));
            if (this.$scope.stopped) return Promise.resolve(false);
            if (this.entryPointWaiter) return Promise.reject(new Error('An Entry Point wait is already active'));
            return new Promise((resolve, reject) => {
                let settled = false;
                const cleanup = () => {
                    if (this.entryPointWaiter === waiter) this.entryPointWaiter = null;
                    globalObserver.unregister('bot.live_tick', onLiveTick);
                    globalObserver.unregister('bot.stop', onStop);
                };
                const finish = result => { if (settled) return; settled = true; cleanup(); resolve(result); };
                const fail = error => { if (settled) return; settled = true; cleanup(); reject(error); };
                const onStop = () => finish(false);
                const onLiveTick = tick => {
                    const activeSymbol = this.symbol || this.options?.symbol;
                    if (!waiter.armed || !tick || (activeSymbol && tick.symbol !== activeSymbol)) return;
                    if (tick.sequence > waiter.afterSequence && tick.digit === waiter.digit) {
                        finish({ epoch: tick.epoch, digit: tick.digit, sequence: tick.sequence });
                    }
                };
                // Capture the current stream boundary synchronously, then arm immediately.
                // Waiting for watchTicksPromise here can miss a qualifying live tick that
                // arrives between Run and stream initialization completing.
                // Epoch seconds can be shared by multiple live ticks. Use the
                // listener's monotonic sequence to define the fresh-tick boundary.
                const waiter = {
                    digit,
                    afterSequence: this.entryPointTickSequence ?? 0,
                    armed: true,
                    resolve: finish,
                };
                this.entryPointWaiter = waiter;
                globalObserver.register('bot.live_tick', onLiveTick);
                globalObserver.register('bot.stop', onStop, true);
                if (this.$scope.stopped) finish(false);
            });
        }

        async getSafetyMarketSnapshot(symbol) {
            const api = api_base.api;
            if (!symbol || !api) return [];

            const reqId = safetyHistoryRequestId++;
            return new Promise((resolve, reject) => {
                let timeout;
                let subscription;

                const cleanup = () => {
                    if (timeout) clearTimeout(timeout);
                    subscription?.unsubscribe?.();
                };

                try {
                    // DerivAPIBasic.send() transmits the request but does not
                    // return its response. Match the reply by req_id so parallel
                    // market scans cannot mix histories.
                    subscription = api.onMessage().subscribe(({ data }) => {
                        if (Number(data?.echo_req?.req_id) !== reqId) return;

                        cleanup();
                        if (data?.error) {
                            reject(Object.assign(
                                new Error(data.error.message || 'Unable to inspect market ticks'),
                                { code: data.error.code }
                            ));
                            return;
                        }

                        const history = data?.history;
                        if (
                            !Array.isArray(history?.times) ||
                            !Array.isArray(history?.prices) ||
                            history.times.length !== history.prices.length
                        ) {
                            resolve([]);
                            return;
                        }

                        resolve(historyToTicks(history));
                    });

                    timeout = setTimeout(() => {
                        cleanup();
                        reject(new Error('Safety market tick history request timed out'));
                    }, 8000);

                    api.send({
                        ticks_history: symbol,
                        end: 'latest',
                        count: 100,
                        style: 'ticks',
                        subscribe: 0,
                        req_id: reqId,
                    });
                } catch (error) {
                    cleanup();
                    reject(error);
                }
            });
        }

        checkTicksPromiseExists() {
            return this.$scope.ticksService.ticks_history_promise;
        }

        getTicks(toString = false) {
            return new Promise(resolve => {
                this.$scope.ticksService.request({ symbol: this.symbol }).then(ticks => {
                    const ticks_list = ticks.map(tick => {
                        if (toString) {
                            return tick.quote.toFixed(this.getPipSize());
                        }
                        return tick.quote;
                    });

                    resolve(ticks_list);
                });
            });
        }

        getLastTick(raw, toString = false) {
            return new Promise((resolve, reject) =>
                this.$scope.ticksService
                    .request({ symbol: this.symbol })
                    .then(ticks => {
                        try {
                            let last_tick = raw ? getLast(ticks) : getLast(ticks).quote;
                            if (!raw && toString) {
                                last_tick = last_tick.toFixed(this.getPipSize());
                            }
                            resolve(last_tick);
                        } catch (error) {
                            reject(error);
                        }
                    })
                    .catch(e => {
                        if (e.code === 'MarketIsClosed') {
                            const localizedError = {
                                ...e,
                                message: getLocalizedErrorMessage(e.code, e.details),
                            };
                            globalObserver.emit('Error', localizedError);
                            resolve(e.code);
                        }
                    })
            );
        }

        getLastDigit() {
            return new Promise(resolve => this.getLastTick(false, true).then(tick => resolve(getLastDigit(tick))));
        }

        getLastDigitList() {
            return new Promise(resolve => this.getTicks().then(ticks => resolve(this.getLastDigitsFromList(ticks))));
        }
        getLastDigitsFromList(ticks) {
            const digits = ticks.map(tick => {
                return getLastDigit(tick.toFixed(this.getPipSize()));
            });
            return digits;
        }

        checkDirection(dir) {
            return new Promise(resolve =>
                this.$scope.ticksService
                    .request({ symbol: this.symbol })
                    .then(ticks => resolve(getDirection(ticks) === dir))
            );
        }

        getOhlc(args) {
            const { granularity = this.options.candleInterval || 60, field } = args || {};

            return new Promise(resolve =>
                this.$scope.ticksService
                    .request({ symbol: this.symbol, granularity })
                    .then(ohlc => resolve(field ? ohlc.map(o => o[field]) : ohlc))
            );
        }

        getOhlcFromEnd(args) {
            const { index: i = 1 } = args || {};

            const index = expectPositiveInteger(Number(i), localize('Index must be a positive integer'));

            return new Promise(resolve => this.getOhlc(args).then(ohlc => resolve(ohlc.slice(-index)[0])));
        }

        getPipSize() {
            return this.$scope.ticksService.pipSizes[this.symbol];
        }

        async requestAccumulatorStats() {
            const subscription_id = this.subscription_id_for_accumulators;
            const is_proposal_requested = this.is_proposal_requested_for_accumulators;
            const proposal_request = {
                ...window.Blockly.accumulators_request,
                amount: this?.tradeOptions?.amount,
                basis: this?.tradeOptions?.basis,
                contract_type: 'ACCU',
                currency: this?.tradeOptions?.currency,
                growth_rate: this?.tradeOptions?.growth_rate,
                proposal: 1,
                subscribe: 1,
                underlying_symbol: this?.tradeOptions?.symbol,
            };
            if (!subscription_id && !is_proposal_requested) {
                this.is_proposal_requested_for_accumulators = true;
                if (proposal_request) {
                    await api_base?.api?.send(proposal_request);
                }
            }
        }

        async handleOnMessageForAccumulators() {
            let ticks_stayed_in_list = [];
            return new Promise(resolve => {
                const subscription = api_base.api.onMessage().subscribe(({ data }) => {
                    if (data.msg_type === 'proposal') {
                        try {
                            this.subscription_id_for_accumulators = data.subscription.id;
                            // this was done because we can multile arrays in the respone and the list comes in reverse order
                            const stat_list = (data.proposal.contract_details.ticks_stayed_in || []).flat().reverse();
                            ticks_stayed_in_list = [...stat_list, ...ticks_stayed_in_list];
                            if (ticks_stayed_in_list.length > 0) resolve(ticks_stayed_in_list);
                        } catch (error) {
                            globalObserver.emit('Unexpected message type or no proposal found:', error);
                        }
                    }
                });
                api_base.pushSubscription(subscription);
            });
        }

        async fetchStatsForAccumulators() {
            try {
                // request stats for accumulators
                const debouncedAccumulatorsRequest = debounce(() => this.requestAccumulatorStats(), 300);
                debouncedAccumulatorsRequest();
                // wait for proposal response
                const ticks_stayed_in_list = await this.handleOnMessageForAccumulators();
                return ticks_stayed_in_list;
            } catch (error) {
                globalObserver.emit('Error in subscription promise:', error);
                throw error;
            } finally {
                // forget all proposal subscriptions so we can fetch new stats data on new call
                await api_base?.api?.send({ forget_all: 'proposal' });
                this.is_proposal_requested_for_accumulators = false;
                this.subscription_id_for_accumulators = null;
            }
        }

        async getCurrentStat() {
            try {
                const ticks_stayed_in = await this.fetchStatsForAccumulators();
                return ticks_stayed_in?.[0];
            } catch (error) {
                globalObserver.emit('Error fetching current stat:', error);
            }
        }

        async getStatList() {
            try {
                const ticks_stayed_in = await this.fetchStatsForAccumulators();
                // we need to send only lastest 100 ticks
                return ticks_stayed_in?.slice(0, 100);
            } catch (error) {
                globalObserver.emit('Error fetching current stat:', error);
            }
        }

        async getDelayTickValue(tick_value) {
            return new Promise((resolve, reject) => {
                try {
                    const ticks = [];
                    const symbol = this.symbol;

                    const resolveAndExit = () => {
                        this.$scope.ticksService.stopMonitor({
                            symbol,
                            key: '',
                        });
                        resolve(ticks);
                        ticks.length = 0;
                    };

                    const watchTicks = tick_list => {
                        ticks.push(tick_list);
                        const current_tick = ticks.length;
                        if (current_tick === tick_value) {
                            resolveAndExit();
                        }
                    };

                    const delayExecution = tick_list => watchTicks(tick_list);

                    if (Number(tick_value) <= 0) resolveAndExit();
                    this.$scope.ticksService.monitor({ symbol, callback: delayExecution });
                } catch (error) {
                    reject(new Error(`Failed to start tick monitoring: ${error.message}`));
                }
            });
        }
    };
