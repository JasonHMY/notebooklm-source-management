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

test('typing a search swaps results at once and keeps the field and caret', async () => {
    const page = await openNotebook(12, 'search');
    await page.locator('#sp-search-btn').click();
    const search = page.locator('#sp-search');
    await search.pressSequentially('source 01');
    await expect(page.locator('#sources-list .source-item')).toHaveCount(4);
    await search.press('ArrowLeft');
    await page.evaluate(() => window.settle());
    const result = await page.evaluate(async () => {
        const root = document.querySelector('#sources-plus-root').shadowRoot;
        const input = root.querySelector('#sp-search');
        input.setRangeText('0', input.selectionStart, input.selectionStart, 'end');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const caret = input.selectionStart;
        let animated = 0;
        for (let frame = 0; frame < 20; frame += 1) {
            await new Promise(requestAnimationFrame);
            animated += root.getAnimations().filter(({ effect }) => (
                effect.target.closest('#sources-list, .sp-list-exit-layer')
                && effect.getKeyframes().some((keyframe) => 'opacity' in keyframe || 'transform' in keyframe)
            )).length;
        }
        return {
            animated,
            sameField: root.activeElement === input,
            caretKept: input.selectionStart === caret,
            value: input.value,
            rows: root.querySelectorAll('#sources-list .source-item').length
        };
    });
    expect(result).toEqual({ animated: 0, sameField: true, caretKept: true, value: 'source 001', rows: 1 });
    await page.close();
});

test('a quick view shifts the rows that stay and only fades the others', async () => {
    const page = await openNotebook(8, 'filter');
    // The fixture starts unselected, so everything but these two is disabled.
    for (const index of [2, 5]) {
        await page.locator('#sources-list .source-item .sp-checkbox').nth(index).click();
    }
    await page.evaluate(() => window.settle());
    const step = await page.evaluate(() => window.actAndRead('[data-quick-view-kind="disabled"]'));
    const kept = Object.keys(step.first).filter((key) => key !== 'ungrouped');
    expect(kept).toHaveLength(6);
    kept.forEach((key) => expectSameTop(step.first, step.before, key));
    expect(step.leaving).toHaveLength(2);
    expect(step.durations.length).toBeGreaterThan(0);
    expect(Math.max(...step.durations)).toBeLessThan(300);

    await page.evaluate(() => window.settle());
    const back = await page.evaluate(() => window.actAndRead('[data-quick-view-kind="all"]'));
    kept.forEach((key) => expectSameTop(back.first, back.before, key));
    expect(Object.keys(back.first).filter((key) => (
        !kept.includes(key) && key !== 'ungrouped' && back.first[key].opacity === 0
    ))).toHaveLength(2);
    expect((await page.evaluate(() => window.settle())).leftovers).toBe(0);
    await page.close();
});

test('rows and buttons change only their surface on hover and press', async () => {
    const page = await openNotebook(8, 'hover');
    const read = (selector) => page.evaluate((target) => {
        const element = document.querySelector('#sources-plus-root').shadowRoot.querySelector(target);
        element.getAnimations().forEach((animation) => animation.finish());
        const { backgroundColor, transform, boxShadow, transitionDelay } = getComputedStyle(element);
        return { backgroundColor, transform, boxShadow, delayed: /[1-9]/.test(transitionDelay) };
    }, selector);
    const pressPoint = { '.source-item': '.source-title-text' };
    for (const selector of ['.source-item', '#sp-new-group-btn', '#sp-undo-btn', '.sp-source-actions-button', '.sp-quick-view-btn[data-quick-view-kind="disabled"]']) {
        await page.mouse.move(1, 1);
        const target = page.locator(pressPoint[selector] || selector).first();
        if (await target.isDisabled()) continue;
        const rest = await read(selector);
        await target.hover();
        const hover = await read(selector);
        await page.mouse.down();
        const press = await read(selector);
        await page.mouse.move(1, 1);
        await page.mouse.up();
        for (const state of [hover, press]) {
            expect([selector, state.transform, state.boxShadow, state.delayed])
                .toEqual([selector, 'none', rest.boxShadow, false]);
        }
        expect([selector, hover.backgroundColor === rest.backgroundColor]).toEqual([selector, false]);
        expect([selector, press.backgroundColor === hover.backgroundColor]).toEqual([selector, false]);
    }
    await page.close();
});


