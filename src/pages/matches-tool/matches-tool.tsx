import React, { useMemo, useState } from 'react';
import './matches-tool.scss';

const DIGITS = Array.from({ length: 10 }, (_, digit) => digit);
const TICK_OPTIONS = [1, 2, 3, 5, 10];
const SAMPLE_PROBABILITIES = [9.2, 8.6, 10.4, 7.8, 9.8, 9.4, 8.1, 9.0, 10.4, 11.2];

const MatchesTool = () => {
    const [selectedTicks, setSelectedTicks] = useState(5);
    const [selectedDigit, setSelectedDigit] = useState(5);
    const [stake, setStake] = useState(1);
    const bestDigit = useMemo(
        () => SAMPLE_PROBABILITIES.reduce((best, probability, digit) =>
            probability > SAMPLE_PROBABILITIES[best] ? digit : best, 0),
        []
    );

    return (
        <main className='matches-tool'>
            <div className='matches-tool__shell'>
                <header className='matches-tool__brand-row' aria-label='ODI Traders'>
                    <img src='/assets/odi-traders-logo.svg' alt='ODI Traders logo' />
                    <img src='/assets/odi-traders-logo.svg' alt='ODI Traders logo' />
                </header>

                <nav className='matches-tool__quick-nav' aria-label='Trading sections'>
                    <span className='matches-tool__nav-item'><span aria-hidden='true'>♟</span> Free Bots</span>
                    <span className='matches-tool__nav-divider' />
                    <span className='matches-tool__nav-item'><span aria-hidden='true'>▥</span> Trade Center</span>
                    <span className='matches-tool__nav-item matches-tool__nav-item--active'><span aria-hidden='true'>⊕</span> Matches Tool</span>
                </nav>

                <section className='matches-tool__panel matches-tool__market'>
                    <div className='matches-tool__section-heading'>
                        <span className='matches-tool__section-icon matches-tool__section-icon--market'>▥</span>
                        <h2>Market</h2>
                        <span className='matches-tool__live'><i /> LIVE</span>
                    </div>
                    <button className='matches-tool__market-card' type='button' aria-label='Select market'>
                        <span className='matches-tool__market-symbol' aria-hidden='true'>▮</span>
                        <span className='matches-tool__market-name'>
                            <strong>Volatility 10 (1s) Index</strong>
                            <small>Synthetic • 1s ticks</small>
                        </span>
                        <span className='matches-tool__market-price'>
                            <strong>— — —</strong>
                            <small>⌁⌁⌁ <span>⌄</span></small>
                        </span>
                    </button>
                </section>

                <section className='matches-tool__panel matches-tool__probability'>
                    <div className='matches-tool__section-heading'>
                        <span className='matches-tool__section-icon matches-tool__section-icon--probability'>◕</span>
                        <h2>Probability Board</h2>
                        <span className='matches-tool__updated'>◷ Updated — <span>⟳</span></span>
                    </div>
                    <div className='matches-tool__digit-grid'>
                        {DIGITS.map(digit => {
                            const probability = SAMPLE_PROBABILITIES[digit];
                            const hot = digit === 8 || digit === 9;
                            return (
                                <div className={`matches-tool__digit-card matches-tool__digit-card--tone-${digit % 4}${hot ? ' is-hot' : ''}`} key={digit}>
                                    {hot && <span className='matches-tool__hot'>🔥 HOT</span>}
                                    <strong>{digit}</strong>
                                    <b>{probability.toFixed(1)}%</b>
                                    <span className='matches-tool__probability-track'><i style={{ width: `${probability * 8.3}%` }} /></span>
                                </div>
                            );
                        })}
                    </div>
                    <div className='matches-tool__best-match'>
                        <span className='matches-tool__trophy'>🏆</span>
                        <span className='matches-tool__best-copy'><small>Best Match</small><strong>Digit {bestDigit} <b>{SAMPLE_PROBABILITIES[bestDigit].toFixed(1)}%</b></strong></span>
                        <span className='matches-tool__highest'>🔥 Highest probability <i>›</i></span>
                    </div>
                </section>

                <section className='matches-tool__panel matches-tool__setup'>
                    <div className='matches-tool__section-heading'>
                        <span className='matches-tool__section-icon matches-tool__section-icon--setup'>☷</span>
                        <h2>Trade Setup</h2>
                    </div>
                    <div className='matches-tool__field'>
                        <label>Ticks</label>
                        <div className='matches-tool__tick-options'>
                            {TICK_OPTIONS.map(tick => <button type='button' className={selectedTicks === tick ? 'is-selected' : ''} onClick={() => setSelectedTicks(tick)} key={tick}>{tick}</button>)}
                        </div>
                    </div>
                    <div className='matches-tool__field'>
                        <label>Prediction Digit</label>
                        <div className='matches-tool__prediction-options'>
                            {DIGITS.map(digit => <button type='button' className={selectedDigit === digit ? 'is-selected' : ''} onClick={() => setSelectedDigit(digit)} key={digit}>{digit}</button>)}
                        </div>
                    </div>
                    <div className='matches-tool__money-row'>
                        <div className='matches-tool__field matches-tool__stake'>
                            <label>Stake (USD)</label>
                            <div className='matches-tool__stake-control'>
                                <button type='button' aria-label='Decrease stake' onClick={() => setStake(value => Math.max(0.35, Number((value - 0.5).toFixed(2))))}>−</button>
                                <strong>$ {stake.toFixed(2)}</strong>
                                <button type='button' aria-label='Increase stake' onClick={() => setStake(value => Number((value + 0.5).toFixed(2)))}>＋</button>
                            </div>
                        </div>
                        <div className='matches-tool__field matches-tool__payout'>
                            <label>Payout</label>
                            <div className='matches-tool__payout-value'><strong>$ {(stake * 8.93).toFixed(2)}</strong><b>↑</b></div>
                        </div>
                    </div>
                    <button className='matches-tool__buy' type='button' disabled>
                        <span>◎ MATCHES</span>
                        <strong>8.93x</strong>
                    </button>
                    <div className='matches-tool__summary'>
                        <div><span>◎</span><small>Prediction Digit<strong>{selectedDigit}</strong></small></div>
                        <div><span>◷</span><small>Matches in<strong>{selectedTicks} Ticks</strong></small></div>
                        <div><span>%</span><small>Win<strong>{SAMPLE_PROBABILITIES[selectedDigit].toFixed(1)}%</strong></small></div>
                    </div>
                    <p className='matches-tool__stage-note'>Design preview only · Live market data and trading are not connected yet.</p>
                </section>
            </div>
        </main>
    );
};

export default MatchesTool;
