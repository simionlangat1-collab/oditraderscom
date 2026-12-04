import { DerivWSAccountsService } from '@/services/derivws-accounts.service';
import { getAuthInfo } from '@/external/deriv-core';
import { isDemoAccount } from '@/utils/account-helpers';

type DerivMessage = {
    req_id?: number;
    error?: { message?: string; code?: string };
    subscription?: { id?: string };
    balance?: { loginid?: string; currency?: string; balance?: number };
    tick?: { quote?: number; epoch?: number; pip_size?: number };
    pip_size?: number;
    buy?: { contract_id?: number; buy_price?: number; payout?: number };
    proposal?: { id?: string; payout?: number; ask_price?: number; longcode?: string };
    proposal_open_contract?: {
        contract_id?: number;
        is_sold?: number;
        status?: string;
        profit?: number;
        payout?: number;
        buy_price?: number;
        exit_tick?: number;
        exit_tick_display_value?: string;
    };
    [key: string]: unknown;
};

type PendingRequest = {
    resolve: (message: DerivMessage) => void;
    reject: (error: Error) => void;
    timeout: ReturnType<typeof setTimeout>;
};

type StreamHandler = (message: DerivMessage) => void;

/**
 * Dedicated Strategy Lab Demo connection.
 *
 * This intentionally does not import api_base, generateDerivApiInstance,
 * chart_api, or the bot TicksService. Its socket and subscriptions are owned
 * exclusively by this instance, so stopping it cannot close Manual Trader or
 * Bot Builder streams.
 */
export class StrategyLabDemoConnection {
    private socket: WebSocket | null = null;
    private requestSequence = 1;
    private pending = new Map<number, PendingRequest>();
    private streamHandlers = new Map<number, StreamHandler>();
    private subscriptionRequests = new Map<string, number>();
    private accountId = '';
    private currency = 'USD';
    private closed = false;

    get connected(): boolean {
        return this.socket?.readyState === WebSocket.OPEN;
    }

    get loginId(): string {
        return this.accountId;
    }

    get accountCurrency(): string {
        return this.currency;
    }

    private getActiveDemoCredentials() {
        const accountId = localStorage.getItem('active_loginid') || '';
        if (!isDemoAccount(accountId)) {
            throw new Error('Demo trading is locked: select a Deriv Demo account first.');
        }

        const authInfo = getAuthInfo();
        const token = authInfo?.access_token;
        if (typeof token !== 'string' || !token.trim()) {
            throw new Error('Deriv OAuth access token is unavailable. Reconnect your Demo account through Deriv OAuth.');
        }

        return { accountId, token };
    }

    private assertSameDemoAccount() {
        const activeId = localStorage.getItem('active_loginid') || '';
        if (!isDemoAccount(activeId) || activeId !== this.accountId) {
            throw new Error('The active Deriv account changed. Demo trading has been paused; reconnect Strategy Lab Demo.');
        }
    }

    async connect(): Promise<{ loginid: string; currency: string; balance: number }> {
        if (this.connected) {
            this.assertSameDemoAccount();
            const balance = await this.request({ balance: 1 });
            const loginid = String(balance.balance?.loginid || '');
            if (!isDemoAccount(loginid) || loginid !== this.accountId) {
                this.close();
                throw new Error('The existing Strategy Lab socket is not authorized for the selected Demo account.');
            }
            return {
                loginid,
                currency: String(balance.balance?.currency || 'USD'),
                balance: Number(balance.balance?.balance || 0),
            };
        }
        this.closed = false;
        const credentials = this.getActiveDemoCredentials();
        this.accountId = credentials.accountId;

        // Request an account-scoped OTP URL; never reuse the shared app socket.
        const websocketUrl = await DerivWSAccountsService.fetchOTPWebSocketURL(credentials.token, credentials.accountId);
        if (this.closed) throw new Error('Strategy Lab Demo connection was cancelled.');
        this.assertSameDemoAccount();

        const socket = new WebSocket(websocketUrl);
        this.socket = socket;

        try {
            await new Promise<void>((resolve, reject) => {
                const timeout = setTimeout(() => reject(new Error('Demo WebSocket connection timed out.')), 15000);
                socket.addEventListener('open', () => {
                    clearTimeout(timeout);
                    resolve();
                }, { once: true });
                socket.addEventListener('error', () => {
                    clearTimeout(timeout);
                    reject(new Error('Could not open the dedicated Demo WebSocket connection.'));
                }, { once: true });
                socket.addEventListener('close', () => {
                    clearTimeout(timeout);
                    this.rejectAllPending(new Error('Demo WebSocket connection closed.'));
                });
                socket.addEventListener('message', event => this.handleMessage(event));
            });

            const response = await this.request({ balance: 1 });
            const verifiedLoginId = String(response.balance?.loginid || '');
            if (!isDemoAccount(verifiedLoginId) || verifiedLoginId !== credentials.accountId) {
                throw new Error('Deriv account verification failed. No Demo trades are permitted on this connection.');
            }

            this.currency = String(response.balance?.currency || 'USD');
            this.assertSameDemoAccount();
            return {
                loginid: verifiedLoginId,
                currency: this.currency,
                balance: Number(response.balance?.balance || 0),
            };
        } catch (error) {
            this.close();
            throw error;
        }
    }

