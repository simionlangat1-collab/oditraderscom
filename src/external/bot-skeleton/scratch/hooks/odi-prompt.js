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
            border: 2px solid #d9a441;
            border-radius: 22px;
            background:
                radial-gradient(circle at 50% 0%, rgba(255, 208, 72, 0.12), transparent 42%),
                linear-gradient(145deg, #171717 0%, #080808 100%);
            box-shadow:
                0 0 0 1px rgba(255, 214, 86, 0.18),
                0 0 28px rgba(255, 193, 7, 0.42),
                0 18px 60px rgba(0, 0, 0, 0.7);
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
            border-bottom: 1px solid rgba(218, 164, 65, 0.65);
            background: linear-gradient(180deg, rgba(255, 193, 7, 0.08), transparent);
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
            border: 2px solid #e0ad45;
            border-radius: 50%;
            color: #ffd34d;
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
            color: #f5c84b;
            font-size: 18px;
            font-weight: 700;
            white-space: nowrap;
        }

        .odi-prompt-close {
            width: 40px;
            height: 40px;
            border: 1px solid #e0ad45;
            border-radius: 50%;
            background: transparent;
            color: #ffd34d;
            font-size: 27px;
            line-height: 1;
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
            border: 2px solid #d9a441;
            border-radius: 14px;
            outline: none;
            background: #0d0d0d;
            color: #fff;
            font-size: 20px;
            caret-color: #ffd34d;
            box-shadow: inset 0 0 12px rgba(255, 193, 7, 0.05);
        }

        .odi-prompt-input:focus {
            border-color: #ffd34d;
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
            border-radius: 15px;
            border: 2px solid #d9a441;
            font-size: 17px;
            font-weight: 800;
            letter-spacing: 0.3px;
            cursor: pointer;
        }

        .odi-prompt-cancel {
            background: #0d0d0d;
            color: #fff;
        }

        .odi-prompt-ok {
            color: #090909;
            background: linear-gradient(135deg, #ffd34d 0%, #e7a91f 100%);
            box-shadow: 0 0 18px rgba(255, 193, 7, 0.35);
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
        ok.textContent = 'OK';

        actions.append(cancel, ok);
        body.append(label, input, actions);
        modal.append(header, body);
        backdrop.appendChild(modal);
        document.body.appendChild(backdrop);

        const finish = value => {
            removePrompt(backdrop);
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

        requestAnimationFrame(() => {
            input.focus();
            input.select();
        });
    });


const patchBlocklyFieldEditors = () => {
    const Blockly = window.Blockly;
    if (!Blockly) return false;

    let patched = false;

    const patchFieldClass = FieldClass => {
        if (!FieldClass?.prototype) return;

        const proto = FieldClass.prototype;
        if (proto.__odiGoldenShowEditorPatched) return;

        const originalShowEditor = proto.showEditor_;
        if (typeof originalShowEditor !== 'function') return;

        proto.showEditor_ = function (...args) {
            if (typeof window.odiPrompt !== 'function') {
                return originalShowEditor.apply(this, args);
            }

            const field = this;
            const currentValue = field.getValue();

            // Open synchronously from the Blockly click/tap handler so mobile
            // interaction remains as immediate as the original editor.
            window.odiPrompt('Change value:', currentValue).then(newValue => {
                if (newValue !== null && newValue !== undefined && newValue !== '') {
                    field.setValue(newValue);
                }
            });

            return undefined;
        };

        proto.__odiGoldenShowEditorPatched = true;
        patched = true;
    };

    // Number inputs are the primary targets. Text input is included because
    // Blockly uses it as the base editor for some numeric-style fields.
    patchFieldClass(Blockly.FieldNumber);
    patchFieldClass(Blockly.FieldTextInput);

    // Also walk the inheritance chain so custom numeric/text field classes
    // receive the same editor without depending on their exact constructor.
    const patchPrototypeChain = FieldClass => {
        let proto = FieldClass?.prototype;
        while (proto) {
            if (proto !== Object.prototype) {
                const constructorName = proto.constructor?.name || '';
                if (/Field(Number|TextInput)/i.test(constructorName)) {
                    patchFieldClass(proto.constructor);
                }
            }
            proto = Object.getPrototypeOf(proto);
        }
    };

    patchPrototypeChain(Blockly.FieldNumber);
    patchPrototypeChain(Blockly.FieldTextInput);

    return patched;
};

const ensureBlocklyFieldPromptPatched = () => {
    if (patchBlocklyFieldEditors()) return;

    // Blockly blocks/fields can be initialized asynchronously. Retry briefly
    // without delaying the user's tap or changing the existing Blockly flow.
    [0, 50, 150, 300, 600, 1000].forEach(delay => {
        window.setTimeout(patchBlocklyFieldEditors, delay);
    });
};

if (typeof window !== 'undefined') {
    window.odiPrompt = odiPrompt;
    ensureBlocklyFieldPromptPatched();
}
