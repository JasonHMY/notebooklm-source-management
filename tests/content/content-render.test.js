const fs = require('fs');
const path = require('path');
const {
    CONTENT_HELPER_GLOBALS,
    setupGlobalMocks,
    teardownGlobalMocks,
    loadContentModule,
    loadFreshContentModule,
    createMockSourceRow,
    createMockImageCandidate,
    createSearchUiMock,
    createMockPanel,
    createInitShadowRoot,
    createTreeEl
} = require('../helpers/content-test-harness');

const extractCssBlock = (css, selector) => {
    const selectorIndex = css.indexOf(selector);
    if (selectorIndex === -1) return '';

    const openIndex = css.indexOf('{', selectorIndex);
    if (openIndex === -1) return '';

    let depth = 0;
    for (let index = openIndex; index < css.length; index += 1) {
        const char = css[index];
        if (char === '{') {
            depth += 1;
        } else if (char === '}') {
            depth -= 1;
            if (depth === 0) {
                return css.slice(openIndex + 1, index);
            }
        }
    }

    return '';
};

const createRenderTestElement = (tag, attrs = {}, children = []) => {
    const className = attrs.className || attrs.class || '';
    const node = {
        tag,
        attrs,
        nodeType: 1,
        nodeName: String(tag).toUpperCase(),
        tagName: String(tag).toUpperCase(),
        className,
        dataset: Object.assign({}, attrs.dataset || {}),
        childNodes: [],
        children: [],
        disabled: Boolean(attrs.disabled),
        parentNode: null,
        focus: jest.fn(),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
        classList: {
            contains: jest.fn((value) => String(className).split(/\s+/).includes(value))
        },
        appendChild(child) {
            this.childNodes.push(child);
            if (child && typeof child === 'object') {
                child.parentNode = this;
                this.children.push(child);
            }
            return child;
        },
        removeChild(child) {
            this.childNodes = this.childNodes.filter((candidate) => candidate !== child);
            this.children = this.children.filter((candidate) => candidate !== child);
            return child;
        },
        cloneNode() {
            return this;
        },
        getAttribute(name) {
            if (name === 'class') return this.className || null;
            if (name === 'style') return this.attrs.style || null;
            if (name === 'data-count-id') return this.dataset.countId || null;
            if (name === 'data-count-value') return this.dataset.countValue || null;
            return this.attrs[name] ?? null;
        },
        setAttribute(name, value) {
            this.attrs[name] = value;
            if (name === 'class') this.className = value;
            if (name === 'style') this.attrs.style = value;
        },
        hasAttribute(name) {
            if (name === 'class') return Boolean(this.className);
            if (name === 'style') return Object.prototype.hasOwnProperty.call(this.attrs, 'style');
            if (name === 'data-count-id') return Boolean(this.dataset.countId);
            if (name === 'data-count-value') return Boolean(this.dataset.countValue);
            return Object.prototype.hasOwnProperty.call(this.attrs, name);
        },
        removeAttribute(name) {
            delete this.attrs[name];
        },
        querySelectorAll(selector) {
            const results = [];
            const matches = (candidate) => {
                if (!candidate || typeof candidate !== 'object') return false;
                const classes = String(candidate.className || '').split(/\s+/);
                if (selector === '.sp-source-actions-menu') return classes.includes('sp-source-actions-menu');
                if (selector === '.sp-source-actions-menu-item') return classes.includes('sp-source-actions-menu-item');
                if (selector === '.sp-count-up-number[data-count-id]') {
                    return classes.includes('sp-count-up-number') && Boolean(candidate.dataset?.countId);
                }
                return false;
            };
            const visit = (candidate) => {
                if (matches(candidate)) results.push(candidate);
                (candidate?.childNodes || []).forEach(visit);
            };
            this.childNodes.forEach(visit);
            return results;
        }
    };

    Object.defineProperty(node, 'textContent', {
        get() {
            return this.childNodes.map((child) => (
                typeof child === 'string' ? child : (child?.textContent || '')
            )).join('');
        },
        set(value) {
            this.childNodes = [String(value)];
            this.children = [];
        }
    });

    children.forEach((child) => node.appendChild(child));
    return node;
};

const createRenderTestFragment = () => ({
    childNodes: [],
    appendChild(node) {
        this.childNodes.push(node);
        return node;
    }
});

const createWindowGeometryNode = ({
    kind,
    ordinal,
    start,
    end,
    top,
    bottom,
    folded = false
}) => {
    const classNames = kind === 'source'
        ? ['source-item', ...(folded ? ['sp-drag-folded'] : [])]
        : ['sp-source-window-spacer'];
    const height = Math.max(0, bottom - top);
    const dataset = kind === 'source'
        ? { sourceWindowOrdinal: String(ordinal) }
        : {
            sourceWindowStart: String(start),
            sourceWindowEnd: String(end)
        };
    return {
        nodeType: 1,
        dataset,
        children: [],
        className: classNames.join(' '),
        classList: {
            contains: (className) => classNames.includes(className)
        },
        matches(selector) {
            const value = String(selector);
            return (
                (kind === 'source' && (
                    value.includes('source-item') || value.includes('source-window-ordinal')
                )) ||
                (kind === 'spacer' && (
                    value.includes('sp-source-window-spacer')
                    || value.includes('source-window-start')
                    || value.includes('source-window-end')
                ))
            );
        },
        getAttribute(name) {
            if (name === 'data-source-window-ordinal') return dataset.sourceWindowOrdinal || null;
            if (name === 'data-source-window-start') return dataset.sourceWindowStart || null;
            if (name === 'data-source-window-end') return dataset.sourceWindowEnd || null;
            return null;
        },
        getBoundingClientRect: () => ({
            top,
            bottom,
            height,
            left: 0,
            right: 320,
            width: 320
        })
    };
};

const createWindowGeometryList = ({ scrollTop, clientHeight, nodes }) => {
    const listRect = {
        top: 100,
        bottom: 100 + clientHeight,
        height: clientHeight,
        left: 0,
        right: 320,
        width: 320
    };
    const sourceNodes = nodes.filter((node) => node.classList.contains('source-item'));
    const spacerNodes = nodes.filter((node) => node.classList.contains('sp-source-window-spacer'));
    const list = {
        scrollTop,
        clientHeight,
        children: nodes,
        getBoundingClientRect: () => ({ ...listRect }),
        querySelectorAll(selector) {
            const value = String(selector);
            if (
                (value.includes('source-item') || value.includes('source-window-ordinal'))
                && (value.includes('sp-source-window-spacer')
                    || value.includes('source-window-start')
                    || value.includes('source-window-end'))
            ) {
                return nodes;
            }
            if (
                value.includes('sp-source-window-spacer')
                || value.includes('source-window-start')
                || value.includes('source-window-end')
            ) {
                return spacerNodes;
            }
            if (value.includes('source-item') || value.includes('source-window-ordinal')) {
                return sourceNodes;
            }
            return [];
        }
    };
    nodes.forEach((node) => {
        node.parentElement = list;
    });
    return list;
};

const findRenderTestNodesByClass = (root, className) => {
    const matches = [];
    const visit = (node) => {
        if (!node || typeof node !== 'object') return;
        if (String(node.className || '').split(/\s+/).includes(className)) {
            matches.push(node);
        }
        (node.childNodes || []).forEach(visit);
    };
    visit(root);
    return matches;
};

describe('toolbar search UI', () => {
    let mod;

    beforeEach(() => {
        jest.resetModules();
        setupGlobalMocks();
        global.setTimeout = jest.fn();
        global.clearTimeout = jest.fn();
        mod = loadContentModule();
        mod._resetState();
    });

    afterEach(teardownGlobalMocks);

    it('stays collapsed by default and expands into the morph search rail on the first magnifier click', () => {
        const {
            shadowRoot,
            controls,
            searchCluster,
            searchContainer,
            searchInput,
            searchButton,
            searchCloseButton
        } = createSearchUiMock();
        mod._setShadowRootForTest(shadowRoot);

        mod._syncSearchUi();
        expect(controls.classList.toggle).toHaveBeenCalledWith('is-search-expanded', false);
        expect(searchCluster.classList.toggle).toHaveBeenCalledWith('is-search-expanded', false);
        expect(searchContainer.classList.toggle).toHaveBeenCalledWith('is-expanded', false);
        expect(searchInput.tabIndex).toBe(-1);
        expect(searchButton.setAttribute).toHaveBeenCalledWith('aria-expanded', 'false');
        expect(searchCloseButton.classList.toggle).toHaveBeenCalledWith('is-visible', false);

        controls.classList.toggle.mockClear();
        searchCluster.classList.toggle.mockClear();
        searchContainer.classList.toggle.mockClear();
        searchCloseButton.classList.toggle.mockClear();
        const result = mod._handleSearchButtonClick(jest.fn());

        expect(result).toBe('expanded');
        expect(mod._getIsSearchExpanded()).toBe(true);
        expect(searchInput.focus).toHaveBeenCalled();
        expect(controls.classList.toggle).toHaveBeenCalledWith('is-search-expanded', true);
        expect(searchCluster.classList.toggle).toHaveBeenCalledWith('is-search-expanded', true);
        expect(searchContainer.classList.toggle).toHaveBeenCalledWith('is-expanded', true);
        expect(searchCloseButton.classList.toggle).toHaveBeenCalledWith('is-visible', true);
    });

    it('collapses on a second magnifier click when the query is empty', () => {
        const { shadowRoot, controls, searchInput } = createSearchUiMock();
        mod._setShadowRootForTest(shadowRoot);
        mod._setIsSearchExpanded(true);
        searchInput.value = '';

        const result = mod._handleSearchButtonClick(jest.fn());

        expect(result).toBe('collapsed');
        expect(mod._getIsSearchExpanded()).toBe(false);
        expect(controls.classList.toggle).toHaveBeenCalledWith('is-search-expanded', false);
    });

    it('keeps the search expanded and triggers filtering when the query has content', () => {
        const { shadowRoot, controls, searchInput } = createSearchUiMock();
        mod._setShadowRootForTest(shadowRoot);
        mod._setIsSearchExpanded(true);
        mod.state.filterQuery = 'report';
        searchInput.value = 'report';

        const triggerSearch = jest.fn(() => {
            mod._syncSearchUi();
        });
        const result = mod._handleSearchButtonClick(triggerSearch);

        expect(result).toBe('searched');
        expect(triggerSearch).toHaveBeenCalledTimes(1);
        expect(mod._getIsSearchExpanded()).toBe(true);
        expect(controls.classList.toggle).toHaveBeenCalledWith('is-search-expanded', true);
    });

    it('keeps the morph search rail expanded when a persisted query is still active', () => {
        const { shadowRoot, controls, searchContainer, searchInput } = createSearchUiMock();
        mod._setShadowRootForTest(shadowRoot);
        mod._setIsSearchExpanded(false);
        mod.state.filterQuery = 'alpha';
        searchInput.value = 'alpha';

        mod._syncSearchUi();

        expect(controls.classList.toggle).toHaveBeenCalledWith('is-search-expanded', true);
        expect(searchContainer.classList.toggle).toHaveBeenCalledWith('is-expanded', true);
    });

    it('collapses on outside clicks only when the query is empty', () => {
        const { shadowRoot, controls, searchInput } = createSearchUiMock();
        mod._setShadowRootForTest(shadowRoot);
        mod._setIsSearchExpanded(true);

        expect(mod._handleSearchOutsideClick({
            target: { closest: jest.fn(() => null) }
        })).toBe(true);
        expect(mod._getIsSearchExpanded()).toBe(false);
        expect(controls.classList.toggle).toHaveBeenCalledWith('is-search-expanded', false);

        mod._setIsSearchExpanded(true);
        mod.state.filterQuery = 'alpha';
        searchInput.value = 'alpha';
        expect(mod._handleSearchOutsideClick({
            target: { closest: jest.fn(() => null) }
        })).toBe(false);
        expect(mod._getIsSearchExpanded()).toBe(true);
    });

    it('resets expanded search state during notebook route changes', () => {
        const { shadowRoot } = createSearchUiMock();
        mod._setProjectId('old-project');
        mod._setShadowRootForTest(shadowRoot);
        mod._setIsSearchExpanded(true);
        global.window.location.pathname = '/notebook/new-project';

        mod.handleRouteChanged();

        expect(mod._getIsSearchExpanded()).toBe(false);
    });
});

describe('source panel surface color', () => {
    let mod;

    beforeEach(() => {
        jest.resetModules();
        setupGlobalMocks();
        global.setTimeout = jest.fn();
        global.clearTimeout = jest.fn();
        mod = loadContentModule();
        mod._resetState();
    });

    afterEach(teardownGlobalMocks);

    it('prefers the native panel header background color', () => {
        const { panel, header } = createMockPanel();
        header.__computedStyle = {
            backgroundColor: 'rgb(35, 40, 48)'
        };
        panel.__computedStyle = {
            ...panel.__computedStyle,
            backgroundColor: 'rgb(39, 44, 51)'
        };

        expect(mod.resolveSourcePanelSurfaceColor(panel)).toBe('rgb(35, 40, 48)');
    });

    it('falls back to the panel background when the header is transparent', () => {
        const { panel, header } = createMockPanel();
        header.__computedStyle = {
            backgroundColor: 'transparent'
        };
        panel.__computedStyle = {
            ...panel.__computedStyle,
            backgroundColor: 'rgb(39, 44, 51)'
        };

        expect(mod.resolveSourcePanelSurfaceColor(panel)).toBe('rgb(39, 44, 51)');
    });

    it('applies the resolved surface color to the extension host variable', () => {
        const { panel, header } = createMockPanel();
        const host = {
            style: {
                setProperty: jest.fn(),
                removeProperty: jest.fn()
            }
        };

        header.__computedStyle = {
            backgroundColor: 'rgb(35, 40, 48)'
        };

        expect(mod._applySourcePanelSurfaceColorForTest(host, panel)).toBe('rgb(35, 40, 48)');
        expect(host.style.setProperty).toHaveBeenCalledWith('--sp-panel-bg', 'rgb(35, 40, 48)');
        expect(host.style.removeProperty).not.toHaveBeenCalled();
    });
});

