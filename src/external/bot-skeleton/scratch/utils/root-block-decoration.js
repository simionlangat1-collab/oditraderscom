const SVG_NS = 'http://www.w3.org/2000/svg';
const FRAME_CLASS = 'odt-root-block-gold-frame';
const FRAME_EXTENSION = 280;
const FRAME_COLOR = '#d7ad3d';

const makeLine = () => {
    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('stroke', FRAME_COLOR);
    line.setAttribute('stroke-width', '5');
    line.setAttribute('stroke-linecap', 'round');
    line.setAttribute('fill', 'none');
    return line;
};

const getInputOffsetY = (block, inputName) => {
    const connection = block.getInput(inputName)?.connection;
    if (!connection) return null;

    if (typeof connection.getOffsetInBlock === 'function') {
        return connection.getOffsetInBlock().y;
    }

    const blockPosition = block.getRelativeToSurfaceXY();
    return Number.isFinite(connection.y) ? connection.y - blockPosition.y : null;
};

/**
 * Draws the gold rails beside a root Blockly block.
 * The decoration lives inside the block's own SVG group, so Blockly's
 * transforms automatically keep it aligned during movement and zoom.
 */
export const updateRootBlockGoldFrame = (block, internalRails = []) => {
    if (!block?.svgGroup_ || !block.workspace || block.workspace.isFlyout) return;

    const dimensions = block.getHeightWidth();
    if (!dimensions || !Number.isFinite(dimensions.width) || !Number.isFinite(dimensions.height)) return;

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
    const edgeX = direction * dimensions.width;
    const railX = direction * (dimensions.width + FRAME_EXTENSION);
    const bottomY = dimensions.height;

    const addRail = (x1, y1, x2, y2) => {
        const line = makeLine();
        line.setAttribute('x1', String(x1));
        line.setAttribute('y1', String(y1));
        line.setAttribute('x2', String(x2));
        line.setAttribute('y2', String(y2));
        frame.appendChild(line);
    };

    addRail(edgeX, 0, railX, 0);
    addRail(railX, 0, railX, bottomY);
    addRail(edgeX, bottomY, railX, bottomY);

    internalRails.forEach(inputName => {
        if (block.isCollapsed?.()) return;
        const y = getInputOffsetY(block, inputName);
        if (Number.isFinite(y) && y > 0 && y < bottomY) {
            addRail(edgeX, y, railX, y);
        }
    });
};
