import React from 'react';
import './safety-mode-toggle.scss';
import { getSafetyModeEnabled, setSafetyModeEnabled } from '../../utils/safety-mode';

const SafetyModeToggle = () => {
    const [enabled, setEnabled] = React.useState(getSafetyModeEnabled);
    const [status, setStatus] = React.useState<{ status: string; market?: string; reason?: string; contract?: string; recoveryDigit?: number }>({ status: 'IDLE' });

    React.useEffect(() => {
        const onStatus = (event: Event) =>
            setStatus((event as CustomEvent<{ status: string; market?: string; reason?: string; contract?: string; recoveryDigit?: number }>).detail || { status: 'IDLE' });
        window.addEventListener('odt-safety-mode-status', onStatus);
        return () => window.removeEventListener('odt-safety-mode-status', onStatus);
    }, []);

    const toggleSafetyMode = () => {
        const nextValue = !enabled;
        setSafetyModeEnabled(nextValue);
        setEnabled(nextValue);
        if (nextValue) setStatus({ status: 'SEARCHING' });
    };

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
                    <small>{enabled ? `${status.status || 'ON'}${status.market ? ` · ${status.market}` : ' · market hunter active'}${status.contract ? ` · ${status.contract}` : ''}${status.recoveryDigit !== undefined ? ` · Recovery ${status.recoveryDigit}` : ''}` : 'OFF · standard trading'}</small>
                </span>
                <span className='safety-mode-toggle__track' aria-hidden='true'>
                    <span className='safety-mode-toggle__thumb' />
                </span>
            </button>
        </div>
    );
};

export default SafetyModeToggle;