describe('manager shell structure', () => {
    afterEach(() => {
        jest.resetModules();
        delete global.chrome;
        delete global.NSM_CONTENT_STYLE_TEXT;
    });

    it('keeps the top controls split into toolbar actions and a morph search rail', () => {
        const createManagerShell = require('../../src/content/content-template.js');
        const shell = createManagerShell(createTreeEl, {
            i18n: {
                getMessage: (key) => key
            }
        });

        const controls = shell.children[0];
        const actionsGroup = controls.children[0];
        const searchRail = controls.children[1];
        const searchTrigger = searchRail.children[0];
        const searchSurface = searchRail.children[1];
        const searchClose = searchRail.children[2];

        expect(controls.attrs.className).toBe('sp-controls');
        expect(actionsGroup.attrs.className).toBe('sp-toolbar-actions');
        expect(actionsGroup.children).toHaveLength(6);
        expect(actionsGroup.children.map((child) => child.attrs.id)).toEqual([
            'sp-settings-btn',
            'sp-undo-btn',
            'sp-redo-btn',
            'sp-new-group-btn',
            'sp-manage-tags-btn',
            'sp-batch-action-btn'
        ]);
        expect(actionsGroup.children[1].attrs).toMatchObject({
            type: 'button',
            title: 'ui_undo_action',
            'aria-label': 'ui_undo_action',
            'aria-disabled': 'true',
            disabled: true
        });
        expect(actionsGroup.children[1].children[0].children).toEqual(['undo']);
        expect(actionsGroup.children[1].children[0].attrs['aria-hidden']).toBe('true');
        expect(actionsGroup.children[2].attrs).toMatchObject({
            type: 'button',
            title: 'ui_redo_action',
            'aria-label': 'ui_redo_action',
            'aria-disabled': 'true',
            disabled: true
        });
        expect(actionsGroup.children[2].children[0].children).toEqual(['redo']);
        expect(actionsGroup.children[2].children[0].attrs['aria-hidden']).toBe('true');
        expect(searchRail.attrs.className).toBe('sp-search-cluster');
        expect(searchTrigger.attrs.id).toBe('sp-search-btn');
        expect(searchSurface.attrs.className).toBe('sp-search-container');
        expect(searchSurface.children[0].attrs.id).toBe('sp-search');
        expect(searchSurface.children[1].attrs.id).toBe('sp-search-count');
        expect(searchClose.attrs.id).toBe('sp-search-close-btn');
        const saveStatusRegion = shell.children[1];
        expect(saveStatusRegion.attrs.id).toBe('sp-manager-save-status-section');
        expect(saveStatusRegion.attrs.className).toBe('sp-manager-save-status-region');
        expect(saveStatusRegion.attrs.hidden).toBe(true);
        expect(saveStatusRegion.children[0].attrs.id).toBe('sp-manager-save-status');
        expect(saveStatusRegion.children[0].attrs['aria-live']).toBe('polite');
        const quickViewRail = shell.children.find((child) => child.attrs.id === 'sp-quick-view-rail');
        expect(quickViewRail.attrs.className).toBe('sp-quick-view-rail');
        const sourcesList = shell.children.find((child) => child.attrs.id === 'sources-list');
        expect(sourcesList.attrs.role).toBe('list');
    });

    it('exposes the search-results count as a polite live region for screen readers', () => {
        const createManagerShell = require('../../src/content/content-template.js');
        const shell = createManagerShell(createTreeEl, {
            i18n: {
                getMessage: (key) => key
            }
        });

        const searchSurface = shell.children[0].children[1].children[1];
        const searchCount = searchSurface.children[1];

        expect(searchCount.attrs.id).toBe('sp-search-count');
        expect(searchCount.attrs['aria-live']).toBe('polite');
        expect(searchCount.attrs['aria-atomic']).toBe('true');
    });

    it('keeps a persistent polite live region for precise tree-order announcements', () => {
        const createManagerShell = require('../../src/content/content-template.js');
        const shell = createManagerShell(createTreeEl, {
            i18n: {
                getMessage: (key) => key
            }
        });
        const orderStatus = shell.children.find((child) => (
            child.attrs.id === 'sp-tree-order-status'
        ));

        expect(orderStatus).toBeDefined();
        expect(orderStatus.attrs.className).toBe('sp-sr-only');
        expect(orderStatus.attrs.role).toBe('status');
        expect(orderStatus.attrs['aria-live']).toBe('polite');
        expect(orderStatus.attrs['aria-atomic']).toBe('true');
    });

    it('labels the quick-view rail as an accessible group', () => {
        const createManagerShell = require('../../src/content/content-template.js');
        const shell = createManagerShell(createTreeEl, {
            i18n: { getMessage: (key) => key }
        });

        const rail = shell.children.find((child) => child.attrs.id === 'sp-quick-view-rail');
        expect(rail.attrs.id).toBe('sp-quick-view-rail');
        expect(rail.attrs.role).toBe('group');
        expect(rail.attrs['aria-label']).toBe('ui_quick_view_rail_label');
    });

    it('makes the panel resizer a focusable, labeled separator', () => {
        const createManagerShell = require('../../src/content/content-template.js');
        const shell = createManagerShell(createTreeEl, {
            i18n: { getMessage: (key) => key }
        });

        const resizer = shell.children[shell.children.length - 1];
        expect(resizer.attrs.className).toBe('sp-resizer');
        expect(resizer.attrs.role).toBe('separator');
        expect(resizer.attrs['aria-orientation']).toBe('horizontal');
        expect(resizer.attrs['aria-label']).toBe('ui_panel_resizer_label');
        expect(resizer.attrs.tabIndex).toBe(0);
    });

    it('lets narrow-panel toolbar controls wrap without shrinking the actions', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const toolbarCss = global.NSM_CONTENT_STYLE_TEXT.slice(
            global.NSM_CONTENT_STYLE_TEXT.indexOf('/* Sticky Header */')
        );
        const controlsBlock = extractCssBlock(toolbarCss, '.sp-controls {');
        const actionsBlock = extractCssBlock(toolbarCss, '.sp-toolbar-actions {');
        expect(controlsBlock).toContain('grid-template-columns: minmax(0, 1fr) auto;');
        expect(actionsBlock).toContain('flex-wrap: wrap;');
        expect(actionsBlock).toContain('max-width: 100%;');
    });

    it('allocates more room for search counts and compacts them only in very narrow panels', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const css = global.NSM_CONTENT_STYLE_TEXT;
        const searchInputBlock = extractCssBlock(css, '#sp-search {');
        const searchCountBlock = extractCssBlock(css, '.sp-search-count {');
        const narrowPanelBlock = extractCssBlock(css, '@container sp-manager-panel (max-width: 320px) {');

        expect(searchInputBlock).toContain('padding: 0 132px 0 12px;');
        expect(searchCountBlock).toContain('max-width: 118px;');
        expect(narrowPanelBlock).toContain('#sp-search');
        expect(narrowPanelBlock).toContain('padding-right: 88px;');
        expect(narrowPanelBlock).toContain('max-width: 74px;');
    });

    it('keeps batch controls operable in a narrow panel and exposes visible focus', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const css = global.NSM_CONTENT_STYLE_TEXT;
        const batchActionBar = extractCssBlock(css, '.sp-batch-action-bar {');
        const batchToolbar = extractCssBlock(css, '.sp-batch-toolbar {');
        const batchActions = extractCssBlock(css, '.sp-batch-actions {');
        const batchButtons = extractCssBlock(css, '.sp-batch-toolbar > .sp-button,');
        const batchSelectionCount = extractCssBlock(css, '.sp-batch-selection-count {');
        const groupSwitchFocus = extractCssBlock(
            css,
            '.sp-group-toggle-checkbox:focus-visible + .sp-toggle-slider {'
        );

        expect(batchActionBar).toContain('max-width: 100%;');
        expect(batchActionBar).toContain('box-sizing: border-box;');
        expect(batchToolbar).toContain('flex-wrap: wrap;');
        expect(batchToolbar).toContain('width: 100%;');
        expect(batchToolbar).toContain('max-width: 100%;');
        expect(batchActions).toContain('flex-wrap: wrap;');
        expect(batchActions).toContain('width: 100%;');
        expect(batchActions).toContain('max-width: 100%;');
        expect(batchButtons).toContain('max-width: 100%;');
        expect(batchButtons).toContain('box-sizing: border-box;');
        expect(batchButtons).toContain('white-space: normal;');
        expect(batchButtons).toContain('overflow-wrap: anywhere;');
        expect(batchSelectionCount).toContain('flex: 1 1 160px;');
        expect(batchSelectionCount).toContain('min-width: 0;');
        expect(batchSelectionCount).toContain('max-width: 100%;');
        expect(batchSelectionCount).toContain('white-space: normal;');
        expect(batchSelectionCount).toContain('overflow-wrap: anywhere;');
        expect(groupSwitchFocus).toContain('box-shadow: var(--sp-focus-ring-strong);');
        expect(css).toContain('--sp-text-tertiary: #6e6e73;');
    });

    it('keeps folder titles readable when the manager panel narrows to 240 or 320 pixels', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const css = global.NSM_CONTENT_STYLE_TEXT;
        const containerBlock = extractCssBlock(css, '.sp-container {');
        const narrowFolderBlock = extractCssBlock(
            css,
            '@container sp-manager-panel (max-width: 320px) {'
        );
        const pageCss = fs.readFileSync(
            path.resolve(__dirname, '../../src/content/styles.css'),
            'utf8'
        );
        const hostBlock = extractCssBlock(pageCss, '#sources-plus-root {');

        expect(containerBlock).toContain('container-name: sp-manager-panel;');
        expect(containerBlock).toContain('container-type: inline-size;');
        expect(hostBlock).toContain('container-name: sp-manager-panel;');
        expect(hostBlock).toContain('container-type: inline-size;');
        expect(narrowFolderBlock).toContain('flex: 1 1 6ch;');
        expect(narrowFolderBlock).toContain('min-width: 6ch;');
        expect(narrowFolderBlock).toContain('overflow-wrap: anywhere;');
        expect(narrowFolderBlock).toContain('.group-header {');
        expect(narrowFolderBlock).toContain('flex-wrap: wrap;');
        expect(narrowFolderBlock).toContain('.group-header > .badge {');
        expect(narrowFolderBlock).not.toContain('display: none;');
    });

    it('declares an .ungrouped-section base block in the shadow DOM style', () => {
        require('../../src/content/content-style-text.js');
        const css = global.NSM_CONTENT_STYLE_TEXT;
        expect(css).toContain('.ungrouped-section {');
        const block = extractCssBlock(css, '.ungrouped-section {');
        expect(block).toContain('display: flex');
        expect(block).toContain('flex-direction: column');
    });

    it('renders unavailable history actions as neutral disabled icon buttons', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const disabledHistoryBlock = extractCssBlock(
            global.NSM_CONTENT_STYLE_TEXT,
            '.sp-toolbar-history-action:disabled,'
        );
        expect(disabledHistoryBlock).toContain('cursor: not-allowed;');
        expect(disabledHistoryBlock).toContain('opacity: 0.42;');
        expect(disabledHistoryBlock).toContain('transform: none;');
    });

    it('hides history actions in native-label view where the managed tree is unavailable', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const nativeLabelToolbarBlock = extractCssBlock(
            global.NSM_CONTENT_STYLE_TEXT,
            '.sp-container.is-native-label-view .sp-toolbar-actions > button:not(.sp-toolbar-settings),'
        );
        expect(nativeLabelToolbarBlock).toContain('display: none;');
    });

    it('keeps the search trigger and rail on the same shared surface palette', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('.sp-search-trigger.sp-icon-button,');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('background: var(--sp-bg-button);');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('border: 1px solid var(--sp-border-light);');
    });

    it('keeps the search rail fully hidden while collapsed so only the round trigger remains', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('.sp-search-container {');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('width: 0;');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('opacity: 0;');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('pointer-events: none;');
    });

    it('gives the batch toolbar toggle an accent-tinted active state like the other toggles', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const block = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-button.sp-toolbar-action.is-active');
        expect(block).toContain('color: var(--sp-accent-text);');
        expect(block).toContain('background: var(--sp-tag-active-bg);');
    });

    it('uses contrast-safe semantic foreground tokens in light and dark themes', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const relativeLuminance = (hex) => {
            const channels = String(hex).match(/[0-9a-f]{2}/gi)
                .map((value) => Number.parseInt(value, 16) / 255)
                .map((value) => (
                    value <= 0.04045
                        ? value / 12.92
                        : ((value + 0.055) / 1.055) ** 2.4
                ));
            return (0.2126 * channels[0]) + (0.7152 * channels[1]) + (0.0722 * channels[2]);
        };
        const contrastRatio = (foreground, background) => {
            const foregroundLuminance = relativeLuminance(foreground);
            const backgroundLuminance = relativeLuminance(background);
            return (
                (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
                (Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
            );
        };
        const css = global.NSM_CONTENT_STYLE_TEXT;

        expect(css).toContain('--sp-accent-fill: #007aff;');
        expect(css).toContain('--sp-accent-text: #0066cc;');
        expect(css).toContain('--sp-danger-fill: #ff3b30;');
        expect(css).toContain('--sp-danger-text: #c62828;');
        expect(css).toContain('--sp-accent-text: #64a8ff;');
        expect(css).toContain('--sp-danger-text: #ff6961;');
        expect(contrastRatio('#0066cc', '#f6f7f9')).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio('#c62828', '#f6f7f9')).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio('#64a8ff', '#272c33')).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio('#ff6961', '#272c33')).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio('#007aff', '#f6f7f9')).toBeGreaterThanOrEqual(3);
        expect(contrastRatio('#ff3b30', '#f6f7f9')).toBeGreaterThanOrEqual(3);
        expect(contrastRatio('#0a84ff', '#272c33')).toBeGreaterThanOrEqual(3);
        expect(contrastRatio('#ff453a', '#272c33')).toBeGreaterThanOrEqual(3);
    });

    it('styles persistent tag and history feedback with semantic text tokens', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const css = global.NSM_CONTENT_STYLE_TEXT;
        expect(extractCssBlock(css, '.sp-tag-editor-error {'))
            .toContain('color: var(--sp-danger-text);');
        expect(extractCssBlock(css, '.sp-history-action-status.is-error {'))
            .toContain('color: var(--sp-danger-text);');
        expect(extractCssBlock(css, '.sp-history-action-status.is-success {'))
            .toContain('color: var(--sp-accent-text);');
        expect(extractCssBlock(css, '.sp-history-storage-summary {'))
            .toContain('color: var(--sp-text-secondary);');
    });

    it('gives the panel separator visible keyboard and forced-colors focus treatment', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const css = global.NSM_CONTENT_STYLE_TEXT;
        const focusBlock = extractCssBlock(css, '.sp-resizer:focus-visible::after {');
        expect(focusBlock).toContain('background-color: var(--sp-accent);');
        expect(focusBlock).toContain('box-shadow: var(--sp-focus-ring);');
        expect(css).toContain('@media (forced-colors: active)');
        expect(css).toContain('.sp-resizer:focus-visible::after {');
        expect(css).toContain('background-color: Highlight;');
    });

    it('keeps native Angular overlay styling behind the operation-scoped marker', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const css = global.NSM_GLOBAL_OVERLAY_STYLE_TEXT;
        const marker = 'body.sources-plus-native-action-active[data-nsm-native-action-active="true"]';
        expect(css).toContain(`${marker} .cdk-overlay-container .mat-mdc-menu-panel`);
        expect(css).toContain(`${marker} .cdk-overlay-container .mat-mdc-dialog-surface`);
        expect(css).not.toContain('body[data-nsm-native-action-active="true"] .cdk-overlay-container');
        expect(css).not.toContain('body .cdk-overlay-container .mat-mdc-menu-panel');
        expect(css).not.toContain('body .cdk-overlay-container .mat-mdc-dialog-surface');
    });

    it('loads Google Symbols from the extension asset instead of the remote font host', () => {
        jest.resetModules();
        global.chrome = {
            runtime: {
                getURL: jest.fn((assetPath) => `chrome-extension://test/${assetPath}`)
            }
        };

        require('../../src/content/content-style-text.js');

        expect(global.chrome.runtime.getURL).toHaveBeenCalledWith('src/assets/fonts/google-symbols.woff2');
        expect(global.NSM_CONTENT_STYLE_TEXT).not.toContain('fonts.gstatic.com');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('chrome-extension://test/src/assets/fonts/google-symbols.woff2');
    });

    it('reveals hidden group actions on keyboard focus and gives icon buttons visible focus rings', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('.group-header:focus-within .sp-add-subgroup-button,');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('.group-header:focus-within .sp-isolate-button,');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('.group-header:focus-within .sp-edit-button,');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('.group-header:focus-within .sp-delete-button,');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('.group-header:focus-within .sp-tree-order-controls');
        expect(extractCssBlock(
            global.NSM_CONTENT_STYLE_TEXT,
            '.group-header:focus-within {'
        )).toContain('z-index: 4;');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('.sp-source-actions-menu-item:focus-visible,');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('.sp-tree-order-button:focus-visible,');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('.sp-caret:focus-visible');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('box-shadow: var(--sp-focus-ring);');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('.sp-sr-only {');
        expect(extractCssBlock(
            global.NSM_CONTENT_STYLE_TEXT,
            '.group-header.sp-spotlight-surface > .sp-tree-order-controls {'
        )).toContain('position: absolute;');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain(
            '.group-header.sp-spotlight-surface > .sp-tree-order-controls {'
        );
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain(
            '#sources-list.sp-drag-active .sp-tree-order-controls {'
        );
        expect(extractCssBlock(
            global.NSM_CONTENT_STYLE_TEXT,
            '.group-header.sp-spotlight-surface > .sp-tree-order-controls {'
        )).not.toContain('max-height');
    });

    it('renders contextual folder controls and collapsed-list semantics', () => {
        const source = fs.readFileSync(path.join(__dirname, '../../src/content/content-render.js'), 'utf8');

        expect(source).toContain("className: 'sp-caret'");
        expect(source).toContain("isCollapsed ? 'ui_expand_group_named' : 'ui_collapse_group_named'");
        expect(source).toContain("'aria-expanded': isCollapsed ? 'false' : 'true'");
        expect(source).toContain("'aria-controls': groupChildrenId");
        expect(source).toContain("className: 'sp-tree-order-controls'");
        expect(source).toContain("className: 'sp-tree-order-button sp-glare-hover'");
        expect(source).toContain("dataset: { groupId: group.id, treeDirection: direction }");
        expect(source).toContain("className: 'sp-add-subgroup-button sp-glare-hover'");
        expect(source).toContain("'aria-label': getMessage('ui_add_subgroup_to', [groupPath])");
        expect(source).toContain("className: 'sp-isolate-button sp-glare-hover'");
        expect(source).toContain("'aria-label': getMessage('ui_isolate_group_named', [groupPath])");
        expect(source).toContain("'aria-pressed': activeIsolationGroupId === group.id ? 'true' : 'false'");
        expect(source).toContain("className: 'sp-edit-button sp-glare-hover'");
        expect(source).toContain("'aria-label': getMessage('ui_rename_group_named', [groupPath])");
        expect(source).toContain("className: 'sp-delete-button sp-glare-hover'");
        expect(source).toContain("'aria-label': getMessage('ui_delete_group_named', [groupPath])");
        expect(source).toContain("role: 'listitem'");
        expect(source).toContain("role: 'list'");
        expect(source).toContain("'aria-hidden': isCollapsed ? 'true' : 'false'");
        expect(source).toContain("inert: isCollapsed ? true : null");
    });

    it('defines unified content motion tokens and reduced motion handling', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('--sp-motion-fast: 120ms;');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('--sp-motion-base: 180ms;');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('--sp-motion-medium: 240ms;');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('--sp-motion-slow: 320ms;');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('--sp-ease-standard: cubic-bezier(0.2, 0.8, 0.2, 1);');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('--sp-ease-emphasized: cubic-bezier(0.2, 0.9, 0.25, 1);');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('--sp-ease-press: cubic-bezier(0.25, 1, 0.5, 1);');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('@media (prefers-reduced-motion: reduce)');
        // Reduced-motion must also zero out staggered delays — clamping duration to 1ms
        // alone still leaves toolbar/search/import-item items appearing on an index-based delay.
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('animation-delay: 0ms !important;');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('transition-delay: 0ms !important;');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('.sp-tree-order-button:hover,');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('.sp-tree-order-button:active,');
    });

    it('folds physical row geometry synchronously while keeping only opacity motion', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const css = global.NSM_CONTENT_STYLE_TEXT;
        const folded = extractCssBlock(css, '.sp-drag-folded {');
        expect(folded).toContain(
            'transition: opacity var(--sp-motion-base) var(--sp-ease-emphasized);'
        );
        expect(folded).not.toMatch(/transition:[^;]*(height|padding|margin|border-width)/);
        const staticShift = extractCssBlock(css, '.sp-drop-shift-static {');
        expect(staticShift).toContain('transition: none !important;');
        const groupContainer = extractCssBlock(css, '.group-container {');
        expect(groupContainer).toContain(
            'transition: transform var(--sp-motion-base) var(--sp-ease-emphasized);'
        );
        expect(css).toContain(
            '@media (prefers-reduced-motion: reduce) {\n                .sp-drag-folded,'
        );
    });

    it('styles pointer ghost layers according to the nested multi-source DOM', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const css = global.NSM_CONTENT_STYLE_TEXT;
        const stack = extractCssBlock(css, '.sp-drag-pointer-ghost > .sp-drag-ghost-stack {');
        const layers = extractCssBlock(css, '.sp-drag-pointer-ghost > .sp-drag-ghost-stack > .sp-drag-ghost-layer {');
        const top = extractCssBlock(css, '.sp-drag-pointer-ghost > .sp-drag-ghost-stack > .sp-drag-ghost-layer:nth-child(1) {');
        const second = extractCssBlock(css, '.sp-drag-pointer-ghost > .sp-drag-ghost-stack > .sp-drag-ghost-layer:nth-child(2) {');

        expect(stack).toContain('position: relative;');
        expect(layers).toContain('position: absolute;');
        expect(top).toContain('scale(1.025)');
        expect(second).toContain('translate(4px, 4px)');
    });

    it('gives source menus and batch surfaces explicit motion', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const sourceActionsMenu = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-source-actions-menu {');
        const sourceActionsMenuItem = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-source-actions-menu-item {');
        const listItemEnter = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.source-item.sp-list-item-enter,');
        const selectedSource = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.source-item.selected-for-batch {');
        const batchActionBar = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-batch-action-bar {');

        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('@keyframes sp-menu-surface-enter');
        expect(sourceActionsMenu).toContain('animation: sp-menu-surface-enter var(--sp-motion-medium) var(--sp-ease-emphasized) both;');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('@keyframes sp-menu-item-enter');
        expect(sourceActionsMenuItem).toContain('animation: sp-menu-item-enter var(--sp-motion-fast) var(--sp-ease-emphasized) backwards;');
        expect(sourceActionsMenuItem).toContain('animation-delay: calc(var(--sp-menu-item-index, 0) * 24ms);');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('@keyframes sp-list-item-enter');
        expect(listItemEnter).toContain('animation: sp-list-item-enter var(--sp-motion-medium) var(--sp-ease-emphasized) backwards;');
        expect(listItemEnter).toContain('animation-delay: calc(var(--sp-list-item-index, 0) * 18ms);');
        expect(global.NSM_CONTENT_STYLE_TEXT).not.toContain('@keyframes sp-batch-selected-pop');
        expect(selectedSource).not.toContain('animation:');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('@keyframes sp-batch-bar-enter');
        expect(selectedSource).toContain('transition:');
        expect(batchActionBar).toContain('animation: sp-batch-bar-enter var(--sp-motion-medium) var(--sp-ease-emphasized) both;');
        expect(batchActionBar).toContain('transition:');
    });

    it('scopes the newly-created folder pop so it can win the cascade over list-item-enter', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');
        const css = global.NSM_CONTENT_STYLE_TEXT;

        // A new folder gets BOTH `sp-list-item-enter` and `sp-folder-enter` on a
        // `.group-container`. The pop rule must match the same `.group-container.X`
        // specificity (and come later) as `.group-container.sp-list-item-enter`, or the
        // list-item-enter animation overrides it and `sp-folder-pop` never plays.
        const block = extractCssBlock(css, '.group-container.sp-folder-enter {');
        expect(block).toContain('animation: sp-folder-pop');
        expect(css).toContain('@keyframes sp-folder-pop');
        // The bare low-specificity selector that lost the cascade must be gone.
        expect(css).not.toMatch(/\n\s*\.sp-folder-enter\s*\{/);
    });

    it('defines modal option stagger motion and reduced-motion fallbacks', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const modalItemEnter = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-folder-option,');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('@keyframes sp-modal-item-enter');
        expect(modalItemEnter).toContain('animation: sp-modal-item-enter var(--sp-motion-medium) var(--sp-ease-emphasized) backwards;');
        expect(modalItemEnter).toContain('animation-delay: calc(var(--sp-modal-item-index, 0) * 24ms);');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('.source-item.sp-list-item-enter,');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('.group-container.sp-list-item-enter,');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('.sp-tag-manage-item,');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('.source-item.selected-for-batch,');
    });

    it('defines spotlight and glow motion without decorative hover glare or vertical lift', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const spotlight = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.source-item.sp-spotlight-surface::before,');
        const batchActionBar = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-batch-action-bar {');
        const dangerDelete = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-delete-button:hover {');
        const dangerConfirm = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-confirm-delete-btn:hover {');

        expect(spotlight).toContain('radial-gradient(');
        expect(spotlight).toContain('circle at var(--sp-spotlight-x, 50%) var(--sp-spotlight-y, 50%)');
        expect(extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-glare-hover::after {')).toBe('');
        expect(global.NSM_CONTENT_STYLE_TEXT).not.toContain('.sp-glare-hover:hover::after');
        expect(batchActionBar).toContain('0 0 18px var(--sp-batch-glow)');
        expect(dangerDelete).toContain('var(--sp-danger-glow)');
        expect(dangerConfirm).toContain('var(--sp-danger-glow)');
        expect(global.NSM_CONTENT_STYLE_TEXT).not.toContain('translateY(-1px)');
    });

    it('defines count-up number styling and keeps the batch cancel button unsqueezed', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const countUpNumber = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-count-up-number {');
        const cancelBatchButton = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-cancel-batch-btn {');
        expect(countUpNumber).toContain('display: inline-block;');
        expect(countUpNumber).toContain('font-variant-numeric: tabular-nums;');
        expect(countUpNumber).toContain('min-width: 1ch;');
        expect(cancelBatchButton).toContain('flex: 0 0 auto;');
        expect(cancelBatchButton).toContain('min-width: 72px;');
    });

    it('uses property-level transitions for core interactive content controls', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        [
            '.sp-icon-button {',
            '.sp-button {',
            '.source-item, .group-header {',
            '.sp-source-actions-menu-item {',
            '.sp-folder-option {',
            '.sp-tag-option,',
            '.sp-tag-row-button {',
            '.sp-toast {',
            '.sp-folder-modal {'
        ].forEach((selector) => {
            const block = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, selector);
            expect(block).toBeTruthy();
            expect(block).not.toContain('transition: all');
        });
    });

    it('keeps modal typography on the content panel system font stack', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const modalBlock = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-folder-modal {');
        expect(modalBlock).toContain('font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;');
    });

    it('styles welcome onboarding with shared tokens instead of fixed theme colors', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const modalBlock = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-welcome-modal {');
        const feedbackBlock = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-welcome-feedback-inline {');
        const feedbackNoteBlock = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-welcome-feedback-copy {');
        const feedbackLinkBlock = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-welcome-feedback-link {');
        const primaryBlock = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-welcome-primary-btn {');
        expect(modalBlock).toContain('width: min(520px, calc(100vw - 32px));');
        expect(modalBlock).not.toContain('#');
        expect(feedbackBlock).toContain('display: flex;');
        expect(feedbackBlock).not.toContain('background');
        expect(feedbackBlock).not.toContain('border:');
        expect(feedbackNoteBlock).toContain('font-size: 11px;');
        expect(feedbackNoteBlock).toContain('var(--sp-text-tertiary)');
        expect(feedbackLinkBlock).toContain('font-size: 11px;');
        expect(feedbackLinkBlock).toContain('color: var(--sp-accent-text)');
        expect(feedbackLinkBlock).not.toContain('border: 1px');
        expect(feedbackBlock).not.toContain('#');
        expect(primaryBlock).toContain('background-color: var(--sp-accent)');
        expect(primaryBlock).toContain('color: var(--sp-text-toast)');
        expect(primaryBlock).not.toContain('#');
        expect(primaryBlock).not.toContain('white');
    });

    it('places settings save status in the modal header', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const headerBlock = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-settings-modal-header {');
        const statusWrapperBlock = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-settings-save-status-header {');
        const statusBlock = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-settings-save-status-header .sp-save-status {');

        expect(headerBlock).toContain('display: flex;');
        expect(headerBlock).toContain('align-items: center;');
        expect(headerBlock).toContain('justify-content: space-between;');
        expect(statusWrapperBlock).toContain('margin-left: auto;');
        expect(statusBlock).toContain('max-width: 240px;');
    });

    it('keeps hover feedback as subtle scale without vertical lift', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        expect(extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-button:hover {')).toContain('transform: scale(1.02);');
        expect(extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.source-item:hover, .group-header:hover {')).toContain('transform: scale(1.01);');
        expect(extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-source-actions-menu-item:hover {')).toContain('transform: scale(1.02);');
        expect(extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-folder-option:hover,')).toContain('transform: scale(1.02);');
        expect(extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-tag-option:hover,')).toContain('transform: scale(1.01);');
        expect(extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-modal-cancel:hover {')).toContain('transform: scale(1.02);');
        expect(extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-button::after {')).toBe('');
        expect(global.NSM_CONTENT_STYLE_TEXT).not.toContain('.sp-button:hover::after');
        expect(global.NSM_CONTENT_STYLE_TEXT).not.toContain('translateY(-1px)');
    });

    it('includes compact native label view styles', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        expect(extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-container.is-native-label-view {')).toContain('min-height: 0;');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('.sp-container.is-native-label-view #sources-list');
        expect(global.NSM_CONTENT_STYLE_TEXT).toContain('.sp-container.is-native-label-view .sp-resizer');
        expect(global.NSM_CONTENT_STYLE_TEXT).not.toContain('.sp-container.is-native-label-view .sp-resizer {\n                display: none;');
    });

    it('keeps quick view pills and the final source row away from panel clipping edges', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const quickViewRail = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-quick-view-rail {');
        const quickViewButton = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-quick-view-btn {');
        const sourceList = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '\n            #sources-list {');

        expect(quickViewRail).toContain('min-height: 44px;');
        expect(quickViewRail).toContain('padding: 8px 8px 6px;');
        expect(quickViewRail).toContain('scroll-padding-inline: 8px;');
        expect(quickViewButton).toContain('appearance: none;');
        expect(quickViewButton).toContain('-webkit-appearance: none;');
        expect(quickViewButton).toContain('display: inline-flex;');
        expect(quickViewButton).toContain('height: 30px;');
        expect(quickViewButton).toContain('padding: 0 12px;');
        expect(sourceList).toContain('--sp-source-list-bottom-safe-area: 28px;');
        expect(sourceList).toContain('padding-bottom: var(--sp-source-list-bottom-safe-area);');
        expect(sourceList).toContain('scroll-padding-bottom: var(--sp-source-list-bottom-safe-area);');
    });

    it('removes quick view rail layout space when every quick view button is hidden', () => {
        jest.resetModules();
        require('../../src/content/content-style-text.js');

        const hiddenQuickViewRail = extractCssBlock(global.NSM_CONTENT_STYLE_TEXT, '.sp-quick-view-rail[hidden] {');

        expect(hiddenQuickViewRail).toContain('display: none;');
    });
});

describe('batch count and source menu motion rendering', () => {
    let createContentRender;

    beforeEach(() => {
        jest.resetModules();
        setupGlobalMocks();
        require('../../src/content/content-search-semantics.js');
        createContentRender = require('../../src/content/content-render.js');
    });

    afterEach(teardownGlobalMocks);

    it('renders quick view buttons with active state before source rows', () => {
        const quickRail = createRenderTestElement('div', { id: 'sp-quick-view-rail' });
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const rowCountsBeforePatch = [];
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                appendChild: jest.fn(),
                querySelector: jest.fn((selector) => {
                    if (selector === '#sources-list') return listContainer;
                    if (selector === '.sp-container') return createRenderTestElement('div', { className: 'sp-container' });
                    return null;
                }),
                getElementById: jest.fn((id) => {
                    if (id === 'sources-list') return listContainer;
                    if (id === 'sp-quick-view-rail') return quickRail;
                    return null;
                })
            }),
            onBeforeRowsPatch: jest.fn(() => {
                rowCountsBeforePatch.push(listContainer.children.length);
            }),
            getState: () => ({
                groups: [],
                ungrouped: [],
                isBatchMode: false,
                activeQuickViewKind: 'recent',
                activeTagId: null
            }),
            getMessage: (key) => key
        });

        renderModule.render();

        const buttons = findRenderTestNodesByClass(quickRail, 'sp-quick-view-btn');
        expect(buttons.map((button) => button.dataset.quickViewKind)).toEqual([
            'all',
            'ungrouped',
            'disabled',
            'tag',
            'recent',
            'issues'
        ]);
        expect(buttons.find((button) => button.dataset.quickViewKind === 'recent').attrs['aria-pressed']).toBe('true');
        expect(buttons.find((button) => button.dataset.quickViewKind === 'all').attrs['aria-pressed']).toBe('false');
        expect(rowCountsBeforePatch).toEqual([0]);
    });

    it('reflects batch mode on the persistent batch toggle button via aria-pressed and is-active', () => {
        // The batch toggle persists in the static toolbar shell, so each render()
        // must sync its pressed/active state. Render each state into its own fresh
        // (empty) list container so patchChildren stays on the append path.
        const renderOnceWithBatchMode = (isBatchMode) => {
            const listContainer = createRenderTestElement('div', { id: 'sources-list' });
            const batchClasses = new Set(['sp-button', 'sp-toolbar-action']);
            const batchToggleBtn = {
                attrs: {},
                classList: {
                    toggle: (cls, force) => { if (force) batchClasses.add(cls); else batchClasses.delete(cls); },
                    contains: (cls) => batchClasses.has(cls)
                },
                setAttribute(name, value) { this.attrs[name] = value; }
            };
            const renderModule = createContentRender({
                el: createRenderTestElement,
                getDocument: () => ({
                    createDocumentFragment: createRenderTestFragment,
                    createElement: (tag) => createRenderTestElement(tag)
                }),
                getShadowRoot: () => ({
                    appendChild: jest.fn(),
                    querySelector: jest.fn((selector) => {
                        if (selector === '#sources-list') return listContainer;
                        if (selector === '.sp-container') return createRenderTestElement('div', { className: 'sp-container' });
                        return null;
                    }),
                    getElementById: jest.fn((id) => {
                        if (id === 'sources-list') return listContainer;
                        if (id === 'sp-batch-action-btn') return batchToggleBtn;
                        return null;
                    })
                }),
                getState: () => ({ groups: [], ungrouped: [], isBatchMode, activeTagId: null }),
                getMessage: (key) => key
            });
            renderModule.render();
            return batchToggleBtn;
        };

        const active = renderOnceWithBatchMode(true);
        expect(active.attrs['aria-pressed']).toBe('true');
        expect(active.classList.contains('is-active')).toBe(true);

        const inactive = renderOnceWithBatchMode(false);
        expect(inactive.attrs['aria-pressed']).toBe('false');
        expect(inactive.classList.contains('is-active')).toBe(false);
    });

    it('skips spotlight layout work when the no-spotlight appearance preference is active', () => {
        const surface = createRenderTestElement('div', { className: 'source-item sp-spotlight-surface' });
        surface.closest = jest.fn(() => surface);
        surface.getBoundingClientRect = jest.fn(() => ({ left: 0, top: 0, width: 100, height: 30 }));
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const host = { classList: { contains: (cls) => cls === 'sp-appearance-no-spotlight' } };
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getShadowRoot: () => ({ host, getElementById: () => null, querySelector: () => null }),
            getState: () => ({}),
            getMessage: (key) => key
        });

        const result = renderModule.handleSpotlightPointerMove({ target: surface, clientX: 10, clientY: 10 }, listContainer);

        expect(result).toBeNull();
        expect(surface.getBoundingClientRect).not.toHaveBeenCalled();
    });

    it('prunes pendingBatchKeys that no longer exist in sourcesByKey on a batch-mode render', () => {
        const pendingBatchKeys = new Set(['live', 'ghost']);
        const sourcesByKey = new Map([['live', { key: 'live', enabled: true, title: 'Live' }]]);
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                appendChild: jest.fn(),
                querySelector: (selector) => {
                    if (selector === '#sources-list') return listContainer;
                    if (selector === '.sp-container') return createRenderTestElement('div', { className: 'sp-container' });
                    return null;
                },
                getElementById: (id) => (id === 'sources-list' ? listContainer : null)
            }),
            getState: () => ({ groups: [], ungrouped: [], isBatchMode: true }),
            getSourcesByKey: () => sourcesByKey,
            getPendingBatchKeys: () => pendingBatchKeys,
            getMessage: (key) => key
        });

        renderModule.render();

        expect(pendingBatchKeys.has('live')).toBe(true);
        expect(pendingBatchKeys.has('ghost')).toBe(false);
    });

    it('keeps the batch surface list-owned and exposes a nested labeled toolbar', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                appendChild: jest.fn(),
                querySelector: (selector) => {
                    if (selector === '#sources-list') return listContainer;
                    if (selector === '.sp-container') return createRenderTestElement('div', { className: 'sp-container' });
                    return null;
                },
                getElementById: (id) => (id === 'sources-list' ? listContainer : null)
            }),
            getState: () => ({ groups: [], ungrouped: [], isBatchMode: true, activeTagId: null }),
            getPendingBatchKeys: () => new Set(),
            getMessage: (key) => key
        });

        renderModule.render();

        const bar = findRenderTestNodesByClass(listContainer, 'sp-batch-action-bar')[0];
        const toolbar = findRenderTestNodesByClass(listContainer, 'sp-batch-toolbar')[0];
        expect(bar).toBeDefined();
        expect(bar.attrs.role).toBe('listitem');
        expect(toolbar).toBeDefined();
        expect(toolbar.attrs.role).toBe('toolbar');
        expect(toolbar.attrs['aria-label']).toBe('ui_batch_actions_region');
        expect(findRenderTestNodesByClass(listContainer, 'sp-batch-actions')).toHaveLength(0);
        expect(findRenderTestNodesByClass(listContainer, 'sp-batch-clear-selection-btn')).toHaveLength(0);
        expect(findRenderTestNodesByClass(listContainer, 'sp-batch-clear-hidden-selection-btn')).toHaveLength(0);
        expect(listContainer.childNodes.every((child) => child.attrs?.role === 'listitem')).toBe(true);
    });

    it('renders only the configured quick view buttons and hides the rail when none are visible', () => {
        const quickRail = createRenderTestElement('div', { id: 'sp-quick-view-rail' });
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        let visibleQuickViewKinds = ['all', 'issues'];
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                appendChild: jest.fn(),
                querySelector: jest.fn((selector) => {
                    if (selector === '#sources-list') return listContainer;
                    if (selector === '.sp-container') return createRenderTestElement('div', { className: 'sp-container' });
                    return null;
                }),
                getElementById: jest.fn((id) => {
                    if (id === 'sources-list') return listContainer;
                    if (id === 'sp-quick-view-rail') return quickRail;
                    return null;
                })
            }),
            getState: () => ({
                groups: [],
                ungrouped: [],
                isBatchMode: false,
                activeQuickViewKind: 'issues',
                activeTagId: null
            }),
            getVisibleQuickViewKinds: () => visibleQuickViewKinds,
            getMessage: (key) => key
        });

        renderModule.render();

        expect(findRenderTestNodesByClass(quickRail, 'sp-quick-view-btn').map((button) => button.dataset.quickViewKind)).toEqual([
            'all',
            'issues'
        ]);
        expect(quickRail.hidden).toBe(false);

        visibleQuickViewKinds = [];
        renderModule.renderQuickViewRail();

        expect(findRenderTestNodesByClass(quickRail, 'sp-quick-view-btn')).toHaveLength(0);
        expect(quickRail.hidden).toBe(true);
    });

    it('wraps localized batch counts without changing button text', () => {
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getMessage: (key, substitutions = []) => {
                if (key === 'ui_batch_add_count') return `Add (${substitutions[0]})`;
                if (key === 'ui_delete_count') return `Delete (${substitutions[0]})`;
                return key;
            }
        });

        const addChildren = renderModule.createBatchCountMessageChildren('ui_batch_add_count', 2, 'batch-add');
        const deleteChildren = renderModule.createBatchCountMessageChildren('ui_delete_count', 2, 'batch-delete');
        const addLabel = addChildren.map((child) => (typeof child === 'string' ? child : child.textContent)).join('');
        const deleteLabel = deleteChildren.map((child) => (typeof child === 'string' ? child : child.textContent)).join('');
        const addCount = addChildren.find((child) => child?.className === 'sp-count-up-number');
        const deleteCount = deleteChildren.find((child) => child?.className === 'sp-count-up-number');

        expect(addLabel).toBe('Add (2)');
        expect(deleteLabel).toBe('Delete (2)');
        expect(addCount.dataset).toEqual({ countId: 'batch-add', countValue: '2' });
        expect(deleteCount.dataset).toEqual({ countId: 'batch-delete', countValue: '2' });
    });

    it('falls back to the plain localized label when a locale does not include the count marker', () => {
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getMessage: (key, substitutions = []) => {
                if (substitutions[0] === '__COUNT__') return 'Add selected';
                return `Add (${substitutions[0]})`;
            }
        });

        expect(renderModule.createBatchCountMessageChildren('ui_batch_add_count', 3, 'batch-add')).toEqual(['Add (3)']);
    });

    it('maps semantic text segments to highlighted DOM spans', () => {
        const renderModule = createContentRender({ el: createRenderTestElement });

        const highlighted = renderModule.createHighlightedTextChildren('Alpha Paper', ['paper']);
        expect(highlighted.map((child) => (typeof child === 'string' ? child : child.textContent))).toEqual([
            'Alpha ',
            'Paper'
        ]);
        expect(highlighted[1].className).toBe('sp-search-highlight');
    });

    it('shows result counts for scoped queries and clears them for empty queries', () => {
        const countElement = {
            hidden: false,
            textContent: 'stale',
            title: 'stale'
        };
        const searchInput = { title: 'stale' };
        const renderModule = createContentRender({
            getShadowRoot: () => ({
                getElementById: (id) => {
                    if (id === 'sp-search-count') return countElement;
                    if (id === 'sp-search') return searchInput;
                    return null;
                }
            }),
            getMessage: (key, substitutions = []) => (
                key === 'ui_search_results_summary'
                    ? `${substitutions[0]} sources · ${substitutions[1]} folders`
                    : key
            )
        });

        renderModule.updateSearchResultCount('', 3);
        expect(countElement).toEqual({
            hidden: true,
            textContent: '',
            title: ''
        });
        expect(searchInput.title).toBe('');

        renderModule.updateSearchResultCount('tag:paper', 2);
        expect(countElement).toEqual({
            hidden: false,
            textContent: '2 sources · 0 folders',
            title: '2 sources · 0 folders'
        });
        expect(searchInput.title).toBe('2 sources · 0 folders');

        renderModule.updateSearchResultCount('folder:archive', 0, 1);
        expect(countElement).toEqual({
            hidden: false,
            textContent: '0 sources · 1 folders',
            title: '0 sources · 1 folders'
        });
        expect(searchInput.title).toBe('0 sources · 1 folders');
    });

    it('counts a folder-title-only search match even when no source matches', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const countElement = {
            hidden: true,
            textContent: '',
            title: ''
        };
        const group = {
            id: 'archive',
            title: 'Research Archive',
            enabled: true,
            collapsed: false,
            children: []
        };
        const state = {
            root: [{ type: 'group', id: group.id }],
            ungrouped: [],
            filterQuery: 'archive',
            isBatchMode: false,
            activeTagId: null
        };
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: (selector) => (selector === '#sources-list' ? listContainer : null),
                getElementById: (id) => {
                    if (id === 'sources-list') return listContainer;
                    if (id === 'sp-search-count') return countElement;
                    return null;
                },
                appendChild: jest.fn()
            }),
            getState: () => state,
            getGroupsById: () => new Map([[group.id, group]]),
            getSourcesByKey: () => new Map(),
            hasActiveRenderFilters: () => true,
            shouldRenderGroup: () => true,
            getMessage: (key, substitutions = []) => (
                key === 'ui_search_results_summary'
                    ? `${substitutions[0]} sources · ${substitutions[1]} folders`
                    : key
            )
        });

        renderModule.render();

        expect(findRenderTestNodesByClass(listContainer, 'group-container')).toHaveLength(1);
        expect(findRenderTestNodesByClass(listContainer, 'sp-contextual-empty-state')).toHaveLength(0);
        expect(countElement).toEqual({
            hidden: false,
            textContent: '0 sources · 1 folders',
            title: '0 sources · 1 folders'
        });
    });

    it('animates changed batch counts and skips unchanged counts', () => {
        const renderModule = createContentRender({ el: createRenderTestElement });
        const countNode = createRenderTestElement('span', {
            className: 'sp-count-up-number',
            dataset: {
                countId: 'batch-add',
                countValue: '3'
            }
        }, ['3']);
        const container = {
            querySelectorAll: jest.fn(() => [countNode])
        };

        expect(renderModule.animateBatchCountChanges(container, new Map([['batch-add', 1]]))).toBe(1);
        expect(countNode.textContent).toBe('1');
        expect(global.window.requestAnimationFrame).toHaveBeenCalledTimes(1);

        const firstFrame = global.__rafCallbacks.shift();
        firstFrame(0);
        expect(countNode.textContent).toBe('1');

        const finalFrame = global.__rafCallbacks.shift();
        finalFrame(320);
        expect(countNode.textContent).toBe('3');

        global.window.requestAnimationFrame.mockClear();
        expect(renderModule.animateBatchCountChanges(container, new Map([['batch-add', 3]]))).toBe(0);
        expect(global.window.requestAnimationFrame).not.toHaveBeenCalled();
    });

    it('collects existing batch count values by stable count id', () => {
        const renderModule = createContentRender({ el: createRenderTestElement });
        const addCount = createRenderTestElement('span', {
            className: 'sp-count-up-number',
            dataset: { countId: 'batch-add', countValue: '4' }
        }, ['4']);
        const deleteCount = createRenderTestElement('span', {
            className: 'sp-count-up-number',
            dataset: { countId: 'batch-delete', countValue: '4' }
        }, ['4']);

        const snapshot = renderModule.collectBatchCountSnapshot({
            querySelectorAll: jest.fn(() => [addCount, deleteCount])
        });

        expect(snapshot).toEqual(new Map([
            ['batch-add', 4],
            ['batch-delete', 4]
        ]));
    });

    it('renders batch action labels without repeated counts and keeps delete count stable', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const pendingBatchKeys = new Set(['source-1', 'source-2']);
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: jest.fn((selector) => (selector === '#sources-list' ? listContainer : null)),
                getElementById: jest.fn((id) => (id === 'sources-list' ? listContainer : null)),
                appendChild: jest.fn()
            }),
            getState: () => ({
                groups: [],
                ungrouped: ['source-1', 'source-2'],
                isBatchMode: true,
                activeTagId: null
            }),
            getPendingBatchKeys: () => pendingBatchKeys,
            getSourcesByKey: () => new Map([
                ['source-1', { key: 'source-1', enabled: true, title: 'Source 1' }],
                ['source-2', { key: 'source-2', enabled: true, title: 'Source 2' }]
            ]),
            getMessage: (key, substitutions = []) => {
                if (key === 'ui_batch_add') return 'Add';
                if (key === 'ui_batch_add_tags_title') return 'Add Tags';
                if (key === 'ui_batch_remove_tags_title') return 'Remove Tags';
                if (key === 'ui_move_to_ungrouped') return 'Ungroup';
                if (key === 'ui_batch_add_tags_count') return `Add Tags (${substitutions[0]})`;
                if (key === 'ui_batch_remove_tags_count') return `Remove Tags (${substitutions[0]})`;
                if (key === 'ui_batch_ungroup_count') return `Ungroup (${substitutions[0]})`;
                if (key === 'ui_batch_add_count') return `Add (${substitutions[0]})`;
                if (key === 'ui_delete_count') return `Delete (${substitutions[0]})`;
                return key;
            }
        });

        renderModule.render();

        const addFolderButton = findRenderTestNodesByClass(listContainer, 'sp-batch-add-folder-btn')[0];
        const addTagsButton = findRenderTestNodesByClass(listContainer, 'sp-batch-add-tags-btn')[0];
        const removeTagsButton = findRenderTestNodesByClass(listContainer, 'sp-batch-remove-tags-btn')[0];
        const ungroupButton = findRenderTestNodesByClass(listContainer, 'sp-batch-ungroup-btn')[0];
        const deleteButton = findRenderTestNodesByClass(listContainer, 'sp-confirm-delete-btn')[0];
        const selectedCount = findRenderTestNodesByClass(listContainer, 'sp-batch-selection-count')[0];
        const selectVisibleButton = findRenderTestNodesByClass(listContainer, 'sp-batch-select-visible-btn')[0];
        const clearSelectionButton = findRenderTestNodesByClass(listContainer, 'sp-batch-clear-selection-btn')[0];
        const clearHiddenButton = findRenderTestNodesByClass(
            listContainer,
            'sp-batch-clear-hidden-selection-btn'
        )[0];
        expect(addFolderButton.textContent).toBe('Add');
        expect(addTagsButton.textContent).toBe('Add Tags');
        expect(removeTagsButton.textContent).toBe('Remove Tags');
        expect(ungroupButton.textContent).toBe('Ungroup');
        expect(deleteButton.textContent).toBe('Delete (2)');
        expect(selectedCount.textContent).toBe('ui_batch_selection_breakdown');
        expect(selectedCount.attrs['aria-live']).toBe('polite');
        expect(selectVisibleButton.attrs.disabled).toBe(true);
        expect(clearSelectionButton.attrs.disabled).toBe(false);
        expect(clearHiddenButton.attrs.disabled).toBe(true);
        expect(findRenderTestNodesByClass(addFolderButton, 'sp-count-up-number')).toHaveLength(0);
        expect(findRenderTestNodesByClass(addTagsButton, 'sp-count-up-number')).toHaveLength(0);
        expect(findRenderTestNodesByClass(removeTagsButton, 'sp-count-up-number')).toHaveLength(0);
        expect(findRenderTestNodesByClass(ungroupButton, 'sp-count-up-number')).toHaveLength(0);
        expect(findRenderTestNodesByClass(deleteButton, 'sp-count-up-number')[0].dataset).toEqual({
            countId: 'batch-delete',
            countValue: '2'
        });
    });

    it('excludes collapsed descendants from the select-visible state but includes search-expanded matches', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const state = {
            root: [{ type: 'group', id: 'group-1' }],
            ungrouped: [],
            filterQuery: '',
            isBatchMode: true,
            activeTagId: null
        };
        const groupsById = new Map([['group-1', {
            id: 'group-1',
            title: 'Collapsed group',
            enabled: true,
            collapsed: true,
            children: [{ type: 'source', key: 'source-1' }]
        }]]);
        const sourcesByKey = new Map([['source-1', {
            key: 'source-1',
            title: 'Alpha source',
            lowercaseTitle: 'alpha source',
            enabled: true
        }]]);
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: jest.fn((selector) => (selector === '#sources-list' ? listContainer : null)),
                getElementById: jest.fn((id) => (id === 'sources-list' ? listContainer : null)),
                appendChild: jest.fn()
            }),
            getState: () => state,
            getGroupsById: () => groupsById,
            getSourcesByKey: () => sourcesByKey,
            getPendingBatchKeys: () => new Set(),
            sourceMatchesCurrentFilters: () => true,
            getMessage: (key) => key
        });

        renderModule.render();

        let groupChildren = findRenderTestNodesByClass(listContainer, 'group-children');
        let selectVisibleButton = findRenderTestNodesByClass(
            listContainer,
            'sp-batch-select-visible-btn'
        )[0];
        expect(groupChildren).toHaveLength(1);
        expect(groupChildren[0].attrs['aria-hidden']).toBe('true');
        expect(groupChildren[0].attrs.inert).toBe(true);
        expect(findRenderTestNodesByClass(listContainer, 'sp-drag-handle')
            .find((handle) => handle.dataset.groupId === 'group-1').disabled).toBe(true);
        expect(selectVisibleButton.attrs.disabled).toBe(true);

        state.filterQuery = 'alpha';
        listContainer.childNodes = [];
        listContainer.children = [];
        renderModule.render();

        groupChildren = findRenderTestNodesByClass(listContainer, 'group-children');
        selectVisibleButton = findRenderTestNodesByClass(
            listContainer,
            'sp-batch-select-visible-btn'
        )[0];
        expect(groupChildren).toHaveLength(1);
        expect(groupChildren[0].attrs['aria-hidden']).toBe('false');
        expect(groupChildren[0].attrs.inert).toBeNull();
        expect(selectVisibleButton.attrs.disabled).toBe(false);
        expect(groupsById.get('group-1').collapsed).toBe(true);
    });

    it('shows visible and hidden batch selections and exposes retry for a blocked delete', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const pendingBatchKeys = new Set(['visible', 'hidden']);
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: jest.fn((selector) => (selector === '#sources-list' ? listContainer : null)),
                getElementById: jest.fn((id) => (id === 'sources-list' ? listContainer : null)),
                appendChild: jest.fn()
            }),
            getState: () => ({
                root: [],
                ungrouped: ['visible'],
                isBatchMode: true,
                filterQuery: 'visible'
            }),
            getPendingBatchKeys: () => pendingBatchKeys,
            getSourcesByKey: () => new Map([
                ['visible', { key: 'visible', title: 'Visible' }],
                ['hidden', { key: 'hidden', title: 'Hidden' }]
            ]),
            getLastBatchDeleteResult: () => ({
                failed: [{ key: 'visible', reason: 'confirm_missing' }],
                unattempted: [{ key: 'hidden', reason: 'blocked_by_previous_failure' }]
            }),
            getMessage: (key, substitutions = []) => (
                key === 'ui_batch_selection_breakdown'
                    ? `${substitutions[0]} visible · ${substitutions[1]} hidden`
                    : key
            )
        });

        renderModule.render();

        const selectedCount = findRenderTestNodesByClass(
            listContainer,
            'sp-batch-selection-count'
        )[0];
        const clearHiddenButton = findRenderTestNodesByClass(
            listContainer,
            'sp-batch-clear-hidden-selection-btn'
        )[0];
        const retryButton = findRenderTestNodesByClass(
            listContainer,
            'sp-batch-retry-remaining-btn'
        )[0];
        expect(selectedCount.textContent).toBe('1 visible · 1 hidden');
        expect(clearHiddenButton.attrs.disabled).toBe(false);
        expect(retryButton.attrs.disabled).toBe(false);
    });

    it('does not offer native delete retry after the source was deleted but local reconciliation failed', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: jest.fn((selector) => (selector === '#sources-list' ? listContainer : null)),
                getElementById: jest.fn((id) => (id === 'sources-list' ? listContainer : null)),
                appendChild: jest.fn()
            }),
            getState: () => ({
                root: [],
                ungrouped: ['deleted-remotely'],
                isBatchMode: true,
                filterQuery: ''
            }),
            getPendingBatchKeys: () => new Set(['deleted-remotely']),
            getSourcesByKey: () => new Map([
                ['deleted-remotely', { key: 'deleted-remotely', title: 'Deleted remotely' }]
            ]),
            getLastBatchDeleteResult: () => ({
                failed: [{
                    key: 'deleted-remotely',
                    reason: 'native_delete_local_apply_failed'
                }],
                unattempted: []
            }),
            getMessage: (key) => key
        });

        renderModule.render();

        expect(findRenderTestNodesByClass(
            listContainer,
            'sp-batch-retry-remaining-btn'
        )).toHaveLength(0);
    });

    it('keeps pending initial-name folders visible through filters, isolation, and collapsed ancestors', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const state = {
            root: [
                { type: 'group', id: 'isolated-root' },
                { type: 'group', id: 'pending-root' }
            ],
            ungrouped: [],
            filterQuery: 'no-match',
            isBatchMode: false,
            activeTagId: 'tag-1'
        };
        const groupsById = new Map([
            ['isolated-root', {
                id: 'isolated-root',
                title: 'Collapsed isolated root',
                enabled: true,
                collapsed: true,
                children: [{ type: 'group', id: 'pending-child' }]
            }],
            ['pending-child', {
                id: 'pending-child',
                title: 'ui_new_subgroup',
                enabled: true,
                collapsed: false,
                children: [],
                isPendingInitialRename: true
            }],
            ['pending-root', {
                id: 'pending-root',
                title: 'ui_new_group',
                enabled: true,
                collapsed: false,
                children: [],
                isPendingInitialRename: true
            }]
        ]);
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: jest.fn((selector) => (selector === '#sources-list' ? listContainer : null)),
                getElementById: jest.fn((id) => (id === 'sources-list' ? listContainer : null)),
                appendChild: jest.fn()
            }),
            getState: () => state,
            getGroupsById: () => groupsById,
            getParentMap: () => new Map([['pending-child', 'isolated-root']]),
            getSourcesByKey: () => new Map(),
            getActiveIsolationGroupId: () => 'isolated-root',
            hasActiveRenderFilters: () => true,
            shouldRenderGroup: () => false,
            sourceMatchesCurrentFilters: () => false,
            getMessage: (key) => key
        });

        renderModule.render();

        const renderedGroups = findRenderTestNodesByClass(listContainer, 'group-container');
        expect(renderedGroups.map((group) => group.dataset.groupId).sort()).toEqual([
            'isolated-root',
            'pending-child',
            'pending-root'
        ]);
        const isolatedRoot = renderedGroups.find(
            (group) => group.dataset.groupId === 'isolated-root'
        );
        const isolatedChildren = findRenderTestNodesByClass(
            isolatedRoot,
            'group-children'
        )[0];
        expect(isolatedChildren.attrs['aria-hidden']).toBe('false');
        expect(isolatedChildren.attrs.inert).toBeNull();
        expect(groupsById.get('isolated-root').collapsed).toBe(true);
    });

    it('keeps the source title in the title grid column while batch mode hides action buttons', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const sourcesByKey = new Map([
            ['source-1', {
                key: 'source-1',
                title: 'https://hai.stanford.edu/assets/files/ai_index_report_2026.pdf',
                enabled: true
            }]
        ]);
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: jest.fn((selector) => (selector === '#sources-list' ? listContainer : null)),
                getElementById: jest.fn((id) => (id === 'sources-list' ? listContainer : null)),
                appendChild: jest.fn()
            }),
            getState: () => ({
                groups: [],
                ungrouped: ['source-1'],
                isBatchMode: true,
                activeTagId: null
            }),
            getSourcesByKey: () => sourcesByKey,
            getMessage: (key) => key
        });

        renderModule.render();

        const source = findRenderTestNodesByClass(listContainer, 'source-item')[0];
        expect(findRenderTestNodesByClass(source, 'sp-drag-handle')[0].disabled).toBe(false);
        expect(source.childNodes.map((child) => child?.className || child)).toEqual([
            'sp-drag-handle',
            'icon-container',
            'sp-source-actions-anchor sp-source-actions-placeholder',
            'title-container',
            'checkbox-container'
        ]);
        expect(findRenderTestNodesByClass(source, 'sp-source-actions-button')).toHaveLength(0);
        expect(findRenderTestNodesByClass(source, 'source-title-text')[0].textContent).toBe(
            'https://hai.stanford.edu/assets/files/ai_index_report_2026.pdf'
        );
    });

    it('renders visible loading status text for importing sources', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const sourcesByKey = new Map([
            ['loading-source', {
                key: 'loading-source',
                title: 'Temporary upload',
                lowercaseTitle: 'temporary upload',
                enabled: true,
                isLoading: true,
                isDisabled: false,
                hasNativeCheckbox: false
            }]
        ]);
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: jest.fn((selector) => (selector === '#sources-list' ? listContainer : null)),
                getElementById: jest.fn((id) => (id === 'sources-list' ? listContainer : null)),
                appendChild: jest.fn()
            }),
            getState: () => ({
                groups: [],
                ungrouped: ['loading-source'],
                filterQuery: '',
                isBatchMode: false,
                activeTagId: null
            }),
            getSourcesByKey: () => sourcesByKey,
            getMessage: (key) => (
                key === 'ui_source_parsing' ? '正在解析来源...' : key
            )
        });

        renderModule.render();

        const source = findRenderTestNodesByClass(listContainer, 'source-item')[0];
        expect(source.className).toContain('loading-source');
        expect(findRenderTestNodesByClass(source, 'sp-drag-handle')[0].disabled).toBe(true);
        expect(source.attrs.title).toBe('正在解析来源...');
        expect(findRenderTestNodesByClass(source, 'source-loading-status')[0].textContent).toBe('正在解析来源...');
    });

    it('renders explicit failed sources with failed styling and disabled controls', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const sourcesByKey = new Map([
            ['failed-source', {
                key: 'failed-source',
                title: 'Failed Source',
                lowercaseTitle: 'failed source',
                enabled: true,
                isLoading: false,
                isFailed: true,
                isDisabled: false,
                hasNativeCheckbox: true
            }]
        ]);
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: jest.fn((selector) => (selector === '#sources-list' ? listContainer : null)),
                getElementById: jest.fn((id) => (id === 'sources-list' ? listContainer : null)),
                appendChild: jest.fn()
            }),
            getState: () => ({
                groups: [],
                ungrouped: ['failed-source'],
                filterQuery: '',
                isBatchMode: false,
                activeTagId: null
            }),
            getSourcesByKey: () => sourcesByKey,
            getMessage: (key) => (
                key === 'ui_source_import_failed' ? '来源导入失败' : key
            )
        });

        renderModule.render();

        const source = findRenderTestNodesByClass(listContainer, 'source-item')[0];
        const checkbox = findRenderTestNodesByClass(source, 'sp-checkbox')[0];
        expect(source.className).toContain('failed-source');
        expect(findRenderTestNodesByClass(source, 'sp-drag-handle')[0].disabled).toBe(true);
        expect(source.attrs.title).toBe('来源导入失败');
        expect(checkbox.disabled).toBe(true);
    });

    it('renders a compact compatibility panel in NotebookLM native label view', () => {
        const container = createRenderTestElement('div', { className: 'sp-container' });
        const viewState = createRenderTestElement('div', { id: 'sp-view-state' });
        viewState.hidden = true;
        const staleGroup = createRenderTestElement('div', { className: 'group-container' }, ['Old plugin folder']);
        const listContainer = createRenderTestElement('div', { id: 'sources-list' }, [staleGroup]);
        const actionLayer = createRenderTestElement('div', { id: 'sp-source-actions-layer' });

        const shadowRoot = {
            querySelector: jest.fn((selector) => {
                if (selector === '#sources-list') return listContainer;
                if (selector === '.sp-container') return container;
                return null;
            }),
            getElementById: jest.fn((id) => {
                if (id === 'sources-list') return listContainer;
                if (id === 'sp-view-state') return viewState;
                if (id === 'sp-source-actions-layer') return actionLayer;
                return null;
            }),
            appendChild: jest.fn()
        };
        const sourceViewInfo = { kind: 'label', confidence: 0.78 };
        const getSourceViewInfo = jest.fn(() => sourceViewInfo);
        const getNativeLabelImportPreview = jest.fn(() => ({
            ok: true,
            labelCount: 2,
            sourceCount: 4
        }));

        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => shadowRoot,
            getSourceViewInfo,
            getNativeLabelImportPreview,
            getMessage: (key) => {
                if (key === 'ui_native_label_view_active') return 'NotebookLM label view is active';
                if (key === 'ui_import_native_labels') return 'Import NotebookLM groups';
                return key;
            }
        });

        renderModule.render();

        expect(container.className).toContain('is-native-label-view');
        expect(viewState.hidden).toBe(false);
        expect(viewState.textContent).toContain('NotebookLM label view is active');
        expect(viewState.textContent).toContain('Import NotebookLM groups');
        expect(findRenderTestNodesByClass(viewState, 'sp-view-banner-btn')[0].disabled).toBe(false);
        expect(listContainer.childNodes).toHaveLength(0);
        expect(getSourceViewInfo).toHaveBeenCalledTimes(1);
        expect(getNativeLabelImportPreview).toHaveBeenCalledWith({ viewInfo: sourceViewInfo });
    });

    it('reuses cached list view info without building a native label import preview', () => {
        const container = createRenderTestElement('div', { className: 'sp-container' });
        const viewState = createRenderTestElement('div', { id: 'sp-view-state' });
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const actionLayer = createRenderTestElement('div', { id: 'sp-source-actions-layer' });
        const sourceViewInfo = { kind: 'list', confidence: 0.96 };
        const getSourceViewInfo = jest.fn(() => sourceViewInfo);
        const getNativeLabelImportPreview = jest.fn();
        const shadowRoot = {
            querySelector: jest.fn((selector) => {
                if (selector === '#sources-list') return listContainer;
                if (selector === '.sp-container') return container;
                return null;
            }),
            getElementById: jest.fn((id) => {
                if (id === 'sources-list') return listContainer;
                if (id === 'sp-view-state') return viewState;
                if (id === 'sp-source-actions-layer') return actionLayer;
                return null;
            }),
            appendChild: jest.fn()
        };

        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => shadowRoot,
            getSourceViewInfo,
            getNativeLabelImportPreview
        });

        renderModule.render();

        expect(getSourceViewInfo).toHaveBeenCalledTimes(1);
        expect(getNativeLabelImportPreview).not.toHaveBeenCalled();
        expect(container.className).not.toContain('is-native-label-view');
    });

    it('keeps native label import button clickable when preview is unavailable', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const viewState = createRenderTestElement('div', { id: 'sp-view-state' });
        const container = createRenderTestElement('div', { className: 'sp-container' });
        const actionLayer = createRenderTestElement('div', { id: 'sp-source-actions-layer' });

        const shadowRoot = {
            querySelector: jest.fn((selector) => {
                if (selector === '#sources-list') return listContainer;
                if (selector === '.sp-container') return container;
                return null;
            }),
            getElementById: jest.fn((id) => {
                if (id === 'sources-list') return listContainer;
                if (id === 'sp-view-state') return viewState;
                if (id === 'sp-source-actions-layer') return actionLayer;
                return null;
            }),
            appendChild: jest.fn()
        };

        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => shadowRoot,
            getSourceViewInfo: () => ({ kind: 'label', confidence: 0.78 }),
            getNativeLabelImportPreview: () => ({ ok: false, reason: 'no_native_labels', labelCount: 0, sourceCount: 0 }),
            getMessage: (key) => {
                if (key === 'ui_native_label_view_active') return 'NotebookLM label view is active';
                if (key === 'ui_import_native_labels') return 'Import NotebookLM groups';
                if (key === 'ui_import_native_labels_unavailable') return 'No groups available';
                return key;
            }
        });

        renderModule.render();

        const importButton = findRenderTestNodesByClass(viewState, 'sp-view-banner-btn')[0];
        expect(importButton.textContent).toBe('Import NotebookLM groups');
        expect(importButton.disabled).toBe(false);
        expect(importButton.attrs.disabled).toBeUndefined();
        expect(importButton.attrs.title).toBe('No groups available');
    });

    it('keeps native checkbox sync failures visible until retry succeeds', async () => {
        const viewState = createRenderTestElement('div', { id: 'sp-view-state' });
        const findById = (root, id) => {
            if (root?.attrs?.id === id) return root;
            for (const child of root?.childNodes || []) {
                if (!child || typeof child !== 'object') continue;
                const match = findById(child, id);
                if (match) return match;
            }
            return null;
        };
        viewState.querySelector = jest.fn((selector) => (
            selector.startsWith('#') ? findById(viewState, selector.slice(1)) : null
        ));
        let failure = { sourceKey: 'source-1', reason: 'native_checkbox_timeout' };
        const retryNativeSelectionSync = jest.fn(async () => {
            failure = null;
            return { ok: true };
        });
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                getElementById: jest.fn((id) => (
                    id === 'sp-view-state' ? viewState : null
                ))
            }),
            getNativeSelectionSyncFailure: () => failure,
            retryNativeSelectionSync,
            getMessage: (key, substitutions = []) => (
                substitutions.length > 0 ? `${key}:${substitutions.join('|')}` : key
            )
        });

        renderModule.renderViewStateBar();

        expect(viewState.hidden).toBe(false);
        expect(viewState.textContent).toContain(
            'ui_native_selection_sync_failed:native_checkbox_timeout'
        );
        const retryButton = findById(viewState, 'sp-retry-native-selection-sync-btn');
        expect(retryButton).not.toBeNull();

        await retryButton.onclick({ preventDefault: jest.fn() });

        expect(retryNativeSelectionSync).toHaveBeenCalledWith({
            sourceKey: 'source-1',
            reason: 'native_checkbox_timeout'
        });
        expect(viewState.hidden).toBe(true);
        expect(viewState.textContent).toBe('');
    });

    it('shows the latest native label import summary in label view', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const viewState = createRenderTestElement('div', { id: 'sp-view-state' });
        const container = createRenderTestElement('div', { className: 'sp-container' });
        const actionLayer = createRenderTestElement('div', { id: 'sp-source-actions-layer' });
        const shadowRoot = {
            querySelector: jest.fn((selector) => {
                if (selector === '#sources-list') return listContainer;
                if (selector === '.sp-container') return container;
                return null;
            }),
            getElementById: jest.fn((id) => {
                if (id === 'sources-list') return listContainer;
                if (id === 'sp-view-state') return viewState;
                if (id === 'sp-source-actions-layer') return actionLayer;
                return null;
            }),
            appendChild: jest.fn()
        };

        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => shadowRoot,
            getSourceViewInfo: () => ({ kind: 'label', confidence: 0.78 }),
            getNativeLabelImportPreview: () => ({ ok: true, labelCount: 1, sourceCount: 2 }),
            getLastNativeLabelImportSummary: () => ({ labelCount: 1, sourceCount: 2 }),
            getMessage: (key, substitutions = []) => {
                if (key === 'ui_native_label_view_active') return 'NotebookLM label view is active';
                if (key === 'ui_import_native_labels') return 'Import NotebookLM groups';
                if (key === 'ui_import_native_labels_imported_status') return `Imported ${substitutions.join('/')}`;
                return key;
            }
        });

        renderModule.render();

        expect(viewState.textContent).toContain('Imported 1/2');
    });

    it('clears saved list height while rendering native label view and restores it after leaving', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const viewState = createRenderTestElement('div', { id: 'sp-view-state' });
        const container = createRenderTestElement('div', { className: 'sp-container' });
        container.style = { height: '820px' };
        const actionLayer = createRenderTestElement('div', { id: 'sp-source-actions-layer' });
        let viewKind = 'label';

        const shadowRoot = {
            querySelector: jest.fn((selector) => {
                if (selector === '#sources-list') return listContainer;
                if (selector === '.sp-container') return container;
                return null;
            }),
            getElementById: jest.fn((id) => {
                if (id === 'sources-list') return listContainer;
                if (id === 'sp-view-state') return viewState;
                if (id === 'sp-source-actions-layer') return actionLayer;
                return null;
            }),
            appendChild: jest.fn()
        };

        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => shadowRoot,
            getSourceViewInfo: () => ({ kind: viewKind, confidence: 0.78 }),
            getNativeLabelImportPreview: () => ({ ok: false }),
            getMessage: (key) => key
        });

        renderModule.render();

        expect(container.className).toContain('is-native-label-view');
        expect(container.style.height).toBe('');
        expect(container.dataset.nativeLabelPreviousHeight).toBe('820px');

        viewKind = 'list';
        renderModule.render();

        expect(container.className).not.toContain('is-native-label-view');
        expect(container.style.height).toBe('820px');
        expect(container.dataset.nativeLabelPreviousHeight).toBeUndefined();
    });

    it('renders plugin folders again after switching from native label view back to list view', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const viewState = createRenderTestElement('div', { id: 'sp-view-state' });
        const container = createRenderTestElement('div', { className: 'sp-container is-native-label-view' });
        container.style = { height: '' };
        container.dataset.nativeLabelPreviousHeight = '360px';
        const actionLayer = createRenderTestElement('div', { id: 'sp-source-actions-layer' });
        const state = {
            root: [{ type: 'group', id: 'imported' }],
            ungrouped: [],
            filterQuery: '',
            isBatchMode: false,
            activeTagId: null
        };
        const groupsById = new Map([
            ['imported', {
                id: 'imported',
                title: '复古游戏重制',
                enabled: true,
                collapsed: false,
                children: [{ type: 'source', key: 'source-1' }]
            }]
        ]);
        const sourcesByKey = new Map([
            ['source-1', {
                key: 'source-1',
                title: 'Chrono Trigger Notes',
                lowercaseTitle: 'chrono trigger notes',
                enabled: true,
                hasNativeCheckbox: true
            }]
        ]);
        const shadowRoot = {
            querySelector: jest.fn((selector) => {
                if (selector === '#sources-list') return listContainer;
                if (selector === '.sp-container') return container;
                return null;
            }),
            getElementById: jest.fn((id) => {
                if (id === 'sources-list') return listContainer;
                if (id === 'sp-view-state') return viewState;
                if (id === 'sp-source-actions-layer') return actionLayer;
                return null;
            }),
            appendChild: jest.fn()
        };

        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => shadowRoot,
            getSourceViewInfo: () => ({ kind: 'list', confidence: 0.9 }),
            getState: () => state,
            getGroupsById: () => groupsById,
            getSourcesByKey: () => sourcesByKey,
            sourceMatchesCurrentFilters: () => true,
            shouldRenderGroup: () => true,
            getMessage: (key) => key
        });

        renderModule.render();

        expect(container.className).not.toContain('is-native-label-view');
        expect(container.style.height).toBe('360px');
        expect(listContainer.textContent).toContain('复古游戏重制');
        expect(listContainer.textContent).toContain('Chrono Trigger Notes');
    });

    it('auto-expands matching search ancestors without mutating collapsed state', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const state = {
            groups: ['root'],
            ungrouped: [],
            filterQuery: 'alpha',
            isBatchMode: false,
            activeTagId: null
        };
        const rootGroup = {
            id: 'root',
            title: 'Root',
            enabled: true,
            collapsed: true,
            children: [{ type: 'group', id: 'child' }]
        };
        const childGroup = {
            id: 'child',
            title: 'Child',
            enabled: true,
            collapsed: true,
            children: [{ type: 'source', key: 'source-1' }]
        };
        const groupsById = new Map([
            ['root', rootGroup],
            ['child', childGroup]
        ]);
        const sourcesByKey = new Map([
            ['source-1', {
                key: 'source-1',
                title: 'Alpha source',
                lowercaseTitle: 'alpha source',
                enabled: true
            }]
        ]);
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: jest.fn((selector) => (selector === '#sources-list' ? listContainer : null)),
                getElementById: jest.fn((id) => (id === 'sources-list' ? listContainer : null)),
                appendChild: jest.fn()
            }),
            getState: () => state,
            getGroupsById: () => groupsById,
            getSourcesByKey: () => sourcesByKey,
            sourceMatchesCurrentFilters: (source) => source.lowercaseTitle.includes(state.filterQuery),
            shouldRenderGroup: () => true,
            getMessage: (key) => key
        });

        expect(renderModule.collectSearchExpandedGroupIds(['root'], 'alpha')).toEqual(new Set(['child', 'root']));
        renderModule.render();

        const childContainers = findRenderTestNodesByClass(listContainer, 'group-children');
        expect(childContainers.every((container) => !String(container.className).includes('collapsed'))).toBe(true);
        expect(childContainers.every((container) => container.attrs['aria-hidden'] === 'false')).toBe(true);
        expect(childContainers.every((container) => container.attrs.inert == null)).toBe(true);
        expect(findRenderTestNodesByClass(listContainer, 'sp-caret')
            .every((caret) => caret.attrs['aria-expanded'] === 'true')).toBe(true);
        expect(rootGroup.collapsed).toBe(true);
        expect(childGroup.collapsed).toBe(true);

        state.filterQuery = '';
        listContainer.childNodes = [];
        listContainer.children = [];
        renderModule.render();
        const restoredChildren = findRenderTestNodesByClass(listContainer, 'group-children');
        expect(restoredChildren.every((container) => String(container.className).includes('collapsed'))).toBe(true);
        expect(restoredChildren.every((container) => container.attrs['aria-hidden'] === 'true')).toBe(true);
        expect(restoredChildren.every((container) => container.attrs.inert === true)).toBe(true);
        expect(findRenderTestNodesByClass(listContainer, 'sp-caret')
            .every((caret) => caret.attrs['aria-expanded'] === 'false')).toBe(true);
    });

    it('renders source action menu item stagger indexes for main menu and submenu separately', () => {
        let menuPositionState = { top: 20, left: 10, placement: 'bottom' };
        const layer = createRenderTestElement('div', { id: 'sp-source-actions-layer' });
        const sourcesByKey = new Map([['source-1', {
            key: 'source-1',
            title: 'Source One',
            isLoading: false,
            isDisabled: false
        }]]);
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment
            }),
            getShadowRoot: () => ({
                getElementById: jest.fn((id) => (id === 'sp-source-actions-layer' ? layer : null))
            }),
            getSourcesByKey: () => sourcesByKey,
            canOpenSourceActionMenu: () => true,
            findSourceActionButton: () => ({}),
            getActiveSourceActionSourceKey: () => 'source-1',
            getActiveSourceActionSubmenuAction: () => 'view-source',
            getSourceActionMenuPosition: () => menuPositionState,
            getSourceActionMenuPositionState: () => menuPositionState,
            setSourceActionMenuPosition: (position) => { menuPositionState = position; },
            getSourceActionSubmenuPosition: () => ({ top: 30, left: 180, horizontalPlacement: 'right' }),
            getMessage: (key) => key,
            getSourceActionMenuItems: () => [
                { action: 'view-source', kind: 'submenu', icon: 'visibility', label: 'View source' },
                { action: 'tags', icon: 'label', label: 'Tags' },
                { action: 'move', icon: 'drive_file_move', label: 'Move' }
            ],
            getSourceActionSubmenuItems: () => [
                {
                    action: 'tree-order-up',
                    direction: 'up',
                    icon: 'arrow_upward',
                    label: 'Move up',
                    disabled: true
                },
                {
                    action: 'tree-order-down',
                    direction: 'down',
                    icon: 'arrow_downward',
                    label: 'Move down',
                    disabled: false
                }
            ]
        });

        renderModule.renderSourceActionMenuLayer();

        const menus = layer.querySelectorAll('.sp-source-actions-menu');
        expect(menus).toHaveLength(2);
        expect(menus[0].querySelectorAll('.sp-source-actions-menu-item').map((item) => item.attrs.style)).toEqual([
            '--sp-menu-item-index:0;',
            '--sp-menu-item-index:1;',
            '--sp-menu-item-index:2;'
        ]);
        expect(menus[1].attrs['aria-label']).toBe('View source');
        const submenuItems = menus[1].querySelectorAll('.sp-source-actions-menu-item');
        expect(submenuItems.map((item) => item.attrs.style)).toEqual([
            '--sp-menu-item-index:0;',
            '--sp-menu-item-index:1;'
        ]);
        expect(submenuItems[0].dataset.treeDirection).toBe('up');
        expect(submenuItems[0].disabled).toBe(true);
        expect(submenuItems[0].attrs['aria-disabled']).toBe('true');
        expect(submenuItems[1].disabled).toBe(false);
        expect(submenuItems[1].attrs['aria-disabled']).toBeNull();
    });

    it('renders disabled source action menu items with aria-disabled state', () => {
        const layer = createRenderTestElement('div', { id: 'sp-source-actions-layer' });
        const sourcesByKey = new Map([['source-1', {
            key: 'source-1',
            title: 'Source One',
            isLoading: false,
            isDisabled: false
        }]]);
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment
            }),
            getShadowRoot: () => ({
                getElementById: jest.fn((id) => (id === 'sp-source-actions-layer' ? layer : null))
            }),
            getSourcesByKey: () => sourcesByKey,
            canOpenSourceActionMenu: () => true,
            findSourceActionButton: () => ({}),
            getActiveSourceActionSourceKey: () => 'source-1',
            getActiveSourceActionSubmenuAction: () => null,
            getSourceActionMenuPosition: () => ({ top: 20, left: 10, placement: 'bottom' }),
            getSourceActionMenuPositionState: () => ({ top: 20, left: 10, placement: 'bottom' }),
            setSourceActionMenuPosition: jest.fn(),
            getMessage: (key) => key,
            getSourceActionMenuItems: () => [
                { action: 'move-ungrouped', icon: 'drive_file_move_rtl', label: 'Move to Ungrouped', disabled: true },
                { action: 'delete-source', icon: 'delete', label: 'Delete', disabled: false }
            ],
            getSourceActionSubmenuItems: () => []
        });

        renderModule.renderSourceActionMenuLayer();

        const items = layer.querySelectorAll('.sp-source-actions-menu-item');
        expect(items[0].disabled).toBe(true);
        expect(items[0].attrs.disabled).toBe(true);
        expect(items[0].attrs['aria-disabled']).toBe('true');
        expect(items[1].disabled).toBe(false);
        expect(items[1].attrs['aria-disabled']).toBeNull();
    });

    it('keeps deleting state as plain text instead of rendering a count span', () => {
        const source = fs.readFileSync(path.join(__dirname, '../../src/content/content-render.js'), 'utf8');

        expect(source).toContain("? [getMessage('ui_deleting')]");
        expect(source).toContain(": createBatchCountMessageChildren('ui_delete_count', pendingBatchKeys.size, 'batch-delete')");
        expect(source).not.toContain("createBatchCountMessageChildren('ui_batch_add_tags_count'");
        expect(source).not.toContain("createBatchCountMessageChildren('ui_batch_remove_tags_count'");
        expect(source).not.toContain("createBatchCountMessageChildren('ui_batch_ungroup_count'");
    });

    it('tracks spotlight pointer coordinates and clears the active surface on leave', () => {
        const renderModule = createContentRender();
        const styleValues = {};
        const surface = {
            style: {
                setProperty: jest.fn((name, value) => {
                    styleValues[name] = value;
                }),
                removeProperty: jest.fn((name) => {
                    delete styleValues[name];
                })
            },
            classList: {
                add: jest.fn(),
                remove: jest.fn()
            },
            closest: jest.fn(() => surface),
            getBoundingClientRect: jest.fn(() => ({
                left: 10,
                top: 20,
                width: 100,
                height: 50
            }))
        };
        const listContainer = {};

        expect(renderModule.handleSpotlightPointerMove({
            target: surface,
            clientX: 42,
            clientY: 96
        }, listContainer)).toBe(surface);

        expect(styleValues).toEqual({
            '--sp-spotlight-x': '32px',
            '--sp-spotlight-y': '50px'
        });
        expect(surface.classList.add).toHaveBeenCalledWith('is-spotlight-active');
        expect(listContainer.__spActiveSpotlightSurface).toBe(surface);

        expect(renderModule.handleSpotlightPointerLeave({}, listContainer)).toBe(surface);
        expect(surface.classList.remove).toHaveBeenCalledWith('is-spotlight-active');
        expect(surface.style.removeProperty).toHaveBeenCalledWith('--sp-spotlight-x');
        expect(surface.style.removeProperty).toHaveBeenCalledWith('--sp-spotlight-y');
        expect(listContainer.__spActiveSpotlightSurface).toBeNull();
    });

    it('binds spotlight pointer tracking once on the list container', () => {
        const renderModule = createContentRender();
        const listContainer = {
            addEventListener: jest.fn()
        };

        renderModule.bindSpotlightPointerTracking(listContainer);
        renderModule.bindSpotlightPointerTracking(listContainer);

        expect(listContainer.addEventListener).toHaveBeenCalledTimes(2);
        expect(listContainer.addEventListener).toHaveBeenCalledWith('pointermove', expect.any(Function));
        expect(listContainer.addEventListener).toHaveBeenCalledWith('pointerleave', expect.any(Function));
        expect(listContainer.__spSpotlightTrackingBound).toBe(true);
    });

    it('renders list reveal indexes in visible tree order and caps long-list delay indexes', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const groupsById = new Map([
            ['root', {
                id: 'root',
                title: 'Root',
                enabled: true,
                collapsed: false,
                children: [
                    { type: 'source', key: 'source-1' },
                    { type: 'group', id: 'child' }
                ]
            }],
            ['child', {
                id: 'child',
                title: 'Child',
                enabled: true,
                collapsed: false,
                children: [{ type: 'source', key: 'source-2' }]
            }]
        ]);
        const sourcesByKey = new Map([
            ['source-1', { key: 'source-1', title: 'Source 1', enabled: true }],
            ['source-2', { key: 'source-2', title: 'Source 2', enabled: true }],
            ['loose', { key: 'loose', title: 'Loose', enabled: true }]
        ]);
        const tagsById = new Map([[
            'tag-1',
            { id: 'tag-1', label: 'Important', color: '#007AFF' }
        ]]);
        const resolveDirectionalTargetForRender = jest.fn((item, direction) => ({
            ok: (
                (item.id === 'root' && direction === 'down') ||
                (item.id === 'child' && (direction === 'up' || direction === 'out'))
            ),
            reason: 'test',
            target: null
        }));
        const createDirectionalTargetResolver = jest.fn(() => (
            resolveDirectionalTargetForRender
        ));
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: jest.fn((selector) => (selector === '#sources-list' ? listContainer : null)),
                getElementById: jest.fn((id) => (id === 'sources-list' ? listContainer : null)),
                appendChild: jest.fn()
            }),
            getState: () => ({
                root: [{ type: 'group', id: 'root' }],
                ungrouped: ['loose'],
                isBatchMode: false,
                activeTagId: 'tag-1'
            }),
            getGroupsById: () => groupsById,
            getTagsById: () => tagsById,
            getSourcesByKey: () => sourcesByKey,
            getSourceTagIds: (sourceKey) => (
                sourceKey === 'source-1' ? ['tag-1'] : []
            ),
            canOpenSourceActionMenu: () => true,
            resolveDirectionalTarget: jest.fn(() => {
                throw new Error('render should use its one snapshot resolver');
            }),
            createDirectionalTargetResolver,
            getMessage: (key, substitutions = []) => (
                substitutions.length > 0 ? `${key}:${substitutions.join('|')}` : key
            )
        });

        renderModule.render();

        const groups = findRenderTestNodesByClass(listContainer, 'group-container');
        const groupHeaders = findRenderTestNodesByClass(listContainer, 'group-header');
        const sources = findRenderTestNodesByClass(listContainer, 'source-item');
        const sourceActionButtons = findRenderTestNodesByClass(listContainer, 'sp-source-actions-button');
        const dragHandles = findRenderTestNodesByClass(listContainer, 'sp-drag-handle');
        const sourceCheckboxes = findRenderTestNodesByClass(listContainer, 'sp-checkbox');
        const groupChildren = findRenderTestNodesByClass(listContainer, 'group-children');
        const carets = findRenderTestNodesByClass(listContainer, 'sp-caret');
        const groupSwitches = findRenderTestNodesByClass(listContainer, 'sp-group-toggle-checkbox');
        const addSubgroupButtons = findRenderTestNodesByClass(listContainer, 'sp-add-subgroup-button');
        const isolateButtons = findRenderTestNodesByClass(listContainer, 'sp-isolate-button');
        const editButtons = findRenderTestNodesByClass(listContainer, 'sp-edit-button');
        const deleteButtons = findRenderTestNodesByClass(listContainer, 'sp-delete-button');
        const tagPills = findRenderTestNodesByClass(listContainer, 'sp-tag-pill');
        const ungroupedSections = findRenderTestNodesByClass(listContainer, 'ungrouped-section');
        const ungroupedLists = findRenderTestNodesByClass(listContainer, 'ungrouped-list');
        const treeOrderControls = findRenderTestNodesByClass(listContainer, 'sp-tree-order-controls');
        const treeOrderButtons = findRenderTestNodesByClass(listContainer, 'sp-tree-order-button');
        const glareButtons = findRenderTestNodesByClass(listContainer, 'sp-glare-hover');
        expect(groups.map((group) => [group.dataset.groupId, group.attrs.style])).toEqual([
            ['root', '--sp-tree-indent:0px;--sp-list-item-index:0;'],
            ['child', '--sp-tree-indent:12px;--sp-list-item-index:2;']
        ]);
        expect(groups.map((group) => [group.dataset.groupId, group.dataset.treeDepth])).toEqual([
            ['root', '0'],
            ['child', '1']
        ]);
        expect(sources.map((source) => [source.dataset.sourceKey, source.attrs.style])).toEqual([
            ['source-1', '--sp-list-item-index:1;'],
            ['source-2', '--sp-list-item-index:3;'],
            ['loose', '--sp-list-item-index:4;']
        ]);
        expect(sources.every((source) => source.className.includes('sp-spotlight-surface'))).toBe(true);
        expect(groupHeaders.every((header) => header.className.includes('sp-spotlight-surface'))).toBe(true);
        expect(sourceActionButtons.every((button) => button.className.includes('sp-glare-hover'))).toBe(true);
        expect(groups.every((group) => group.attrs.role === 'listitem')).toBe(true);
        expect(sources.every((source) => source.attrs.role === 'listitem')).toBe(true);
        expect(groupChildren.every((children) => children.attrs.role === 'list')).toBe(true);
        expect(groupChildren.every((children) => children.attrs['aria-hidden'] === 'false')).toBe(true);
        expect(groupChildren.every((children) => children.attrs.inert == null)).toBe(true);
        expect(carets.every((caret) => caret.attrs['aria-expanded'] === 'true')).toBe(true);
        expect(carets.map((caret) => caret.attrs['aria-controls'])).toEqual(
            groupChildren.map((children) => children.attrs.id)
        );
        expect(carets.map((caret) => caret.attrs['aria-label'])).toEqual([
            'ui_collapse_group_named:Root',
            'ui_collapse_group_named:Root / Child'
        ]);
        expect(groupSwitches.map((control) => control.attrs['aria-label'])).toEqual([
            'ui_disable_group_named:Root',
            'ui_disable_group_named:Root / Child'
        ]);
        expect(addSubgroupButtons.map((button) => button.attrs['aria-label'])).toEqual([
            'ui_add_subgroup_to:Root',
            'ui_add_subgroup_to:Root / Child'
        ]);
        expect(isolateButtons.map((button) => button.attrs['aria-label'])).toEqual([
            'ui_isolate_group_named:Root',
            'ui_isolate_group_named:Root / Child'
        ]);
        expect(editButtons.map((button) => button.attrs['aria-label'])).toEqual([
            'ui_rename_group_named:Root',
            'ui_rename_group_named:Root / Child'
        ]);
        expect(deleteButtons.map((button) => button.attrs['aria-label'])).toEqual([
            'ui_delete_group_named:Root',
            'ui_delete_group_named:Root / Child'
        ]);
        expect(sourceActionButtons.map((button) => button.attrs['aria-label'])).toEqual([
            'ui_source_actions_for:Root / Source 1',
            'ui_source_actions_for:Root / Child / Source 2',
            'ui_source_actions_for:ui_ungrouped / Loose'
        ]);
        expect(dragHandles.map((button) => [
            button.dataset.dragType,
            button.dataset.sourceKey || button.dataset.groupId,
            button.attrs['aria-label'],
            button.attrs['aria-describedby'],
            button.disabled
        ])).toEqual([
            ['group', 'root', 'ui_drag_handle_group:Root', 'sp-drag-group-instructions-2', false],
            ['source', 'source-1', 'ui_drag_handle_source:Root / Source 1', 'sp-drag-source-instructions-1', false],
            ['group', 'child', 'ui_drag_handle_group:Root / Child', 'sp-drag-group-instructions-1', false],
            ['source', 'source-2', 'ui_drag_handle_source:Root / Child / Source 2', 'sp-drag-source-instructions-2', false],
            ['source', 'loose', 'ui_drag_handle_source:ui_ungrouped / Loose', 'sp-drag-source-instructions-3', false]
        ]);
        expect([...groupHeaders, ...sources].every((row) => row.attrs.draggable === 'false')).toBe(true);
        expect(sourceCheckboxes.map((control) => control.attrs['aria-label'])).toEqual([
            'ui_source_enabled_checkbox:Root / Source 1',
            'ui_source_enabled_checkbox:Root / Child / Source 2',
            'ui_source_enabled_checkbox:ui_ungrouped / Loose'
        ]);
        expect(groups.map((group) => group.attrs['aria-label'])).toEqual([
            'Root',
            'Root / Child'
        ]);
        expect(sources.map((source) => source.attrs['aria-label'])).toEqual([
            'Root / Source 1',
            'Root / Child / Source 2',
            'ui_ungrouped / Loose'
        ]);
        expect(tagPills).toHaveLength(1);
        expect(tagPills[0].attrs['aria-pressed']).toBe('true');
        expect(ungroupedSections).toHaveLength(1);
        expect(ungroupedSections[0].attrs.role).toBe('listitem');
        expect(ungroupedLists).toHaveLength(1);
        expect(ungroupedLists[0].attrs.role).toBe('list');
        expect(ungroupedLists[0].attrs['aria-label']).toBe('ui_ungrouped');
        expect(listContainer.childNodes.every((child) => child.attrs?.role === 'listitem')).toBe(true);
        expect(treeOrderControls).toHaveLength(2);
        expect(treeOrderControls.every((controls) => controls.attrs.role === 'group')).toBe(true);
        expect(treeOrderControls.every((controls) => controls.attrs['aria-label'] === 'ui_tree_order')).toBe(true);
        expect(treeOrderButtons).toHaveLength(8);
        expect(treeOrderButtons.map((button) => [
            button.dataset.groupId,
            button.dataset.treeDirection,
            button.disabled,
            button.attrs['aria-disabled']
        ])).toEqual([
            ['root', 'up', true, 'true'],
            ['root', 'down', false, null],
            ['root', 'in', true, 'true'],
            ['root', 'out', true, 'true'],
            ['child', 'up', false, null],
            ['child', 'down', true, 'true'],
            ['child', 'in', true, 'true'],
            ['child', 'out', false, null]
        ]);
        expect(createDirectionalTargetResolver).toHaveBeenCalledTimes(1);
        expect(resolveDirectionalTargetForRender).toHaveBeenCalledTimes(8);
        expect(glareButtons.length).toBeGreaterThan(sourceActionButtons.length);

        listContainer.childNodes = [];
        listContainer.children = [];
        const longSourcesByKey = new Map();
        const longUngrouped = Array.from({ length: 12 }, (_, index) => {
            const key = `source-${index}`;
            longSourcesByKey.set(key, { key, title: key, enabled: true });
            return key;
        });
        const longRenderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: jest.fn((selector) => (selector === '#sources-list' ? listContainer : null)),
                getElementById: jest.fn((id) => (id === 'sources-list' ? listContainer : null)),
                appendChild: jest.fn()
            }),
            getState: () => ({
                root: [],
                ungrouped: longUngrouped,
                isBatchMode: false,
                activeTagId: null
            }),
            getSourcesByKey: () => longSourcesByKey,
            getMessage: (key) => key
        });

        longRenderModule.render();

        const longSources = findRenderTestNodesByClass(listContainer, 'source-item');
        expect(longSources[10].attrs.style).toBe('--sp-list-item-index:10;');
        expect(longSources[11].attrs.style).toBe('--sp-list-item-index:10;');
    });

    it('caps visual indentation at eight levels while retaining the full tree depth', () => {
        require('../../src/content/content-style-text.js');
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const groupsById = new Map();
        for (let level = 0; level < 12; level += 1) {
            groupsById.set(`group-${level}`, {
                id: `group-${level}`,
                title: `Group ${level}`,
                enabled: true,
                collapsed: false,
                children: level < 11
                    ? [{ type: 'group', id: `group-${level + 1}` }]
                    : []
            });
        }
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: jest.fn((selector) => (selector === '#sources-list' ? listContainer : null)),
                getElementById: jest.fn((id) => (id === 'sources-list' ? listContainer : null)),
                appendChild: jest.fn()
            }),
            getState: () => ({
                root: [{ type: 'group', id: 'group-0' }],
                ungrouped: [],
                isBatchMode: false
            }),
            getGroupsById: () => groupsById,
            getMessage: (key) => key
        });

        renderModule.render();

        const groups = findRenderTestNodesByClass(listContainer, 'group-container');
        expect(groups).toHaveLength(12);
        expect(groups[7].attrs.style).toContain('--sp-tree-indent:84px;');
        expect(groups[8].attrs.style).toContain('--sp-tree-indent:96px;');
        expect(groups[11].attrs.style).toContain('--sp-tree-indent:96px;');
        expect(groups[11].dataset.treeDepth).toBe('11');
        expect(extractCssBlock(
            global.NSM_CONTENT_STYLE_TEXT,
            '.group-container {'
        )).toContain('padding-left: var(--sp-tree-indent, 0px);');
    });

    it('renders a fifty-level imported tree without recursive traversal', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const groupsById = new Map();
        const depth = 50;
        for (let level = 0; level < depth; level += 1) {
            groupsById.set(`deep-group-${level}`, {
                id: `deep-group-${level}`,
                title: `Deep group ${level}`,
                enabled: true,
                collapsed: false,
                children: level < depth - 1
                    ? [{ type: 'group', id: `deep-group-${level + 1}` }]
                    : [{ type: 'source', key: 'deep-source' }]
            });
        }
        const sourceMatchesCurrentFilters = jest.fn(() => true);
        const isSourceEffectivelyEnabled = jest.fn(() => true);
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: jest.fn((selector) => (
                    selector === '#sources-list' ? listContainer : null
                )),
                getElementById: jest.fn((id) => (
                    id === 'sources-list' ? listContainer : null
                )),
                appendChild: jest.fn()
            }),
            getState: () => ({
                root: [{ type: 'group', id: 'deep-group-0' }],
                ungrouped: [],
                filterQuery: '',
                isBatchMode: false
            }),
            getGroupsById: () => groupsById,
            getSourcesByKey: () => new Map([[
                'deep-source',
                { key: 'deep-source', title: 'Deep source', enabled: true }
            ]]),
            sourceMatchesCurrentFilters,
            isSourceEffectivelyEnabled,
            getMessage: (key) => key
        });

        renderModule.render();

        const groups = findRenderTestNodesByClass(listContainer, 'group-container');
        expect(groups).toHaveLength(depth);
        expect(groups[depth - 1].dataset.treeDepth).toBe(String(depth - 1));
        expect(groups[depth - 1].attrs.style).toContain('--sp-tree-indent:96px;');
        const sources = findRenderTestNodesByClass(listContainer, 'source-item');
        const expectedGroupPath = Array.from(
            { length: depth },
            (_, level) => `Deep group ${level}`
        ).join(' / ');
        expect(groups[depth - 1].attrs['aria-label']).toBe(expectedGroupPath);
        expect(sources).toHaveLength(1);
        expect(sources[0].attrs['aria-label']).toBe(`${expectedGroupPath} / Deep source`);
        expect(sourceMatchesCurrentFilters).toHaveBeenCalledTimes(1);
        expect(isSourceEffectivelyEnabled).toHaveBeenCalledTimes(1);
    });

    it('caches filter results when an ungrouped source is counted and rendered', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const source = { key: 'cached-source', title: 'Cached source', enabled: true };
        const sourceMatchesCurrentFilters = jest.fn(() => true);
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: jest.fn((selector) => (
                    selector === '#sources-list' ? listContainer : null
                )),
                getElementById: jest.fn((id) => (
                    id === 'sources-list' ? listContainer : null
                )),
                appendChild: jest.fn()
            }),
            getState: () => ({
                root: [],
                ungrouped: [source.key],
                filterQuery: '',
                isBatchMode: false
            }),
            getSourcesByKey: () => new Map([[source.key, source]]),
            sourceMatchesCurrentFilters,
            getMessage: (key) => key
        });

        renderModule.render();

        expect(findRenderTestNodesByClass(listContainer, 'source-item')).toHaveLength(1);
        expect(sourceMatchesCurrentFilters).toHaveBeenCalledTimes(1);
    });

    it('windows large logical source lists with twenty-row overscan and explicit metadata', () => {
        const sourceCount = 100;
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        listContainer.scrollTop = 50 * 44;
        listContainer.clientHeight = 2 * 44;
        const sources = Array.from({ length: sourceCount }, (_, index) => ({
            key: `source-${index}`,
            title: `Source ${index}`,
            enabled: true
        }));
        const sourcesByKey = new Map(sources.map((source) => [source.key, source]));
        const renderModule = createContentRender({
            el: createRenderTestElement,
            sourceWindowThreshold: 5,
            sourceWindowRowHeight: 44,
            getDocument: () => ({
                activeElement: null,
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                activeElement: null,
                querySelector: jest.fn((selector) => (
                    selector === '#sources-list' ? listContainer : null
                )),
                getElementById: jest.fn((id) => (
                    id === 'sources-list' ? listContainer : null
                )),
                appendChild: jest.fn()
            }),
            getState: () => ({
                root: sources.map((source) => ({ type: 'source', key: source.key })),
                ungrouped: [],
                filterQuery: '',
                isBatchMode: false
            }),
            getSourcesByKey: () => sourcesByKey,
            getMessage: (key) => key
        });

        renderModule.render();

        const materialized = findRenderTestNodesByClass(listContainer, 'source-item');
        expect(materialized.map((row) => row.dataset.sourceKey)).toEqual(
            sources.slice(30, 72).map((source) => source.key)
        );
        expect(materialized[0].getAttribute('aria-posinset')).toBe('31');
        expect(materialized[0].getAttribute('aria-setsize')).toBe('100');
        const spacers = findRenderTestNodesByClass(listContainer, 'sp-source-window-spacer');
        expect(spacers.map((spacer) => spacer.dataset.sourceWindowRows)).toEqual(['30', '28']);
        expect(listContainer.dataset).toEqual(expect.objectContaining({
            sourceWindowingActive: 'true',
            logicalTotal: '100',
            logicalVisible: '100',
            materializedSources: '42',
            renderGeneration: '1',
            windowStart: '30',
            windowEnd: '72',
            pinnedCount: '0'
        }));
        expect(renderModule.getSourceWindowMetadata()).toEqual(expect.objectContaining({
            active: true,
            logicalTotal: 100,
            logicalVisible: 100,
            materializedSources: 42,
            start: 30,
            end: 72,
            overscan: 20
        }));
        expect(renderModule.getVisibleLogicalSourceKeys()).toEqual(
            sources.map((source) => source.key)
        );
    });

    it('keeps expanded group structure while windowing a flattened logical source projection', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        listContainer.scrollTop = 140 * 44;
        listContainer.clientHeight = 2 * 44;
        const sources = Array.from({ length: 300 }, (_, index) => ({
            key: `grouped-source-${index}`,
            title: `Grouped source ${index}`,
            enabled: true
        }));
        const sourcesByKey = new Map(sources.map((source) => [source.key, source]));
        const groups = Array.from({ length: 3 }, (_, groupIndex) => ({
            id: `window-group-${groupIndex}`,
            title: `Window group ${groupIndex}`,
            enabled: true,
            collapsed: false,
            children: sources
                .slice(groupIndex * 100, (groupIndex + 1) * 100)
                .map((source) => ({ type: 'source', key: source.key }))
        }));
        const groupsById = new Map(groups.map((group) => [group.id, group]));
        const renderModule = createContentRender({
            el: createRenderTestElement,
            sourceWindowThreshold: 5,
            sourceWindowRowHeight: 44,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                activeElement: null,
                querySelector: (selector) => (
                    selector === '#sources-list' ? listContainer : null
                ),
                getElementById: (id) => (id === 'sources-list' ? listContainer : null),
                appendChild: jest.fn()
            }),
            getState: () => ({
                root: groups.map((group) => ({ type: 'group', id: group.id })),
                ungrouped: [],
                filterQuery: '',
                isBatchMode: false
            }),
            getGroupsById: () => groupsById,
            getSourcesByKey: () => sourcesByKey,
            getParentMap: () => new Map(
                sources.map((source, index) => [
                    source.key,
                    groups[Math.floor(index / 100)].id
                ])
            ),
            getMessage: (key) => key
        });

        renderModule.render();

        expect(findRenderTestNodesByClass(listContainer, 'group-container')).toHaveLength(3);
        expect(
            findRenderTestNodesByClass(listContainer, 'source-item')
                .map((row) => row.dataset.sourceKey)
        ).toEqual(
            sources.slice(120, 162).map((source) => source.key)
        );
        expect(listContainer.dataset).toEqual(expect.objectContaining({
            sourceWindowingActive: 'true',
            logicalVisible: '300',
            materializedSources: '42',
            windowStart: '120',
            windowEnd: '162'
        }));
    });

    it('keeps batch-visible selection logical while only a source window is materialized', () => {
        const sourceCount = 100;
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        listContainer.scrollTop = 50 * 44;
        listContainer.clientHeight = 2 * 44;
        const sources = Array.from({ length: sourceCount }, (_, index) => ({
            key: `batch-source-${index}`,
            title: `Batch source ${index}`,
            enabled: true
        }));
        const sourcesByKey = new Map(sources.map((source) => [source.key, source]));
        const pendingBatchKeys = new Set(sources.map((source) => source.key));
        const renderModule = createContentRender({
            el: createRenderTestElement,
            sourceWindowThreshold: 5,
            sourceWindowRowHeight: 44,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: (selector) => (
                    selector === '#sources-list' ? listContainer : null
                ),
                getElementById: (id) => (id === 'sources-list' ? listContainer : null),
                appendChild: jest.fn()
            }),
            getState: () => ({
                root: sources.map((source) => ({ type: 'source', key: source.key })),
                ungrouped: [],
                filterQuery: '',
                isBatchMode: true
            }),
            getSourcesByKey: () => sourcesByKey,
            getPendingBatchKeys: () => pendingBatchKeys,
            getMessage: (key) => key
        });

        renderModule.render();

        expect(findRenderTestNodesByClass(listContainer, 'source-item')).toHaveLength(42);
        const selectVisible = findRenderTestNodesByClass(
            listContainer,
            'sp-batch-select-visible-btn'
        )[0];
        const clearHidden = findRenderTestNodesByClass(
            listContainer,
            'sp-batch-clear-hidden-selection-btn'
        )[0];
        expect(selectVisible.disabled).toBe(true);
        expect(clearHidden.disabled).toBe(true);
        expect(pendingBatchKeys.size).toBe(sourceCount);
        expect(listContainer.dataset).toEqual(expect.objectContaining({
            pendingSelected: '100',
            visibleSelected: '100',
            hiddenSelected: '0',
            visibleBatchOperable: '100',
            materializedSources: '42'
        }));
    });

    it('materializes focused, action, and drag sources outside the window and pins drag rows until drag ends', () => {
        const sourceCount = 100;
        const listContainer = createRenderTestElement('div', {
            id: 'sources-list',
            className: 'sp-drag-active'
        });
        listContainer.scrollTop = 50 * 44;
        listContainer.clientHeight = 2 * 44;
        let dragActive = true;
        let renderedDragRows = [createRenderTestElement('div', {
            className: 'source-item dragging',
            dataset: { sourceKey: 'source-99' }
        })];
        listContainer.classList.contains = (className) => (
            className === 'sp-drag-active' && dragActive
        );
        listContainer.querySelectorAll = (selector) => (
            selector === '.source-item.dragging' ? renderedDragRows : []
        );
        const focusedRow = createRenderTestElement('div', {
            className: 'source-item',
            dataset: { sourceKey: 'source-1' }
        });
        const focusedControl = {
            closest: jest.fn(() => focusedRow)
        };
        const sources = Array.from({ length: sourceCount }, (_, index) => ({
            key: `source-${index}`,
            title: `Source ${index}`,
            enabled: true
        }));
        const sourcesByKey = new Map(sources.map((source) => [source.key, source]));
        const shadowRoot = {
            activeElement: focusedControl,
            querySelector: (selector) => (
                selector === '#sources-list' ? listContainer : null
            ),
            getElementById: (id) => (id === 'sources-list' ? listContainer : null),
            appendChild: jest.fn()
        };
        const renderModule = createContentRender({
            el: createRenderTestElement,
            sourceWindowThreshold: 5,
            sourceWindowRowHeight: 44,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => shadowRoot,
            getState: () => ({
                root: sources.map((source) => ({ type: 'source', key: source.key })),
                ungrouped: [],
                filterQuery: '',
                isBatchMode: false
            }),
            getSourcesByKey: () => sourcesByKey,
            getActiveSourceActionSourceKey: () => 'source-0',
            getMessage: (key) => key
        });

        renderModule.render();

        const materializedKeys = new Set(
            findRenderTestNodesByClass(listContainer, 'source-item')
                .map((row) => row.dataset.sourceKey)
        );
        expect(materializedKeys).toEqual(new Set([
            'source-0',
            'source-1',
            ...sources.slice(30, 72).map((source) => source.key),
            'source-99'
        ]));
        expect(listContainer.dataset.pinnedCount).toBe('3');

        renderedDragRows = [];
        expect(renderModule.collectSourceWindowPinnedKeys(listContainer)).toContain('source-99');
        dragActive = false;
        listContainer.className = '';
        expect(renderModule.collectSourceWindowPinnedKeys(listContainer)).not.toContain('source-99');
    });

    it('activates source windowing only at the configured logical threshold', () => {
        const listContainer = {
            scrollTop: 44 * 50,
            clientHeight: 44 * 2
        };
        const renderModule = createContentRender({
            sourceWindowThreshold: 240,
            sourceWindowRowHeight: 44,
            sourceWindowOverscan: 20
        });

        expect(renderModule.resolveSourceWindowRange(listContainer, 239)).toEqual({
            active: false,
            start: 0,
            end: 239,
            overscan: 20,
            rowHeight: 44
        });
        expect(renderModule.resolveSourceWindowRange(listContainer, 240)).toEqual({
            active: true,
            start: 30,
            end: 72,
            overscan: 20,
            rowHeight: 44
        });
    });

    it('uses a mounted source rect when fixed scrollTop math would skip the actual viewport ordinal', () => {
        const listContainer = createWindowGeometryList({
            scrollTop: 229 * 44,
            clientHeight: 250,
            nodes: [
                createWindowGeometryNode({
                    kind: 'spacer',
                    start: 0,
                    end: 202,
                    top: -8800,
                    bottom: 100
                }),
                createWindowGeometryNode({
                    kind: 'source',
                    ordinal: 202,
                    top: 100,
                    bottom: 144
                }),
                createWindowGeometryNode({
                    kind: 'spacer',
                    start: 203,
                    end: 260,
                    top: 144,
                    bottom: 2652
                })
            ]
        });
        const renderModule = createContentRender({
            sourceWindowThreshold: 1,
            sourceWindowRowHeight: 44,
            sourceWindowOverscan: 20
        });

        const range = renderModule.resolveSourceWindowRange(
            listContainer,
            260,
            { useMountedGeometry: true }
        );

        expect(range).toEqual(expect.objectContaining({ active: true }));
        expect(range.start).toBeLessThanOrEqual(202);
        expect(range.end).toBeGreaterThan(202);
        expect(range.start).toBeLessThan(209);
    });

    it('uses a positive trailing spacer to keep the terminal ordinal materializable and clamped', () => {
        const listContainer = createWindowGeometryList({
            // Group headers can make native scrollTop much larger than the
            // logical source-row footprint. The visible trailing spacer is the
            // authoritative mapping in that case.
            scrollTop: 50_000,
            clientHeight: 250,
            nodes: [
                createWindowGeometryNode({
                    kind: 'spacer',
                    start: 240,
                    end: 260,
                    top: 80,
                    bottom: 400
                })
            ]
        });
        const renderModule = createContentRender({
            sourceWindowThreshold: 1,
            sourceWindowRowHeight: 44,
            sourceWindowOverscan: 20
        });

        const range = renderModule.resolveSourceWindowRange(
            listContainer,
            260,
            { useMountedGeometry: true }
        );

        expect(range).toEqual(expect.objectContaining({ active: true, end: 260 }));
        expect(range.start).toBeGreaterThanOrEqual(0);
        expect(range.start).toBeLessThan(range.end);
        expect(range.start).toBeLessThanOrEqual(259);
    });

    it('does not use a zero-height folded pin as the mounted-window anchor', () => {
        const listContainer = createWindowGeometryList({
            scrollTop: 229 * 44,
            clientHeight: 250,
            nodes: [
                createWindowGeometryNode({
                    kind: 'source',
                    ordinal: 1,
                    top: 100,
                    bottom: 100,
                    folded: true
                }),
                createWindowGeometryNode({
                    kind: 'source',
                    ordinal: 202,
                    top: 100,
                    bottom: 144
                }),
                createWindowGeometryNode({
                    kind: 'spacer',
                    start: 203,
                    end: 260,
                    top: 144,
                    bottom: 2652
                })
            ]
        });
        const renderModule = createContentRender({
            sourceWindowThreshold: 1,
            sourceWindowRowHeight: 44,
            sourceWindowOverscan: 20
        });

        const range = renderModule.resolveSourceWindowRange(
            listContainer,
            260,
            { useMountedGeometry: true }
        );

        expect(range.start).toBeGreaterThan(1);
        expect(range.start).toBeLessThanOrEqual(202);
        expect(range.end).toBeGreaterThan(202);
    });

    it('ignores positive source and spacer rects clipped inside a folded group', () => {
        const foldedGroup = {};
        const clippedOrigin = createWindowGeometryNode({
            kind: 'source',
            ordinal: 1,
            top: 100,
            bottom: 144
        });
        const clippedSpacer = createWindowGeometryNode({
            kind: 'spacer',
            start: 2,
            end: 202,
            top: 144,
            bottom: 350
        });
        [clippedOrigin, clippedSpacer].forEach((node) => {
            node.closest = (selector) => (
                selector === '.group-container.sp-drag-folded' ? foldedGroup : null
            );
        });
        const listContainer = createWindowGeometryList({
            scrollTop: 229 * 44,
            clientHeight: 250,
            nodes: [
                clippedOrigin,
                clippedSpacer,
                createWindowGeometryNode({
                    kind: 'source',
                    ordinal: 202,
                    top: 100,
                    bottom: 144
                }),
                createWindowGeometryNode({
                    kind: 'spacer',
                    start: 203,
                    end: 260,
                    top: 144,
                    bottom: 2652
                })
            ]
        });
        const renderModule = createContentRender({
            sourceWindowThreshold: 1,
            sourceWindowRowHeight: 44,
            sourceWindowOverscan: 20
        });

        const range = renderModule.resolveSourceWindowRange(
            listContainer,
            260,
            { useMountedGeometry: true }
        );

        expect(range.start).toBeGreaterThan(1);
        expect(range.start).toBeLessThanOrEqual(202);
        expect(range.end).toBeGreaterThan(202);
    });

    it('does not reuse old mounted ordinals after a filtered logical projection changes', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        listContainer.scrollTop = 229 * 44;
        listContainer.clientHeight = 250;
        listContainer.getBoundingClientRect = () => ({
            top: 100,
            bottom: 350,
            height: 250,
            left: 0,
            right: 320,
            width: 320
        });
        const staleGeometry = createWindowGeometryNode({
            kind: 'source',
            ordinal: 100,
            top: 100,
            bottom: 144
        });
        const originalQuerySelectorAll = listContainer.querySelectorAll.bind(listContainer);
        listContainer.querySelectorAll = jest.fn((selector) => {
            const value = String(selector);
            if (
                value.includes('source-window-ordinal')
                || value.includes('sp-source-window-spacer')
            ) {
                return [staleGeometry];
            }
            return originalQuerySelectorAll(selector);
        });

        const sources = Array.from({ length: 260 }, (_, index) => ({
            key: `projection-source-${index}`,
            title: `Projection source ${index}`,
            enabled: true
        }));
        const sourcesByKey = new Map(sources.map((source) => [source.key, source]));
        const state = {
            root: sources.map((source) => ({ type: 'source', key: source.key })),
            ungrouped: [],
            filterQuery: '',
            isBatchMode: false
        };
        let filterToEvenSources = false;
        const renderModule = createContentRender({
            el: createRenderTestElement,
            sourceWindowThreshold: 1,
            sourceWindowRowHeight: 44,
            sourceWindowOverscan: 20,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                activeElement: null,
                querySelector: (selector) => (
                    selector === '#sources-list' ? listContainer : null
                ),
                getElementById: (id) => (id === 'sources-list' ? listContainer : null),
                appendChild: jest.fn()
            }),
            getState: () => state,
            getSourcesByKey: () => sourcesByKey,
            sourceMatchesCurrentFilters: (source) => (
                !filterToEvenSources || Number(source.key.split('-').pop()) % 2 === 0
            ),
            getMessage: (key) => key
        });

        renderModule.render();
        expect(listContainer.dataset.windowStart).toBe('209');

        filterToEvenSources = true;
        // The geometry query below represents stale pre-patch DOM. Clear the
        // lightweight render fixture's children so patch reconciliation itself
        // does not become part of this projection-guard unit test.
        listContainer.childNodes = [];
        listContainer.children = [];
        listContainer.querySelectorAll.mockClear();
        renderModule.render();

        expect(listContainer.querySelectorAll).not.toHaveBeenCalledWith(
            '.source-item[data-source-window-ordinal], .sp-source-window-spacer'
        );
        // 130 surviving sources clamp the fixed scrollTop mapping at ordinal 129;
        // the stale ordinal 100 must not pull the next range back to 80.
        expect(listContainer.dataset.windowStart).toBe('109');
        expect(listContainer.dataset.windowEnd).toBe('130');
    });

    it('reconciles reversed stable-key rows with linear child-list access', () => {
        const rowCount = 300;
        let childNodeReads = 0;
        const backingChildren = Array.from({ length: rowCount }, (_, index) => {
            const row = createRenderTestElement('div', {
                className: 'source-item',
                dataset: { sourceKey: `linear-${index}` }
            });
            row.attributes = [];
            return row;
        });
        const target = {
            get childNodes() {
                childNodeReads += 1;
                return backingChildren;
            },
            appendChild(node) {
                backingChildren.push(node);
                node.parentNode = this;
                return node;
            },
            insertBefore(node, referenceNode) {
                const currentIndex = backingChildren.indexOf(node);
                if (currentIndex >= 0) backingChildren.splice(currentIndex, 1);
                const referenceIndex = referenceNode
                    ? backingChildren.indexOf(referenceNode)
                    : -1;
                backingChildren.splice(
                    referenceIndex >= 0 ? referenceIndex : backingChildren.length,
                    0,
                    node
                );
                node.parentNode = this;
                return node;
            },
            removeChild(node) {
                const index = backingChildren.indexOf(node);
                if (index >= 0) backingChildren.splice(index, 1);
                return node;
            }
        };
        backingChildren.forEach((row) => {
            row.parentNode = target;
        });
        const originalRowsByKey = new Map(
            backingChildren.map((row) => [row.dataset.sourceKey, row])
        );
        const fragment = createRenderTestFragment();
        backingChildren.slice().reverse().forEach((row) => {
            const sourceRow = createRenderTestElement('div', {
                className: 'source-item',
                dataset: { sourceKey: row.dataset.sourceKey }
            });
            sourceRow.attributes = [];
            fragment.appendChild(sourceRow);
        });
        const renderModule = createContentRender({});

        renderModule.patchChildren(target, fragment);

        expect(backingChildren.map((row) => row.dataset.sourceKey)).toEqual(
            Array.from(originalRowsByKey.keys()).reverse()
        );
        backingChildren.forEach((row) => {
            expect(row).toBe(originalRowsByKey.get(row.dataset.sourceKey));
        });
        expect(childNodeReads).toBeLessThanOrEqual(rowCount + 5);
    });

    describe('scrolling a windowed list', () => {
        const createScrollableList = ({ dragActive = false } = {}) => {
            const listContainer = createRenderTestElement('div', {
                id: 'sources-list',
                className: dragActive ? 'sp-drag-active' : ''
            });
            listContainer.scrollTop = 0;
            listContainer.clientHeight = 10 * 44;
            const sourcesByKey = new Map(Array.from({ length: 300 }, (_, index) => [
                `scroll-source-${index}`,
                { key: `scroll-source-${index}`, title: `Scroll source ${index}`, enabled: true }
            ]));
            const frameCallbacks = [];
            const onAfterRender = jest.fn();
            const renderModule = createContentRender({
                el: createRenderTestElement,
                sourceWindowRowHeight: 44,
                getWindow: () => ({
                    requestAnimationFrame: (callback) => frameCallbacks.push(callback)
                }),
                getDocument: () => ({
                    createDocumentFragment: createRenderTestFragment,
                    createElement: (tag) => createRenderTestElement(tag)
                }),
                getShadowRoot: () => ({
                    querySelector: (selector) => (selector === '#sources-list' ? listContainer : null),
                    getElementById: (id) => (id === 'sources-list' ? listContainer : null),
                    appendChild: jest.fn()
                }),
                getState: () => ({
                    root: Array.from(sourcesByKey.keys(), (key) => ({ type: 'source', key })),
                    ungrouped: [],
                    filterQuery: '',
                    isBatchMode: false
                }),
                getSourcesByKey: () => sourcesByKey,
                // The lightweight test nodes cannot be patched in place.
                onBeforeRowsPatch: () => { listContainer.childNodes = []; },
                onAfterRender,
                getMessage: (key) => key
            });
            renderModule.render();
            onAfterRender.mockClear();
            const onScroll = listContainer.addEventListener.mock.calls
                .find(([type]) => type === 'scroll')[1];
            const scrollToRow = (row) => {
                listContainer.scrollTop = row * 44;
                onScroll();
            };
            return { frameCallbacks, listContainer, onAfterRender, renderModule, scrollToRow };
        };

        it('does not render while the mounted rows still cover the viewport', () => {
            const { frameCallbacks, onAfterRender, scrollToRow } = createScrollableList();

            for (let row = 1; row <= 10; row += 1) scrollToRow(row);

            expect(frameCallbacks).toHaveLength(0);
            expect(onAfterRender).not.toHaveBeenCalled();
        });

        it('renders once per frame when scrolling uses up half of the overscan', () => {
            const {
                frameCallbacks, listContainer, onAfterRender, scrollToRow
            } = createScrollableList();

            scrollToRow(11);
            scrollToRow(12);
            expect(frameCallbacks).toHaveLength(1);
            frameCallbacks[0]();
            expect(onAfterRender).toHaveBeenCalledTimes(1);
            expect(listContainer.dataset.windowEnd).toBe('42');

            // The new window is the reference for the next check, in both directions.
            scrollToRow(15);
            scrollToRow(1);
            expect(frameCallbacks).toHaveLength(1);
            scrollToRow(290);
            expect(frameCallbacks).toHaveLength(2);
        });

        it('mounts the first and last rows when scrolling reaches either end', () => {
            const { frameCallbacks, listContainer, scrollToRow } = createScrollableList();

            scrollToRow(28);
            frameCallbacks.pop()();
            expect(listContainer.dataset.windowStart).toBe('8');
            scrollToRow(0);
            expect(frameCallbacks).toHaveLength(1);
            frameCallbacks.pop()();
            expect(listContainer.dataset.windowStart).toBe('0');

            scrollToRow(265);
            frameCallbacks.pop()();
            expect(listContainer.dataset.windowEnd).toBe('295');
            scrollToRow(290);
            frameCallbacks.pop()();
            expect(listContainer.dataset.windowEnd).toBe('300');
        });

        it('keeps rendering on every scrolled frame during a drag', () => {
            const { frameCallbacks, scrollToRow } = createScrollableList({ dragActive: true });

            scrollToRow(1);

            expect(frameCallbacks).toHaveLength(1);
        });

        it('still renders a content change that does not move the window', () => {
            const { frameCallbacks, onAfterRender, renderModule, scrollToRow } = createScrollableList();

            scrollToRow(1);
            renderModule.scheduleRender();
            frameCallbacks[0]();

            expect(onAfterRender).toHaveBeenCalledTimes(1);
        });
    });

    it('coalesces scheduled renders to one callback per animation frame', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const frameCallbacks = [];
        const onAfterRender = jest.fn();
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getWindow: () => ({
                requestAnimationFrame: (callback) => {
                    frameCallbacks.push(callback);
                    return frameCallbacks.length;
                }
            }),
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: jest.fn((selector) => (
                    selector === '#sources-list' ? listContainer : null
                )),
                getElementById: jest.fn((id) => (
                    id === 'sources-list' ? listContainer : null
                )),
                appendChild: jest.fn()
            }),
            getState: () => ({
                root: [],
                ungrouped: [],
                filterQuery: '',
                isBatchMode: false
            }),
            onAfterRender,
            getMessage: (key) => key
        });

        expect(renderModule.scheduleRender()).toBe(true);
        expect(renderModule.scheduleRender()).toBe(false);
        expect(renderModule.isRenderScheduled()).toBe(true);
        expect(frameCallbacks).toHaveLength(1);

        frameCallbacks[0]();

        expect(renderModule.isRenderScheduled()).toBe(false);
        expect(onAfterRender).toHaveBeenCalledTimes(1);
        expect(renderModule.scheduleRender()).toBe(true);
        expect(frameCallbacks).toHaveLength(2);
    });

    it('flushes an immediate render without waiting for an animation frame', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const frameCallbacks = [];
        const cancelAnimationFrame = jest.fn();
        const onAfterRender = jest.fn();
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getWindow: () => ({
                requestAnimationFrame: (callback) => {
                    frameCallbacks.push(callback);
                    return frameCallbacks.length;
                },
                cancelAnimationFrame
            }),
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: jest.fn((selector) => (
                    selector === '#sources-list' ? listContainer : null
                )),
                getElementById: jest.fn((id) => (
                    id === 'sources-list' ? listContainer : null
                )),
                appendChild: jest.fn()
            }),
            getState: () => ({
                root: [],
                ungrouped: [],
                filterQuery: '',
                isBatchMode: false
            }),
            onAfterRender,
            getMessage: (key) => key
        });

        expect(renderModule.scheduleRender({ flushImmediately: true })).toBe(true);
        expect(frameCallbacks).toHaveLength(0);
        expect(renderModule.isRenderScheduled()).toBe(false);
        expect(onAfterRender).toHaveBeenCalledTimes(1);
        expect(cancelAnimationFrame).not.toHaveBeenCalled();
    });

    it('flushes an existing scheduled render without creating a second render', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const frameCallbacks = [];
        const cancelAnimationFrame = jest.fn();
        const onAfterRender = jest.fn();
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getWindow: () => ({
                requestAnimationFrame: (callback) => {
                    frameCallbacks.push(callback);
                    return frameCallbacks.length;
                },
                cancelAnimationFrame
            }),
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: jest.fn((selector) => (
                    selector === '#sources-list' ? listContainer : null
                )),
                getElementById: jest.fn((id) => (
                    id === 'sources-list' ? listContainer : null
                )),
                appendChild: jest.fn()
            }),
            getState: () => ({
                root: [],
                ungrouped: [],
                filterQuery: '',
                isBatchMode: false
            }),
            onAfterRender,
            getMessage: (key) => key
        });

        expect(renderModule.scheduleRender()).toBe(true);
        expect(renderModule.scheduleRender({ flushImmediately: true })).toBe(true);
        expect(frameCallbacks).toHaveLength(1);
        expect(onAfterRender).toHaveBeenCalledTimes(1);
        frameCallbacks[0]();

        expect(onAfterRender).toHaveBeenCalledTimes(1);
        expect(cancelAnimationFrame).toHaveBeenCalledWith(1);
    });

    it('keeps a replacement text node when reconciliation removes an inline editor', () => {
        const target = {
            childNodes: [],
            appendChild(node) {
                this.childNodes.push(node);
                node.parentNode = this;
                return node;
            },
            insertBefore(node, referenceNode) {
                const index = this.childNodes.indexOf(referenceNode);
                this.childNodes.splice(index < 0 ? this.childNodes.length : index, 0, node);
                node.parentNode = this;
                return node;
            },
            replaceChild(replacement, previous) {
                const index = this.childNodes.indexOf(previous);
                this.childNodes[index] = replacement;
                replacement.parentNode = this;
                previous.parentNode = null;
                return previous;
            },
            removeChild(node) {
                this.childNodes = this.childNodes.filter((candidate) => candidate !== node);
                node.parentNode = null;
                return node;
            }
        };
        const inlineInput = {
            nodeType: 1,
            nodeName: 'INPUT',
            cloneNode: jest.fn()
        };
        const sourceText = {
            nodeType: 3,
            nodeName: '#text',
            textContent: 'Batch drag destination',
            cloneNode() {
                return {
                    nodeType: 3,
                    nodeName: '#text',
                    textContent: this.textContent,
                    cloneNode: this.cloneNode
                };
            }
        };
        target.appendChild(inlineInput);
        const renderModule = createContentRender({});

        renderModule.patchChildren(target, {
            childNodes: [sourceText]
        });

        expect(target.childNodes).toHaveLength(1);
        expect(target.childNodes[0]).not.toBe(inlineInput);
        expect(target.childNodes[0].textContent).toBe('Batch drag destination');
    });

    it('reorders source rows by stable key without replacing existing row nodes', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const firstRow = createRenderTestElement('div', {
            className: 'source-item',
            dataset: { sourceKey: 'first' }
        });
        const secondRow = createRenderTestElement('div', {
            className: 'source-item',
            dataset: { sourceKey: 'second' }
        });
        [listContainer, firstRow, secondRow].forEach((node) => {
            node.attributes = [];
        });
        listContainer.insertBefore = function insertBefore(node, referenceNode) {
            this.childNodes = this.childNodes.filter((candidate) => candidate !== node);
            this.children = this.children.filter((candidate) => candidate !== node);
            const index = referenceNode ? this.childNodes.indexOf(referenceNode) : -1;
            const insertionIndex = index >= 0 ? index : this.childNodes.length;
            this.childNodes.splice(insertionIndex, 0, node);
            this.children.splice(insertionIndex, 0, node);
            node.parentNode = this;
            return node;
        };
        listContainer.appendChild(firstRow);
        listContainer.appendChild(secondRow);

        const nextSecondRow = createRenderTestElement('div', {
            className: 'source-item',
            dataset: { sourceKey: 'second' }
        });
        const nextFirstRow = createRenderTestElement('div', {
            className: 'source-item',
            dataset: { sourceKey: 'first' }
        });
        nextSecondRow.attributes = [];
        nextFirstRow.attributes = [];
        const sourceFragment = createRenderTestFragment();
        sourceFragment.appendChild(nextSecondRow);
        sourceFragment.appendChild(nextFirstRow);
        const renderModule = createContentRender({
            getMessage: (key) => key
        });

        renderModule.patchChildren(listContainer, sourceFragment);

        expect(listContainer.childNodes).toEqual([secondRow, firstRow]);
        expect(listContainer.childNodes[0]).toBe(secondRow);
        expect(listContainer.childNodes[1]).toBe(firstRow);
    });

    it('renders state.root entries interleaved in order (source between two folders)', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const groupsById = new Map([
            ['g1', { id: 'g1', title: 'Folder 1', enabled: true, collapsed: false, children: [] }],
            ['g2', { id: 'g2', title: 'Folder 2', enabled: true, collapsed: false, children: [] }]
        ]);
        const sourcesByKey = new Map([
            ['mid', { key: 'mid', title: 'Mid Source', enabled: true }],
            ['bin', { key: 'bin', title: 'Bin Source', enabled: true }]
        ]);
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: jest.fn((selector) => (selector === '#sources-list' ? listContainer : null)),
                getElementById: jest.fn((id) => (id === 'sources-list' ? listContainer : null)),
                appendChild: jest.fn()
            }),
            getState: () => ({
                root: [
                    { type: 'group', id: 'g1' },
                    { type: 'source', key: 'mid' },
                    { type: 'group', id: 'g2' }
                ],
                ungrouped: ['bin'],
                isBatchMode: false,
                activeTagId: null
            }),
            getGroupsById: () => groupsById,
            getSourcesByKey: () => sourcesByKey,
            getMessage: (key) => key
        });

        renderModule.render();

        const ordered = listContainer.childNodes
            .filter((node) => node && typeof node === 'object')
            .map((node) => {
                const classes = String(node.className || '').split(/\s+/);
                if (classes.includes('group-container')) return ['group', node.dataset.groupId];
                if (classes.includes('source-item')) return ['source', node.dataset.sourceKey];
                if (classes.includes('ungrouped-section')) return ['section', null];
                return ['other', node.className];
            });
        // Task 1 (migration step 1 of 2): the bin still renders as a flat
        // ungrouped-header + source items; Task 2 wraps it in .ungrouped-section.
        // Assert only the interleaved root sequence proved by this step.
        expect(ordered.slice(0, 3)).toEqual([
            ['group', 'g1'],
            ['source', 'mid'],
            ['group', 'g2']
        ]);
    });

    it('wraps the ungrouped bin in an .ungrouped-section container (header + sources inside)', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const sourcesByKey = new Map([
            ['b1', { key: 'b1', title: 'Bin One', enabled: true }],
            ['b2', { key: 'b2', title: 'Bin Two', enabled: true }]
        ]);
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: jest.fn((selector) => (selector === '#sources-list' ? listContainer : null)),
                getElementById: jest.fn((id) => (id === 'sources-list' ? listContainer : null)),
                appendChild: jest.fn()
            }),
            getState: () => ({
                root: [],
                ungrouped: ['b1', 'b2'],
                isBatchMode: false,
                activeTagId: null
            }),
            getGroupsById: () => new Map(),
            getSourcesByKey: () => sourcesByKey,
            getMessage: (key) => key
        });

        renderModule.render();

        const sections = findRenderTestNodesByClass(listContainer, 'ungrouped-section');
        expect(sections).toHaveLength(1);
        const section = sections[0];
        const ungroupedList = findRenderTestNodesByClass(section, 'ungrouped-list')[0];
        // bin source-items + header are children of the section, NOT direct children of #sources-list
        expect(listContainer.childNodes).toContain(section);
        expect(section.attrs.role).toBe('listitem');
        expect(ungroupedList.attrs.role).toBe('list');
        expect(ungroupedList.attrs['aria-label']).toBe('ui_ungrouped');
        expect(findRenderTestNodesByClass(listContainer, 'ungrouped-header')).toHaveLength(1);
        const headerInSection = findRenderTestNodesByClass(section, 'ungrouped-header');
        expect(headerInSection).toHaveLength(1);
        const binSources = findRenderTestNodesByClass(section, 'source-item').map((node) => node.dataset.sourceKey);
        expect(binSources).toEqual(['b1', 'b2']);
        // none of the bin source-items is a DIRECT child of #sources-list
        const directSourceItems = listContainer.childNodes.filter((node) => (
            node && typeof node === 'object' && String(node.className || '').split(/\s+/).includes('source-item')
        ));
        expect(directSourceItems).toHaveLength(0);
    });

    it('renders persisted groups that are missing children arrays without crashing', () => {
        const listContainer = createRenderTestElement('div', { id: 'sources-list' });
        const groupsById = new Map([
            ['broken', {
                id: 'broken',
                title: 'Broken',
                enabled: true,
                collapsed: false
            }]
        ]);
        const renderModule = createContentRender({
            el: createRenderTestElement,
            getDocument: () => ({
                createDocumentFragment: createRenderTestFragment,
                createElement: (tag) => createRenderTestElement(tag)
            }),
            getShadowRoot: () => ({
                querySelector: jest.fn((selector) => (selector === '#sources-list' ? listContainer : null)),
                getElementById: jest.fn((id) => (id === 'sources-list' ? listContainer : null)),
                appendChild: jest.fn()
            }),
            getState: () => ({
                root: [{ type: 'group', id: 'broken' }],
                ungrouped: [],
                isBatchMode: false,
                activeTagId: null
            }),
            getGroupsById: () => groupsById,
            getSourcesByKey: () => new Map(),
            getMessage: (key) => key
        });

        expect(() => renderModule.render()).not.toThrow();
        expect(findRenderTestNodesByClass(listContainer, 'group-container')).toHaveLength(1);
        expect(findRenderTestNodesByClass(listContainer, 'sp-empty-state')).toHaveLength(1);
    });

    it('renders distinct empty states for empty, search, filter, isolation, and combined views', () => {
        const renderScenario = ({
            state,
            sourcesByKey,
            matches,
            activeIsolationGroupId = null
        }) => {
            const listContainer = createRenderTestElement('div', { id: 'sources-list' });
            const renderModule = createContentRender({
                el: createRenderTestElement,
                getDocument: () => ({
                    createDocumentFragment: createRenderTestFragment,
                    createElement: (tag) => createRenderTestElement(tag)
                }),
                getShadowRoot: () => ({
                    querySelector: jest.fn((selector) => (selector === '#sources-list' ? listContainer : null)),
                    getElementById: jest.fn((id) => (id === 'sources-list' ? listContainer : null)),
                    appendChild: jest.fn()
                }),
                getState: () => state,
                getGroupsById: () => new Map(),
                getSourcesByKey: () => sourcesByKey,
                getActiveIsolationGroupId: () => activeIsolationGroupId,
                sourceMatchesCurrentFilters: matches,
                getMessage: (key) => key
            });
            renderModule.render();
            return listContainer;
        };

        const emptyNotebook = renderScenario({
            state: { root: [], ungrouped: [], filterQuery: '', isBatchMode: false },
            sourcesByKey: new Map(),
            matches: () => true
        });
        expect(findRenderTestNodesByClass(emptyNotebook, 'sp-contextual-empty-copy')[0].textContent)
            .toBe('ui_empty_no_sources');
        expect(findRenderTestNodesByClass(emptyNotebook, 'sp-button')).toHaveLength(0);
        expect(emptyNotebook.childNodes).toHaveLength(1);
        expect(emptyNotebook.childNodes[0].attrs.role).toBe('listitem');
        expect(findRenderTestNodesByClass(emptyNotebook, 'sp-contextual-empty-state')[0].attrs.role)
            .toBe('status');

        const noSearchResults = renderScenario({
            state: {
                root: [],
                ungrouped: ['source-1'],
                filterQuery: 'missing',
                isBatchMode: false
            },
            sourcesByKey: new Map([[
                'source-1',
                { key: 'source-1', title: 'Existing source', enabled: true }
            ]]),
            matches: () => false
        });
        expect(findRenderTestNodesByClass(noSearchResults, 'sp-contextual-empty-copy')[0].textContent)
            .toBe('ui_empty_search_results');
        expect(findRenderTestNodesByClass(noSearchResults, 'sp-empty-clear-search-btn')).toHaveLength(1);

        const existingSources = new Map([[
            'source-1',
            { key: 'source-1', title: 'Existing source', enabled: true }
        ]]);
        const noTagResults = renderScenario({
            state: {
                root: [],
                ungrouped: ['source-1'],
                filterQuery: '',
                isBatchMode: false,
                activeTagId: 'tag-1'
            },
            sourcesByKey: existingSources,
            matches: () => false
        });
        expect(findRenderTestNodesByClass(noTagResults, 'sp-contextual-empty-copy')[0].textContent)
            .toBe('ui_empty_filter_results');
        expect(findRenderTestNodesByClass(noTagResults, 'sp-empty-clear-filters-btn')).toHaveLength(1);

        const noIsolationResults = renderScenario({
            state: {
                root: [],
                ungrouped: ['source-1'],
                filterQuery: '',
                isBatchMode: false
            },
            sourcesByKey: existingSources,
            matches: () => true,
            activeIsolationGroupId: 'missing-group'
        });
        expect(findRenderTestNodesByClass(noIsolationResults, 'sp-contextual-empty-copy')[0].textContent)
            .toBe('ui_empty_isolation_results');
        expect(findRenderTestNodesByClass(noIsolationResults, 'sp-empty-clear-isolation-btn')).toHaveLength(1);

        const noCombinedResults = renderScenario({
            state: {
                root: [],
                ungrouped: ['source-1'],
                filterQuery: 'missing',
                isBatchMode: false,
                activeQuickViewKind: 'issues'
            },
            sourcesByKey: existingSources,
            matches: () => false
        });
        expect(findRenderTestNodesByClass(noCombinedResults, 'sp-contextual-empty-copy')[0].textContent)
            .toBe('ui_empty_filter_results');
        expect(findRenderTestNodesByClass(noCombinedResults, 'sp-empty-clear-filters-btn')).toHaveLength(1);
        expect(findRenderTestNodesByClass(noCombinedResults, 'sp-empty-clear-search-btn')).toHaveLength(0);

        const noCombinedScopedResults = renderScenario({
            state: {
                root: [],
                ungrouped: ['source-1'],
                filterQuery: '',
                isBatchMode: false,
                activeTagId: 'tag-1'
            },
            sourcesByKey: existingSources,
            matches: () => false,
            activeIsolationGroupId: 'missing-group'
        });
        expect(findRenderTestNodesByClass(noCombinedScopedResults, 'sp-contextual-empty-copy')[0].textContent)
            .toBe('ui_empty_filter_results');
        expect(findRenderTestNodesByClass(noCombinedScopedResults, 'sp-empty-clear-filters-btn')).toHaveLength(1);
        expect(findRenderTestNodesByClass(noCombinedScopedResults, 'sp-empty-clear-isolation-btn')).toHaveLength(0);
    });
});

