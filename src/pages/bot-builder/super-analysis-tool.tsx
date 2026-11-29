import React from 'react';
import { createPortal } from 'react-dom';
import './super-analysis-tool.scss';

const VOLATILITY_MARKETS = [
    'Volatility 10 Index',
    'Volatility 25 Index',
    'Volatility 50 Index',
    'Volatility 75 Index',
    'Volatility 90 Index',
    'Volatility 100 Index',
];

const DIGITS = Array.from({ length: 10 }, (_, index) => index);

const SuperAnalysisTool = () => {
    const [is_open, setIsOpen] = React.useState(false);
    const [market, setMarket] = React.useState('Volatility 100 Index');
    const [selectedWindow, setSelectedWindow] = React.useState(30);
    const analysisWindows = [30, 60, 120, 1000];
    const [position, setPosition] = React.useState({ x: 0, y: 0 });
    const panel_ref = React.useRef<HTMLDivElement | null>(null);
    const drag_ref = React.useRef({
        active: false,
        start_x: 0,
        start_y: 0,
        origin_x: 0,
        origin_y: 0,
    });

    const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;

        drag_ref.current = {
            active: true,
            start_x: event.clientX,
            start_y: event.clientY,
            origin_x: position.x,
            origin_y: position.y,
        };

        event.currentTarget.setPointerCapture?.(event.pointerId);
    };

    const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
        if (!drag_ref.current.active || !panel_ref.current?.parentElement) return;

        const panel = panel_ref.current.getBoundingClientRect();

        const next_x =
            drag_ref.current.origin_x + event.clientX - drag_ref.current.start_x;
        const next_y =
            drag_ref.current.origin_y + event.clientY - drag_ref.current.start_y;

        const min_x = -window.innerWidth / 2 + panel.width / 2;
        const max_x = window.innerWidth / 2 - panel.width / 2;
        const min_y = -window.innerHeight / 2 + panel.height / 2;
        const max_y = window.innerHeight / 2 - panel.height / 2;

        setPosition({
            x: Math.min(Math.max(next_x, min_x), max_x),
            y: Math.min(Math.max(next_y, min_y), max_y),
        });
    };

    const stopDragging = (event?: React.PointerEvent<HTMLDivElement>) => {
        drag_ref.current.active = false;
        if (event?.currentTarget.hasPointerCapture?.(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
        }
    };

    const closePanel = () => {
        setIsOpen(false);
        setPosition({ x: 0, y: 0 });
    };

    return (
        <>
            <button
                type='button'
                className='super-analysis-tool__trigger'
                aria-label='Open Super Analysis'
                onClick={() => setIsOpen(true)}
            >
                <span aria-hidden='true'>▥</span>
            </button>

            {is_open &&
                createPortal(
                    <div
                        ref={panel_ref}
                        className='super-analysis-tool__panel'
                        style={{
                            transform: `translate3d(calc(-50% + ${position.x}px), calc(-50% + ${position.y}px), 0)`,
                        }}
                    >
                    <div
                        className='super-analysis-tool__header'
                        onPointerDown={handlePointerDown}
                        onPointerMove={handlePointerMove}
                        onPointerUp={stopDragging}
                        onPointerCancel={stopDragging}
                    >
                        <div className='super-analysis-tool__title-wrap'>
                            <span className='super-analysis-tool__title-icon' aria-hidden='true'>
                                ▥
                            </span>
                            <span>VOLATILITY MARKET</span>
                        </div>

                        <button
                            type='button'
                            className='super-analysis-tool__close'
                            aria-label='Close Super Analysis'
                            onPointerDown={event => event.stopPropagation()}
                            onClick={closePanel}
                        >
                            ×
                        </button>
                    </div>

                    <div className='super-analysis-tool__body'>
                        <label className='super-analysis-tool__market'>
                            <span>Market:</span>
                            <select
                                value={market}
                                onChange={event => setMarket(event.target.value)}
                            >
                                {VOLATILITY_MARKETS.map(item => (
                                    <option key={item} value={item}>
                                        {item}
                                    </option>
                                ))}
                            </select>
                        </label>

                        <div className='super-analysis-tool__window-row' role='group' aria-label='Choose analysis tick window'>
                            {analysisWindows.map(windowSize => (
                                <button
                                    key={windowSize}
                                    type='button'
                                    className={`super-analysis-tool__window-button ${selectedWindow === windowSize ? 'is-selected' : ''}`}
                                    aria-pressed={selectedWindow === windowSize}
                                    onClick={() => setSelectedWindow(windowSize)}
                                >
                                    {windowSize}
                                </button>
                            ))}
                        </div>

                        <div className='super-analysis-tool__digits' aria-label='Digit analysis'>
                            {DIGITS.map(digit => (
                                <button
                                    key={digit}
                                    type='button'
                                    className='super-analysis-tool__digit'
                                    aria-label={`Analyze digit ${digit}`}
                                >
                                    {digit}
                                </button>
                            ))}
                        </div>
                    </div>
                    </div>,
                    document.body
                )}
        </>
    );
};

export default SuperAnalysisTool;
