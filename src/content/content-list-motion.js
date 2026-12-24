(function () {
    'use strict';

    // Critically damped springs. The perceptual durations are the design-system
    // values with its one-time desktop factor applied; settling takes ~1.35x longer.
    const DESKTOP_SCALE = 0.67;
    const MOVE_MS = { standard: 380 * DESKTOP_SCALE, quick: 270 * DESKTOP_SCALE };
    const FADE_MS = 200 * DESKTOP_SCALE;
    const EXIT_FADE_MS = FADE_MS * 0.67;
    const REDUCED_FADE_MS = 150;
    const FADE_EASING = 'cubic-bezier(0.42, 0, 0.58, 1)';
    const REST_PX = 0.3;
    const FRAME_MS = 1000 / 60;
    // One row of slack, so a row that starts just past the edge slides in instead
    // of appearing while its neighbour still covers the same place.
    const EDGE_SLACK_PX = 48;
    const ROW_SELECTOR = [
        '.source-item[data-source-key]',
        '.group-header[data-group-id]',
        '.sp-empty-list-item',
        '.ungrouped-header',
        '.sp-contextual-empty-list-item'
    ].join(',');

    function springAt(move, ms) {
        const t = Math.max(0, ms) / 1000;
        const slope = move.velocity + move.omega * move.offset;
        const decay = Math.exp(-move.omega * t);
        return {
            offset: (move.offset + slope * t) * decay,
            velocity: (slope - move.omega * (move.offset + slope * t)) * decay
        };
    }

    function buildSpringFrames(move) {
        const offsets = [move.offset];
        for (let ms = FRAME_MS; ms < 1000; ms += FRAME_MS) {
            const { offset, velocity } = springAt(move, ms);
            if (Math.abs(offset) < REST_PX && Math.abs(velocity) < REST_PX * 60) break;
            offsets.push(offset);
        }
        offsets.push(0);
        return offsets;
    }

    /**
     * createContentListMotion(deps) — 来源列表增删、筛选、撤销时的让位与淡入淡出。
     * 只在调用方先 request() 过的那一次 render 生效；滚动、搜索输入、后台同步和拖动落点不会触发。
     *
     * @param {Object} [deps] 可选 isReducedMotion、now，供测试注入。
     * @returns {{ request, capture, commit, finish }}
     *   request(kind) 记下下一次 render 用 'standard' 还是 'quick'；capture(list) 在 patch 前量可见行；
     *   commit(list, before) 在 patch 后启动动画；finish() 立即到位并清掉残留（拖动开始、关闭面板时用）。
     */
    function createContentListMotion(deps = {}) {
        const isReducedMotion = deps.isReducedMotion || (() => Boolean(
            typeof globalThis.matchMedia === 'function'
            && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches
        ));
        const now = deps.now || (() => performance.now());
        const moves = new Map();
        const fades = new Map();
        const ghosts = new Map();
        let requestedKind = null;
        let ghostLayer = null;

        function request(kind) {
            requestedKind = kind === 'quick' ? 'quick' : 'standard';
        }

        function getRowKey(row) {
            if (row.dataset.sourceKey) return `source:${row.dataset.sourceKey}`;
            if (row.dataset.groupId) return `group:${row.dataset.groupId}`;
            if (row.classList.contains('ungrouped-header')) return 'ungrouped';
            const folder = row.closest('.group-container');
            return folder ? `folder-empty:${folder.dataset.groupId}` : 'empty';
        }

        // A folder moves as one block; its header only tells where the block is.
        function getMover(row) {
            return row.classList.contains('group-header')
                ? row.closest('.group-container') || row
                : row;
        }

        function measureVisibleRows(list) {
            const bounds = list.getBoundingClientRect();
            const rows = [];
            for (const row of list.querySelectorAll(ROW_SELECTOR)) {
                if (row.closest('.group-children.collapsed')) continue;
                const rect = row.getBoundingClientRect();
                if (rect.bottom <= bounds.top - EDGE_SLACK_PX || !(rect.height > 0)) continue;
                if (rect.top >= bounds.bottom + EDGE_SLACK_PX) break;
                rows.push({ row, key: getRowKey(row), rect });
            }
            return rows;
        }

        function getVelocity(row, list, time) {
            let velocity = 0;
            for (let node = getMover(row); node && node !== list; node = node.parentElement) {
                const move = moves.get(node);
                if (move) velocity += springAt(move, time - move.startedAt).velocity;
            }
            return velocity;
        }

        function getOpacity(element) {
            return Number(globalThis.getComputedStyle(element).opacity) || 0;
        }

        function getFadedOpacity(row) {
            const faded = [row, getMover(row)].find((element) => fades.has(element));
            return faded ? getOpacity(faded) : 1;
        }

        function capture(list) {
            const kind = requestedKind;
            requestedKind = null;
            // Drag geometry needs rows at rest, also when undo renders mid-drag.
            if (list?.classList?.contains('sp-drag-active')) {
                finish();
                return null;
            }
            if (!kind || typeof list?.animate !== 'function') return null;
            const time = now();
            const rows = new Map();
            measureVisibleRows(list).forEach(({ row, key, rect }) => {
                rows.set(key, {
                    row,
                    rect,
                    velocity: getVelocity(row, list, time),
                    opacity: getFadedOpacity(row)
                });
            });
            ghosts.forEach(({ element }, key) => {
                if (rows.has(key)) return;
                rows.set(key, {
                    row: null,
                    rect: element.getBoundingClientRect(),
                    velocity: 0,
                    opacity: getOpacity(element)
                });
            });
            return { kind, rows };
        }

        function track(records, element, animation, record = {}) {
            records.set(element, { ...record, animation });
            animation.onfinish = () => {
                if (records.get(element)?.animation === animation) records.delete(element);
            };
        }

        function startMove(element, offset, velocity, kind) {
            const move = { offset, velocity, omega: (2 * Math.PI * 1000) / MOVE_MS[kind] };
            const frames = buildSpringFrames(move);
            track(moves, element, element.animate(
                frames.map((y) => ({ transform: `translateY(${y}px)` })),
                { duration: (frames.length - 1) * FRAME_MS }
            ), { ...move, startedAt: now() });
        }

        function startFadeIn(element, fromOpacity, delay, duration) {
            track(fades, element, element.animate(
                [{ opacity: fromOpacity }, {}],
                { duration, delay, easing: FADE_EASING, fill: 'backwards' }
            ));
        }

        function removeGhost(key) {
            const ghost = ghosts.get(key);
            if (!ghost) return;
            ghosts.delete(key);
            ghost.animation.onfinish = null;
            ghost.animation.cancel();
            ghost.element.remove();
            if (ghosts.size === 0) {
                ghostLayer?.remove();
                ghostLayer = null;
            }
        }

        function mountGhostLayer(list) {
            const container = list.parentElement;
            if (!container) return null;
            if (!ghostLayer) {
                ghostLayer = list.ownerDocument.createElement('div');
                ghostLayer.className = 'sp-list-exit-layer';
                ghostLayer.setAttribute('aria-hidden', 'true');
                ghostLayer.inert = true;
            }
            const outer = container.getBoundingClientRect();
            const inner = list.getBoundingClientRect();
            ghostLayer.style.left = `${inner.left - outer.left - container.clientLeft}px`;
            ghostLayer.style.top = `${inner.top - outer.top - container.clientTop}px`;
            ghostLayer.style.width = `${list.clientWidth}px`;
            ghostLayer.style.height = `${inner.height}px`;
            if (ghostLayer.parentElement !== container) container.appendChild(ghostLayer);
            return inner;
        }

        // The row has already left the list, so its own node can fade out. Without
        // its keys nothing can find, click or drag it any more.
        function startGhost(key, before, listRect) {
            const element = before.row;
            element.getAnimations().forEach((animation) => animation.cancel());
            [element, ...element.querySelectorAll('*')].forEach((node) => {
                ['id', 'data-source-key', 'data-group-id', 'aria-describedby'].forEach((name) => {
                    node.removeAttribute(name);
                });
            });
            Object.assign(element.style, {
                position: 'absolute',
                left: `${before.rect.left - listRect.left}px`,
                top: `${before.rect.top - listRect.top}px`,
                width: `${before.rect.width}px`,
                height: `${before.rect.height}px`,
                margin: '0',
                boxSizing: 'border-box'
            });
            ghostLayer.appendChild(element);
            const animation = element.animate(
                [{ opacity: Math.min(getOpacity(element), before.opacity) }, { opacity: 0 }],
                { duration: EXIT_FADE_MS, easing: FADE_EASING, fill: 'forwards' }
            );
            ghosts.set(key, { element, animation });
            animation.onfinish = () => removeGhost(key);
        }

        function clearRunning() {
            [moves, fades].forEach((records) => {
                records.forEach(({ animation }) => {
                    animation.onfinish = null;
                    animation.cancel();
                });
                records.clear();
            });
        }

        function commit(list, before) {
            if (!before) return;
            const reduced = isReducedMotion();
            clearRunning();
            const after = measureVisibleRows(list);
            const present = new Set(
                Array.from(list.querySelectorAll(ROW_SELECTOR), getRowKey)
            );
            present.forEach(removeGhost);

            const leaving = reduced ? [] : Array.from(before.rows).filter(([key, item]) => (
                !present.has(key) && item.row && key !== 'empty' && !list.contains(item.row)
            ));
            if (leaving.length > 0) {
                const listRect = mountGhostLayer(list);
                if (listRect) leaving.forEach(([key, item]) => startGhost(key, item, listRect));
            }

            const shifts = new Map();
            const entering = [];
            after.forEach(({ row, key, rect }) => {
                const mover = getMover(row);
                const previous = before.rows.get(key);
                if (!previous) {
                    // A restored folder can hold rows that were on screen all along;
                    // only its own header is new then.
                    const holdsKnownRow = mover !== row && Array.from(
                        mover.querySelectorAll(ROW_SELECTOR)
                    ).some((inner) => before.rows.has(getRowKey(inner)));
                    entering.push({ element: holdsKnownRow ? row : mover, from: 0 });
                    return;
                }
                if (previous.opacity < 1) entering.push({ element: row, from: previous.opacity });
                shifts.set(mover, {
                    offset: previous.rect.top - rect.top,
                    velocity: previous.velocity
                });
            });

            if (!reduced) {
                shifts.forEach((shift, mover) => {
                    let parent = mover.parentElement;
                    while (parent && parent !== list && !shifts.has(parent)) parent = parent.parentElement;
                    const inherited = shifts.get(parent) || { offset: 0, velocity: 0 };
                    const offset = shift.offset - inherited.offset;
                    const velocity = shift.velocity - inherited.velocity;
                    if (Math.abs(offset) < REST_PX && Math.abs(velocity) < REST_PX * 60) return;
                    startMove(mover, offset, velocity, before.kind);
                });
            }
            const fading = new Set(entering.map(({ element }) => element));
            entering.forEach(({ element, from }) => {
                // A new folder already brings its rows along.
                for (let parent = element.parentElement; parent && parent !== list; parent = parent.parentElement) {
                    if (fading.has(parent)) return;
                }
                const delay = from === 0 && leaving.length > 0 ? EXIT_FADE_MS / 2 : 0;
                startFadeIn(element, from, delay, reduced ? REDUCED_FADE_MS : FADE_MS);
            });
        }

        function finish() {
            requestedKind = null;
            clearRunning();
            Array.from(ghosts.keys()).forEach(removeGhost);
        }

        return { request, capture, commit, finish };
    }

    globalThis.NSM_CREATE_CONTENT_LIST_MOTION = createContentListMotion;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = Object.assign(createContentListMotion, { springAt, buildSpringFrames });
    }
})();
