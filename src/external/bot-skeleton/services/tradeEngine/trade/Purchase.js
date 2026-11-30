import { LogTypes } from '../../../constants/messages';
import { api_base } from '../../api/api-base';
import { observer as globalObserver } from '../../../utils/observer';
import { contractStatus, info, log } from '../utils/broadcast';
import { doUntilDone, getUUID, recoverFromError, tradeOptionToBuy } from '../utils/helpers';
import { assessSafetyEntry, getSafetyModeEnabled } from '../../../../../utils/safety-mode';
import { purchaseSuccessful } from './state/actions';
import { BEFORE_PURCHASE } from './state/constants';

let delayIndex = 0;
let purchase_reference;

export default Engine =>
    class Purchase extends Engine {
        purchase(contract_type) {
            // Preserve the original risk and state-machine gates before any safety checks.
            if (this.isRiskManagementStopped()) {
                return Promise.resolve();
            }

            if (this.store.getState().scope !== BEFORE_PURCHASE) {
                return Promise.resolve();
            }

            // Safety Mode OFF follows the existing purchase path without additional work.
            if (!getSafetyModeEnabled()) {
                return this.executePurchase(contract_type);
            }

            return this.waitForSafetyEntry().then(allowed => {
                if (
                    !allowed ||
                    this.isRiskManagementStopped() ||
                    this.store.getState().scope !== BEFORE_PURCHASE
                ) {
                    return Promise.resolve();
                }

                return this.executePurchase(contract_type);
            });
        }

        waitForSafetyEntry() {
            const getTicks = () => this.$scope?.ticksService?.ticks?.get(this.symbol) || [];
            const initialTicks = getTicks();
            const initialAssessment = assessSafetyEntry(initialTicks);
            globalObserver.emit('bot.safety_mode.decision', initialAssessment);

            if (initialAssessment.allowed) {
                return Promise.resolve(true);
            }

            return new Promise(resolve => {
                let settled = false;
                let lastEvaluatedEpoch =
                    initialTicks.length > 0 ? Number(initialTicks[initialTicks.length - 1].epoch) : null;
                let unsubscribeStore = () => {};

                const finish = allowed => {
                    if (settled) return;
                    settled = true;
                    unsubscribeStore();
                    if (typeof window !== 'undefined') {
                        window.removeEventListener('odt-safety-mode-change', onModeChange);
                    }
                    globalObserver.unregister('bot.stop', onStop);
                    resolve(allowed);
                };

                const evaluate = () => {
                    if (this.$scope?.stopped) {
                        finish(false);
                        return;
                    }

                    if (!getSafetyModeEnabled()) {
                        finish(true);
                        return;
                    }

                    const ticks = getTicks();
                    const latestTick = ticks.length > 0 ? ticks[ticks.length - 1] : null;
                    const latestEpoch = latestTick ? Number(latestTick.epoch) : null;

                    if (latestEpoch === lastEvaluatedEpoch) return;
                    lastEvaluatedEpoch = latestEpoch;

                    const assessment = assessSafetyEntry(ticks);
                    globalObserver.emit('bot.safety_mode.decision', assessment);
                    if (assessment.allowed) finish(true);
                };

                const onModeChange = event => {
                    if (event?.detail?.enabled === false || !getSafetyModeEnabled()) {
                        finish(true);
                    } else {
                        evaluate();
                    }
                };

                const onStop = () => finish(false);

                globalObserver.register('bot.stop', onStop);
                if (typeof window !== 'undefined') {
                    window.addEventListener('odt-safety-mode-change', onModeChange);
                }
                unsubscribeStore = this.store.subscribe(evaluate);
                evaluate();
            });
        }

        executePurchase(contract_type) {
            const onSuccess = response => {
                // Don't unnecessarily send a forget request for a purchased contract.
                const { buy } = response;

                contractStatus({
                    id: 'contract.purchase_received',
                    data: buy.transaction_id,
                    buy,
                });

                this.contractId = buy.contract_id;
                this.store.dispatch(purchaseSuccessful());

                if (this.is_proposal_subscription_required) {
                    this.renewProposalsOnPurchase();
                }

                delayIndex = 0;
                log(LogTypes.PURCHASE, { transaction_id: buy.transaction_id });
                info({
                    accountID: this.accountInfo.loginid,
                    totalRuns: this.updateAndReturnTotalRuns(),
                    transaction_ids: { buy: buy.transaction_id },
                    contract_type,
                    buy_price: buy.buy_price,
                });
            };

            if (this.is_proposal_subscription_required) {
                const { id, askPrice } = this.selectProposal(contract_type);

                const action = () => api_base.api.send({ buy: id, price: askPrice });

                this.isSold = false;

                contractStatus({
                    id: 'contract.purchase_sent',
                    data: askPrice,
                });

                if (!this.options.timeMachineEnabled) {
                    return doUntilDone(action).then(onSuccess);
                }

                return recoverFromError(
                    action,
                    (errorCode, makeDelay) => {
                        // if disconnected no need to resubscription (handled by live-api)
                        if (errorCode !== 'DisconnectError') {
                            this.renewProposalsOnPurchase();
                        } else {
                            this.clearProposals();
                        }

                        const unsubscribe = this.store.subscribe(() => {
                            const { scope, proposalsReady } = this.store.getState();
                            if (scope === BEFORE_PURCHASE && proposalsReady) {
                                makeDelay().then(() => this.observer.emit('REVERT', 'before'));
                                unsubscribe();
                            }
                        });
                    },
                    ['PriceMoved', 'InvalidContractProposal'],
                    delayIndex++
                ).then(onSuccess);
            }

            const trade_option = tradeOptionToBuy(contract_type, this.tradeOptions);
            const action = () => api_base.api.send(trade_option);

            this.isSold = false;

            contractStatus({
                id: 'contract.purchase_sent',
                data: this.tradeOptions.amount,
            });

            if (!this.options.timeMachineEnabled) {
                return doUntilDone(action).then(onSuccess);
            }

            return recoverFromError(
                action,
                (errorCode, makeDelay) => {
                    if (errorCode === 'DisconnectError') {
                        this.clearProposals();
                    }
                    const unsubscribe = this.store.subscribe(() => {
                        const { scope } = this.store.getState();
                        if (scope === BEFORE_PURCHASE) {
                            makeDelay().then(() => this.observer.emit('REVERT', 'before'));
                            unsubscribe();
                        }
                    });
                },
                ['PriceMoved', 'InvalidContractProposal'],
                delayIndex++
            ).then(onSuccess);
        }

        getPurchaseReference = () => purchase_reference;
        regeneratePurchaseReference = () => {
            purchase_reference = getUUID();
        };
    };
