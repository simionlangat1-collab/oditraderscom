import { localize } from '@deriv-com/translations';
import { excludeOptionFromContextMenu, modifyContextMenu, runIrreversibleEvents } from '../../../utils';

const createEntryPointToggleImage = enabled => {
    const track = enabled ? '#39FF14' : '#737373';
    const knob = enabled ? '#071007' : '#FFFFFF';
    const knob_x = enabled ? 32 : 12;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="44" height="24" viewBox="0 0 44 24"><rect x="1" y="1" width="42" height="22" rx="11" fill="${track}"/><circle cx="${knob_x}" cy="12" r="8" fill="${knob}"/></svg>`;
    return {
        src: `data:image/svg+xml,${encodeURIComponent(svg)}`,
        alt: enabled ? localize('Entry Point on') : localize('Entry Point off'),
        width: 44,
        height: 24,
    };
};

window.Blockly.Blocks.trade_definition_entrypoint = {
    init() {
        this.jsonInit({
            message0: localize('Entry Point: %1 %2'),
            args0: [
                {
                    type: 'field_number',
                    name: 'ENTRY_POINT_DIGIT',
                    value: 0,
                    min: 0,
                    max: 9,
                    precision: 1,
                },
                {
                    type: 'field_dropdown',
                    name: 'ENTRY_POINT_MODE',
                    options: [
                        [createEntryPointToggleImage(false), 'DISABLE'],
                        [createEntryPointToggleImage(true), 'ENABLE'],
                    ],
                },
            ],
            colour: window.Blockly.Colours.Base.colour,
            colourSecondary: window.Blockly.Colours.Base.colourSecondary,
            colourTertiary: window.Blockly.Colours.Base.colourTertiary,
            previousStatement: null,
            nextStatement: null,
            category: window.Blockly.Categories.Trade_Definition,
        });

        // Keep Blockly's native dropdown field type for XML/workspace compatibility.
        // Only change its presentation and click behavior on this field instance.
        const entry_point_mode_field = this.getField('ENTRY_POINT_MODE');
        if (entry_point_mode_field) {
            entry_point_mode_field.showEditor_ = function () {
                this.setValue(this.getValue() === 'ENABLE' ? 'DISABLE' : 'ENABLE');
            };
            entry_point_mode_field.createSVGArrow_ = () => {};
            entry_point_mode_field.createTextArrow_ = () => {};
            entry_point_mode_field.shouldAddBorderRect_ = () => false;
        }

        this.setMovable(false);
        this.setDeletable(false);
    },
    customContextMenu(menu) {
        const menu_items = [localize('Enable Block'), localize('Disable Block')];
        excludeOptionFromContextMenu(menu, menu_items);
        modifyContextMenu(menu);
    },
    onchange(event) {
        if (!this.workspace || window.Blockly.derivWorkspace.isFlyoutVisible || this.workspace.isDragging()) {
            return;
        }
        if (
            event.type !== window.Blockly.Events.BLOCK_CREATE &&
            event.type !== window.Blockly.Events.BLOCK_CHANGE &&
            event.type !== window.Blockly.Events.BLOCK_DRAG
        ) {
            return;
        }
        this.enforceLimitations();
    },
    enforceLimitations() {
        runIrreversibleEvents(() => {
            if (!this.isDescendantOf('trade_definition')) {
                this.unplug(false);

                const top_blocks = this.workspace.getTopBlocks();
                const trade_definition_block = top_blocks.find(block => block.type === 'trade_definition');

                if (trade_definition_block) {
                    const connection = trade_definition_block.getLastConnectionInStatement('RISK_PARAMETERS');
                    if (connection) {
                        connection.connect(this.previousConnection);
                    }
                } else {
                    this.dispose();
                }
            } else if (this.getRootBlock().getParent() !== null) {
                this.unplug(false);
            }

            if (this.disabled) {
                this.setDisabled(false);
            }
        });
    },
};

window.Blockly.JavaScript.javascriptGenerator.forBlock.trade_definition_entrypoint = () => {};
