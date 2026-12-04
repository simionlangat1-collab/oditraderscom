import React from 'react';
import './safety-mode-toggle.scss';
import { getSafetyModeEnabled, setSafetyModeEnabled } from '../../utils/safety-mode';

type SafetyStatus = {
    status: string;
    market?: string;
    reason?: string;
    contract?: string;
    recoveryDigit?: number;
    barrier?: number;
    score?: number;
    scanProgress?: { completed: number; total: number; activeMarkets?: string[] };
    reasonDetail?: string;
    decisionHistory?: Array<{
        market: string;
        status: string;
        score?: number;
        reason?: string;
        reasonDetail?: string;
    }>;
};

const SafetyModeToggle = () => {
    const [enabled, setEnabled] = React.useState(getSafetyModeEnabled);
    const [status, setStatus] = React.useState<SafetyStatus>({
        status: getSafetyModeEnabled() ? 'ARMED' : 'OFF',
        reason: getSafetyModeEnabled() ? 'waiting_for_run' : 'standard_trading',
    });

    React.useEffect(() => {
        const onStatus = (event: Event) => {
            const nextStatus = (event as CustomEvent<SafetyStatus>).detail;
            if (nextStatus) setStatus(nextStatus);
        };
        const onModeChange = (event: Event) => {
            const nextEnabled = Boolean((event as CustomEvent<{ enabled?: boolean }>).detail?.enabled);
            setEnabled(nextEnabled);
            setStatus(nextEnabled
                ? { status: 'ARMED', reason: 'waiting_for_run' }
                : { status: 'OFF', reason: 'standard_trading' });
        };

        window.addEventListener('odt-safety-mode-status', onStatus);
        window.addEventListener('odt-safety-mode-change', onModeChange);
        return () => {
            window.removeEventListener('odt-safety-mode-status', onStatus);
            window.removeEventListener('odt-safety-mode-change', onModeChange);
        };
    }, []);

    const toggleSafetyMode = () => {
        const nextValue = !enabled;
        setSafetyModeEnabled(nextValue);
        setEnabled(nextValue);
        setStatus(nextValue
            ? { status: 'ARMED', reason: 'waiting_for_run' }
            : { status: 'OFF', reason: 'standard_trading' });
    };

    const progress = status.scanProgress;
    const decisionHistory = Array.isArray(status.decisionHistory) ? status.decisionHistory.slice(-8) : [];
    const isScanning = enabled && [
        'SEARCHING',
        'SCANNING_MARKET',
        'MARKET_CHECKED',
        'MARKET_RANKED',
        'ANALYSING',
        'SWITCHING',
        'REJECTED',
        'WAITING',
    ].includes(status.status);

    return (
        <div className={`safety-mode-toggle ${enabled ? 'is-enabled' : ''}`}>
            <button
                type='button'
                className='safety-mode-toggle__button'
                role='switch'
                aria-checked={enabled}
                aria-label='Safety Mode'
                onClick={toggleSafetyMode}
            >
                <span className='safety-mode-toggle__icon' aria-hidden='true'>盾</span>
                <span className='safety-mode-toggle__copy'>
                    <strong>SAFETY MODE</strong>
                    <small>{enabled
                        ? `${status.status || 'ARMED'}${status.market ? ` · ${status.market}` : ' · autonomous hunter'}${status.contract ? ` · ${status.contract}` : ''}${status.recoveryDigit !== undefined ? ` · Recovery ${status.recoveryDigit}` : ''}`
                        : 'OFF · standard trading'}</small>
                </span>
                <span className='safety-mode-toggle__track' aria-hidden='true'>
                    <span className='safety-mode-toggle__thumb' />
                </span>
            </button>
            {enabled && (
                <section className='safety-mode-toggle__monitor' aria-live='polite'>
                    <div className='safety-mode-toggle__monitor-heading'>
                        <strong>MARKET HUNTER</strong>
                        <span>{isScanning ? 'LIVE SCAN' : status.status}</span>
                    </div>
                    {progress && (
                        <>
                            <div className='safety-mode-toggle__progress-label'>
                                <span>Markets checked</span>
                                <b>{Math.min(progress.completed, progress.total)} / {progress.total}</b>
                            </div>
                            <div className='safety-mode-toggle__progress-track'>
                                <span style={{ width: `${progress.total ? Math.min(100, (progress.completed / progress.total) * 100) : 0}%` }} />
                            </div>
                            {progress.activeMarkets?.length ? (
                                <small className='safety-mode-toggle__active-market'>
                                    Checking: {progress.activeMarkets.join(' · ')}
                                </small>
                            ) : null}
                        </>
                    )}
                    {status.market && <div className='safety-mode-toggle__current-market'>Current market: <b>{status.market}</b></div>}
                    {status.contract && <div className='safety-mode-toggle__contract'>Selected entry: <b>{status.contract}</b></div>}
                    {status.recoveryDigit !== undefined && (
                        <div className='safety-mode-toggle__contract'>Recovery digit: <b>{status.recoveryDigit}</b></div>
                    )}
                    {status.reason && <small className='safety-mode-toggle__reason'>
                        {status.reason.replaceAll('_', ' ')}{status.reasonDetail ? ` · ${status.reasonDetail}` : ''}
                    </small>}
                    {typeof status.score === 'number' && <small className='safety-mode-toggle__score'>Data suitability score: {status.score}/100</small>}
                    {decisionHistory.length > 0 && (
                        <div className='safety-mode-toggle__history'>
                            <strong>Recent market decisions</strong>
                            {decisionHistory.map((decision, index) => (
                                <div className='safety-mode-toggle__history-row' key={`${decision.market}-${index}`}>
                                    <b>{decision.market}</b>
                                    <span>{decision.status}{typeof decision.score === 'number' ? ` · ${decision.score}/100` : ''}</span>
                                    <small>{decision.reasonDetail || decision.reason?.replaceAll('_', ' ') || 'No decision reason reported'}</small>
                                </div>
                            ))}
                        </div>
                    )}
                </section>
            )}
        </div>
    );
};

export default SafetyModeToggle;
