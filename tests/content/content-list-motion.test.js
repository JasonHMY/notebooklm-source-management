const { springAt, buildSpringFrames } = require('../../src/content/content-list-motion.js');
const createContentListMotion = require('../../src/content/content-list-motion.js');

const omega = (2 * Math.PI * 1000) / 254.6;

describe('content list motion', () => {
    it('moves monotonically from the old position to rest without overshoot', () => {
        const frames = buildSpringFrames({ offset: -120, velocity: 0, omega });
        expect(frames[0]).toBe(-120);
        expect(frames[frames.length - 1]).toBe(0);
        frames.slice(1).forEach((value, index) => {
            expect(value).toBeGreaterThanOrEqual(frames[index]);
            expect(value).toBeLessThanOrEqual(0);
        });
        const duration = (frames.length - 1) * (1000 / 60);
        expect(duration).toBeGreaterThan(280);
        expect(duration).toBeLessThan(420);
    });

    it('continues with the current velocity when it is redirected', () => {
        const running = { offset: 100, velocity: 0, omega };
        const now = springAt(running, 60);
        const redirected = { offset: now.offset + 40, velocity: now.velocity, omega };
        const step = springAt(redirected, 1);
        const measuredVelocity = (step.offset - redirected.offset) / 0.001;
        expect(now.velocity).toBeLessThan(0);
        expect(Math.abs(measuredVelocity - now.velocity) / Math.abs(now.velocity)).toBeLessThan(0.1);
    });

    it('does nothing for a render nobody asked to animate', () => {
        const list = { animate: jest.fn(), querySelectorAll: jest.fn(), getBoundingClientRect: jest.fn() };
        const motion = createContentListMotion({ now: () => 0 });
        const before = motion.capture(list);
        expect(before).toBeNull();
        motion.commit(list, before);
        expect(list.getBoundingClientRect).not.toHaveBeenCalled();
        expect(list.querySelectorAll).not.toHaveBeenCalled();
    });

    it('uses a request for one render only', () => {
        const list = {
            animate: jest.fn(),
            querySelectorAll: () => [],
            getBoundingClientRect: () => ({ top: 0, bottom: 100 })
        };
        const motion = createContentListMotion({ now: () => 0 });
        motion.request('quick');
        expect(motion.capture(list).kind).toBe('quick');
        expect(motion.capture(list)).toBeNull();
    });
});
