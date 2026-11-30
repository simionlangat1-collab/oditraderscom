import { getVolatilityMarketCandidates, rankVolatilityMarkets } from './safety-market-hunter';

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