    private handleMessage(event: MessageEvent) {
        let message: DerivMessage;
        try {
            message = JSON.parse(String(event.data)) as DerivMessage;
        } catch {
            return;
        }

        const subscriptionRequestId = message.subscription?.id
            ? this.subscriptionRequests.get(message.subscription.id)
            : undefined;
        const requestId = message.req_id !== undefined && message.req_id !== null
            ? Number(message.req_id)
            : subscriptionRequestId;
        if (requestId !== undefined && Number.isFinite(requestId)) {
            this.streamHandlers.get(requestId)?.(message);
            const pending = this.pending.get(requestId);
            if (pending) {
                clearTimeout(pending.timeout);
                this.pending.delete(requestId);
                if (message.error) {
                    pending.reject(new Error(message.error.message || 'Deriv request failed.'));
                    this.streamHandlers.delete(requestId);
                } else {
                    pending.resolve(message);
                    if (!this.subscriptionRequests.has(message.subscription?.id || '')) {
                        // Non-stream requests do not retain message handlers.
                        if (!message.subscription?.id) this.streamHandlers.delete(requestId);
                    }
                }
            }
        }
    }

    private request(payload: Record<string, unknown>, onStream?: StreamHandler): Promise<DerivMessage> {
        if (!this.connected || !this.socket) return Promise.reject(new Error('Dedicated Demo connection is not open.'));
        const reqId = this.requestSequence++;
        if (onStream) this.streamHandlers.set(reqId, onStream);

        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                this.pending.delete(reqId);
                this.streamHandlers.delete(reqId);
                reject(new Error('Deriv Demo request timed out.'));
            }, 15000);
            this.pending.set(reqId, { resolve, reject, timeout });
            try {
                this.socket?.send(JSON.stringify({ ...payload, req_id: reqId }));
            } catch (error) {
                clearTimeout(timeout);
                this.pending.delete(reqId);
                this.streamHandlers.delete(reqId);
                reject(error instanceof Error ? error : new Error('Could not send the Deriv Demo request.'));
            }
        });
    }

    async loadTickHistory(symbol: string, count = 26): Promise<{ times: number[]; prices: number[]; pipSize: number }> {
        this.assertSameDemoAccount();
        const response = await this.request({
            ticks_history: symbol,
            end: 'latest',
            count: Math.max(26, Math.min(1000, Math.floor(count))),
            style: 'ticks',
        });
        const history = response.history as { times?: number[]; prices?: number[]; pip_size?: number } | undefined;
        if (!history?.times?.length || !history?.prices?.length) {
            throw new Error('Deriv returned no recent ticks for the selected Demo market.');
        }
        return {
            times: history.times.map(Number),
            prices: history.prices.map(Number),
            pipSize: Number(response.pip_size || history.pip_size || 2),
        };
    }

    async subscribeTicks(symbol: string, onTick: (tick: DerivMessage) => void): Promise<() => void> {
        this.assertSameDemoAccount();
        const response = await this.request({ ticks: symbol, subscribe: 1 }, onTick);
        const subscriptionId = response.subscription?.id;
        const requestId = Number(response.req_id);
        if (!subscriptionId || !Number.isFinite(requestId)) {
            throw new Error('Deriv did not confirm the Demo tick subscription.');
        }
        this.subscriptionRequests.set(subscriptionId, requestId);
        return () => {
            const ownerRequestId = this.subscriptionRequests.get(subscriptionId);
            this.subscriptionRequests.delete(subscriptionId);
            if (ownerRequestId !== undefined) this.streamHandlers.delete(ownerRequestId);
            if (this.connected) void this.request({ forget: subscriptionId }).catch(() => undefined);
        };
    }

    async buyDigitContract(input: {
        symbol: string;
        contract: 'OVER 2' | 'UNDER 7';
        stake: number;
    }): Promise<{ contractId: number; buyPrice: number; payout: number }> {
        this.assertSameDemoAccount();
        if (!this.connected) throw new Error('Dedicated Demo connection is not open.');
        if (!Number.isFinite(input.stake) || input.stake <= 0) throw new Error('Enter a valid positive Demo stake.');

        const isOver = input.contract === 'OVER 2';
        const proposal = await this.request({
            proposal: 1,
            amount: input.stake,
            basis: 'stake',
            contract_type: isOver ? 'DIGITOVER' : 'DIGITUNDER',
            currency: this.currency,
            duration: 1,
            duration_unit: 't',
            underlying_symbol: input.symbol,
            barrier: String(isOver ? 2 : 7),
        });

        const proposalId = String(proposal.proposal?.id || '');
        if (!proposalId) throw new Error('Deriv did not return a valid Demo proposal.');
        // Re-check immediately before the only operation that can place a trade.
        this.assertSameDemoAccount();
        const bought = await this.request({ buy: proposalId, price: input.stake });
        const contractId = Number(bought.buy?.contract_id);
        if (!Number.isFinite(contractId) || contractId <= 0) {
            throw new Error('Deriv did not confirm the Demo contract purchase.');
        }
        return {
            contractId,
            buyPrice: Number(bought.buy?.buy_price || input.stake),
            payout: Number(bought.buy?.payout || 0),
        };
    }

    async getContractSnapshot(contractId: number): Promise<NonNullable<DerivMessage['proposal_open_contract']>> {
        // Read-only monitoring stays on the already-verified Demo socket even if
        // the user switches the app's active account while a contract is open.
        if (!isDemoAccount(this.accountId)) throw new Error('Only a verified Demo contract can be monitored.');
        const response = await this.request({ proposal_open_contract: 1, contract_id: contractId });
        if (!response.proposal_open_contract) {
            throw new Error('Deriv has not returned the Demo contract status yet.');
        }
        return response.proposal_open_contract;
    }

    async subscribeContract(
        contractId: number,
        onUpdate: (contract: NonNullable<DerivMessage['proposal_open_contract']>) => void
    ): Promise<() => void> {
        if (!Number.isFinite(contractId) || contractId <= 0) throw new Error('Invalid Demo contract ID.');
        const response = await this.request(
            { proposal_open_contract: 1, contract_id: contractId, subscribe: 1 },
            message => {
                if (message.proposal_open_contract) onUpdate(message.proposal_open_contract);
            }
        );
        const subscriptionId = response.subscription?.id;
        const requestId = Number(response.req_id);
        if (!subscriptionId || !Number.isFinite(requestId)) {
            throw new Error('Deriv did not confirm the Demo contract settlement stream.');
        }
        this.subscriptionRequests.set(subscriptionId, requestId);
        return () => {
            const ownerRequestId = this.subscriptionRequests.get(subscriptionId);
            this.subscriptionRequests.delete(subscriptionId);
            if (ownerRequestId !== undefined) this.streamHandlers.delete(ownerRequestId);
            if (this.connected) void this.request({ forget: subscriptionId }).catch(() => undefined);
        };
    }

    private rejectAllPending(error: Error) {
        this.pending.forEach(pending => {
            clearTimeout(pending.timeout);
            pending.reject(error);
        });
        this.pending.clear();
        this.streamHandlers.clear();
        this.subscriptionRequests.clear();
    }

    close() {
        this.closed = true;
        const socket = this.socket;
        this.rejectAllPending(new Error('Strategy Lab Demo connection stopped.'));
        this.socket = null;
        if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    }
}
