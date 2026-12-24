const path = require('path');
const { test, expect } = require('@playwright/test');
const {
    launchExtensionContext,
    closeExtensionContext,
    openExtensionPage
} = require('./helpers/extension-context');
const { installNotebookFixture } = require('./helpers/notebooklm-fixture');

const repoRoot = path.resolve(__dirname, '../..');
const { version } = require('../../manifest.json');

let environment;

test.beforeAll(async () => {
    environment = await launchExtensionContext(repoRoot);
    await installNotebookFixture(environment.context, {
        resolveSources: ({ notebookId }) => {
            const count = Number((notebookId.match(/^motion-(\d+)/) || [])[1]);
            return count
                ? Array.from({ length: count }, (_, index) => ({
                    id: `s-${index}`,
                    token: `s-${index}`,
                    title: `Fictional source ${String(index + 1).padStart(3, '0')}`
                }))
                : null;
        }
    });
    const popup = await openExtensionPage(environment.context, environment.extensionId, 'src/popup/popup.html');
    await popup.evaluate((whatsNewSeenVersion) => chrome.runtime.sendMessage({
        type: 'SAVE_PREFERENCES',
        preferences: { welcomeOnboardingSeenVersion: 1, whatsNewSeenVersion }
    }), version);
    await popup.close();
});

test.afterAll(async () => {
    await closeExtensionContext(environment);
});

async function openNotebook(count, name, media = {}) {
    const page = await environment.context.newPage();
    await page.emulateMedia(media);
    await page.goto(`https://notebook.google.com/notebook/motion-${count}-${name}`);
    await page.waitForFunction((expected) => (
        Number(document.querySelector('#sources-plus-root')?.shadowRoot
            ?.querySelector('#sources-list')?.dataset.logicalTotal) === expected
    ), count);
    await page.evaluate(() => {
        const root = document.querySelector('#sources-plus-root').shadowRoot;
        const readRows = () => Object.fromEntries(Array.from(
            root.querySelectorAll('#sources-list :is(.source-item, .group-header, .ungrouped-header)')
        ).map((row) => {
            const rect = row.getBoundingClientRect();
            const mover = row.classList.contains('group-header') ? row.closest('.group-container') : row;
            return [
                row.dataset.sourceKey || row.dataset.groupId || 'ungrouped',
                { top: rect.top, opacity: Number(getComputedStyle(mover).opacity) }
            ];
        }));
        // Click and read in one task, so the first frame is measured whatever the load.
        window.actAndRead = (selector) => {
            const before = readRows();
            const listBefore = root.querySelector('#sources-list').scrollTop;
            root.querySelector(selector).click();
            const first = readRows();
            const layer = root.querySelector('.sp-list-exit-layer');
            const leaving = Array.from(layer?.children || []).map((row) => ({
                top: row.getBoundingClientRect().top,
                opacity: Number(getComputedStyle(row).opacity),
                keys: row.outerHTML.match(/data-(source-key|group-id)/g) || []
            }));
            const layerInert = layer ? layer.inert && getComputedStyle(layer).pointerEvents === 'none' : null;
            const scrolled = root.querySelector('#sources-list').scrollTop - listBefore;
            const durations = root.getAnimations()
                .filter((animation) => animation.effect.target.matches('.source-item, .group-container, .ungrouped-header'))
                .map((animation) => animation.effect.getComputedTiming().duration);
            return { before, first, leaving, layerInert, scrolled, durations };
        };
        window.settle = () => {
            root.getAnimations().forEach((animation) => {
                if (animation.effect.getComputedTiming().iterations !== Infinity) animation.finish();
            });
            return new Promise((resolve) => setTimeout(() => resolve({
                rows: readRows(),
                leftovers: root.querySelectorAll('.sp-list-exit-layer').length
            }), 50));
        };
    });
    return page;
}

async function addFolder(page, title) {
    await page.locator('#sp-new-group-btn').click();
    const input = page.locator('.sp-inline-group-name-input');
    await input.fill(title);
    await input.press('Enter');
    await expect(input).toHaveCount(0);
    return page.locator('.group-container', { hasText: title }).getAttribute('data-group-id');
}

function readFocus(page) {
    return page.evaluate(() => {
        const active = document.querySelector('#sources-plus-root').shadowRoot.activeElement;
        return active && {
            className: active.className,
            groupId: active.closest('.group-container')?.dataset.groupId
        };
    });
}

function expectSameTop(first, before, key) {
    expect(Math.abs(first[key].top - before[key].top), key).toBeLessThan(1);
}

test('a new folder fades in while the rows below start from where they were', async () => {
    const page = await openNotebook(8, 'add');
    await addFolder(page, 'Existing');
    await page.evaluate(() => window.settle());
    const { before, first } = await page.evaluate(() => window.actAndRead('#sp-new-group-btn'));
    const { rows: last } = await page.evaluate(() => window.settle());
    const added = Object.keys(first).find((key) => !(key in before));

    expect(first[added].opacity).toBe(0);
    expect(last[added].opacity).toBe(1);
    const moved = Object.keys(before).filter((key) => last[key].top - before[key].top > 10);
    expect(moved).toContain('ungrouped');
    expect(moved.length).toBe(9);
    Object.keys(before).forEach((key) => expectSameTop(first, before, key));
    await page.close();
});

