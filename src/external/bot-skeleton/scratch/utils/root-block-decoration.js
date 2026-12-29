const SVG_NS = 'http://www.w3.org/2000/svg';
const PANEL_FRAME_CLASS = 'odt-trading-panel-frames';
const NUMERIC_INPUT_CLASS = 'odt-trading-panel-numeric-input';
const GOLD_TEXT_CLASS = 'odt-trading-panel-gold-text';
const scheduledRoots = new WeakSet();

const TRADING_PANEL_GROUPS = [
    {
        className: 'odt-trading-panel-parameters',
        types: ['trade_definition_market', 'trade_definition_tradetype', 'trade_definition_contracttype', 'trade_definition_candleinterval'],
        fill: '#DDF7F4',
        stroke: '#20AFA5',
        statement: 'TRADE_OPTIONS',
    },
    {
        className: 'odt-trading-panel-restart',
        types: ['trade_definition_restartbuysell', 'trade_definition_restartonerror'],
        fill: '#DDF7F4',
        stroke: '#20AFA5',
        statement: 'TRADE_OPTIONS',
    },
    {
        className: 'odt-trading-panel-trade-options',
        types: ['trade_definition_tradeoptions'],
        fill: '#DCEFFC',
        stroke: '#3986BD',
        statement: 'SUBMARKET',
    },
];

const getBlockBounds = block => {
    if (!block?.workspace) return null;
    const position = block.getRelativeToSurfaceXY?.();
    const dimensions = block.getHeightWidth?.();
    if (!position || !dimensions || !Number.isFinite(position.x) || !Number.isFinite(position.y) ||
        !Number.isFinite(dimensions.width) || !Number.isFinite(dimensions.height) ||
        dimensions.width <= 0 || dimensions.height <= 0) return null;

    const rtl = !!block.workspace.RTL;
    return {
        left: rtl ? position.x - dimensions.width : position.x,
        right: rtl ? position.x : position.x + dimensions.width,
        top: position.y,
        bottom: position.y + dimensions.height,
    };
};

// Iconic Bot's three colored groups live inside the trade_definition parent.
// Draw the frames inside that parent's SVG, above its background path and below
// its child blocks. Workspace-canvas backgrounds are hidden behind the parent.
const getParentBlock = block => block?.getParent?.() || block?.parentBlock_ || null;

const isDescendantOf = (block, ancestor) => {
    let current = getParentBlock(block);
    while (current) {
        if (current === ancestor) return true;
        current = getParentBlock(current);
    }
    return false;
};

