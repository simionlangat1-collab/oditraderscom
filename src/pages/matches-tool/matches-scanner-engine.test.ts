import {
    analyzeMarketSamples,
    analyzeMarketTicks,
    getLastDigit,
    sortVolatilityMarkets,
    type MatchesTick,
} from './matches-scanner-engine';

describe('Matches scanner market filtering', () => {
    it('keeps only Volatility markets, including standard and one-second variants', () => {
        const markets = sortVolatilityMarkets([
            { symbol: 'R_10', display_name: 'Volatility 10 Index', market: 'synthetic_index' },
            { symbol: '1HZ10V', display_name: 'Volatility 10 (1s) Index', market: 'synthetic_index' },
            { symbol: 'JD10', display_name: 'Jump 10 Index', market: 'synthetic_index' },
            { symbol: 'CRASH500', display_name: 'Crash 500 Index', market: 'synthetic_index' },
            { symbol: 'frxEURUSD', display_name: 'EUR/USD', market: 'forex' },
        ]);

        expect(markets.map(item => item.symbol)).toEqual(['1HZ10V', 'R_10']);
    });
});

describe('Matches scanner digit analysis', () => {
    it('extracts the final quoted decimal digit using market precision', () => {
        expect(getLastDigit(123.4, 2)).toBe(0);
        expect(getLastDigit(123.47, 2)).toBe(7);
        expect(getLastDigit('123.456', 3)).toBe(6);
    });

    it('selects on a training sample and validates on a larger independent holdout', () => {
        const ticks: MatchesTick[] = [];
        for (let index = 0; index < 3000; index += 1) {
            ticks.push({ quote: index, epoch: index, digit: index % 10 === 0 ? 7 : index % 10 });
        }
        for (let index = 3000; index < 5000; index += 1) {
            ticks.push({ quote: index, epoch: index, digit: index % 10 === 0 ? 7 : index % 10 });
        }

        const result = analyzeMarketTicks(
            { symbol: 'R_10', display_name: 'Volatility 10 Index' },
            ticks,
            13
        );

        expect(result).not.toBeNull();
        expect(result?.candidate.digit).toBe(7);
        expect(result?.tickCount).toBe(5000);
        expect(result?.candidate.validationCount).toBe(400);
        expect(result?.candidate.validationRate).toBe(0.2);
        expect(result?.qualified).toBe(false);

        const quotedResult = analyzeMarketTicks(
            { symbol: 'R_10', display_name: 'Volatility 10 Index' },
            ticks,
            13,
            1 / 8,
            1,
            8
        );
        expect(quotedResult?.candidate.breakEvenProbability).toBe(0.125);
        expect(quotedResult?.qualified).toBe(true);
    });

    it('validates a fixed training candidate only against a separate fresh sample', () => {
        const training: MatchesTick[] = Array.from({ length: 3000 }, (_, index) => ({
            quote: index, epoch: index, digit: index % 10 === 0 ? 7 : index % 10,
        }));
        const freshValidation: MatchesTick[] = Array.from({ length: 500 }, (_, index) => ({
            quote: 5000 + index, epoch: 5000 + index, digit: index % 5 === 0 ? 7 : (index % 10 === 7 ? 6 : index % 10),
        }));
        const result = analyzeMarketSamples(
            { symbol: 'R_10', display_name: 'Volatility 10 Index' },
            training, freshValidation, 13, 0.125, 1, 8
        );
        expect(result).not.toBeNull();
        expect(result?.candidate.digit).toBe(7);
        expect(result?.tickCount).toBe(3500);
        expect(result?.candidate.validationCount).toBe(100);
        expect(result?.candidate.validationRate).toBe(0.2);
    });

    it('refuses to score a market with insufficient history', () => {
        const ticks = Array.from({ length: 2000 }, (_, index) => ({
            quote: index,
            epoch: index,
            digit: index % 10,
        }));
        expect(analyzeMarketTicks(
            { symbol: 'R_10', display_name: 'Volatility 10 Index' },
            ticks,
            10
        )).toBeNull();
    });
});
