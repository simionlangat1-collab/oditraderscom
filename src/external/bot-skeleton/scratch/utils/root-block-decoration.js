const SVG_NS = 'http://www.w3.org/2000/svg';
const PANEL_FRAME_CLASS = 'odt-trading-panel-frames';
const scheduledWorkspaces = new WeakSet();

const TRADING_PANEL_GROUPS = [
    {
        className: 'odt-trading-panel-parameters',
        types: [
            'trade_definition_market',
            'trade_definition_tradetype',
            'trade_definition_contracttype',
            'trade_definition_candleinterval',
        ],
        fill: '#DDF7F4',
        stroke: '#20AFA5',
    },
    {
        className: 'odt-trading-panel-restart',
        types: [
            'trade_definition_restartbuysell',
            'trade_definition_restartonerror',
        ],
        fill: '#DDF7F4',
        stroke: '#20AFA5',
    },
    {
        className: 'odt-trading-panel-trade-options',
        types: [
            'trade_definition_targetprofit',
            'trade_definition_stoploss',
            'trade_definition_martingale',
            'trade_definition_entrypoint',
            'trade_definition_tradeoptions',
        ],
        fill: '#DCEFFC',
        stroke: '#3986BD',
    },
];

const getBlockBounds = block => {
    if (!block?.workspace) return null;
    const position = block.getRelativeToSurfaceXY();
    const dimensions = block.getHeightWidth();
    if (
        !position ||
        !dimensions ||
        !Number.isFinite(position.x) ||
        !Number.isFinite(position.y) ||
        !Number.isFinite(dimensions.width) ||
        !Number.isFinite(dimensions.height) ||
        dimensions.width <= 0 ||
        dimensions.height <= 0
    ) {
        return null;
    }

    const rtl = !!block.workspace.RTL;
    return {
        left: rtl ? position.x - dimensions.width : position.x,
        right: rtl ? position.x : position.x + dimensions.width,
        top: position.y,
        bottom: position.y + dimensions.height,
    };
};

const renderTradingPanelFrames = workspace => {
    const canvas = workspace.getCanvas?.();
    if (!canvas) return;

    let frame = canvas.querySelector(`:scope > .${PANEL_FRAME_CLASS}`);
    if (!frame) {
        frame = document.createElementNS(SVG_NS, 'g');
        frame.setAttribute('class', PANEL_FRAME_CLASS);
        frame.setAttribute('pointer-events', 'none');
        frame.setAttribute('aria-hidden', 'true');
        canvas.insertBefore(frame, canvas.firstChild);
    }
    while (frame.firstChild) frame.removeChild(frame.firstChild);

    const blocks = workspace.getAllBlocks(false);
    TRADING_PANEL_GROUPS.forEach(panel => {
        const bounds = blocks
            .filter(block => panel.types.includes(block.type))
            .map(getBlockBounds)
            .filter(Boolean);
        if (!bounds.length) return;

        const padding = 12;
        const left = Math.min(...bounds.map(item => item.left)) - padding;
        const top = Math.min(...bounds.map(item => item.top)) - padding;
        const right = Math.max(...bounds.map(item => item.right)) + padding;
        const bottom = Math.max(...bounds.map(item => item.bottom)) + padding;

        const rect = document.createElementNS(SVG_NS, 'rect');
        rect.setAttribute('x', String(left));
        rect.setAttribute('y', String(top));
        rect.setAttribute('width', String(right - left));
        rect.setAttribute('height', String(bottom - top));
        rect.setAttribute('rx', '12');
        rect.setAttribute('ry', '12');
        rect.setAttribute('fill', panel.fill);
        rect.setAttribute('fill-opacity', '0.22');
        rect.setAttribute('stroke', panel.stroke);
        rect.setAttribute('stroke-width', '3');
        rect.setAttribute('pointer-events', 'none');
        frame.appendChild(rect);
    });
};

const renderTradingPanels = workspace => {
    if (!workspace || workspace.isFlyout || workspace.isDisposed?.()) return;

    // Tag only the existing trading-panel blocks so CSS can apply the
    // screenshot palette to their visible surfaces. No Blockly state changes.
    workspace.getAllBlocks(false).forEach(block => {
        const svgRoot = block.getSvgRoot?.();
        if (!svgRoot) return;

        TRADING_PANEL_GROUPS.forEach(panel => {
            svgRoot.classList.remove(panel.className);
        });

        const panel = TRADING_PANEL_GROUPS.find(item => item.types.includes(block.type));
        if (panel) svgRoot.classList.add(panel.className);
    });

    renderTradingPanelFrames(workspace);
};

export const updateRootBlockGoldFrame = workspaceOrBlock => {
    const workspace = typeof workspaceOrBlock?.getAllBlocks === 'function'
        ? workspaceOrBlock
        : workspaceOrBlock?.workspace;
    if (!workspace || workspace.isFlyout || scheduledWorkspaces.has(workspace)) return;

    scheduledWorkspaces.add(workspace);
    const update = () => {
        scheduledWorkspaces.delete(workspace);
        renderTradingPanels(workspace);
    };

    if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(update);
    } else {
        Promise.resolve().then(update);
    }
};