describe('source icon handling', () => {
    let mod;

    beforeEach(() => {
        jest.resetModules();
        setupGlobalMocks();
        global.setTimeout = jest.fn();
        global.clearTimeout = jest.fn();
        mod = loadContentModule();
        mod._resetState();
    });

    afterEach(teardownGlobalMocks);

    it('extracts trusted native image urls without changing existing icon mapping', () => {
        const sourceRow = createMockSourceRow({
            title: 'Image Source',
            iconName: 'video_youtube',
            imageCandidates: [
                createMockImageCandidate({ src: 'https://lh3.googleusercontent.com/favicon.ico' })
            ]
        });

        const descriptor = mod.createSourceDescriptor(sourceRow.row, new Map(), new Map());

        expect(descriptor.iconImageUrl).toBe('https://lh3.googleusercontent.com/favicon.ico');
        expect(descriptor.iconName).toBe('smart_display');
    });

    it('rejects untrusted source image urls from DOM candidates', () => {
        const sourceRow = createMockSourceRow({
            title: 'Untrusted Image Source',
            imageCandidates: [
                createMockImageCandidate({ src: 'https://evil.example/icon.png' })
            ]
        });

        const descriptor = mod.createSourceDescriptor(sourceRow.row, new Map(), new Map());

        expect(descriptor.iconImageUrl).toBeNull();
    });

    it('rejects unsafe image URL schemes and SVG data URLs', () => {
        const unsafeUrls = [
            'javascript:alert(1)',
            'file:///Users/hmy/private.png',
            'http://notebooklm.google.com/insecure.png',
            'data:image/svg+xml,<svg onload=alert(1)>'
        ];

        unsafeUrls.forEach((src) => {
            const sourceRow = createMockSourceRow({
                title: `Unsafe ${src}`,
                imageCandidates: [
                    createMockImageCandidate({ src })
                ]
            });

            expect(mod.extractSourceIconImageUrl(sourceRow.row)).toBeNull();
        });
    });

    it('allows small raster data URLs and current extension image URLs', () => {
        global.chrome.runtime.id = 'extension-under-test';
        const dataImage = 'data:image/png;base64,iVBORw0KGgo=';
        expect(mod.extractSourceIconImageUrl(createMockSourceRow({
            title: 'Raster Data Image',
            imageCandidates: [
                createMockImageCandidate({ src: dataImage })
            ]
        }).row)).toBe(dataImage);

        const extensionUrl = 'chrome-extension://extension-under-test/src/assets/icons/icon16.png';
        expect(mod.extractSourceIconImageUrl(createMockSourceRow({
            title: 'Extension Image',
            imageCandidates: [
                createMockImageCandidate({ src: extensionUrl })
            ]
        }).row)).toBe(extensionUrl);
    });

    it('does not discard a source icon when the source row itself is clickable', () => {
        const sourceCandidate = createMockImageCandidate({
            src: 'https://lh3.googleusercontent.com/source.png',
            interactiveAncestor: null
        });
        const sourceRow = createMockSourceRow({
            title: 'Clickable Source',
            imageCandidates: [sourceCandidate]
        });
        sourceCandidate.closest = jest.fn(() => sourceRow.row);

        const descriptor = mod.createSourceDescriptor(sourceRow.row, new Map(), new Map());
        expect(descriptor.iconImageUrl).toBe('https://lh3.googleusercontent.com/source.png');
    });

    it('extracts background image urls and resolves relative paths against the page', () => {
        const sourceRow = createMockSourceRow({
            title: 'Background Source',
            imageCandidates: [
                createMockImageCandidate({ backgroundImage: 'url("/thumbs/source.png")' })
            ]
        });

        expect(mod.extractSourceIconImageUrl(sourceRow.row)).toBe('https://notebooklm.google.com/thumbs/source.png');
    });

    it('extracts inline background shorthand urls through the configured fast path', () => {
        const sourceRow = createMockSourceRow({
            title: 'Background Shorthand Source',
            imageCandidates: [
                createMockImageCandidate({ background: 'center / cover url("/thumbs/background-source.png")' })
            ]
        });

        expect(mod.extractSourceIconImageUrl(sourceRow.row)).toBe('https://notebooklm.google.com/thumbs/background-source.png');
    });

    it('extracts mask image urls through the configured fast path', () => {
        const sourceRow = createMockSourceRow({
            title: 'Mask Source',
            imageCandidates: [
                createMockImageCandidate({ maskImage: 'url("https://example.com/mask-source.svg")' })
            ]
        });

        expect(mod.extractSourceIconImageUrl(sourceRow.row)).toBeNull();
    });

    it('extracts webkit mask image urls through the configured fast path', () => {
        const sourceRow = createMockSourceRow({
            title: 'Webkit Mask Source',
            imageCandidates: [
                createMockImageCandidate({ webkitMaskImage: 'url("https://example.com/webkit-mask-source.svg")' })
            ]
        });

        expect(mod.extractSourceIconImageUrl(sourceRow.row)).toBeNull();
    });

    it('falls back to descendant scanning for computed background images', () => {
        const sourceRow = createMockSourceRow({
            title: 'Computed Background Source',
            descendantCandidates: [
                createMockImageCandidate({ backgroundImage: 'url("https://www.gstatic.com/computed.png")' })
            ]
        });

        expect(mod.extractSourceIconImageUrl(sourceRow.row)).toBe('https://www.gstatic.com/computed.png');
    });

    it('finds image candidates inside open shadow roots', () => {
        const shadowImage = createMockImageCandidate({ src: 'https://lh3.googleusercontent.com/shadow.png' });
        const shadowHost = createMockImageCandidate({ shadowChildren: [shadowImage] });
        const sourceRow = createMockSourceRow({
            title: 'Shadow Source',
            descendantCandidates: [shadowHost]
        });

        expect(mod.extractSourceIconImageUrl(sourceRow.row)).toBe('https://lh3.googleusercontent.com/shadow.png');
    });

    it('ignores decorative images inside interactive controls', () => {
        const nativeMoreButton = {
            contains: jest.fn(() => true)
        };
        const sourceRow = createMockSourceRow({
            title: 'Decorative Source',
            nativeMoreButton,
            imageCandidates: [
                createMockImageCandidate({
                    src: 'https://lh3.googleusercontent.com/ignore.png'
                })
            ]
        });

        const descriptor = mod.createSourceDescriptor(sourceRow.row, new Map(), new Map());

        expect(descriptor.iconImageUrl).toBeNull();
        expect(descriptor.iconName).toBe('article');
    });

    it('keeps fingerprint-based ids stable when the source image changes', () => {
        const firstPass = createMockSourceRow({
            title: 'Persistent Source',
            iconName: 'article',
            imageCandidates: [
                createMockImageCandidate({ src: 'https://lh3.googleusercontent.com/a.png' })
            ]
        });
        const secondPass = createMockSourceRow({
            title: 'Persistent Source',
            iconName: 'article',
            imageCandidates: [
                createMockImageCandidate({ src: 'https://lh3.googleusercontent.com/b.png' })
            ]
        });

        const firstDescriptor = mod.createSourceDescriptor(firstPass.row, new Map(), new Map());
        const secondDescriptor = mod.createSourceDescriptor(secondPass.row, new Map(), new Map());

        expect(firstDescriptor.identityType).toBe('fingerprint');
        expect(secondDescriptor.identityType).toBe('fingerprint');
        expect(firstDescriptor.key).toBe(secondDescriptor.key);
        expect(firstDescriptor.fingerprint).toBe(secondDescriptor.fingerprint);
        expect(firstDescriptor.iconImageUrl).not.toBe(secondDescriptor.iconImageUrl);
    });

    it('renders image icons and falls back to glyphs when the image fails', () => {
        const source = {
            key: 'source-image',
            iconImageUrl: 'https://example.com/icon.png',
            iconName: 'article',
            iconColorClass: '',
            isLoading: false
        };

        const imageEl = mod.createSourceIconElement(source, false);
        const container = global.document.createElement('div');
        container.appendChild(imageEl);

        expect(imageEl.tagName).toBe('IMG');
        imageEl.dispatchEvent({ type: 'error' });

        expect(container.childNodes[0].tagName).toBe('MAT-ICON');
    });

    it('falls back for cloned image icons through delegated error handling', () => {
        const source = {
            key: 'source-cloned-image',
            iconImageUrl: 'https://example.com/icon.png',
            iconName: 'description',
            iconColorClass: 'pdf-icon-color',
            isLoading: false
        };
        mod.sourcesByKey.set(source.key, source);

        const clonedImageEl = global.document.createElement('img');
        clonedImageEl.className = 'source-icon-image';
        clonedImageEl.dataset = {
            sourceKey: source.key,
            fallbackIconName: 'article',
            fallbackIconColorClass: ''
        };
        const container = global.document.createElement('div');
        container.appendChild(clonedImageEl);

        let delegatedErrorHandler = null;
        const listContainer = {
            addEventListener: jest.fn((eventName, handler, useCapture) => {
                if (eventName === 'error' && useCapture === true) {
                    delegatedErrorHandler = handler;
                }
            })
        };

        mod.bindSourceIconFallbackDelegation(listContainer);
        expect(delegatedErrorHandler).toEqual(expect.any(Function));

        delegatedErrorHandler({ target: clonedImageEl });

        expect(container.childNodes[0].tagName).toBe('MAT-ICON');
        expect(container.childNodes[0].className).toContain('pdf-icon-color');
    });

    it('falls back to glyphs when no source image is available', () => {
        const source = {
            iconImageUrl: null,
            iconName: 'description',
            iconColorClass: '',
            isLoading: false
        };

        const fallbackIcon = mod.createSourceIconElement(source, false);
        expect(fallbackIcon.tagName).toBe('MAT-ICON');
    });

    it('uses the localized untitled-source fallback when the native title is empty', () => {
        global.chrome.i18n.getMessage = jest.fn((key) => (
            key === 'ui_source_untitled' ? 'Localized Untitled Source' : key
        ));

        const sourceRow = createMockSourceRow({
            title: '   ',
            iconName: 'article'
        });

        const descriptor = mod.createSourceDescriptor(sourceRow.row, new Map(), new Map());

        expect(descriptor.title).toBe('Localized Untitled Source');
    });

    it('prefers loading and failed states over source images', () => {
        const loadingIcon = mod.createSourceIconElement({
            iconImageUrl: 'https://example.com/icon.png',
            iconName: 'article',
            iconColorClass: '',
            isLoading: true
        }, false);
        const failedIcon = mod.createSourceIconElement({
            iconImageUrl: 'https://example.com/icon.png',
            iconName: 'article',
            iconColorClass: '',
            isLoading: false
        }, true);

        expect(loadingIcon.className).toBe('sp-spinner');
        expect(failedIcon.tagName).toBe('MAT-ICON');
    });

    it('routes icon clicks through the native details bridge when using image icons', () => {
        const openNativeDetails = jest.fn(() => true);
        const source = {
            key: 'source-1',
            title: 'Image Source',
            enabled: true,
            isLoading: false,
            isDisabled: false,
            element: null
        };
        const checkbox = { checked: true };
        const sourceRow = {
            dataset: { sourceKey: 'source-1' },
            querySelector: jest.fn(() => checkbox)
        };

        mod.sourcesByKey.set('source-1', source);
        mod._setSourceActionInvokerForTest('openNativeDetails', openNativeDetails);

        mod._handleInteractionForTest({
            target: {
                classList: { contains: jest.fn(() => false) },
                closest: jest.fn((selector) => {
                    if (selector === '.group-container') return null;
                    if (selector === '.source-item') return sourceRow;
                    if (selector === '.icon-container') return {};
                    return null;
                })
            }
        });

        expect(openNativeDetails).toHaveBeenCalledWith('source-1');
        expect(sourceRow.querySelector).not.toHaveBeenCalled();
    });
});