test('the source menu grows out of its button and leaves in two thirds of the time', async () => {
    const page = await openNotebook(8, 'menu');
    const result = await page.evaluate(async () => {
        const root = document.querySelector('#sources-plus-root').shadowRoot;
        const button = root.querySelector('.sp-source-actions-button');
        const longest = (menu) => Math.max(0, ...menu.getAnimations().map((animation) => (
            animation.effect.getComputedTiming().duration
        )));
        button.click();
        const opened = root.querySelector('.sp-source-actions-menu');
        const rect = button.getBoundingClientRect();
        const origin = getComputedStyle(opened).transformOrigin.split(' ').map(parseFloat);
        const enter = longest(opened);
        const atButton = [
            opened.offsetLeft + origin[0] - (rect.left + rect.width / 2),
            opened.offsetTop + origin[1] - (rect.top + rect.height / 2)
        ];
        opened.getAnimations().forEach((animation) => { animation.currentTime = 70; });
        const halfway = [getComputedStyle(opened).opacity, getComputedStyle(opened).transform];
        root.querySelector('.sp-source-actions-menu-item').focus();
        button.click();
        const leaving = root.querySelector('.sp-source-actions-menu');
        const exit = longest(leaving);
        const reversed = [getComputedStyle(leaving).opacity, getComputedStyle(leaving).transform];
        const focused = root.activeElement === button;
        const blocked = leaving.inert && leaving.getAttribute('aria-hidden') === 'true';
        button.click();
        const menus = root.querySelectorAll('.sp-source-actions-menu');
        const resumed = [getComputedStyle(menus[0]).opacity, getComputedStyle(menus[0]).transform];
        const count = menus.length;
        const refocused = menus[0].contains(root.activeElement);
        for (let index = 0; index < 10; index += 1) {
            button.click();
            await new Promise((resolve) => setTimeout(resolve, 30));
        }
        button.click();
        return { enter, exit, atButton, halfway, reversed, resumed, focused, blocked, count, refocused };
    });
    expect(result.enter).toBe(342);
    expect(result.exit / result.enter).toBeCloseTo(2 / 3, 1);
    result.atButton.forEach((distance) => expect(Math.abs(distance)).toBeLessThan(1.5));
    expect(Number(result.halfway[0])).toBeLessThan(1);
    expect(result.reversed).toEqual(result.halfway);
    expect(result.resumed).toEqual(result.reversed);
    expect(result).toMatchObject({ focused: true, blocked: true, count: 1, refocused: true });
    await expect(page.locator('.sp-source-actions-menu')).toHaveCount(0);
    expect((await readFocus(page)).className).toContain('sp-source-actions-button');
    await page.close();
});

test('a dialog hands focus back at once and is removed when its exit really ends', async () => {
    const page = await openNotebook(8, 'dialog');
    const opener = page.locator('#sp-settings-btn');
    await opener.click();
    await expect(page.locator('#sp-settings-modal')).toHaveClass(/visible/);
    await page.evaluate(() => window.settle());
    await page.locator('#sp-settings-modal').press('Escape');
    const leaving = await page.evaluate(() => {
        const root = document.querySelector('#sources-plus-root').shadowRoot;
        const surfaces = Array.from(root.querySelectorAll('.closing'));
        surfaces.flatMap((surface) => surface.getAnimations()).forEach((animation) => animation.pause());
        return {
            focus: root.activeElement?.id,
            inert: surfaces.map((surface) => surface.inert && getComputedStyle(surface).pointerEvents === 'none')
        };
    });
    expect(leaving).toEqual({ focus: 'sp-settings-btn', inert: [true, true] });
    await page.waitForTimeout(350);
    await expect(page.locator('.sp-folder-modal.closing')).toHaveCount(1);

    await opener.click();
    await expect(page.locator('#sp-settings-modal')).toHaveClass(/visible/);
    await expect(page.locator('.closing')).toHaveCount(0);
    const inside = () => page.evaluate(() => {
        const root = document.querySelector('#sources-plus-root').shadowRoot;
        return Boolean(root.querySelector('#sp-settings-modal')?.contains(root.activeElement));
    });
    await expect.poll(inside).toBe(true);
    await page.waitForTimeout(700);
    expect(await inside()).toBe(true);

    await page.evaluate(async () => {
        const root = document.querySelector('#sources-plus-root').shadowRoot;
        const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));
        root.querySelector('#sp-settings-modal .sp-modal-cancel').click();
        for (let index = 0; index < 10; index += 1) {
            root.querySelector('#sp-settings-btn').click();
            while (!root.querySelector('#sp-settings-modal')) await nextTask();
            if (index % 2) await new Promise((resolve) => setTimeout(resolve, index * 8));
            root.querySelector('#sp-settings-modal .sp-modal-cancel').click();
        }
    });
    await expect(page.locator('.sp-folder-modal, .sp-overlay-backdrop')).toHaveCount(0);
    expect(await page.evaluate(() => (
        document.querySelector('#sources-plus-root').shadowRoot.activeElement?.id
    ))).toBe('sp-settings-btn');
    await page.close();
});

