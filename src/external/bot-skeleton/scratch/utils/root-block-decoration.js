const SVG_NS = 'http://www.w3.org/2000/svg';
const FRAME_CLASS = 'odt-workspace-gold-frame';
const FRAME_EXTENSION = 280;
const FRAME_CLEARANCE = 28;
const FRAME_COLOR = '#d7ad3d';
const FRAME_STROKE_WIDTH = 16;

const scheduledWorkspaces = new WeakSet();

const makeLine = () => {
    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('stroke', FRAME_COLOR);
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
        block.svgGroup_?.querySelectorAll(`.${FRAME_CLASS}, .odt-root-block-gold-frame`).forEach(node => node.remove());
    });
};

const renderWorkspaceGoldFrame = workspace => {
    if (!workspace || workspace.isFlyout || workspace.isDisposed?.()) return;

    const tradeBlock = workspace.getTopBlocks(false).find(block => block.type === 'trade_definition');
    const purchaseBlock = workspace.getTopBlocks(false).find(block => block.type === 'before_purchase');
    const canvas = workspace.getCanvas?.();
    if (!tradeBlock || !purchaseBlock || !canvas) return;

    const trade = getBlockBounds(tradeBlock);
    const purchase = getBlockBounds(purchaseBlock);
    if (!trade || !purchase) return;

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

    // One shared right rail joins both sections; there is no separate,
    // floating frame for each root block and no unconnected purple gap.
    addRail(anchorX, top, railX, top);
    addRail(railX, top, railX, bottom);
    addRail(anchorX, bottom, railX, bottom);

    // Keep the two original section boundaries visible while sharing the
    // same continuous outer rail.
    if (trade.bottom < purchase.top) {
        const separatorY = (trade.bottom + purchase.top) / 2;
        addRail(anchorX, separatorY, railX, separatorY);
    } else if (purchase.bottom < trade.top) {
        const separatorY = (purchase.bottom + trade.top) / 2;
        addRail(anchorX, separatorY, railX, separatorY);
    }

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
        renderWorkspaceGoldFrame(workspace);
    };

    // Render after Blockly finishes laying out the changed blocks.
    if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(update);
    } else {
        Promise.resolve().then(update);
    }
};
