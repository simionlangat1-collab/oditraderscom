const SVG_NS = 'http://www.w3.org/2000/svg';
const FRAME_CLASS = 'odt-workspace-neon-frame';
const FRAME_EXTENSION = 280;
const FRAME_CLEARANCE = 28;
const FRAME_GRADIENT_ID = 'odt-neon-gradient-stroke';
const FRAME_STROKE_WIDTH = 16;
const GRADIENT_BLOCK_TYPES = new Set([
    'trade_definition',
    'trade_definition_market',
    'trade_definition_tradetype',
    'trade_definition_contracttype',
    'trade_definition_candleinterval',
    'trade_definition_restartbuysell',
    'trade_definition_restartonerror',
    'trade_definition_targetprofit',
    'trade_definition_stoploss',
    'trade_definition_martingale',
    'trade_definition_entrypoint',
]);
const GRADIENT_BLOCK_CLASS = 'odt-neon-gradient-frame';

const scheduledWorkspaces = new WeakSet();

const ensureNeonGradient = workspace => {
    const svg = workspace.getCanvas?.()?.ownerSVGElement;
    if (!svg) return;

    let defs = svg.querySelector('defs');
    if (!defs) {
        defs = document.createElementNS(SVG_NS, 'defs');
        svg.insertBefore(defs, svg.firstChild);
    }

    if (defs.querySelector('#' + FRAME_GRADIENT_ID)) return;

    const gradient = document.createElementNS(SVG_NS, 'linearGradient');
    gradient.setAttribute('id', FRAME_GRADIENT_ID);
    gradient.setAttribute('x1', '0%');
    gradient.setAttribute('y1', '0%');
    gradient.setAttribute('x2', '100%');
    gradient.setAttribute('y2', '100%');

    [['0%', '#245BFF'], ['32%', '#00DFFF'], ['68%', '#8B35FF'], ['88%', '#D94CFF'], ['100%', '#FFFFFF']].forEach(([offset, color]) => {
        const stop = document.createElementNS(SVG_NS, 'stop');
        stop.setAttribute('offset', offset);
        stop.setAttribute('stop-color', color);
        gradient.appendChild(stop);
    });

    defs.appendChild(gradient);
};

const decorateMarkedBlocks = workspace => {
    workspace.getAllBlocks(false).forEach(block => {
        if (!block.svgGroup_) return;
        if (GRADIENT_BLOCK_TYPES.has(block.type)) {
            block.svgGroup_.classList.add(GRADIENT_BLOCK_CLASS);
        } else {
            block.svgGroup_.classList.remove(GRADIENT_BLOCK_CLASS);
        }
    });
};

const makeLine = () => {
    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('stroke', 'url(#' + FRAME_GRADIENT_ID + ')');
    line.setAttribute('stroke-width', String(FRAME_STROKE_WIDTH));
    line.setAttribute('stroke-linecap', 'square');
    line.setAttribute('fill', 'none');
    return line;
};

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
    const left = rtl ? position.x - dimensions.width : position.x;
    const right = rtl ? position.x : position.x + dimensions.width;

    return {
        left,
        right,
        top: position.y,
        bottom: position.y + dimensions.height,
        width: dimensions.width,
        height: dimensions.height,
    };
};

const getInputOffsetY = (block, inputName) => {
    const connection = block.getInput(inputName)?.connection;
    if (!connection || typeof connection.getOffsetInBlock !== 'function') return null;

    const offset = connection.getOffsetInBlock();
    return Number.isFinite(offset?.y) ? offset.y : null;
};

const getSafeRailX = (workspace, anchorX, top, bottom) => {
    const direction = workspace.RTL ? -1 : 1;
    let availableDistance = FRAME_EXTENSION;

    workspace.getTopBlocks(false).forEach(otherBlock => {
        if (otherBlock.type === 'trade_definition' || otherBlock.type === 'before_purchase') return;

        const bounds = getBlockBounds(otherBlock);
        if (!bounds || bounds.bottom <= top || bounds.top >= bottom) return;

        const distance = direction === 1 ? bounds.left - anchorX : anchorX - bounds.right;
        if (distance > 0) {
            availableDistance = Math.min(availableDistance, distance - FRAME_CLEARANCE);
        }
    });

    // Never let the decorative rail touch or overlap the neighbouring root blocks.
    return anchorX + direction * Math.max(0, availableDistance);
};

const removeOldBlockFrames = workspace => {
    workspace.getAllBlocks(false).forEach(block => {
        block.svgGroup_?.querySelectorAll(`.${FRAME_CLASS}, .odt-root-block-neon-frame`).forEach(node => node.remove());
    });
};