describe('group title icon handling', () => {
    let mod;

    beforeEach(() => {
        jest.resetModules();
        setupGlobalMocks();
        global.setTimeout = jest.fn();
        global.clearTimeout = jest.fn();
        mod = loadContentModule();
        mod._resetState();
    });

    afterEach(teardownGlobalMocks);

    it('renders the folder title affordance through the icon system', () => {
        global.el = createTreeEl;

        const icon = mod.createGroupTitleIconElement();

        expect(icon).toEqual({
            tag: 'span',
            attrs: {
                className: 'sp-group-title-icon',
                'aria-hidden': 'true'
            },
            children: [
                {
                    tag: 'span',
                    attrs: { className: 'google-symbols' },
                    children: ['folder']
                }
            ]
        });
    });
});

describe('group rendering rules', () => {
    let mod;

    beforeEach(() => {
        jest.resetModules();
        setupGlobalMocks();
        global.setTimeout = (cb) => {
            cb();
            return 1;
        };
        global.clearTimeout = jest.fn();
        mod = loadContentModule();
        mod._resetState();
    });

    afterEach(teardownGlobalMocks);

    it('keeps a new top-level empty group renderable when no filters are active', () => {
        const emptyGroup = { id: 'group1', title: 'Empty', enabled: true, children: [] };
        mod.state.groups = ['group1'];
        mod.groupsById.set('group1', emptyGroup);

        expect(mod.hasActiveRenderFilters()).toBe(false);
        expect(mod.shouldRenderGroup(emptyGroup)).toBe(true);
    });

    it('keeps parent and child groups renderable when they are both empty and no filters are active', () => {
        const childGroup = { id: 'group1a', title: 'Child', enabled: true, children: [] };
        const parentGroup = {
            id: 'group1',
            title: 'Parent',
            enabled: true,
            children: [{ type: 'group', id: 'group1a' }]
        };
        mod.groupsById.set('group1', parentGroup);
        mod.groupsById.set('group1a', childGroup);

        expect(mod.shouldRenderGroup(parentGroup)).toBe(true);
        expect(mod.shouldRenderGroup(childGroup)).toBe(true);
    });

    it('hides an empty group when a text filter is active and nothing matches', () => {
        const emptyGroup = { id: 'group1', title: 'Empty', enabled: true, children: [] };
        mod.groupsById.set('group1', emptyGroup);
        mod.state.filterQuery = 'alpha';

        expect(mod.hasActiveRenderFilters()).toBe(true);
        expect(mod.shouldRenderGroup(emptyGroup)).toBe(false);
    });

    it('keeps an isolated empty group renderable when no filters are active', () => {
        const emptyGroup = { id: 'group1', title: 'Empty', enabled: true, children: [] };
        mod.groupsById.set('group1', emptyGroup);
        mod._setActiveIsolationGroupId('group1');

        expect(mod.hasActiveRenderFilters()).toBe(false);
        expect(mod.shouldRenderGroup(emptyGroup)).toBe(true);
    });

    it('keeps the ancestor chain renderable when a deep descendant source matches filters', () => {
        const leafSource = { key: 'source1', title: 'Alpha source', lowercaseTitle: 'alpha source', enabled: true };
        const childGroup = {
            id: 'group1a',
            title: 'Child',
            enabled: true,
            children: [{ type: 'source', key: 'source1' }]
        };
        const parentGroup = {
            id: 'group1',
            title: 'Parent',
            enabled: true,
            children: [{ type: 'group', id: 'group1a' }]
        };

        mod.sourcesByKey.set('source1', leafSource);
        mod.groupsById.set('group1', parentGroup);
        mod.groupsById.set('group1a', childGroup);
        mod.state.filterQuery = 'alpha';

        expect(mod.groupHasRenderableDescendant(childGroup)).toBe(true);
        expect(mod.groupHasRenderableDescendant(parentGroup)).toBe(true);
        expect(mod.shouldRenderGroup(parentGroup)).toBe(true);
        expect(mod.shouldRenderGroup(childGroup)).toBe(true);
    });

    it('hides an empty group when a tag filter is active and nothing matches', () => {
        const emptyGroup = { id: 'group1', title: 'Empty', enabled: true, children: [] };
        mod.groupsById.set('group1', emptyGroup);
        mod.state.activeTagId = 'tag_alpha';

        expect(mod.hasActiveRenderFilters()).toBe(true);
        expect(mod.shouldRenderGroup(emptyGroup)).toBe(false);
    });

    it('clears an active tag filter when the same tag is selected again', async () => {
        mod.tagsById.set('tag_alpha', {
            id: 'tag_alpha',
            label: 'Alpha',
            color: '#007AFF'
        });

        await expect(mod._applyTagQuickFilterForTest('tag_alpha'))
            .resolves.toEqual(expect.objectContaining({ success: true }));
        expect(mod.state.activeTagId).toBe('tag_alpha');
        await expect(mod._applyTagQuickFilterForTest('tag_alpha'))
            .resolves.toEqual(expect.objectContaining({ success: true }));
        expect(mod.state.activeTagId).toBeNull();
    });
});