test('rows mounted by scrolling play no entrance', async () => {
    const page = await openNotebook(300, 'scroll');
    await page.evaluate(() => window.settle());
    const result = await page.evaluate(async () => {
        const root = document.querySelector('#sources-plus-root').shadowRoot;
        const list = root.querySelector('#sources-list');
        const known = new Set(list.querySelectorAll('.source-item'));
        let mounted = 0;
        let animated = 0;
        for (let step = 0; step < 30; step += 1) {
            list.scrollTop += 120;
            await new Promise(requestAnimationFrame);
            list.querySelectorAll('.source-item').forEach((row) => {
                if (known.has(row)) return;
                known.add(row);
                mounted += 1;
                animated += row.getAnimations().filter((animation) => (
                    animation.effect.getKeyframes().some((frame) => 'opacity' in frame || 'transform' in frame)
                )).length;
            });
        }
        return { mounted, animated };
    });
    expect(result.mounted).toBeGreaterThan(20);
    expect(result.animated).toBe(0);
    await page.close();
});

test('deleting a folder fades it in place, closes the gap, and moves focus next door', async () => {
    const page = await openNotebook(8, 'delete');
    const first = await addFolder(page, 'Alpha');
    const second = await addFolder(page, 'Beta');
    await page.evaluate(() => window.settle());
    const step = await page.evaluate((id) => (
        window.actAndRead(`.group-container[data-group-id="${id}"] .sp-delete-button`)
    ), first);

    expect(step.leaving.length).toBeGreaterThan(0);
    expect(Math.abs(step.leaving[0].top - step.before[first].top)).toBeLessThan(1);
    expect(step.leaving.every((row) => row.opacity === 1 && row.keys.length === 0)).toBe(true);
    expect(step.layerInert).toBe(true);
    Object.keys(step.first).forEach((key) => expectSameTop(step.first, step.before, key));
    expect(await readFocus(page)).toEqual({ className: 'sp-caret', groupId: second });

    // Undo half way: everything continues from what is on screen.
    const undo = await page.evaluate(() => {
        const root = document.querySelector('#sources-plus-root').shadowRoot;
        root.getAnimations().forEach((animation) => {
            animation.pause();
            animation.currentTime = 40;
        });
        const ghostOpacity = Number(getComputedStyle(root.querySelector('.sp-list-exit-layer > *')).opacity);
        return { ghostOpacity, ...window.actAndRead('#sp-undo-btn') };
    });
    const header = await page.evaluate((id) => {
        const root = document.querySelector('#sources-plus-root').shadowRoot;
        const animation = root.getAnimations().find(({ effect }) => (
            effect.target.closest(`[data-group-id="${id}"]`) && 'opacity' in effect.getKeyframes()[0]
        ));
        return Number(animation.effect.getKeyframes()[0].opacity);
    }, first);
    expect(undo.ghostOpacity).toBeGreaterThan(0.1);
    expect(undo.ghostOpacity).toBeLessThan(0.95);
    expect(header).toBeCloseTo(undo.ghostOpacity, 2);
    expect(undo.leaving).toEqual([]);
    Object.keys(undo.before).forEach((key) => expectSameTop(undo.first, undo.before, key));

    const last = await page.evaluate(() => window.settle());
    expect(last.leftovers).toBe(0);
    expect(last.rows[first].opacity).toBe(1);
    expect(last.rows[first].top).toBeCloseTo(step.before[first].top, 0);
    await page.close();
});

test('reduced motion removes rows at once and fades new ones without moving', async () => {
    const page = await openNotebook(8, 'reduced', { reducedMotion: 'reduce' });
    const id = await addFolder(page, 'Alpha');
    await page.evaluate(() => window.settle());
    const removed = await page.evaluate((groupId) => (
        window.actAndRead(`.group-container[data-group-id="${groupId}"] .sp-delete-button`)
    ), id);
    expect(removed.leaving).toEqual([]);
    expect(removed.first.ungrouped.top).toBeLessThan(removed.before.ungrouped.top - 10);
    const keyframes = await page.evaluate(() => {
        const root = document.querySelector('#sources-plus-root').shadowRoot;
        root.querySelector('#sp-new-group-btn').click();
        return root.getAnimations().filter((animation) => !(animation instanceof window.CSSTransition)).map(({ effect }) => ({
            duration: effect.getComputedTiming().duration,
            transform: effect.getKeyframes().some((frame) => 'transform' in frame)
        }));
    });
    expect(keyframes.length).toBeGreaterThan(0);
    expect(keyframes.every(({ duration, transform }) => duration <= 150 && !transform)).toBe(true);
    await page.close();
});
