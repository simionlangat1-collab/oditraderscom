import { assessSafetyEntry } from './safety-mode';

const createTicks = (count = 100, latestEpoch = 200) =>
    Array.from({ length: count }, (_, index) => ({
        epoch: latestEpoch - count + index + 1,
        quote: 100 + index * 0.01,
    }));

describe('Safety Mode market-data readiness', () => {
    test('allows a fresh, continuous tick sample in the ENTER band', () => {
        const ticks = createTicks(100, 200);
        const result = assessSafetyEntry(ticks, 200);

        expect(result.allowed).toBe(true);
        expect(result.band).toBe('ENTER');
        expect(result.score).toBeGreaterThanOrEqual(87);
    });

    test('blocks when the available tick sample is too small', () => {
        const result = assessSafetyEntry(createTicks(12, 200), 200);

        expect(result.allowed).toBe(false);
        expect(result.reason).toBe('insufficient_tick_history');
        expect(result.band).toBe('BLOCK');
    });

    test('accepts nested Deriv tick payloads and millisecond timestamps', () => {
        const ticks = createTicks(100, 200).map(tick => ({
            tick: {
                quote: tick.quote,
                epoch: tick.epoch * 1000,
            },
        }));

        const result = assessSafetyEntry(ticks, 200);

        expect(result.allowed).toBe(true);
        expect(result.band).toBe('ENTER');
    });

    test('blocks stale market data', () => {
        const result = assessSafetyEntry(createTicks(100, 180), 200);

        expect(result.allowed).toBe(false);
        expect(result.reason).toBe('stale_tick_data');
    });

    test('blocks malformed quotes and out-of-order timestamps', () => {
        const malformed = createTicks(100, 200);
        malformed[malformed.length - 1].quote = Number.NaN;
        expect(assessSafetyEntry(malformed, 200).reason).toBe('invalid_tick_data');

        const outOfOrder = createTicks(100, 200);
        outOfOrder[50].epoch = 1;
        expect(assessSafetyEntry(outOfOrder, 200).reason).toBe('invalid_tick_data');
    });

    test('pauses entry after an abrupt movement instead of treating it as a win signal', () => {
        const ticks = createTicks(100, 200);
        ticks[ticks.length - 1].quote = ticks[ticks.length - 2].quote + 0.5;
        const result = assessSafetyEntry(ticks, 200);

        expect(result.allowed).toBe(false);
        expect(result.band).toBe('WAIT');
        expect(result.reason).toBe('market_conditions_need_recheck');
    });
});
