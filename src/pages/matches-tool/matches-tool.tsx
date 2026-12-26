import React from 'react';
import './matches-tool.scss';

const MatchesTool = () => (
    <main className='matches-tool'>
        <div className='matches-tool__shell'>
            <header className='matches-tool__brand-row' aria-label='ODI Traders Matches Tool'>
                <img src='/logo.svg' alt='ODI Traders logo' />
                <div className='matches-tool__brand-title' aria-current='page'>⊕&nbsp; Matches Tool</div>
                <img src='/logo.svg' alt='ODI Traders logo' />
            </header>
            <section className='matches-tool__workspace' aria-label='Matches Deep Scanner workspace' />
        </div>
    </main>
);

export default MatchesTool;