const renderIconicTradingPanels = rootBlock => {
    if (!rootBlock?.workspace || rootBlock.type !== 'trade_definition') return;
    const rootSvg = rootBlock.getSvgRoot?.();
    if (!rootSvg) return;

    rootSvg.querySelectorAll(`:scope > .${PANEL_FRAME_CLASS}`).forEach(node => node.remove());

    // Read the live workspace block list instead of relying on getDescendants().
    // Blockly can keep shadow number blocks outside the ordinary descendant list
    // during replacement/re-render cycles; those are the visible Tick/Stake/
    // Prediction/Recovery Digit value fields that need the light numeric skin.
    const workspaceBlocks = rootBlock.workspace.getAllBlocks?.(false) || [];
    // Statement-stack blocks are connected through previous/next connections;
    // Blockly's getParent() does not classify those as parent descendants.
    // Include the actual statement stacks so Market, Trade Type, Contract Type,
    // Target Profit, Stop Loss and Martingale receive their styling classes.
    const statementBlocks = ['TRADE_OPTIONS', 'INITIALIZATION', 'RISK_PARAMETERS', 'SUBMARKET'].flatMap(inputName =>
        rootBlock.getBlocksInStatement?.(inputName) || []
    );
    const descendants = [...new Set([
        ...workspaceBlocks.filter(block => isDescendantOf(block, rootBlock)),
        ...statementBlocks,
    ])];

    descendants.forEach(block => {
        const svg = block.getSvgRoot?.();
        if (svg) {
            TRADING_PANEL_GROUPS.forEach(panel => svg.classList.remove(panel.className));
            svg.classList.remove(NUMERIC_INPUT_CLASS);
            svg.classList.remove(GOLD_TEXT_CLASS);
            svg.classList.remove('odt-trading-panel-bronze-block');
        }
    });

    // Give the Trade Parameters and Run once at start statement-stack blocks
    // a presentation-only hook for the bronze-gold block-body skin.
    const bronzeStackTypes = ['TRADE_OPTIONS', 'INITIALIZATION', 'RISK_PARAMETERS'];
    bronzeStackTypes.forEach(inputName => {
        // getBlocksInStatement returns only the first block in a statement
        // stack. Walk each next-connection so every block in Trade Parameters
        // and Run once at start receives the same visual-only class.
        (rootBlock.getBlocksInStatement?.(inputName) || []).forEach(firstBlock => {
            let block = firstBlock;
            const visited = new Set();
            while (block && !visited.has(block)) {
                visited.add(block);
                const svg = block.getSvgRoot?.();
                if (svg && !/^math_number(_positive)?$/.test(block.type)) {
                    svg.classList.add('odt-trading-panel-bronze-block');
                }
                block = block.getNextBlock?.() || block.nextConnection?.targetBlock?.() || null;
            }
        });
    });

    // Give only the six requested Iconic Bot labels a dedicated gold text hook.
    const goldTextTypes = [
        'trade_definition_market',
        'trade_definition_tradetype',
        'trade_definition_contracttype',
        'trade_definition_targetprofit',
        'trade_definition_stoploss',
        'trade_definition_martingale',
    ];
    descendants.forEach(block => {
        if (!goldTextTypes.includes(block.type)) return;
        const svg = block.getSvgRoot?.();
        if (svg) svg.classList.add(GOLD_TEXT_CLASS);
    });

    // Target the four live value connections directly. Blockly shadow blocks
    // are not consistently returned by workspace.getAllBlocks(), so scanning
    // the workspace can miss the exact numeric blocks rendered in Trade Options.
    const tradeOptionsBlock = rootBlock.getBlocksInStatement?.('TRADE_OPTIONS')?.find(block => block.type === 'trade_definition_tradeoptions') ||
        descendants.find(block => block.type === 'trade_definition_tradeoptions');
    if (tradeOptionsBlock) {
        ['DURATION', 'AMOUNT', 'PREDICTION', 'RECOVERY_DIGIT'].forEach(inputName => {
            const numericBlock = tradeOptionsBlock.getInputTargetBlock?.(inputName) ||
                tradeOptionsBlock.getInput?.(inputName)?.connection?.targetBlock?.();
            if (!numericBlock || !/^math_number(_positive)?$/.test(numericBlock.type)) return;
            const svg = numericBlock.getSvgRoot?.();
            if (svg) svg.classList.add(NUMERIC_INPUT_CLASS);
        });
    }

    const rootPosition = rootBlock.getRelativeToSurfaceXY?.() || { x: 0, y: 0 };
    const frameGroup = document.createElementNS(SVG_NS, 'g');
    frameGroup.setAttribute('class', PANEL_FRAME_CLASS);
    frameGroup.setAttribute('pointer-events', 'none');
    frameGroup.setAttribute('aria-hidden', 'true');

    TRADING_PANEL_GROUPS.forEach(panel => {
        const matchingBlocks = descendants.filter(block => panel.types.includes(block.type));
        matchingBlocks.forEach(block => {
            const svg = block.getSvgRoot?.();
            if (svg) svg.classList.add(panel.className);
        });

        const bounds = matchingBlocks.map(getBlockBounds).filter(Boolean);
        if (!bounds.length) return;

        const padding = 9;
        const left = Math.min(...bounds.map(item => item.left)) - padding - rootPosition.x;
        const top = Math.min(...bounds.map(item => item.top)) - padding - rootPosition.y;
        const right = Math.max(...bounds.map(item => item.right)) + padding - rootPosition.x;
        const bottom = Math.max(...bounds.map(item => item.bottom)) + padding - rootPosition.y;

        const rect = document.createElementNS(SVG_NS, 'rect');
        rect.setAttribute('x', String(left));
        rect.setAttribute('y', String(top));
        rect.setAttribute('width', String(right - left));
        rect.setAttribute('height', String(bottom - top));
        rect.setAttribute('rx', '10');
        rect.setAttribute('ry', '10');
        rect.setAttribute('fill', panel.fill);
        rect.setAttribute('fill-opacity', '0.42');
        rect.setAttribute('stroke', panel.stroke);
        rect.setAttribute('stroke-width', '2.5');
        rect.setAttribute('pointer-events', 'none');
        frameGroup.appendChild(rect);
    });

    const parentPath = rootSvg.querySelector(':scope > .blocklyPath');
    if (parentPath?.nextSibling) rootSvg.insertBefore(frameGroup, parentPath.nextSibling);
    else rootSvg.appendChild(frameGroup);
};

export const updateRootBlockGoldFrame = rootBlock => {
    if (!rootBlock || rootBlock.type !== 'trade_definition' || !rootBlock.workspace ||
        rootBlock.workspace.isFlyout || rootBlock.workspace.isDisposed?.() || scheduledRoots.has(rootBlock)) return;

    scheduledRoots.add(rootBlock);
    const update = () => {
        scheduledRoots.delete(rootBlock);
        if (rootBlock.workspace) renderIconicTradingPanels(rootBlock);
    };

    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(update);
    else Promise.resolve().then(update);
};
