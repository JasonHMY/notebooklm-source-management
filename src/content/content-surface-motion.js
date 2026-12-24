(function () {
    'use strict';

    // Only reached when the browser reports no animation progress (a hidden tab, a test double).
    const STUCK_EXIT_MS = 600;

    /**
     * createContentSurfaceMotion() — 弹窗、遮罩、来源菜单和批量栏共用的退场管理。
     * 动画本身写在 CSS（.closing 与 --sp-from-*）；这里只管“等真正播完再移除”和“退场中途重开时接上当前位置”。
     *
     * @returns {{ leave, resume, toStartStyle }}
     *   leave(key, elements, options) 让元素立刻不可操作并退场，播完后移除；可传 options.host 换到不受 patch 影响的容器。
     *   resume(key) 取消该 key 未完成的退场并移除旧元素，返回它们当时的样子；没有退场中的元素时返回 null。
     *   toStartStyle(state) 把上述样子转成新元素的起始样式。
     */
    function createContentSurfaceMotion() {
        const leaving = new Map();

        function readState(element) {
            const style = globalThis.getComputedStyle(element);
            return { opacity: style.opacity, transform: style.transform };
        }

        function toStartStyle(state) {
            return state
                ? `--sp-from-opacity:${state.opacity};--sp-from-transform:${state.transform};`
                : '';
        }

        function removeAll(elements) {
            elements.forEach((element) => {
                if (element.parentNode) element.parentNode.removeChild(element);
            });
        }

        function resume(key) {
            const elements = leaving.get(key);
            if (!elements) return null;
            const states = elements.map((element) => (
                typeof element.getAnimations === 'function' ? readState(element) : null
            ));
            leaving.delete(key);
            removeAll(elements);
            return states;
        }

        function leave(key, elements, options = {}) {
            resume(key);
            const canAnimate = elements.every((element) => typeof element.getAnimations === 'function');
            const states = canAnimate ? elements.map(readState) : [];
            leaving.set(key, elements);

            const finish = () => {
                // A reopened surface has taken this entry over; the late callback must not touch it.
                if (leaving.get(key) !== elements) return;
                leaving.delete(key);
                removeAll(elements);
            };

            elements.forEach((element, index) => {
                if (canAnimate) {
                    element.inert = true;
                    element.setAttribute('aria-hidden', 'true');
                    element.removeAttribute('id');
                    element.style.setProperty('--sp-from-opacity', states[index].opacity);
                    element.style.setProperty('--sp-from-transform', states[index].transform);
                }
                element.classList.add('closing');
                if (options.host && element !== options.host) options.host.appendChild(element);
            });

            setTimeout(finish, STUCK_EXIT_MS);
            if (!canAnimate) return;
            const animations = elements.flatMap((element) => element.getAnimations());
            if (animations.length === 0) {
                finish();
                return;
            }
            Promise.allSettled(animations.map((animation) => animation.finished)).then(finish);
        }

        return { leave, resume, toStartStyle };
    }

    globalThis.NSM_CREATE_CONTENT_SURFACE_MOTION = createContentSurfaceMotion;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = createContentSurfaceMotion;
    }
})();
