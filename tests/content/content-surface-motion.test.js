const createContentSurfaceMotion = require('../../src/content/content-surface-motion.js');

function createSurface(animations) {
    const style = {};
    const element = {
        style: { setProperty: (name, value) => { style[name] = value; } },
        classList: { add: jest.fn() },
        setAttribute: jest.fn(),
        removeAttribute: jest.fn(),
        getAnimations: () => animations,
        parentNode: { removeChild: jest.fn(() => { element.parentNode = null; }) },
        startStyle: style
    };
    return element;
}

function createAnimation() {
    let finish;
    const finished = new Promise((resolve) => { finish = resolve; });
    return { finished, finish };
}

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

describe('content-surface-motion', () => {
    beforeEach(() => {
        global.getComputedStyle = () => ({ opacity: '0.4', transform: 'matrix(1, 0, 0, 1, 0, 3)' });
    });

    afterEach(() => {
        delete global.getComputedStyle;
    });

    it('keeps the surfaces until every exit animation has ended', async () => {
        const [first, second] = [createAnimation(), createAnimation()];
        const dialog = createSurface([first]);
        const backdrop = createSurface([second]);
        createContentSurfaceMotion().leave('dialog', [dialog, backdrop]);

        expect(dialog.inert).toBe(true);
        expect(dialog.startStyle['--sp-from-opacity']).toBe('0.4');
        first.finish();
        await nextTurn();
        expect(dialog.parentNode).not.toBeNull();
        second.finish();
        await nextTurn();
        expect([dialog.parentNode, backdrop.parentNode]).toEqual([null, null]);
    });

    it('removes a surface at once when nothing animates', () => {
        const dialog = createSurface([]);
        createContentSurfaceMotion().leave('dialog', [dialog]);
        expect(dialog.parentNode).toBeNull();
    });

    it('hands the current look over on reopen and voids the old callback', async () => {
        const [oldExit, newExit] = [createAnimation(), createAnimation()];
        const [oldDialog, newDialog] = [createSurface([oldExit]), createSurface([newExit])];
        const motion = createContentSurfaceMotion();
        motion.leave('dialog', [oldDialog]);

        const [state] = motion.resume('dialog');
        expect(motion.toStartStyle(state))
            .toBe('--sp-from-opacity:0.4;--sp-from-transform:matrix(1, 0, 0, 1, 0, 3);');
        expect(oldDialog.parentNode).toBeNull();
        expect(motion.resume('dialog')).toBeNull();

        motion.leave('dialog', [newDialog]);
        oldExit.finish();
        await nextTurn();
        expect(newDialog.parentNode).not.toBeNull();
        newExit.finish();
        await nextTurn();
        expect(newDialog.parentNode).toBeNull();
    });
});