test('the batch bar comes and goes at the bottom, counts change at once and focus returns', async () => {
    const page = await openNotebook(60, 'batch');
    const result = await page.evaluate(async () => {
        const root = document.querySelector('#sources-plus-root').shadowRoot;
        const list = root.querySelector('#sources-list');
        const toggle = root.querySelector('#sp-batch-action-btn');
        const top = (element) => element.getBoundingClientRect().top;
        const cell = () => {
            const row = list.querySelector('.source-item');
            const box = row.querySelector('input').getBoundingClientRect();
            return [box.x, box.y, box.width, box.height, row.getBoundingClientRect().height].map(Math.round);
        };
        const finish = (element) => element.getAnimations().forEach((animation) => animation.finish());
        const cellBefore = cell();
        toggle.click();
        const cellAfter = cell();
        const bar = list.querySelector('.sp-batch-action-bar');
        const start = top(bar) - list.getBoundingClientRect().bottom;
        finish(bar);
        const count = () => root.querySelector('.sp-batch-selection-count').textContent;
        root.querySelectorAll('.sp-batch-checkbox')[0].click();
        const one = [count(), root.querySelector('.sp-confirm-delete-btn').textContent];
        const place = () => JSON.stringify(list.querySelectorAll('.source-item')[1].getBoundingClientRect());
        const uncheckedPlace = place();
        root.querySelectorAll('.sp-batch-checkbox')[1].click();
        const two = [count(), root.querySelector('.sp-confirm-delete-btn').textContent];
        const checkedInPlace = place() === uncheckedPlace;

        list.scrollTop = list.scrollHeight;
        await new Promise((resolve) => setTimeout(resolve, 200));
        const rows = () => Array.from(list.querySelectorAll('.source-item'));
        const last = rows().at(-1);
        const clear = top(bar) - last.getBoundingClientRect().bottom;
        const padded = parseFloat(getComputedStyle(list).scrollPaddingBottom) >= bar.offsetHeight;

        const barTop = top(bar);
        const lastTop = top(last);
        root.querySelector('.sp-cancel-batch-btn').focus();
        root.querySelector('.sp-cancel-batch-btn').click();
        const leaving = root.querySelector('.sp-batch-action-bar');
        const exit = {
            inList: list.contains(leaving),
            jumped: Math.abs(top(leaving) - barTop),
            rowJumped: Math.abs(top(rows().at(-1)) - lastTop),
            focus: root.activeElement?.id,
            inert: leaving.inert,
            duration: Math.max(...leaving.getAnimations().map((animation) => (
                animation.effect.getComputedTiming().duration
            )))
        };
        for (let index = 0; index < 11; index += 1) {
            toggle.click();
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        toggle.click();
        return { cellBefore, cellAfter, start, one, two, checkedInPlace, clear, padded, exit };
    });
    expect(result.cellAfter).toEqual(result.cellBefore);
    expect(result.start).toBeGreaterThanOrEqual(-1);
    expect(result.one).toEqual(['1 selected', 'Delete (1)']);
    expect(result.two).toEqual(['2 selected', 'Delete (2)']);
    expect(result.checkedInPlace).toBe(true);
    expect(result.clear).toBeGreaterThanOrEqual(0);
    expect(result.padded).toBe(true);
    expect(result.exit.jumped).toBeLessThan(1);
    expect(result.exit.rowJumped).toBeLessThan(1);
    expect(result.exit).toMatchObject({ inList: false, focus: 'sp-batch-action-btn', inert: true, duration: 229 });
    await expect(page.locator('.sp-batch-action-bar, .sp-batch-exit-layer')).toHaveCount(0);
    await page.close();
});

test('selected sources hidden by a search stay counted in the batch bar', async () => {
    const page = await openNotebook(8, 'batch-hidden');
    await page.locator('#sp-batch-action-btn').click();
    await page.locator('.sp-batch-checkbox').nth(0).click();
    await page.locator('.sp-batch-checkbox').nth(1).click();
    await expect(page.locator('.sp-batch-selection-count')).toHaveText('2 selected');
    await page.locator('#sp-search-btn').click();
    await page.locator('#sp-search').fill('source 001');
    await expect(page.locator('.sp-batch-selection-count')).toHaveText('1 visible selected · 1 hidden selected');
    await page.close();
});

[null, 240].forEach((width) => test(`the search field is revealed in its final box${width ? ` at ${width}px` : ''}`, async () => {
    const page = await openNotebook(8, `search-field-${width || 'wide'}`);
    const result = await page.evaluate(async (panelWidth) => {
        const host = document.querySelector('#sources-plus-root');
        const root = host.shadowRoot;
        if (panelWidth) host.style.cssText += `;width:${panelWidth}px;min-width:0`;
        const get = (selector) => root.querySelector(selector);
        const [field, input, button, close] = [
            '.sp-search-container', '#sp-search', '#sp-search-btn', '#sp-search-close-btn'
        ].map(get);
        const box = (element) => {
            const rect = element.getBoundingClientRect();
            return [rect.left, rect.top, rect.width, rect.height].map(Math.round);
        };
        const layout = () => [field, input, button, close].map(box);
        const moving = () => field.getAnimations().map((animation) => animation.transitionProperty);
        const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
        const controlsBefore = box(get('.sp-controls'));

        button.click();
        const first = layout();
        const usable = root.activeElement === input;
        document.execCommand('insertText', false, 'source 00');
        const typed = input.value;
        const clip = getComputedStyle(field).clipPath;
        const opening = moving();
        await frame();
        await frame();
        const middle = layout();
        field.getAnimations().forEach((animation) => animation.finish());
        const last = layout();
        const panel = get('.sp-container').getBoundingClientRect();
        const inside = [field, button, close].every((element) => {
            const rect = element.getBoundingClientRect();
            return rect.left >= panel.left - 1 && rect.right <= panel.right + 1 && rect.width > 30;
        });

        close.focus();
        close.click();
        const closing = {
            moving: moving(),
            sameBox: JSON.stringify(box(field)) === JSON.stringify(last[0]),
            focus: root.activeElement?.id,
            duration: field.getAnimations()[0]?.effect.getComputedTiming().duration
        };
        for (let index = 0; index < 10; index += 1) {
            button.click();
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const state = { expanded: button.getAttribute('aria-expanded'), focus: root.activeElement?.id };
        if (state.expanded === 'true') close.click();
        await new Promise((resolve) => setTimeout(resolve, 600));
        const rest = {
            controls: box(get('.sp-controls')),
            hidden: [field, close].map((element) => getComputedStyle(element).visibility),
            classes: field.className,
            focus: root.activeElement?.id
        };
        return { first, middle, last, usable, typed, clip, opening, inside, closing, rest, controlsBefore };
    }, width);
    expect(result.usable).toBe(true);
    expect(result.typed).toBe('source 00');
    expect(result.opening).toEqual(['clip-path']);
    expect(result.clip).toContain('100%');
    expect(result.middle).toEqual(result.first);
    expect(result.last).toEqual(result.first);
    expect(result.inside).toBe(true);
    expect(result.closing).toEqual({
        moving: ['clip-path'], sameBox: true, focus: 'sp-search-btn', duration: 229
    });
    expect(result.rest).toEqual({
        controls: result.controlsBefore,
        hidden: ['hidden', 'hidden'],
        classes: expect.not.stringContaining('is-expanded'),
        focus: 'sp-search-btn'
    });
    await page.close();
}));

test('reduced motion keeps color and short fades but nothing travels or loops', async () => {
    const page = await openNotebook(12, 'still', { reducedMotion: 'reduce' });
    const folderId = await addFolder(page, 'Alpha');
    const result = await page.evaluate(async (groupId) => {
        const root = document.querySelector('#sources-plus-root').shadowRoot;
        const get = (selector) => root.querySelector(selector);
        const travels = /^(all|transform|translate|scale|rotate|width|height|min-|max-|margin|padding|top|left|right|bottom|flex|grid|clip-path|filter|border-.*width)/;
        const problems = new Set();
        const toMs = (value) => parseFloat(value) * (value.trim().endsWith('ms') ? 1 : 1000);
        const audit = (step) => {
            root.querySelectorAll('*').forEach((element) => {
                [null, '::before', '::after'].forEach((pseudo) => {
                    const style = getComputedStyle(element, pseudo);
                    if (pseudo && style.content === 'none') return;
                    const durations = style.transitionDuration.split(',').map(toMs);
                    style.transitionProperty.split(', ').forEach((property, index) => {
                        const duration = durations[index % durations.length];
                        if (duration > 150 || (duration > 0 && travels.test(property))) {
                            problems.add(`${step} ${element.className}${pseudo || ''} ${property} ${duration}`);
                        }
                    });
                });
            });
            root.getAnimations().forEach((animation) => {
                const timing = animation.effect.getComputedTiming();
                const moves = animation.effect.getKeyframes().some((frame) => (
                    Object.keys(frame).some((name) => travels.test(name))
                ));
                if (timing.iterations !== 1 || timing.duration > 150 || timing.delay > 0 || moves) {
                    problems.add(`${step} ${animation.animationName || animation.transitionProperty} ${timing.duration}`);
                }
            });
        };
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

        const spinner = document.createElement('div');
        spinner.className = 'sp-spinner';
        const loading = document.createElement('div');
        loading.className = 'loading-source';
        loading.innerHTML = '<div class="title-container"></div>';
        get('.sp-container').append(spinner, loading);
        audit('rest');

        get('.sp-source-actions-button').click();
        audit('menu open');
        get('.sp-source-actions-button').click();
        audit('menu close');

        get('#sp-search-btn').click();
        audit('search open');
        const fieldAtOnce = get('.sp-search-container').getBoundingClientRect().width > 100;
        get('#sp-search-close-btn').click();
        audit('search close');
        const fieldGone = !get('.sp-search-container').classList.contains('is-expanded');

        get('#sp-batch-action-btn').click();
        audit('batch open');
        get('.sp-cancel-batch-btn').click();
        audit('batch close');

        const folder = get(`.group-container[data-group-id="${groupId}"]`);
        const children = folder.querySelector('.group-children');
        folder.querySelector('.sp-caret').click();
        audit('folder close');
        const closedHeight = children.getBoundingClientRect().height;
        folder.querySelector('.sp-caret').click();
        audit('folder open');
        const openHeight = children.style.height;

        get('#sp-manage-tags-btn').click();
        await wait(60);
        audit('dialog open');
        get('.sp-folder-modal.visible .sp-modal-cancel')?.click();
        audit('dialog close');
        await wait(300);
        return {
            problems: Array.from(problems),
            fieldAtOnce,
            fieldGone,
            closedHeight,
            openHeight,
            leftovers: root.querySelectorAll('.closing, .sp-batch-exit-layer').length
        };
    }, folderId);
    expect(result).toEqual({
        problems: [], fieldAtOnce: true, fieldGone: true, closedHeight: 0, openHeight: 'auto', leftovers: 0
    });
    await page.close();
});

const darkPanel = '.source-panel, .panel-header { background: rgb(32, 33, 36) !important; }';
[
    ['the system scheme', `@media (prefers-color-scheme: dark) { ${darkPanel} }`, null],
    ['a class on <html>', `html.dark :is(${darkPanel.replace(' {', ') {')}`, 'documentElement'],
    ['a class on <body>', `body.dark :is(${darkPanel.replace(' {', ') {')}`, 'body'],
    ['a class on <html> with a color transition', `
        .source-panel, .panel-header { transition: background-color 300ms linear !important; }
        html.dark :is(${darkPanel.replace(' {', ') {')}`, 'documentElement']
].forEach(([name, content, target], index) => test(`the panel follows the page when ${name} changes its theme`, async () => {
    const page = await openNotebook(8, `theme-${index}`, { colorScheme: 'light' });
    await page.addStyleTag({ content });
    const read = () => page.evaluate(() => {
        const host = document.querySelector('#sources-plus-root');
        return {
            page: getComputedStyle(document.querySelector('.panel-header')).backgroundColor,
            manager: getComputedStyle(host).getPropertyValue('--sp-panel-bg').trim()
        };
    });
    // Let the start-up work end, so that nothing else can copy the color.
    await page.waitForTimeout(800);
    const colors = [];
    for (const dark of [false, true, false, true]) {
        // One signal at a time, or one of them hides that the other is not heard.
        if (target) {
            await page.evaluate(([root, on]) => document[root].classList.toggle('dark', on), [target, dark]);
        } else {
            await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
        }
        await page.waitForTimeout(700);
        const now = await read();
        expect(now.manager).toBe(now.page);
        colors.push(now.page);
    }
    expect(colors[1]).toBe('rgb(32, 33, 36)');
    expect(colors[0]).not.toBe(colors[1]);
    expect(colors.slice(2)).toEqual(colors.slice(0, 2));

    const idle = await page.evaluate(() => new Promise((resolve) => {
        let count = 0;
        const observer = new MutationObserver((records) => { count += records.length; });
        const options = { subtree: true, childList: true, attributes: true, characterData: true };
        observer.observe(document, options);
        observer.observe(document.querySelector('#sources-plus-root').shadowRoot, options);
        setTimeout(() => resolve(count), 1500);
    }));
    expect(idle).toBe(0);
    await page.close();
}));

function readOrder(page) {
    return page.evaluate(() => Array.from(
        document.querySelector('#sources-plus-root').shadowRoot
            .querySelectorAll('#sources-list :is(.source-item, .group-header, .ungrouped-header)'),
        (row) => row.dataset.sourceKey || row.dataset.groupId || 'ungrouped'
    ));
}

// Every animation the list or its exit layer still holds, playing or paused.
function countListAnimations(page) {
    return page.evaluate(() => document.querySelector('#sources-plus-root').shadowRoot.getAnimations()
        .filter((animation) => !(animation instanceof window.CSSTransition)
            && animation.effect.target.closest('#sources-list, .sp-list-exit-layer')).length);
}

async function holdListAnimations(page, time) {
    return page.evaluate((currentTime) => {
        const root = document.querySelector('#sources-plus-root').shadowRoot;
        window.held = root.getAnimations().filter(({ effect }) => (
            effect.target.closest('#sources-list, .sp-list-exit-layer')
        ));
        window.held.forEach((animation) => {
            animation.pause();
            animation.currentTime = currentTime;
        });
        return window.held.length;
    }, time);
}

async function readHandle(page, index) {
    return page.evaluate((rowIndex) => {
        const row = document.querySelector('#sources-plus-root').shadowRoot
            .querySelectorAll('#sources-list .source-item')[rowIndex];
        const handle = row.querySelector('.sp-drag-handle').getBoundingClientRect();
        return {
            key: row.dataset.sourceKey,
            x: handle.left + handle.width / 2,
            y: handle.top + handle.height / 2,
            grip: handle.top + handle.height / 2 - row.getBoundingClientRect().top
        };
    }, index);
}

test('undo while a row is held settles at once and the row lands under the pointer', async () => {
    const page = await openNotebook(9, 'undo-drag');
    await addFolder(page, 'Alpha');
    const second = await addFolder(page, 'Beta');
    await page.evaluate(() => window.settle());
    await page.evaluate((id) => window.actAndRead(`.group-container[data-group-id="${id}"] .sp-delete-button`), second);
    await page.evaluate(() => window.settle());

    const held = await readHandle(page, 4);
    await page.mouse.move(held.x, held.y);
    await page.mouse.down();
    await page.mouse.move(held.x, held.y + 10, { steps: 2 });
    await page.mouse.move(held.x, held.y - 20, { steps: 4 });
    await expect(page.locator('#sources-list')).toHaveClass(/sp-drag-active/);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(page.locator(`.group-container[data-group-id="${second}"]`)).toHaveCount(1);
    expect(await countListAnimations(page)).toBe(0);
    // Keep the mouse moving while the rows would still be sliding.
    for (let index = 0; index < 14; index += 1) {
        await page.mouse.move(held.x, held.y - 20 + (index % 2 ? 18 : -18), { steps: 2 });
        await page.waitForTimeout(30);
    }
    await page.mouse.move(held.x, held.y - 20);
    await page.waitForTimeout(500);
    const next = await page.evaluate(({ key, y }) => {
        const rows = Array.from(document.querySelector('#sources-plus-root').shadowRoot
            .querySelectorAll('#sources-list .source-item'))
            .filter((row) => row.dataset.sourceKey !== key);
        return rows.find((row) => {
            const rect = row.getBoundingClientRect();
            return (rect.top + rect.bottom) / 2 > y;
        }).dataset.sourceKey;
    }, { key: held.key, y: held.y - 20 });
    await page.mouse.up();
    await page.waitForTimeout(500);
    const order = await readOrder(page);
    expect(order[order.indexOf(held.key) + 1]).toBe(next);
    await page.close();
});

test('a row grabbed while it still slides stays under the pointer', async () => {
    const page = await openNotebook(8, 'grab-sliding');
    const folder = await addFolder(page, 'Alpha');
    await page.evaluate(() => window.settle());
    await page.evaluate((id) => window.actAndRead(`.group-container[data-group-id="${id}"] .sp-delete-button`), folder);
    expect(await holdListAnimations(page, 80)).toBeGreaterThan(0);

    const held = await readHandle(page, 2);
    await page.mouse.move(held.x, held.y);
    await page.mouse.down();
    await page.mouse.move(held.x, held.y + 8);
    await page.mouse.move(held.x, held.y + 60, { steps: 4 });
    const ghost = page.locator('.sp-drag-pointer-ghost');
    await expect(ghost).toHaveCount(1);
    const top = await ghost.evaluate((element) => element.getBoundingClientRect().top);
    expect(Math.abs(held.y + 60 - top - held.grip)).toBeLessThan(1.5);
    expect(await countListAnimations(page)).toBe(0);
    await expect(page.locator('.sp-list-exit-layer')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.close();
});

test('leaving the notebook ends the list motion that is still playing', async () => {
    const page = await openNotebook(8, 'leave');
    const folder = await addFolder(page, 'Alpha');
    await page.evaluate(() => window.settle());
    await page.evaluate((id) => window.actAndRead(`.group-container[data-group-id="${id}"] .sp-delete-button`), folder);
    expect(await holdListAnimations(page, 40)).toBeGreaterThan(0);
    await page.evaluate(() => window.__swapNotebook({
        notebookId: 'motion-5-after-leave',
        sources: Array.from({ length: 5 }, (_, index) => ({ id: `n-${index}`, token: `n-${index}`, title: `Next ${index}` }))
    }));
    await expect(page.locator('#sources-list .source-item')).toHaveCount(5);
    expect(await page.evaluate(() => window.held.filter(({ playState }) => playState !== 'idle').length)).toBe(0);
    await page.close();
});

test('closing a dialog or deleting a row leaves focus where the user has put it', async () => {
    const page = await openNotebook(8, 'focus-kept');
    const first = await addFolder(page, 'Alpha');
    const second = await addFolder(page, 'Beta');
    await page.locator('#sp-settings-btn').click();
    await expect(page.locator('#sp-settings-modal')).toHaveClass(/visible/);
    await page.evaluate(() => window.settle());
    const focus = await page.evaluate(([one, two]) => {
        const root = document.querySelector('#sources-plus-root').shadowRoot;
        const elsewhere = root.querySelector('#sp-new-group-btn');
        const remove = (id) => root.querySelector(`.group-container[data-group-id="${id}"] .sp-delete-button`).click();
        elsewhere.focus();
        root.querySelector('#sp-settings-modal .sp-modal-cancel').click();
        const afterDialog = root.activeElement?.id;
        elsewhere.focus();
        remove(one);
        const afterDelete = root.activeElement?.id;
        // The user may also be typing in the page's own field.
        const field = document.body.appendChild(document.createElement('input'));
        field.focus();
        remove(two);
        return { afterDialog, afterDelete, inPage: document.activeElement === field };
    }, [first, second]);
    expect(focus).toEqual({ afterDialog: 'sp-new-group-btn', afterDelete: 'sp-new-group-btn', inPage: true });
    await page.close();
});