describe('isolate runtime state', () => {
    let mod;

    const seedIsolationState = () => {
        mod.state.groups = ['group1', 'group2'];
        mod.state.ungrouped = ['sourceU'];

        mod.groupsById.set('group1', {
            id: 'group1',
            enabled: true,
            children: [
                { type: 'source', key: 'sourceA' },
                { type: 'group', id: 'group1a' }
            ]
        });
        mod.groupsById.set('group1a', {
            id: 'group1a',
            enabled: true,
            children: [{ type: 'source', key: 'sourceNested' }]
        });
        mod.groupsById.set('group2', {
            id: 'group2',
            enabled: true,
            children: [{ type: 'source', key: 'sourceB' }]
        });

        mod.parentMap.set('sourceA', 'group1');
        mod.parentMap.set('group1a', 'group1');
        mod.parentMap.set('sourceNested', 'group1a');
        mod.parentMap.set('sourceB', 'group2');

        mod.sourcesByKey.set('sourceA', { key: 'sourceA', title: 'Source A', lowercaseTitle: 'source a', enabled: true });
        mod.sourcesByKey.set('sourceNested', { key: 'sourceNested', title: 'Source Nested', lowercaseTitle: 'source nested', enabled: true });
        mod.sourcesByKey.set('sourceB', { key: 'sourceB', title: 'Source B', lowercaseTitle: 'source b', enabled: true });
        mod.sourcesByKey.set('sourceU', { key: 'sourceU', title: 'Ungrouped Source', lowercaseTitle: 'ungrouped source', enabled: true });
    };

    beforeEach(() => {
        jest.resetModules();
        setupGlobalMocks();
        global.setTimeout = (cb) => {
            cb();
            return 1;
        };
        global.clearTimeout = jest.fn();
        mod = loadContentModule();
        mod._resetState();
        seedIsolationState();
    });

    afterEach(teardownGlobalMocks);

    it('keeps answer sources enabled while showing a top-level group in isolation', () => {
        mod._setActiveIsolationGroupId('group1');

        expect(mod.isSourceEffectivelyEnabled(mod.sourcesByKey.get('sourceA'))).toBe(true);
        expect(mod.isSourceEffectivelyEnabled(mod.sourcesByKey.get('sourceNested'))).toBe(true);
        expect(mod.isSourceEffectivelyEnabled(mod.sourcesByKey.get('sourceB'))).toBe(true);
        expect(mod.isSourceEffectivelyEnabled(mod.sourcesByKey.get('sourceU'))).toBe(true);
    });

    it('keeps answer sources enabled while showing a nested subtree in isolation', () => {
        mod._setActiveIsolationGroupId('group1a');

        expect(mod.isSourceEffectivelyEnabled(mod.sourcesByKey.get('sourceA'))).toBe(true);
        expect(mod.isSourceEffectivelyEnabled(mod.sourcesByKey.get('sourceNested'))).toBe(true);
        expect(mod.isSourceEffectivelyEnabled(mod.sourcesByKey.get('sourceB'))).toBe(true);
        expect(mod.isSourceEffectivelyEnabled(mod.sourcesByKey.get('sourceU'))).toBe(true);
    });

    it('does not persist active isolation runtime state', () => {
        mod._setActiveIsolationGroupId('group1');

        expect(mod.buildPersistableState()).not.toHaveProperty('activeIsolationGroupId');
    });

    it('clears isolation state when switching notebook routes', () => {
        mod._setProjectId('old-project');
        mod._setActiveIsolationGroupId('group1');
        global.window.location.pathname = '/notebook/new-project';

        mod.handleRouteChanged();

        expect(mod._getActiveIsolationGroupId()).toBeNull();
    });

    it('preserves explicit source enablement when exiting a visual isolation filter', () => {
        mod._setActiveIsolationGroupId('group1');
        mod.sourcesByKey.get('sourceA').enabled = false;
        expect(mod.isSourceEffectivelyEnabled(mod.sourcesByKey.get('sourceU'))).toBe(true);

        mod._setActiveIsolationGroupId(null);

        expect(mod.isSourceEffectivelyEnabled(mod.sourcesByKey.get('sourceA'))).toBe(false);
        expect(mod.isSourceEffectivelyEnabled(mod.sourcesByKey.get('sourceB'))).toBe(true);
        expect(mod.isSourceEffectivelyEnabled(mod.sourcesByKey.get('sourceU'))).toBe(true);
    });
});

