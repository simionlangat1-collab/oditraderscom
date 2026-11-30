import React from 'react';
import './safety-mode-toggle.scss';

const STORAGE_KEY = 'oditraders:safety-mode';

const readSafetyMode = () => {
    if (typeof window === 'undefined') return false;
    try {
        return window.localStorage.getItem(STORAGE_KEY) === 'true';
    } catch {
        return false;
    }
};

const SafetyModeToggle = () => {
    const [enabled, setEnabled] = React.useState(readSafetyMode);

    const toggleSafetyMode = () => {
        const nextValue = !enabled;
        setEnabled(nextValue);
        try {
            window.localStorage.setItem(STORAGE_KEY, String(nextValue));
            window.dispatchEvent(new CustomEvent('odt-safety-mode-change', { detail: { enabled: nextValue } }));
        } catch {
            // The in-memory toggle remains usable when browser storage is unavailable.
        }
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
                    <small>{enabled ? 'ON · safety mode selected' : 'OFF · standard trading'}</small>
                </span>
                <span className='safety-mode-toggle__track' aria-hidden='true'>
                    <span className='safety-mode-toggle__thumb' />
                </span>
            </button>
        </div>
    );
};

export default SafetyModeToggle;
