import { LogTypes } from '../../../constants/messages';
import { api_base } from '../../api/api-base';
import { observer as globalObserver } from '../../../utils/observer';
import { contractStatus, info, log } from '../utils/broadcast';
import { doUntilDone, getUUID, recoverFromError, tradeOptionToBuy, tradeOptionToProposal } from '../utils/helpers';
import { assessSafetyEntry, getSafetyModeEnabled } from '../../../../../utils/safety-mode';
import { getSafetyContractChoices, getVolatilityMarketCandidates, rankVolatilityMarkets } from '../../../../../utils/safety-market-hunter';
import { clearProposals, purchaseSuccessful, start } from './state/actions';
import { BEFORE_PURCHASE, STOP } from './state/constants';

let delayIndex = 0;
let purchase_reference;
let safetyProposalRequestId = 1000000;

export default Engine =>
    class Purchase extends Engine {
        purchase(contract_type) {
            // Enforce Entry Point at the final purchase boundary too. Blockly may
            // continue interpreting conditional blocks while Bot.start awaits the gate.
            if (this.entryPointPromise && !this.entryPointOpen) {
                // Preserve this purchase request while Entry Point is closed.
                // The independent live-tick listener resolves the gate; then replay
                // this exact request through the normal purchase/risk/state flow.
                // No polling or timer is introduced, and stop cancels the request.
                const entryPointWait = this.entryPointPromise;
                return entryPointWait.then(reached => {
                    if (!reached || this.isRiskManagementStopped()) return undefined;
                    return this.purchase(contract_type);
                });
            }

            // While the Run-triggered Safety runner owns execution, ignore Blockly's
            // conditional purchase blocks. This prevents duplicate or strategy-gated buys.
            if (this.safetyRunnerActive && !this.safetyRunnerPurchase) {
                return Promise.resolve();
            }

            // Preserve the original risk and state-machine gates before any safety checks.
            if (this.isRiskManagementStopped()) {
                return Promise.resolve();
            }

            if (this.store.getState().scope !== BEFORE_PURCHASE) {
                return Promise.resolve();
            }

            // Reapply the configured stake/martingale multiplier for every new
            // purchase, using the original stake as the fixed baseline.
            if (getSafetyModeEnabled() && this.tradeOptions) {
                this.tradeOptions = {
                    ...this.applyRiskManagement(this.tradeOptions),
                    symbol: this.options?.symbol || this.tradeOptions.symbol,
                };
            }

            // OFF restores the configuration captured before Safety Mode took control.
            if (!getSafetyModeEnabled()) {
                return this.restoreSafetyBaseline().then(restored =>
                    restored === false ? Promise.resolve() : this.executePurchase(contract_type)
                );
            }

            return this.waitForSafetyEntry().then(selection => {
                if (
                    !selection ||
                    this.isRiskManagementStopped() ||
                    this.store.getState().scope !== BEFORE_PURCHASE
                ) {
                    return Promise.resolve();
                }

                // The user can switch Safety Mode off in the tiny gap after
                // the hunter selects a contract but before this purchase callback.
                // Recheck the mode here so an already-selected Safety contract is
                // never bought after OFF; restore and continue with the normal bot.
                if (!getSafetyModeEnabled()) {
                    return this.restoreSafetyBaseline().then(restored =>
                        restored === false || this.safetyRunnerPurchase
                            ? Promise.resolve()
                            : this.executePurchase(contract_type)
                    );
                }

                // A boolean true means the user switched Safety Mode off before selection.
                // The autonomous runner must never turn that cancellation into a normal
                // DIGITOVER purchase; the Blockly strategy resumes after runner cleanup.
                if (selection === true && this.safetyRunnerPurchase && !getSafetyModeEnabled()) {
                    return Promise.resolve();
                }
                const selectedContract = selection === true ? contract_type : selection.contractType;
                return this.executePurchase(selectedContract);
            });
        }

        waitForSafetyPurchaseWindow() {
            if (this.store.getState().scope === BEFORE_PURCHASE) return Promise.resolve(true);

            return new Promise(resolve => {
                let settled = false;
                let restartScheduled = false;
                let unsubscribe = () => {};
                const finish = ready => {
                    if (settled) return;
                    settled = true;
                    unsubscribe();
                    globalObserver.unregister('bot.stop', onStop);
                    if (typeof window !== 'undefined') {
                        window.removeEventListener('odt-safety-mode-change', check);
                    }
                    resolve(ready);
                };
                const check = () => {
                    const scope = this.store.getState().scope;
                    if (scope === BEFORE_PURCHASE) {
                        finish(true);
                    } else if (
                        scope === STOP &&
                        getSafetyModeEnabled() &&
                        this.safetyRunnerActive &&
                        !this.isRiskManagementStopped()
                    ) {
                        // Restart the engine after settlement without racing the
                        // interpreter's watch('during') listener for the STOP event.
                        if (!restartScheduled) {
                            restartScheduled = true;
                            setTimeout(() => {
                                restartScheduled = false;
                                if (
                                    this.safetyRunnerActive &&
                                    getSafetyModeEnabled() &&
                                    !this.isRiskManagementStopped() &&
                                    this.store.getState().scope === STOP
                                ) {
                                    this.store.dispatch(start());
                                }
                            }, 0);
                        }
                    } else if (
                        (!getSafetyModeEnabled() && scope === STOP) ||
                        !this.safetyRunnerActive ||
                        this.isRiskManagementStopped()
                    ) {
                        finish(false);
                    }
                };
                const onStop = () => finish(false);

                unsubscribe = this.store.subscribe(check);
                globalObserver.register('bot.stop', onStop);
                if (typeof window !== 'undefined') {
                    window.addEventListener('odt-safety-mode-change', check);
                }
                check();
            });
        }

        startSafetyModeRunner() {
            if (this.safetyRunnerActive || !getSafetyModeEnabled()) return this.safetyRunnerPromise;

            this.safetyRunnerActive = true;
            this.safetyRunnerPromise = (async () => {
                try {
                    while (
                        this.safetyRunnerActive &&
                        getSafetyModeEnabled() &&
                        !this.isRiskManagementStopped()
                    ) {
                        const purchaseWindowReady = await this.waitForSafetyPurchaseWindow();
                        if (
                            !purchaseWindowReady ||
                            !this.safetyRunnerActive ||
                            !getSafetyModeEnabled() ||
                            this.isRiskManagementStopped()
                        ) {
                            break;
                        }

                        this.safetyRunnerPurchase = true;
                        try {
                            // The safety selector supplies the actual contract and barrier.
                            // DIGITOVER is only a harmless placeholder for the normal path.
                            await this.purchase('DIGITOVER');
                        } catch (error) {
                            globalObserver.emit('Error', error);
                        } finally {
                            this.safetyRunnerPurchase = false;
                        }

                        if (!getSafetyModeEnabled() || this.isRiskManagementStopped()) break;

                        if (this.store.getState().scope !== BEFORE_PURCHASE) {
                            const nextWindowReady = await this.waitForSafetyPurchaseWindow();
                            if (!nextWindowReady) break;
                        } else {
                            // A rejected/temporarily unavailable proposal should cause a
                            // fresh scan, not a tight retry loop against the Deriv API.
                            await new Promise(resolve => setTimeout(resolve, 1500));
                        }
                    }
                } finally {
                    this.safetyRunnerActive = false;
                    this.safetyRunnerPurchase = false;
                    this.safetyRunnerPromise = null;

                    if (!getSafetyModeEnabled() && !this.contractId) {
                        // Leave BEFORE_PURCHASE intact when no contract was opened so
                        // the normal interpreter can continue evaluating its conditions.
                        try {
                            await this.restoreSafetyBaseline();
                        } catch (error) {
                            globalObserver.emit('Error', error);
                        }
                    }
                    if (this.isRiskManagementStopped()) {
                        this.emitSafetyStatus('STOPPED', { reason: 'risk_limit_reached' });
                    }
                }
            })();

            return this.safetyRunnerPromise;
        }

        captureSafetyBaseline() {
            if (this.safetyNormalConfiguration) return;
            const root = typeof window !== 'undefined'
                ? window.Blockly?.derivWorkspace?.getAllBlocks(true)?.find(block => block.type === 'trade_definition')
                : null;
            const marketBlock = root?.getChildByType('trade_definition_market');
            const contractBlock = root?.getChildByType('trade_definition_contracttype');
            const tradeTypeBlock = root?.getChildByType('trade_definition_tradetype');
            const tradeOptionsBlock = root?.getChildByType('trade_definition_tradeoptions');
            const readNumericInput = name =>
                tradeOptionsBlock?.getInput(name)?.connection?.targetBlock()?.getFieldValue('NUM');
            const marketCategoryField = marketBlock?.getField('MARKET_LIST');
            const submarketField = marketBlock?.getField('SUBMARKET_LIST');
            const marketField = marketBlock?.getField('SYMBOL_LIST');
            const contractField = contractBlock?.getField('TYPE_LIST');
            const tradeTypeCategoryField = tradeTypeBlock?.getField('TRADETYPECAT_LIST');
            const tradeTypeField = tradeTypeBlock?.getField('TRADETYPE_LIST');
            this.safetyNormalConfiguration = {
                options: { ...this.options },
                tradeOptions: { ...this.tradeOptions },
                symbol: this.symbol || this.options?.symbol,
                proposalSubscriptionRequired: Boolean(this.is_proposal_subscription_required),
                riskRecoveryDigit: this.riskManagementState?.recoveryDigit,
                safetyRecoveryDigit: this.safetyRecoveryDigit,
                ui: {
                    marketCode: marketCategoryField?.getValue?.(),
                    marketOptions: marketCategoryField?.getOptions?.(false),
                    submarketCode: submarketField?.getValue?.(),
                    submarketOptions: submarketField?.getOptions?.(false),
                    symbol: marketField?.getValue?.(),
                    symbolOptions: marketField?.getOptions?.(false),
                    contractType: contractField?.getValue?.(),
                    contractOptions: contractField?.getOptions?.(false),
                    tradeTypeCategory: tradeTypeCategoryField?.getValue?.(),
                    tradeTypeCategoryOptions: tradeTypeCategoryField?.getOptions?.(false),
                    tradeType: tradeTypeField?.getValue?.(),
                    tradeTypeOptions: tradeTypeField?.getOptions?.(false),
                    barrier: readNumericInput('PREDICTION'),
                    recoveryDigit: readNumericInput('RECOVERY_DIGIT'),
                    durationUnit: tradeOptionsBlock?.getFieldValue('DURATIONTYPE_LIST'),
                    durationOptions: tradeOptionsBlock?.getField('DURATIONTYPE_LIST')?.getOptions?.(false),
                    duration: readNumericInput('DURATION'),
                },
            };
        }

        async restoreSafetyBaseline() {
            const baseline = this.safetyNormalConfiguration;
            if (!baseline) return true;
            if (this.contractId) return false;

            const originalSymbol = baseline.symbol;
            if (originalSymbol && originalSymbol !== this.symbol) {
                await this.watchTicks(originalSymbol);
            }
            this.options = { ...baseline.options, symbol: originalSymbol || baseline.options.symbol };
            this.tradeOptions = { ...baseline.tradeOptions, symbol: originalSymbol || baseline.tradeOptions.symbol };
            this.is_proposal_subscription_required = baseline.proposalSubscriptionRequired;
            this.safetyRecoveryDigit = baseline.safetyRecoveryDigit ?? null;
            this.safetySelection = null;
            if (this.riskManagementState) this.riskManagementState.recoveryDigit = baseline.riskRecoveryDigit ?? null;
            this.trade_option = null;

            if (this.is_proposal_subscription_required) {
                this.makeProposals({ ...this.options, ...this.tradeOptions });
                const proposalsReady = await this.waitForSafetyProposals(12000);
                if (!proposalsReady) {
                    this.emitSafetyStatus('WAITING', { reason: 'restoring_normal_trade_proposals' });
                    return false;
                }
            }

            this.syncSafetyControls({
                symbol: baseline.ui?.symbol || originalSymbol,
                marketCode: baseline.ui?.marketCode,
                marketOptions: baseline.ui?.marketOptions,
                submarketCode: baseline.ui?.submarketCode,
                submarketOptions: baseline.ui?.submarketOptions,
                symbolOptions: baseline.ui?.symbolOptions,
                contractType: baseline.ui?.contractType,
                contractOptions: baseline.ui?.contractOptions,
                tradeTypeCategory: baseline.ui?.tradeTypeCategory,
                tradeTypeCategoryOptions: baseline.ui?.tradeTypeCategoryOptions,
                tradeType: baseline.ui?.tradeType,
                tradeTypeOptions: baseline.ui?.tradeTypeOptions,
                barrier: baseline.ui?.barrier,
                recoveryDigit: baseline.ui?.recoveryDigit,
                durationUnit: baseline.ui?.durationUnit,
                durationOptions: baseline.ui?.durationOptions,
                duration: baseline.ui?.duration,
                restoreNormalOptions: true,
            });
            this.safetyNormalConfiguration = null;
            this.emitSafetyStatus('OFF', { reason: 'normal_trading_restored' });
            return true;
        }

        syncSafetyControls(selection) {
            if (typeof window === 'undefined' || !window.Blockly?.derivWorkspace || !selection) return;
            const workspace = window.Blockly.derivWorkspace;
            const root = workspace.getAllBlocks(true).find(block => block.type === 'trade_definition');
            if (!root) return;

            const marketBlock = root.getChildByType('trade_definition_market');
            const contractBlock = root.getChildByType('trade_definition_contracttype');
            const tradeTypeBlock = root.getChildByType('trade_definition_tradetype');
            const tradeOptionsBlock = root.getChildByType('trade_definition_tradeoptions');
            const events = window.Blockly.Events;
            try {
                events?.disable?.();
                const selectedSymbol = Array.isArray(api_base.active_symbols)
                    ? api_base.active_symbols.find(
                          item => item?.symbol === selection.symbol || item?.underlying_symbol === selection.symbol
                      )
                    : null;
                const marketCategoryField = marketBlock?.getField('MARKET_LIST');
                const submarketField = marketBlock?.getField('SUBMARKET_LIST');
                const marketCode = selection.marketCode || selectedSymbol?.market;
                const submarketCode = selection.submarketCode || selectedSymbol?.submarket;
                if (marketCategoryField && (marketCode || selection.marketOptions)) {
                    marketCategoryField.updateOptions(
                        selection.marketOptions || [[
                            selectedSymbol?.market_display_name || selection.marketDisplayName || marketCode,
                            marketCode,
                        ]],
                        { default_value: marketCode }
                    );
                }
                if (submarketField && (submarketCode || selection.submarketOptions)) {
                    submarketField.updateOptions(
                        selection.submarketOptions || [[
                            selectedSymbol?.submarket_display_name || selection.submarketDisplayName || submarketCode,
                            submarketCode,
                        ]],
                        { default_value: submarketCode }
                    );
                }

                const symbolField = marketBlock?.getField('SYMBOL_LIST');
                if (symbolField && selection.symbol) {
                    const volatilityOptions = getVolatilityMarketCandidates(api_base.active_symbols).map(item => [
                        item.displayName,
                        item.symbol,
                    ]);
                    const normalOptions = Array.isArray(api_base.active_symbols)
                        ? api_base.active_symbols
                              .filter(item => item?.symbol && (item.display_name || item.name))
                              .map(item => [item.display_name || item.name, item.symbol])
                        : volatilityOptions;
                    symbolField.updateOptions(
                        selection.symbolOptions || (selection.restoreNormalOptions ? normalOptions : volatilityOptions),
                        { default_value: selection.symbol }
                    );
                }

                const tradeTypeCategoryField = tradeTypeBlock?.getField('TRADETYPECAT_LIST');
                const tradeTypeField = tradeTypeBlock?.getField('TRADETYPE_LIST');
                if (tradeTypeCategoryField && selection.tradeTypeCategoryOptions) {
                    tradeTypeCategoryField.updateOptions(selection.tradeTypeCategoryOptions, {
                        default_value: selection.tradeTypeCategory,
                    });
                } else if (tradeTypeCategoryField && selection.restoreNormalOptions && selection.tradeTypeCategory) {
                    tradeTypeCategoryField.setValue(selection.tradeTypeCategory);
                } else if (tradeTypeCategoryField && !selection.restoreNormalOptions) {
                    tradeTypeCategoryField.setValue('digits');
                }
                if (tradeTypeField && selection.tradeTypeOptions) {
                    tradeTypeField.updateOptions(selection.tradeTypeOptions, { default_value: selection.tradeType });
                } else if (tradeTypeField && selection.restoreNormalOptions && selection.tradeType) {
                    tradeTypeField.setValue(selection.tradeType);
                } else if (tradeTypeField && !selection.restoreNormalOptions) {
                    tradeTypeField.updateOptions([['Over/Under', 'overunder']], { default_value: 'overunder' });
                }

                const contractField = contractBlock?.getField('TYPE_LIST');
                if (contractField && selection.contractType) {
                    contractField.updateOptions(
                        selection.contractOptions || [['Over', 'DIGITOVER'], ['Under', 'DIGITUNDER']],
                        { default_value: selection.contractType }
                    );
                }

                const setNumericInput = (inputName, value) => {
                    if (value === undefined || value === null) return;
                    const target = tradeOptionsBlock?.getInput(inputName)?.connection?.targetBlock();
                    if (target) target.setFieldValue(String(value), 'NUM');
                };
                setNumericInput('PREDICTION', selection.barrier);
                setNumericInput('RECOVERY_DIGIT', selection.recoveryDigit);
                setNumericInput('DURATION', selection.duration);
                const durationField = tradeOptionsBlock?.getField('DURATIONTYPE_LIST');
                if (durationField && selection.durationUnit) {
                    if (!selection.restoreNormalOptions) {
                        durationField.updateOptions([['Ticks', 't']], { default_value: 't' });
                    } else if (selection.durationOptions) {
                        durationField.updateOptions(selection.durationOptions, { default_value: selection.durationUnit });
                    } else {
                        durationField.setValue(selection.durationUnit);
                    }
                }
            } catch (error) {
                globalObserver.emit('Error', error);
            } finally {
                events?.enable?.();
            }
        }

        emitSafetyStatus(status, details = {}) {
            const payload = { status, symbol: this.symbol, ...details };
            globalObserver.emit('bot.safety_mode.status', payload);
            if (typeof window !== 'undefined' && typeof window.CustomEvent === 'function') {
                window.dispatchEvent(new window.CustomEvent('odt-safety-mode-status', { detail: payload }));
            }
        }

        async scanSafetyMarkets() {
            if (!Array.isArray(api_base.active_symbols) || api_base.active_symbols.length === 0) {
                this.emitSafetyStatus('WAITING', { reason: 'loading_active_symbols' });
                try {
                    const activeSymbolsPromise =
                        api_base.active_symbols_promise ||
                        (typeof api_base.getActiveSymbols === 'function' ? api_base.getActiveSymbols() : null);
                    if (activeSymbolsPromise) {
                        await Promise.race([
                            activeSymbolsPromise,
                            this.safetyDisabledPromise?.then(() => null) || new Promise(() => {}),
                        ]);
                    }
                } catch (error) {
                    globalObserver.emit('Error', error);
                    if (getSafetyModeEnabled() && typeof api_base.getActiveSymbols === 'function') {
                        try {
                            await api_base.getActiveSymbols();
                        } catch (retryError) {
                            globalObserver.emit('Error', retryError);
                        }
                    }
                }
            }

            if (!getSafetyModeEnabled()) return [];
            const candidates = getVolatilityMarketCandidates(api_base.active_symbols);
            if (!candidates.length) return [];

            const histories = {};
            let nextIndex = 0;
            let completed = 0;
            const activeMarkets = new Set();
            const publishScanProgress = (status, candidate) => {
                this.emitSafetyStatus(status, {
                    market: candidate?.displayName || [...activeMarkets].join(', '),
                    reason: 'scanning_all_volatility_markets',
                    scanProgress: {
                        completed,
                        total: candidates.length,
                        activeMarkets: [...activeMarkets],
                    },
                });
            };
            const worker = async () => {
                while (nextIndex < candidates.length && getSafetyModeEnabled()) {
                    const candidate = candidates[nextIndex++];
                    activeMarkets.add(candidate.displayName);
                    publishScanProgress('SCANNING_MARKET', candidate);
                    try {
                        // Cancel the scan on mode-off and keep socket pressure low.
                        const result = await Promise.race([
                            this.getSafetyMarketSnapshot(candidate.symbol),
                            this.safetyDisabledPromise?.then(() => ({ safetyDisabled: true })) ||
                                new Promise(() => {}),
                        ]);
                        if (result?.safetyDisabled || result?.cancelled || !getSafetyModeEnabled()) return;
                        histories[candidate.symbol] = result;
                    } catch (error) {
                        histories[candidate.symbol] = [];
                    } finally {
                        activeMarkets.delete(candidate.displayName);
                        completed += 1;
                        if (getSafetyModeEnabled()) publishScanProgress('MARKET_CHECKED', candidate);
                    }
                }
            };

            await Promise.all(Array.from({ length: Math.min(2, candidates.length) }, () => worker()));
            if (!getSafetyModeEnabled()) return [];
            return rankVolatilityMarkets(candidates, histories);
        }

        waitForSafetyProposals(timeoutMs = 12000) {
            if (!this.is_proposal_subscription_required) return Promise.resolve(true);
            if (this.store.getState().proposalsReady) return Promise.resolve(true);

            return new Promise(resolve => {
                let completed = false;
                const finish = ready => {
                    if (completed) return;
                    completed = true;
                    clearTimeout(timeout);
                    unsubscribe();
                    resolve(ready);
                };
                const unsubscribe = this.store.subscribe(() => {
                    if (this.store.getState().proposalsReady) finish(true);
                    if (this.store.getState().scope !== BEFORE_PURCHASE) finish(false);
                });
                const timeout = setTimeout(() => finish(false), timeoutMs);
            });
        }

        async switchSafetyMarket(candidate) {
            if (!candidate) return false;
            if (this.store.getState().scope !== BEFORE_PURCHASE || this.contractId) return false;

            const nextSymbol = candidate.symbol;
            const changedMarket = nextSymbol !== this.symbol;
            if (changedMarket) {
                this.emitSafetyStatus('SWITCHING', {
                    market: candidate.displayName,
                    reason: 'switching_to_best_qualified_market',
                    score: candidate.score,
                });

                // Do not publish the new engine symbol/options until its tick monitor is ready.
                // Race the monitor handover against Safety Mode OFF. If OFF wins,
                // watchTicks cleans up its late listener and leaves the previous
                // market stream and engine symbol untouched.
                const monitorReady = await Promise.race([
                    this.watchTicks(
                        nextSymbol,
                        () =>
                            !getSafetyModeEnabled() ||
                            this.store.getState().scope !== BEFORE_PURCHASE ||
                            Boolean(this.contractId)
                    ),
                    this.safetyDisabledPromise?.then(() => false) || new Promise(() => {}),
                ]);
                if (
                    !monitorReady ||
                    !getSafetyModeEnabled() ||
                    this.store.getState().scope !== BEFORE_PURCHASE ||
                    this.contractId
                ) {
                    return false;
                }
                this.options = { ...this.options, symbol: nextSymbol };
                this.tradeOptions = { ...this.tradeOptions, symbol: nextSymbol };
            }

            // Keep the Blockly controls aligned with the market hunter while it is
            // analysing, and constrain Safety Mode's visible trade family to Over/Under.
            this.syncSafetyControls({
                symbol: nextSymbol,
                marketCode: candidate.market,
                marketDisplayName: candidate.marketDisplayName,
                submarketCode: candidate.submarket,
                submarketDisplayName: candidate.submarketDisplayName,
                contractType: 'DIGITOVER',
                duration: 1,
                durationUnit: 't',
            });

            return true;
        }

        async prepareSafetyContract(candidate, ticks) {
            const symbolMetadata = Array.isArray(api_base.active_symbols)
                ? api_base.active_symbols.find(
                      item => item?.symbol === candidate.symbol || item?.underlying_symbol === candidate.symbol
                  )
                : null;
            const pip = Number(symbolMetadata?.pip);
            const pipSize = Number.isFinite(pip) && pip > 0 && pip < 1
                ? Math.max(0, Math.round(-Math.log10(pip)))
                : 2;

            const isRecoveryTrade = Boolean(this.riskManagementState?.recoveryActive);
            const previousRecoveryDigit = Number(this.riskManagementState?.recoveryDigit);
            const contractChoices = getSafetyContractChoices(
                ticks,
                pipSize,
                isRecoveryTrade && previousRecoveryDigit >= 1 && previousRecoveryDigit <= 8
                    ? previousRecoveryDigit
                    : null
            );
            if (!contractChoices.length) {
                this.emitSafetyStatus('WAITING', {
                    market: candidate.displayName,
                    score: candidate.score,
                    reason: 'no_valid_over_under_recovery_pair',
                });
                return null;
            }

            this.is_proposal_subscription_required = true;
            // Only request the highest-ranked Over/Under barrier. Requesting all 16
            // combinations at once creates unnecessary load on the authenticated socket.
            const templates = contractChoices.slice(0, 1).map(choice => {
                const reference = getUUID();
                const options = {
                    ...this.options,
                    ...this.tradeOptions,
                    symbol: candidate.symbol,
                    contractTypes: [choice.contractType],
                    prediction: choice.barrier,
                    duration: 1,
                    duration_unit: 't',
                    barrierOffset: undefined,
                    secondBarrierOffset: undefined,
                    recoveryDigit: choice.recoveryDigit,
                };
                return { choice, options, template: tradeOptionToProposal(options, reference)[0] };
            });

            this.data.proposals = [];
            this.proposal_templates = templates.map(item => item.template);
            this.store.dispatch(clearProposals());

            let nextIndex = 0;
            const requestWorker = async () => {
                while (nextIndex < templates.length) {
                    const item = templates[nextIndex++];
                    try {
                        // DerivAPIBasic.send() is fire-and-forget. Resolve the proposal
                        // from the authenticated message stream, matched by req_id.
                        const reqId = safetyProposalRequestId++;
                        const payload = await new Promise((resolve, reject) => {
                            let timeoutId;
                            let subscription;
                            let settled = false;
                            const cleanup = () => {
                                if (timeoutId) clearTimeout(timeoutId);
                                subscription?.unsubscribe?.();
                            };
                            const finish = (callback, value) => {
                                if (settled) return;
                                settled = true;
                                cleanup();
                                callback(value);
                            };

                            subscription = api_base.api.onMessage().subscribe(({ data }) => {
                                if (Number(data?.echo_req?.req_id) !== reqId) return;
                                if (data?.msg_type !== 'proposal' && !data?.error) return;
                                if (data?.error) {
                                    finish(reject, { error: data.error, echo_req: data.echo_req || item.template });
                                    return;
                                }
                                if (data?.proposal) finish(resolve, data);
                            });
                            this.safetyDisabledPromise?.then(() =>
                                finish(resolve, { safetyDisabled: true })
                            );
                            timeoutId = setTimeout(
                                () => finish(reject, new Error('Safety proposal request timed out')),
                                8000
                            );

                            try {
                                api_base.api.send({ ...item.template, req_id: reqId });
                            } catch (error) {
                                finish(reject, error);
                            }
                        });

                        if (payload?.safetyDisabled || !getSafetyModeEnabled()) return;
                        if (payload?.proposal) {
                            const exists = this.data.proposals.some(
                                proposal => proposal.purchase_reference === item.template.passthrough.purchase_reference
                            );
                            if (!exists) {
                                this.data.proposals.push({ ...payload.proposal, ...item.template.passthrough });
                                this.checkProposalReady();
                            }
                        }
                    } catch (error) {
                        if (!getSafetyModeEnabled()) return;
                        const errorDetails = error?.error || error;
                        this.data.proposals.push({
                            ...item.template.passthrough,
                            contract_type: item.choice.contractType,
                            error: new Error(errorDetails?.message || 'Proposal unavailable'),
                        });
                        this.checkProposalReady();
                    }
                }
            };
            await Promise.all(Array.from({ length: 1 }, () => requestWorker()));
            if (!getSafetyModeEnabled()) return null;
            const ready = await this.waitForSafetyProposals(2500);
            if (!ready || !getSafetyModeEnabled()) return null;

            for (const item of templates) {
                const reference = item.template.passthrough.purchase_reference;
                const proposal = this.data.proposals.find(
                    entry =>
                        entry.contract_type === item.choice.contractType &&
                        entry.purchase_reference === reference &&
                        !entry.error
                );
                if (!proposal) continue;

                // Persist the recovery digit selected for this exact contract so
                // a loss can drive the next martingale barrier from the right side.
                this.safetyRecoveryDigit = item.choice.recoveryDigit;
                if (this.riskManagementState) {
                    this.riskManagementState.recoveryDigit = item.choice.recoveryDigit;
                }

                purchase_reference = reference;
                this.proposal_templates = [item.template];
                this.data.proposals = [proposal];
                this.options = {
                    ...this.options,
                    symbol: candidate.symbol,
                    contractTypes: [item.choice.contractType],
                };
                this.tradeOptions = {
                    ...this.tradeOptions,
                    symbol: candidate.symbol,
                    prediction: item.choice.barrier,
                    duration: 1,
                    duration_unit: 't',
                    barrierOffset: undefined,
                    secondBarrierOffset: undefined,
                    recoveryDigit: item.choice.recoveryDigit,
                };
                this.trade_option = { ...this.options, ...this.tradeOptions };

                const selection = {
                    symbol: candidate.symbol,
                    market: candidate.displayName,
                    marketCode: candidate.market,
                    marketDisplayName: candidate.marketDisplayName,
                    submarketCode: candidate.submarket,
                    submarketDisplayName: candidate.submarketDisplayName,
                    contractType: item.choice.contractType,
                    contractLabel: item.choice.contractType === 'DIGITOVER' ? 'Over' : 'Under',
                    barrier: item.choice.barrier,
                    recoveryDigit: item.choice.recoveryDigit,
                    duration: 1,
                    durationUnit: 't',
                    score: candidate.score,
                    hitRate: item.choice.hitRate,
                };
                this.safetySelection = selection;
                this.syncSafetyControls(selection);
                return selection;
            }
            const failedProposal = this.data.proposals.find(entry => entry.error);
            if (failedProposal) {
                this.emitSafetyStatus('REJECTED', {
                    market: candidate.displayName,
                    contract: templates[0]?.choice.contractType === 'DIGITOVER' ? 'Over' : 'Under',
                    barrier: templates[0]?.choice.barrier,
                    recoveryDigit: templates[0]?.choice.recoveryDigit,
                    score: candidate.score,
                    reason: 'safety_proposal_rejected',
                    reasonDetail: failedProposal.error?.message || 'Deriv did not return a purchasable proposal.',
                });
            }
            return null;
        }

        waitForSafetyEntry() {
            if (!getSafetyModeEnabled()) return Promise.resolve(true);
            this.captureSafetyBaseline();

            return new Promise(resolve => {
                let settled = false;
                let cancelled = false;
                let disabled = false;
                let switchInProgress = false;
                let unsubscribeStore = () => {};
                let wakeRescan = null;
                let resolveSafetyDisabled;
                const safetyDisabledPromise = new Promise(disabledResolve => {
                    resolveSafetyDisabled = disabledResolve;
                });
                this.safetyDisabledPromise = safetyDisabledPromise;

                const finish = allowed => {
                    if (settled) return;
                    settled = true;
                    if (this.safetyDisabledPromise === safetyDisabledPromise) this.safetyDisabledPromise = null;
                    unsubscribeStore();
                    if (typeof window !== 'undefined') {
                        window.removeEventListener('odt-safety-mode-change', onModeChange);
                    }
                    globalObserver.unregister('bot.stop', onStop);
                    resolve(allowed);
                };

                const onStop = () => {
                    cancelled = true;
                    resolveSafetyDisabled?.({ cancelled: true });
                    finish(false);
                };
                const onModeChange = event => {
                    if (event?.detail?.enabled === false || !getSafetyModeEnabled()) {
                        disabled = true;
                        resolveSafetyDisabled?.({ safetyDisabled: true });
                        wakeRescan?.();
                        // The hunter performs one orderly restore after its in-flight
                        // scan or market switch has unwound; do not race two restorations.
                    }
                };

                const waitBeforeRescan = () =>
                    new Promise(waitResolve => {
                        let completed = false;
                        let timeout;
                        let unsubscribe = () => {};
                        const complete = () => {
                            if (completed) return;
                            completed = true;
                            clearTimeout(timeout);
                            unsubscribe();
                            if (wakeRescan === complete) wakeRescan = null;
                            waitResolve();
                        };
                        unsubscribe = this.store.subscribe(() => {
                            if (cancelled || this.store.getState().scope !== BEFORE_PURCHASE) complete();
                        });
                        wakeRescan = complete;
                        unsubscribeStore = complete;
                        timeout = setTimeout(complete, 2500);
                    });

                const runHunter = async () => {
                    while (!settled && !cancelled && !disabled && getSafetyModeEnabled()) {
                        if (this.isRiskManagementStopped() || this.store.getState().scope !== BEFORE_PURCHASE) {
                            finish(false);
                            return;
                        }

                        this.emitSafetyStatus('SEARCHING', { reason: 'scanning_all_volatility_markets' });
                        let rankedMarkets = [];
                        try {
                            rankedMarkets = await this.scanSafetyMarkets();
                        } catch (error) {
                            globalObserver.emit('Error', error);
                        }

                        if (settled || cancelled) return;
                        this.emitSafetyStatus('MARKET_RANKED', {
                            reason: 'market_scan_completed',
                            scanProgress: {
                                completed: rankedMarkets.length,
                                total: rankedMarkets.length,
                                activeMarkets: [],
                            },
                            decisionHistory: rankedMarkets.slice(0, 8).map(item => ({
                                market: item.displayName,
                                status: item.allowed ? 'SUITABLE' : 'REJECTED',
                                score: item.score,
                                reason: item.reason,
                                reasonDetail: item.reasonDetail,
                            })),
                        });
                        if (disabled || !getSafetyModeEnabled()) {
                            const restored = await this.restoreSafetyBaseline();
                            finish(restored !== false);
                            return;
                        }

                        const eligibleMarkets = rankedMarkets.filter(market => market.allowed);
                        if (!eligibleMarkets.length) {
                            const bestRejected = rankedMarkets[0];
                            if (bestRejected) {
                                try {
                                    await this.switchSafetyMarket(bestRejected);
                                } catch (error) {
                                    globalObserver.emit('Error', error);
                                }
                            }
                            if (disabled || !getSafetyModeEnabled()) {
                                const restored = await this.restoreSafetyBaseline();
                                finish(restored !== false);
                                return;
                            }
                            this.emitSafetyStatus(bestRejected ? 'REJECTED' : 'WAITING', {
                                market: bestRejected?.displayName || '',
                                score: bestRejected?.score ?? 0,
                                reason: bestRejected?.reason || 'no_eligible_volatility_markets',
                            });
                            await waitBeforeRescan();
                            continue;
                        }

                        let selected = null;
                        for (const candidate of eligibleMarkets) {
                            if (disabled || !getSafetyModeEnabled()) break;

                            switchInProgress = true;
                            try {
                                const switched = await this.switchSafetyMarket(candidate);
                                if (disabled || !getSafetyModeEnabled()) break;
                                if (!switched) continue;

                                this.emitSafetyStatus('ANALYSING', {
                                    market: candidate.displayName,
                                    score: candidate.score,
                                    reason: 'checking_digit_contracts_and_recovery',
                                });

                                const latestTicks = await Promise.race([
                                    this.getSafetyMarketSnapshot(candidate.symbol),
                                    this.safetyDisabledPromise?.then(() => null) || new Promise(() => {}),
                                ]);
                                if (disabled || !getSafetyModeEnabled()) break;
                                if (!latestTicks) continue;

                                const assessment = assessSafetyEntry(latestTicks);
                                globalObserver.emit('bot.safety_mode.decision', {
                                    ...assessment,
                                    symbol: candidate.symbol,
                                    market: candidate.displayName,
                                });
                                if (!assessment.allowed || this.isRiskManagementStopped()) continue;

                                selected = await this.prepareSafetyContract(candidate, latestTicks);
                                if (disabled || !getSafetyModeEnabled()) break;
                                if (selected) break;
                            } catch (error) {
                                globalObserver.emit('Error', error);
                            } finally {
                                switchInProgress = false;
                            }
                        }

                        if (disabled || !getSafetyModeEnabled()) {
                            const restored = await this.restoreSafetyBaseline();
                            finish(restored !== false);
                            return;
                        }

                        if (selected) {
                            this.emitSafetyStatus('READY', {
                                market: selected.market,
                                contract: selected.contractLabel + ' · Barrier ' + selected.barrier,
                                recoveryDigit: selected.recoveryDigit,
                                score: selected.score,
                                reason: 'qualifying_digit_contract_ready',
                            });
                            finish(selected);
                            return;
                        }

                        this.emitSafetyStatus('WAITING', {
                            market: eligibleMarkets[0]?.displayName || '',
                            reason: 'checking_other_qualifying_markets',
                        });
                        await waitBeforeRescan();
                    }

                    if (disabled || !getSafetyModeEnabled()) {
                        const restored = await this.restoreSafetyBaseline();
                        finish(restored !== false);
                    } else {
                        finish(false);
                    }
                };

                globalObserver.register('bot.stop', onStop);
                if (typeof window !== 'undefined') {
                    window.addEventListener('odt-safety-mode-change', onModeChange);
                }
                runHunter().catch(error => {
                    globalObserver.emit('Error', error);
                    finish(false);
                });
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
                if (getSafetyModeEnabled() && this.safetySelection) {
                    this.emitSafetyStatus('TRADE_OPEN', {
                        market: this.safetySelection.market,
                        contract: this.safetySelection.contractLabel + ' · Barrier ' + this.safetySelection.barrier,
                        barrier: this.safetySelection.barrier,
                        score: this.safetySelection.score,
                        reason: 'safety_trade_purchased',
                    });
                }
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