const TRADING_PANEL_GROUPS = [
    {
        types: [
            'trade_definition_market',
            'trade_definition_tradetype',
            'trade_definition_contracttype',
            'trade_definition_candleinterval',
        ],
        fill: '#DDF7F4',
        stroke: '#20B5A7',
    },
    {
        types: [
            'trade_definition_restartbuysell',
            'trade_definition_restartonerror',
        ],
        fill: '#DDF7F4',
        stroke: '#20B5A7',
    },
    {
        types: [
            'trade_definition_targetprofit',
            'trade_definition_stoploss',
            'trade_definition_martingale',
            'trade_definition_entrypoint',
            'trade_definition_tradeoptions',
        ],
        fill: '#A9D8F5',
        stroke: '#3986BD',
    },
];

const renderTradingPanelFrames = (workspace, frame) => {
    const blocks = workspace.getAllBlocks(false);
    TRADING_PANEL_GROUPS.forEach(panel => {
        const bounds = blocks
            .filter(block => panel.types.includes(block.type))
            .map(getBlockBounds)
            .filter(Boolean);
        if (!bounds.length) return;

        const padding = 14;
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
        rect.setAttribute('fill-opacity', '0.42');
        rect.setAttribute('stroke', panel.stroke);
        rect.setAttribute('stroke-width', '5');
        rect.setAttribute('pointer-events', 'none');
        frame.appendChild(rect);
    });
};

const renderWorkspaceNeonFrame = workspace => {
    if (!workspace || workspace.isFlyout || workspace.isDisposed?.()) return;

    const tradeBlock = workspace.getTopBlocks(false).find(block => block.type === 'trade_definition');
    const purchaseBlock = workspace.getTopBlocks(false).find(block => block.type === 'before_purchase');
    const canvas = workspace.getCanvas?.();
    if (!tradeBlock || !purchaseBlock || !canvas) return;

    const trade = getBlockBounds(tradeBlock);
    const purchase = getBlockBounds(purchaseBlock);
    if (!trade || !purchase) return;

    ensureNeonGradient(workspace);
    decorateMarkedBlocks(workspace);
    removeOldBlockFrames(workspace);

    let frame = canvas.querySelector(`:scope > .${FRAME_CLASS}`);
    if (!frame) {
        frame = document.createElementNS(SVG_NS, 'g');
        frame.setAttribute('class', FRAME_CLASS);
        frame.setAttribute('pointer-events', 'none');
        frame.setAttribute('aria-hidden', 'true');
        // Keep the decoration behind Blockly blocks so the original yellow
        // root-block edges remain visually intact and the rails meet them cleanly.
        canvas.insertBefore(frame, canvas.firstChild);
    }
    while (frame.firstChild) frame.removeChild(frame.firstChild);
    renderTradingPanelFrames(workspace, frame);

    const direction = workspace.RTL ? -1 : 1;
    const tradeAnchor = workspace.RTL ? trade.left : trade.right;
    const purchaseAnchor = workspace.RTL ? purchase.left : purchase.right;
    const anchorX = direction === 1
        ? Math.max(tradeAnchor, purchaseAnchor)
        : Math.min(tradeAnchor, purchaseAnchor);

    const top = Math.min(trade.top, purchase.top);
    const bottom = Math.max(trade.bottom, purchase.bottom);
    const railX = getSafeRailX(workspace, anchorX, top, bottom);

    const addRail = (x1, y1, x2, y2) => {
        const line = makeLine();
        line.setAttribute('x1', String(x1));
        line.setAttribute('y1', String(y1));
        line.setAttribute('x2', String(x2));
        line.setAttribute('y2', String(y2));
        frame.appendChild(line);
    };

    // Extend horizontal rails beneath the neon root-block edge by
    // half their stroke width. Since the frame sits behind Blockly blocks,
    // the block fill masks the overlap and the visible neon-green edges meet flush.
    const jointOverlap = FRAME_STROKE_WIDTH / 2;
    const tradeJointX = tradeAnchor - direction * jointOverlap;
    const purchaseJointX = purchaseAnchor - direction * jointOverlap;

    addRail(tradeJointX, trade.top, railX, trade.top);
    addRail(tradeJointX, trade.bottom, railX, trade.bottom);
    addRail(purchaseJointX, purchase.top, railX, purchase.top);
    addRail(purchaseJointX, purchase.bottom, railX, purchase.bottom);
    addRail(railX, top, railX, bottom);

    if (!tradeBlock.isCollapsed?.()) {
        ['RISK_PARAMETERS', 'SUBMARKET'].forEach(inputName => {
            const y = trade.top + getInputOffsetY(tradeBlock, inputName);
            if (Number.isFinite(y) && y > trade.top && y < trade.bottom) {
                addRail(tradeAnchor, y, railX, y);
            }
        });
    }
};

export const updateRootBlockGoldFrame = block => {
    const workspace = block?.workspace;
    if (!workspace || workspace.isFlyout || scheduledWorkspaces.has(workspace)) return;

    scheduledWorkspaces.add(workspace);
    const update = () => {
        scheduledWorkspaces.delete(workspace);
        renderWorkspaceNeonFrame(workspace);
    };

    // Render after Blockly finishes laying out the changed blocks.
    if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(update);
    } else {
        Promise.resolve().then(update);
    }
};
