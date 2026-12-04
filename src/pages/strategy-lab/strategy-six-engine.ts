export type StrategySixContract = 'OVER 2' | 'UNDER 7';

export type StrategySixTick = {
    digit: number;
};

export type StrategySixSignal = {
    contract: StrategySixContract;
    analysisAverage: number;
    confirmationAverage: number;
    finalConfirmationDigit: number;
};

/**
 * Shared Strategy #6 decision engine.
 *
 * The last 26 completed ticks are interpreted as:
 * - first 20 digits: market-direction baseline
 * - next 5 digits: momentum confirmation
 * - final digit: directional confirmation (5-9 for OVER, 0-4 for UNDER)
 *
 * The returned signal is intended for the NEXT tick/contract opportunity.
 * Backtest and Demo Live must both call this function; execution and settlement
 * remain the responsibility of their respective adapters.
 */
export const getStrategySixSignal = (history: readonly StrategySixTick[]): StrategySixSignal | null => {
    if (history.length < 26) return null;

    const window = history.slice(-26);
    const analysisDigits = window.slice(0, 20).map(tick => tick.digit);
    const confirmationDigits = window.slice(20, 25).map(tick => tick.digit);
    const finalConfirmationDigit = window[25].digit;

    if (
        [...analysisDigits, ...confirmationDigits, finalConfirmationDigit].some(
            digit => !Number.isInteger(digit) || digit < 0 || digit > 9
        )
    ) {
        return null;
    }

    const average = (digits: number[]) => digits.reduce((sum, digit) => sum + digit, 0) / digits.length;
    const analysisAverage = average(analysisDigits);
    const confirmationAverage = average(confirmationDigits);

    let contract: StrategySixContract | null = null;
    if (confirmationAverage > analysisAverage && finalConfirmationDigit >= 5) {
        contract = 'OVER 2';
    } else if (confirmationAverage < analysisAverage && finalConfirmationDigit <= 4) {
        contract = 'UNDER 7';
    }

    if (!contract) return null;

    return {
        contract,
        analysisAverage,
        confirmationAverage,
        finalConfirmationDigit,
    };
};
