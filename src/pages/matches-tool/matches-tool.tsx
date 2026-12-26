import React from 'react';
import './matches-tool.scss';

const MatchesTool = () => (
    <main className='matches-tool'>
        <div className='matches-tool__shell'>
            <div className='matches-tool__logos' aria-label='ODI Traders'>
                <div className='matches-tool__logo'><small>♛</small><span>B</span></div>
                <div className='matches-tool__logo'><small>♛</small><span>B</span></div>
            </div>

            <nav className='matches-tool__tabs' aria-label='Trading sections'>
                <span className='matches-tool__tab'>🤖 Free Bots</span>
                <span className='matches-tool__tab'>📊 Trade Center</span>
                <span className='matches-tool__tab matches-tool__tab--active' aria-current='page'>🎯 Matches Tool</span>
            </nav>

            <header className='matches-tool__heading'>
                <h1>Market <span>Scanner</span></h1>
                <div className='matches-tool__status'>
                    <i aria-hidden='true' />
                    B AI ENGINE V2.0 <b>•</b> UI PREVIEW
                </div>
            </header>

            <section className='matches-tool__scanner' aria-label='Market scanner preview'>
                <div className='matches-tool__radar-wrap'>
                    <div className='matches-tool__wave matches-tool__wave--one' />
                    <div className='matches-tool__wave matches-tool__wave--two' />
                    <div className='matches-tool__wave matches-tool__wave--three' />
                    <div className='matches-tool__radar'>
                        <div className='matches-tool__radar-glow' />
                        <b>ASK AI</b>
                        <p>TAP TO SCAN</p>
                        <small>✦ &nbsp; ✦ &nbsp; ✦</small>
                    </div>
                </div>
                <div className='matches-tool__scan-row'>
                    <span>📶 NEURAL SCAN</span>
                    <span>READY</span>
                </div>
                <div className='matches-tool__progress'><i /></div>
                <button className='matches-tool__scan-button' type='button' disabled>
                    🎯 SCAN MATCHES
                </button>
                <p className='matches-tool__preview-note'>Scanner engine connection is coming next.</p>
            </section>

            <section className='matches-tool__info-card'>
                <h2>📊 Market <span>Scanner</span></h2>
                <div className='matches-tool__feature'>
                    <div className='matches-tool__feature-icon'>📄</div>
                    <div><b>Real historical ticks</b><span>Accurate tick data</span></div>
                </div>
                <div className='matches-tool__feature'>
                    <div className='matches-tool__feature-icon'>📈</div>
                    <div><b>Live frequency analysis</b><span>Real-time signal detection</span></div>
                </div>
                <div className='matches-tool__feature'>
                    <div className='matches-tool__feature-icon'>📊</div>
                    <div><b>Best Market: Volatility 10 Index</b><span>Top performing market</span></div>
                </div>
            </section>

            <section className='matches-tool__matrix'>
                <small>▦ CONTRACT STRATEGY MATRIX</small>
                <h2>Big Box</h2>
                <p>RISE / FALL <b>•</b> MATCHES / DIFFERS <b>•</b> OVER / UNDER <b>•</b> EVEN / ODD</p>
                <div className='matches-tool__cube' aria-hidden='true'>🧊</div>
            </section>
        </div>
    </main>
);

export default MatchesTool;
