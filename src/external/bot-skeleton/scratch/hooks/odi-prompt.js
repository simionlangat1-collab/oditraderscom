const STYLE_ID = 'odi-traders-prompt-style';

const ensureStyles = () => {
    if (document.getElementById(STYLE_ID)) return;

    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
        .odi-prompt-backdrop {
            position: fixed;
            inset: 0;
            z-index: 2147483647;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 20px;
            background: rgba(0, 0, 0, 0.68);
            box-sizing: border-box;
        }

        .odi-prompt-modal {
            width: min(92vw, 520px);
            border: 3px double #D4AF37;
            border-radius: 22px;
            background:
                radial-gradient(circle at 50% 0%, rgba(245, 215, 110, 0.16), transparent 44%),
                linear-gradient(145deg, #172641 0%, #101B30 58%, #0B1425 100%);
            box-shadow:
                0 0 0 1px rgba(212, 175, 55, 0.24),
                0 0 30px rgba(212, 175, 55, 0.30),
                0 18px 60px rgba(0, 0, 0, 0.72);
            color: #fff;
            overflow: hidden;
            font-family: Arial, Helvetica, sans-serif;
        }

        .odi-prompt-header {
            display: flex;
            align-items: center;
            gap: 12px;
            min-height: 68px;
            padding: 0 20px;
            border-bottom: 1px solid rgba(212, 175, 55, 0.72);
            background: linear-gradient(180deg, rgba(212, 175, 55, 0.12), rgba(16, 27, 48, 0.12));
        }

        .odi-prompt-brand {
            display: flex;
            align-items: center;
            gap: 10px;
            flex: 1;
            min-width: 0;
        }

        .odi-prompt-logo {
            width: 38px;
            height: 38px;
            flex: 0 0 38px;
            display: grid;
            place-items: center;
            border: 2px solid #D4AF37;
            border-radius: 50%;
            color: #F5D76E;
            font-size: 20px;
            font-weight: 800;
            box-shadow: 0 0 12px rgba(255, 193, 7, 0.35);
        }

        .odi-prompt-brand-name {
            color: #ffd34d;
            font-size: 20px;
            font-weight: 800;
            letter-spacing: 0.5px;
            white-space: nowrap;
        }

        .odi-prompt-title {
            color: #F5D76E;
            font-size: 18px;
            font-weight: 700;
            white-space: nowrap;
        }

        .odi-prompt-close {
            width: 40px;
            height: 40px;
            display: grid;
            place-items: center;
            padding: 0;
            border: 1px solid #D4AF37;
            border-radius: 50%;
            background: transparent;
            color: #ffd34d;
            font-size: 27px;
            line-height: 1;
            text-align: center;
            cursor: pointer;
        }

        .odi-prompt-body {
            padding: 24px 22px 22px;
        }

        .odi-prompt-label {
            display: block;
            margin-bottom: 12px;
            color: #f4f4f4;
            font-size: 17px;
            font-weight: 600;
        }

        .odi-prompt-input {
            width: 100%;
            min-height: 56px;
            box-sizing: border-box;
            padding: 12px 16px;
            border: 2px solid #D4AF37;
            border-radius: 14px;
            outline: none;
            background: #0B1425;
            color: #fff;
            font-size: 20px;
            text-align: center;
            caret-color: #ffd34d;
            box-shadow: inset 0 0 12px rgba(255, 193, 7, 0.05);
        }

        .odi-prompt-input:focus {
            border-color: #F5D76E;
            box-shadow:
                0 0 0 2px rgba(255, 211, 77, 0.12),
                0 0 18px rgba(255, 193, 7, 0.28);
        }

        .odi-prompt-actions {
            display: flex;
            gap: 14px;
            margin-top: 20px;
        }

        .odi-prompt-button {
            flex: 1;
            min-height: 52px;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 0 12px;
            border-radius: 15px;
            border: 2px solid #D4AF37;
            font-size: 17px;
            font-weight: 800;
            letter-spacing: 0.3px;
            text-align: center;
            cursor: pointer;
        }

        .odi-prompt-cancel {
            background: #101B30;
            color: #F5D76E;
        }

        .odi-prompt-ok {
            color: #101B30;
            background: linear-gradient(135deg, #F5D76E 0%, #D4AF37 62%, #9C7620 100%);
            box-shadow: 0 0 18px rgba(212, 175, 55, 0.38);
        }

        @media (max-width: 480px) {
            .odi-prompt-backdrop {
                padding: 14px;
            }

            .odi-prompt-modal {
                width: 100%;
                border-radius: 19px;
            }

            .odi-prompt-header {
                min-height: 60px;
                padding: 0 14px;
                gap: 8px;
            }

            .odi-prompt-logo {
                width: 34px;
                height: 34px;
                flex-basis: 34px;
                font-size: 18px;
            }

            .odi-prompt-brand-name {
                font-size: 16px;
            }

            .odi-prompt-title {
                font-size: 16px;
            }

            .odi-prompt-close {
                width: 36px;
                height: 36px;
                font-size: 24px;
            }

            .odi-prompt-body {
                padding: 20px 16px 16px;
            }

            .odi-prompt-label {
                font-size: 16px;
            }

            .odi-prompt-input {
                min-height: 52px;
                font-size: 19px;
            }

            .odi-prompt-actions {
                gap: 10px;
            }

            .odi-prompt-button {
                min-height: 50px;
                font-size: 16px;
            }
        }
    `;
    document.head.appendChild(style);
};

const removePrompt = backdrop => {
    backdrop.remove();
};

export const odiPrompt = (message, initialValue = '1') =>
    new Promise(resolve => {
        ensureStyles();

        const backdrop = document.createElement('div');
        backdrop.className = 'odi-prompt-backdrop';

        const modal = document.createElement('div');
        modal.className = 'odi-prompt-modal';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('aria-label', 'ODI TRADERS Change Value');

        const header = document.createElement('div');
        header.className = 'odi-prompt-header';

        const brand = document.createElement('div');
        brand.className = 'odi-prompt-brand';

        const logo = document.createElement('div');
        logo.className = 'odi-prompt-logo';
        logo.textContent = 'D';

        const brandName = document.createElement('div');
        brandName.className = 'odi-prompt-brand-name';
        brandName.textContent = 'ODI TRADERS';

        const title = document.createElement('div');
        title.className = 'odi-prompt-title';
        title.textContent = 'Change Value';

        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'odi-prompt-close';
        close.setAttribute('aria-label', 'Cancel');
        close.textContent = '×';

        brand.append(logo, brandName);
        header.append(brand, title, close);

        const body = document.createElement('div');
        body.className = 'odi-prompt-body';

        const label = document.createElement('label');
        label.className = 'odi-prompt-label';
        label.textContent = String(message ?? 'Enter new value:');

        const input = document.createElement('input');
        input.className = 'odi-prompt-input';
        input.type = 'text';
        input.inputMode = 'decimal';
        input.autocomplete = 'off';
        input.value = String(initialValue ?? '');

        const actions = document.createElement('div');
        actions.className = 'odi-prompt-actions';

        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'odi-prompt-button odi-prompt-cancel';
        cancel.textContent = 'CANCEL';

        const ok = document.createElement('button');
        ok.type = 'button';
        ok.className = 'odi-prompt-button odi-prompt-ok';
        ok.textContent = 'SAVE';

        actions.append(cancel, ok);
        body.append(label, input, actions);
        modal.append(header, body);
        // Capture the current focus before inserting the prompt. The editor
        // must take focus synchronously inside Blockly's tap handler so Android
        // keeps the user-activation window needed to open its keyboard.
        const previouslyFocused = document.activeElement;

        backdrop.appendChild(modal);
        document.body.appendChild(backdrop);

        // Return focus cleanly to the page when the mobile editor closes.
        // Android may otherwise keep the detached prompt input as the active
        // element, causing the next Blockly field tap to dismiss the keyboard
        // instead of opening its editor.
        let finished = false;
        const finish = value => {
            if (finished) return;
            finished = true;

            input.blur();
            removePrompt(backdrop);

            if (
                previouslyFocused &&
                previouslyFocused !== document.body &&
                previouslyFocused !== document.documentElement &&
                typeof previouslyFocused.focus === 'function' &&
                document.contains(previouslyFocused)
            ) {
                previouslyFocused.focus({ preventScroll: true });
            }

            resolve(value);
        };

        close.addEventListener('click', () => finish(null));
        cancel.addEventListener('click', () => finish(null));
        ok.addEventListener('click', () => finish(input.value));

        input.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                finish(input.value);
            } else if (event.key === 'Escape') {
                event.preventDefault();
                finish(null);
            }
        });

        backdrop.addEventListener('click', event => {
            if (event.target === backdrop) finish(null);
        });

        // Focus immediately, not in requestAnimationFrame. Deferring focus
        // can lose Android's transient user activation and leave the numeric
        // editor visible but unresponsive to typing on the first tap.
        input.focus();
        input.select();
    });

// Intercept the numeric field on FieldNumber itself, rather than patching
// FieldInput's shared prototype. This covers both direct numeric fields and
// number fields hosted by regular or dynamically-created shadow blocks.
const installODIGoldenNumberEditor = () => {
    const Blockly = window.Blockly;
    const FieldNumber = Blockly?.FieldNumber;
    const numberPrototype = FieldNumber?.prototype;
    if (!numberPrototype) return false;

    // Blockly 10 resolves FieldNumber's editor through its inherited
    // FieldInput method. Install a guarded fallback on that actual owner,
    // while retaining a FieldNumber-level wrapper for direct dispatch.
    let editorOwner = numberPrototype;
    while (
        editorOwner &&
        !Object.prototype.hasOwnProperty.call(editorOwner, 'showEditor_')
    ) {
        editorOwner = Object.getPrototypeOf(editorOwner);
    }

    if (!editorOwner || typeof editorOwner.showEditor_ !== 'function') return false;

    const createEditorWrapper = (originalShowEditor, requireNumberPrototype = true) => function (...args) {
        // Entry Point deliberately keeps Blockly's original native editor.
        // The prototype check also prevents this inherited hook from
        // intercepting ordinary text inputs elsewhere in Blockly.
        if (
            (requireNumberPrototype && !numberPrototype.isPrototypeOf(this)) ||
            this.getSourceBlock?.()?.type === 'trade_definition_entrypoint' ||
            typeof window.odiPrompt !== 'function'
        ) {
            return originalShowEditor.apply(this, args);
        }

        const field = this;
        if (field.__odiGoldenPromptOpen) return undefined;
        field.__odiGoldenPromptOpen = true;

        try {
            window.odiPrompt('Change value:', field.getValue())
                .then(nextValue => {
                    if (
                        nextValue !== null &&
                        nextValue !== undefined &&
                        nextValue !== '' &&
                        field.sourceBlock_?.workspace
                    ) {
                        field.setValue(nextValue);
                    }
                })
                .catch(error => {
                    console.error('ODI Golden Editor failed:', error);
                })
                .finally(() => {
                    field.__odiGoldenPromptOpen = false;
                });
        } catch (error) {
            field.__odiGoldenPromptOpen = false;
            console.error('ODI Golden Editor could not open:', error);
            return originalShowEditor.apply(this, args);
        }

        return undefined;
    };

    // Patch the inherited method owner as the reliable common entry point.
    if (!editorOwner.__odiGoldenNumberEditorOwnerInstalled) {
        const originalOwnerEditor = editorOwner.showEditor_;
        editorOwner.showEditor_ = createEditorWrapper(originalOwnerEditor);
        editorOwner.__odiGoldenNumberEditorOwnerInstalled = true;
    }

    // Also cover Blockly builds/fields that dispatch directly from the
    // FieldNumber prototype. The per-field lock prevents duplicate prompts.
    if (
        numberPrototype !== editorOwner &&
        !numberPrototype.__odiGoldenNumberEditorInstalled
    ) {
        const originalNumberEditor = numberPrototype.showEditor_;
        if (typeof originalNumberEditor === 'function') {
            numberPrototype.showEditor_ = createEditorWrapper(originalNumberEditor, false);
        }
        numberPrototype.__odiGoldenNumberEditorInstalled = true;
    }

    return true;
};

if (typeof window !== 'undefined') {
    window.odiPrompt = odiPrompt;
    // Blockly is initialized before hooks/index.js is imported in blockly.js.
    if (!installODIGoldenNumberEditor()) {
        console.error('ODI Golden Editor: Blockly numeric field editor unavailable.');
    }
}
