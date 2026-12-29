import React from 'react';
import './free-bots.scss';

type TFreeBotsProps = {
    onOpenBotBuilder: () => void;
    onOpenMatchesBot: () => void;
};

const FreeBots = ({ onOpenBotBuilder, onOpenMatchesBot }: TFreeBotsProps) => (
    <section className='free-bots'>
        <div className='free-bots__bg-chart' aria-hidden='true' />
        <div className='free-bots__red-glow' aria-hidden='true' />
        <div className='free-bots__candles' aria-hidden='true'>
            <span className='c1' /><span className='c2' /><span className='c3' /><span className='c4' />
            <span className='c5' /><span className='c6' /><span className='c7' /><span className='c8' />
        </div>

        <div className='free-bots__container'>
            <header className='free-bots__top'>
                <span className='free-bots__logo'>ODI TRADERS</span>
                <span className='free-bots__menu' aria-hidden='true'>•••</span>
            </header>

            <div className='free-bots__heading'>
                <h1>FREE BOTS</h1>
                <p>Explore ready-made trading strategies.</p>
            </div>

            <div className='free-bots__cards'>
                <article className='free-bots__card'>
                    <div className='free-bots__card-top'>
                        <div className='free-bots__robot' aria-hidden='true'>
                            <span className='free-bots__robot-shine' />
                            <span className='free-bots__antenna' />
                            <span className='free-bots__robot-ear-l' />
                            <span className='free-bots__robot-ear-r' />
                            <span className='free-bots__robot-head'>
                                <i className='free-bots__eye' />
                                <i className='free-bots__eye green' />
                                <i className='free-bots__robot-mouth' />
                            </span>
                        </div>
                        <span className='free-bots__badge'>PREMIUM</span>
                    </div>

                    <h2>Iconic Bot</h2>
                    <p className='free-bots__description'>
                        Bot Builder engine · Ready-to-use trading strategy
                    </p>

                    <div className='free-bots__rating' aria-label='5 out of 5 stars'>
                        <span>★</span><span>★</span><span>★</span><span>★</span><span>★</span>
                    </div>

                    <button className='free-bots__open' type='button' onClick={onOpenBotBuilder}>
                        OPEN ICONIC BOT
                    </button>
                </article>
                <article className='free-bots__card'>
                    <div className='free-bots__card-top'>
                        <div className='free-bots__robot' aria-hidden='true'>
                            <span className='free-bots__robot-shine' />
                            <span className='free-bots__antenna' />
                            <span className='free-bots__robot-ear-l' />
                            <span className='free-bots__robot-ear-r' />
                            <span className='free-bots__robot-head'>
                                <i className='free-bots__eye' />
                                <i className='free-bots__eye green' />
                                <i className='free-bots__robot-mouth' />
                            </span>
                        </div>
                        <span className='free-bots__badge'>PREMIUM</span>
                    </div>

                    <h2>ODI Matches</h2>
                    <p className='free-bots__description'>
                        Bot Builder engine · Ready-to-use trading strategy
                    </p>

                    <div className='free-bots__rating' aria-label='5 out of 5 stars'>
                        <span>★</span><span>★</span><span>★</span><span>★</span><span>★</span>
                    </div>

                    <button className='free-bots__open' type='button' onClick={onOpenMatchesBot}>
                        OPEN ODI MATCHES
                    </button>
                </article>
            </div>
        </div>
    </section>
);

export default FreeBots;
