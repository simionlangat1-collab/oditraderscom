const SVG_NS = 'http://www.w3.org/2000/svg';
const FRAME_CLASS = 'odt-root-block-gold-frame';
const FRAME_EXTENSION = 280;
const FRAME_COLOR = '#d7ad3d';
const FRAME_STROKE_WIDTH = 16;

const makeLine = () => {
    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('stroke', FRAME_COLOR);
    line.setAttribute('stroke-width', String(FRAME_STROKE_WIDTH));
    line.setAttribute('stroke-linecap', 'butt');
    line.setAttribute('fill', 'none');
    return line;
};

const getRootBlockBounds = block => {
    // Use Blockly's root block dimensions, not the SVG path's bounding box.
    // The path bounds can include the protruding connected statement contents,
    // which is what caused the visible gap between the yellow root body and rails.
    const width = Number.isFinite(block.width) ? block.width : null;
    const height = Number.isFinite(block.height) ? block.height : null;
    const dimensions = width && height ? { width, height } : block.getHeightWidth?.();

    if (
        !dimensions ||
        !Number.isFinite(dimensions.width) ||
        !Number.isFinite(dimensions.height) ||
        dimensions.width <= 0 ||
        dimensions.height <= 0
    ) {
        return null;
    }

    return { x: 0, y: 0, width: dimensions.width, height: dimensions.height };
};

const getInputOffsetY = (block, inputName, bounds) => {
    const input = block.getInput(inputName);
    const connection = input?.connection;
    if (!input) return null;

    // Blockly's input coordinates are relative to the block's SVG origin.
    // Use the rendered input row position so the divider tracks actual layout.
    const inputSvg = input.fieldRow?.find(field => field?.getSvgRoot?.())?.getSvgRoot?.();
    if (inputSvg?.getBBox) {
        const fieldBounds = inputSvg.getBBox();
        if (Number.isFinite(fieldBounds.y)) return fieldBounds.y + fieldBounds.height / 2;
    }

    if (typeof connection?.getOffsetInBlock === 'function') {
        const offset = connection.getOffsetInBlock();
        if (Number.isFinite(offset.y)) return offset.y;
    }

    return null;
};

/**
 * Draw gold rails from the actual visible edge of each root block.
 * The decoration is a child of the block SVG group, so it inherits Blockly
 * movement and zoom transforms without changing block dimensions or inputs.
 */
export const updateRootBlockGoldFrame = (block, internalRails = []) => {
    if (!block?.svgGroup_ || !block.workspace || block.workspace.isFlyout) return;

    const bounds = getRootBlockBounds(block);
    if (!bounds) return;

    let frame = block.svgGroup_.querySelector(`:scope > .${FRAME_CLASS}`);
    if (!frame) {
        frame = document.createElementNS(SVG_NS, 'g');
        frame.setAttribute('class', FRAME_CLASS);
        frame.setAttribute('pointer-events', 'none');
        frame.setAttribute('aria-hidden', 'true');
        block.svgGroup_.appendChild(frame);
    }

    while (frame.firstChild) frame.removeChild(frame.firstChild);

    const direction = block.RTL ? -1 : 1;
    const edgeX = direction === 1 ? bounds.x + bounds.width : bounds.x;
    const railX = edgeX + direction * FRAME_EXTENSION;
    const topY = bounds.y;
    const bottomY = bounds.y + bounds.height;

    const addRail = (x1, y1, x2, y2) => {
        const line = makeLine();
        line.setAttribute('x1', String(x1));
        line.setAttribute('y1', String(y1));
        line.setAttribute('x2', String(x2));
        line.setAttribute('y2', String(y2));
        frame.appendChild(line);
    };

    addRail(edgeX, topY, railX, topY);
    addRail(railX, topY, railX, bottomY);
    addRail(edgeX, bottomY, railX, bottomY);

    if (!block.isCollapsed?.()) {
        internalRails.forEach(inputName => {
            const y = getInputOffsetY(block, inputName, bounds);
            if (Number.isFinite(y) && y > topY && y < bottomY) {
                addRail(edgeX, y, railX, y);
            }
        });
    }
};