describe('command palette commands', () => {
    let mod;

    beforeEach(() => {
        jest.resetModules();
        setupGlobalMocks();
        mod = loadContentModule();
        mod._resetState();
    });

    afterEach(teardownGlobalMocks);

    it('offers search, quick view, view switch, management, and gated batch commands', () => {
        mod.state.isBatchMode = true;
        mod.pendingBatchKeys.add('source-1');

        const commands = mod._getCommandPaletteCommandsForTest('');

        expect(commands).toEqual(expect.arrayContaining([
            expect.objectContaining({ action: 'search-sources', payload: { query: '' } }),
            expect.objectContaining({ action: 'quick-view', payload: { kind: 'recent' } }),
            expect.objectContaining({ action: 'switch-source-view', payload: { kind: 'label' } }),
            expect.objectContaining({ action: 'open-settings' }),
            expect.objectContaining({ action: 'manage-tags' }),
            expect.objectContaining({ action: 'undo', disabled: true }),
            expect.objectContaining({ action: 'redo', disabled: true }),
            expect.objectContaining({ action: 'batch-add-tags', disabled: false }),
            expect.objectContaining({ action: 'batch-move-ungrouped', disabled: false })
        ]));

        mod.pendingBatchKeys.clear();
        const disabledBatchCommands = mod._getCommandPaletteCommandsForTest('')
            .filter((command) => String(command.action || '').startsWith('batch-'));
        expect(disabledBatchCommands.every((command) => command.disabled === true)).toBe(true);
    });

    it('keeps quick view commands available when all quick view rail buttons are hidden', async () => {
        await mod._setVisibleQuickViewKindsForTest([]);

        const commands = mod._getCommandPaletteCommandsForTest('');

        expect(commands).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'quick-view-all', action: 'quick-view', payload: { kind: 'all' } }),
            expect.objectContaining({ id: 'quick-view-recent', action: 'quick-view', payload: { kind: 'recent' } }),
            expect.objectContaining({ id: 'quick-view-issues', action: 'quick-view', payload: { kind: 'issues' } })
        ]));
    });

    it('filters command palette actions by title, subtitle, and keywords', () => {
        const recentCommands = mod._getCommandPaletteCommandsForTest('recent');
        expect(recentCommands).toEqual(expect.arrayContaining([
            expect.objectContaining({ action: 'search-sources', payload: { query: 'recent' } }),
            expect.objectContaining({ action: 'quick-view', payload: { kind: 'recent' } })
        ]));
        expect(recentCommands).not.toEqual(expect.arrayContaining([
            expect.objectContaining({ action: 'quick-view', payload: { kind: 'disabled' } })
        ]));

        const unmatchedCommands = mod._getCommandPaletteCommandsForTest('zzzz-no-command');
        expect(unmatchedCommands).toEqual([
            expect.objectContaining({ action: 'search-sources', payload: { query: 'zzzz-no-command' } })
        ]);
    });

    it('executes search and quick view commands without persisting the active view', async () => {
        mod._setActiveIsolationGroupId('group1');

        expect(mod._executeCommandPaletteCommandForTest('search-sources', { payload: { query: 'report' } })).toBe(true);
        expect(mod.state.filterQuery).toBe('report');

        await expect(mod._executeCommandPaletteCommandForTest('quick-view', {
            payload: { kind: 'issues' }
        })).resolves.toEqual(expect.objectContaining({ success: true }));
        expect(mod.state.activeQuickViewKind).toBe('issues');
        expect(mod.state.activeTagId).toBeNull();
        expect(mod._getActiveIsolationGroupId()).toBeNull();
        expect(mod.buildPersistableState()).not.toHaveProperty('activeQuickViewKind');
    });

    it('toggles search and quick view shortcuts on repeated presses and ignores editable targets', async () => {
        await mod._setCommandShortcutForTest('search-sources', 'Meta+Shift+F');
        const searchShortcutEvent = {
            key: 'f',
            metaKey: true,
            shiftKey: true,
            ctrlKey: false,
            altKey: false,
            target: { tagName: 'DIV' },
            preventDefault: jest.fn(),
            stopPropagation: jest.fn()
        };

        expect(mod._handleCommandShortcutKeydownForTest(searchShortcutEvent)).toBe(true);
        expect(mod._getIsSearchExpanded()).toBe(true);

        mod.state.filterQuery = 'report';
        const closeSearchShortcutEvent = Object.assign({}, searchShortcutEvent, {
            preventDefault: jest.fn(),
            stopPropagation: jest.fn()
        });
        expect(mod._handleCommandShortcutKeydownForTest(closeSearchShortcutEvent)).toBe(true);
        expect(mod._getIsSearchExpanded()).toBe(false);
        expect(mod.state.filterQuery).toBe('');

        await mod._setCommandShortcutForTest('quick-view-recent', 'Meta+Shift+R');
        expect(mod._getCommandShortcutsForTest()).toMatchObject({
            'quick-view-recent': 'Meta+Shift+R'
        });

        const shortcutEvent = {
            key: 'r',
            metaKey: true,
            shiftKey: true,
            ctrlKey: false,
            altKey: false,
            target: { tagName: 'DIV' },
            preventDefault: jest.fn(),
            stopPropagation: jest.fn()
        };
        expect(mod._getCommandShortcutComboFromEventForTest(shortcutEvent)).toBe('Meta+Shift+R');
        expect(mod._getCommandPaletteCommandForShortcutForTest('Meta+Shift+R')).toEqual(expect.objectContaining({
            id: 'quick-view-recent'
        }));
        expect(mod._getExtensionEnabledForTest()).toBe(true);
        expect(mod._hasCommandPaletteModalForTest()).toBe(false);
        expect(mod._getCommandPaletteCommandsForTest('')).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'quick-view-recent', action: 'quick-view', payload: { kind: 'recent' } })
        ]));

        expect(mod._handleCommandShortcutKeydownForTest(shortcutEvent)).toBe(true);
        expect(shortcutEvent.preventDefault).toHaveBeenCalled();
        expect(mod.state.activeQuickViewKind).toBe('recent');

        const repeatedShortcutEvent = Object.assign({}, shortcutEvent, {
            preventDefault: jest.fn(),
            stopPropagation: jest.fn()
        });
        expect(mod._handleCommandShortcutKeydownForTest(repeatedShortcutEvent)).toBe(true);
        expect(mod.state.activeQuickViewKind).toBeNull();

        const editableEvent = {
            key: 'r',
            metaKey: true,
            shiftKey: true,
            ctrlKey: false,
            altKey: false,
            target: { tagName: 'INPUT' },
            preventDefault: jest.fn(),
            stopPropagation: jest.fn()
        };

        expect(mod._handleCommandShortcutKeydownForTest(editableEvent)).toBe(false);
        expect(mod.state.activeQuickViewKind).toBeNull();
    });

    it('closes an already-open modal command when its shortcut runs again', () => {
        const removedNodeIds = [];
        const modalParent = {
            removeChild: jest.fn((node) => {
                removedNodeIds.push(node.id);
                return node;
            })
        };
        const nodes = {
            'sp-settings-modal': {
                id: 'sp-settings-modal',
                parentNode: modalParent,
                getAttribute: (name) => (name === 'id' ? 'sp-settings-modal' : null),
                classList: { add: jest.fn(), remove: jest.fn() }
            },
            'sp-settings-backdrop': {
                id: 'sp-settings-backdrop',
                parentNode: modalParent,
                getAttribute: (name) => (name === 'id' ? 'sp-settings-backdrop' : null),
                classList: { add: jest.fn(), remove: jest.fn() }
            }
        };
        mod._setShadowRootForTest({
            host: { isConnected: true },
            getElementById: (id) => nodes[id] || null,
            querySelector: jest.fn(() => null),
            querySelectorAll: jest.fn(() => [])
        });

        expect(mod._executeCommandPaletteCommandForTest('open-settings', {
            action: 'open-settings',
            triggeredByShortcut: true
        })).toBe(true);

        expect(removedNodeIds).toEqual(expect.arrayContaining([
            'sp-settings-backdrop',
            'sp-settings-modal'
        ]));
    });
});
