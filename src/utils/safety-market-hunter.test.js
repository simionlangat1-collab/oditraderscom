import { getSafetyContractChoices, getVolatilityMarketCandidates, rankVolatilityMarkets } from './safety-market-hunter';

const active = (symbol, display_name, overrides = {}) => ({
    symbol,
    display_name,
    exchange_is_open: true,
    is_trading_suspended: false,
    ...overrides,
});

const ticks = (count = 100, latestEpoch = 200) =>
    Array.from({ length: count }, (_, index) => ({
        epoch: latestEpoch - count + index + 1,
        quote: 100 + index * 0.01,
    }));

describe('Safety Mode Volatility market hunter', () => {
    test('discovers both standard and 1-second Volatility families only', () => {
        const candidates = getVolatilityMarketCandidates([
            active('R_10', 'Volatility 10 Index'),
            active('1HZ10V', 'Volatility 10 (1s) Index'),
            active('R_25', 'Volatility 25 Index'),
            active('JD10', 'Jump 10 Index'),
            active('R_50', 'Volatility 50 Index', { exchange_is_open: false }),
            active('R_75', 'Volatility 75 Index', { is_trading_suspended: true }),
        ]);

        expect(candidates.map(item => item.symbol)).toEqual(['R_10', '1HZ10V', 'R_25']);
        expect(candidates.map(item => item.family)).toEqual(['standard', '1-second', 'standard']);
    });

    test('returns no candidates for malformed active-symbol data', () => {
        expect(getVolatilityMarketCandidates(null)).toEqual([]);
        expect(getVolatilityMarketCandidates([{ symbol: 'R_10', display_name: 'Volatility 10 Index' }])).toEqual([]);
    });

    test('accepts numeric availability flags returned by market metadata', () => {
        const candidates = getVolatilityMarketCandidates([
            active('R_10', 'Volatility 10 Index', { exchange_is_open: 1, is_trading_suspended: 0 }),
            active('R_25', 'Volatility 25 Index', { exchange_is_open: 0, is_trading_suspended: 0 }),
            active('R_50', 'Volatility 50 Index', { exchange_is_open: 1, is_trading_suspended: 1 }),
        ]);

        expect(candidates.map(item => item.symbol)).toEqual(['R_10']);
    });

    test('ranks eligible markets by data quality and activity without selected-market preference', () => {
        const candidates = [
            { symbol: 'R_10', displayName: 'Volatility 10 Index', family: 'standard' },
            { symbol: '1HZ10V', displayName: 'Volatility 10 (1s) Index', family: '1-second' },
        ];
        const history = {
            R_10: ticks(100, 200),
            '1HZ10V': ticks(20, 200),
        };

        const ranked = rankVolatilityMarkets(candidates, history, 200);

        expect(ranked[0].symbol).toBe('R_10');
        expect(ranked[0].allowed).toBe(true);
        expect(ranked[1].allowed).toBe(false);
        expect(ranked.map(item => item.symbol)).toContain('1HZ10V');
    });
});

describe('Safety Mode Over/Under contract and recovery selection', () => {
    const digitTicks = () =>
        Array.from({ length: 100 }, (_, index) => ({
            epoch: 200 - 100 + index + 1,
            quote: 100 + ((index % 8) + 1) / 100,
        }));

    test('pairs every Over barrier with a recovery digit above its barrier', () => {
        const choices = getSafetyContractChoices(digitTicks(), 2);
        const overChoices = choices.filter(choice => choice.contractType === 'DIGITOVER');

        expect(overChoices.length).toBe(7);
        overChoices.forEach(choice => {
            expect(choice.recoveryDigit).toBeGreaterThan(choice.barrier);
            expect(choice.recoveryDigit).toBeLessThanOrEqual(8);
        });
    });

    test('pairs every Under barrier with a recovery digit below its barrier', () => {
        const choices = getSafetyContractChoices(digitTicks(), 2);
        const underChoices = choices.filter(choice => choice.contractType === 'DIGITUNDER');

        expect(underChoices.length).toBe(7);
        underChoices.forEach(choice => {
            expect(choice.recoveryDigit).toBeGreaterThanOrEqual(1);
            expect(choice.recoveryDigit).toBeLessThan(choice.barrier);
        });
    });

    test('uses the previous recovery digit as the next martingale barrier and selects a valid new recovery digit', () => {
        const choices = getSafetyContractChoices(digitTicks(), 2, 2);
        expect(choices.every(choice => choice.barrier === 2)).toBe(true);

        const over = choices.find(choice => choice.contractType === 'DIGITOVER');
        const under = choices.find(choice => choice.contractType === 'DIGITUNDER');
        expect(over.recoveryDigit).toBeGreaterThan(2);
        expect(over.recoveryDigit).toBeLessThanOrEqual(8);
        expect(under.recoveryDigit).toBe(1);
    });

    test('keeps Over 2 recovery digits within 3–8', () => {
        const choice = getSafetyContractChoices(digitTicks(), 2, 2)
            .find(item => item.contractType === 'DIGITOVER');
        expect(choice.barrier).toBe(2);
        expect(choice.recoveryDigit).toBeGreaterThanOrEqual(3);
        expect(choice.recoveryDigit).toBeLessThanOrEqual(8);
    });

    test('keeps Under 7 recovery digits within 1–6', () => {
        const choice = getSafetyContractChoices(digitTicks(), 2, 7)
            .find(item => item.contractType === 'DIGITUNDER');
        expect(choice.barrier).toBe(7);
        expect(choice.recoveryDigit).toBeGreaterThanOrEqual(1);
        expect(choice.recoveryDigit).toBeLessThanOrEqual(6);
    });

    test('never offers Over 8 or Under 1 because neither has a valid recovery digit', () => {
        const choices = getSafetyContractChoices(digitTicks(), 2);
        expect(choices.some(choice => choice.contractType === 'DIGITOVER' && choice.barrier === 8)).toBe(false);
        expect(choices.some(choice => choice.contractType === 'DIGITUNDER' && choice.barrier === 1)).toBe(false);
        expect(choices).toHaveLength(14);
    });

    test('edge recovery barriers expose only the valid opposite contract', () => {
        const overOne = getSafetyContractChoices(digitTicks(), 2, 1);
        expect(overOne).toHaveLength(1);
        expect(overOne[0]).toMatchObject({ contractType: 'DIGITOVER', barrier: 1 });
        expect(overOne[0].recoveryDigit).toBeGreaterThan(1);

        const underEight = getSafetyContractChoices(digitTicks(), 2, 8);
        expect(underEight).toHaveLength(1);
        expect(underEight[0]).toMatchObject({ contractType: 'DIGITUNDER', barrier: 8 });
        expect(underEight[0].recoveryDigit).toBeLessThan(8);
    });

    test('does not invent a recovery digit outside 1–8', () => {
        expect(getSafetyContractChoices(digitTicks(), 2, 9)).toHaveLength(14);
    });
});
