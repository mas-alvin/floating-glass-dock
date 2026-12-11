import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {createRoundedBlurLayer} from './blurEffect.js';
import {DockActionItem, DockAppItem, DockTrashItem} from './dockItems.js';
import {resolveGlassPalette} from './glassStyle.js';
import {IntellihideController} from './intellihide.js';
import {DockMagnifier} from './magnifier.js';
import {buildBorderCss, buildShadowCss} from './styleUtils.js';

/**
 * Coordinates the Floating Glass Dock container, rounded background blur,
 * bottom-edge hit area, favorites/running apps, smooth hover magnification,
 * Show Apps consistency, and smart intellihide/struts.
 */
export class DockController {
    /**
     * @param {Gio.Settings} settings
     */
    constructor(settings) {
        this._settings = settings;
        this._interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._appFavorites = AppFavorites.getAppFavorites();
        this._appSystem = Shell.AppSystem.get_default();
        this._windowTracker = Shell.WindowTracker.get_default();

        this._magnifier = new DockMagnifier(this._settings, () => {
            this._positionDock();
            if (this._blurLayer?.actor?.visible)
                this._blurLayer.actor.queue_redraw();
            if (this._tooltip.visible && this._hoveredItem)
                this._showTooltipFor(this._hoveredItem);
        });
        this._items = [];
        this._appItems = new Map();
        this._hoveredItem = null;
        this._lastPointerX = null;
        this._lastDockRect = null;
        this._lastStrutSignature = '';
        this._isHidden = false;
        this._rebuildIdleId = 0;
        this._strutBox = null;
        this._lastDockSignature = '';
        this._dashWasVisible = Main.overview.dash?.visible ?? true;

        // Outer hit box extends down to the very bottom screen pixel so hovering at the
        // bottom edge of the screen still triggers smooth icon magnification and clicks.
        this._dockHitBox = new St.Widget({
            reactive: true,
            can_focus: false,
            track_hover: true,
            layout_manager: new Clutter.FixedLayout(),
            style_class: 'fgd-hit-box',
            style: 'background-color: transparent; border: none; box-shadow: none; outline: none;',
        });

        this._blurLayer = createRoundedBlurLayer(
            this._settings.get_int('dock-radius'),
            this._settings.get_int('blur-radius'),
            this._settings.get_int('blur-brightness') / 100,
            this._settings.get_string('blur-style')
        );

        this._dockPill = new St.BoxLayout({
            reactive: true,
            can_focus: false,
            track_hover: false,
            y_align: Clutter.ActorAlign.END,
            style_class: 'fgd-dock-pill',
        });

        this._dockHitBox.add_child(this._blurLayer.actor);
        this._dockHitBox.add_child(this._dockPill);

        Main.layoutManager.addChrome(this._dockHitBox, {
            affectsStruts: false,
            trackFullscreen: true,
        });

        this._tooltip = new St.Label({
            text: '',
            reactive: false,
            visible: false,
            style_class: 'fgd-tooltip',
        });
        Main.uiGroup.add_child(this._tooltip);

        this._intellihide = new IntellihideController({
            settings: this._settings,
            getDockRect: () => this._getDockRect(),
            isDockHovered: () => this._dockHitBox.hover || this._dockPill.hover,
            onVisibilityChange: shouldHide => this._setHidden(shouldHide),
        });

        this._connectSignals();
        this._rebuildDock();
        this._syncOverviewDash();
        this._syncOverviewVisibility();
        this._syncStrut();
    }

    _connectSignals() {
        this._settings.connectObject('changed', (_s, key) => {
            if ([
                'glass-theme', 'glass-opacity', 'dock-radius', 'icon-spacing', 'dock-vpadding',
                'enable-blur', 'blur-style', 'blur-radius', 'blur-brightness',
                'border-enabled', 'border-width', 'border-color', 'border-opacity',
                'shadow-mode', 'shadow-intensity', 'shadow-blur', 'shadow-color',
            ].includes(key)) {
                this._applyPillStyle();
                this._updateRunningStates();
                this._positionDock();
                this._syncStrut();
            } else if (
                key === 'enable-magnification' ||
                key === 'magnification-scale' ||
                key === 'hover-spacing'
            ) {
                if (this._dockHitBox.hover && this._lastPointerX !== null && this._settings.get_boolean('enable-magnification'))
                    this._magnifier.updateAtPointer(this._items, this._lastPointerX);
                else
                    this._magnifier.reset(this._items, this._settings.get_boolean('enable-magnification'));
            } else if (key === 'bottom-margin') {
                this._positionDock();
                this._syncStrut();
                this._intellihide.scheduleEvaluate();
            } else if (key === 'hide-mode' || key === 'reserve-space') {
                this._syncStrut();
                this._intellihide.scheduleEvaluate();
            } else if (key === 'replace-overview-dash') {
                this._syncOverviewDash();
                this._syncOverviewVisibility();
            } else if (key === 'indicator-style') {
                this._updateRunningStates();
            } else if ([
                'icon-size', 'show-running-unpinned', 'apps-button-position',
                'show-downloads-folder', 'show-trash',
            ].includes(key)) {
                this._scheduleRebuild(true);
            }
        }, this);

        this._interfaceSettings.connectObject('changed::color-scheme', () => {
            this._applyPillStyle();
            this._updateRunningStates();
        }, this);

        this._appFavorites.connectObject('changed', () => this._scheduleRebuild(true), this);
        this._appSystem.connectObject('app-state-changed', () => this._scheduleRebuild(false), this);
        this._windowTracker.connectObject('notify::focus-app', () => this._updateRunningStates(), this);
        global.display.connectObject('notify::focus-window', () => this._updateRunningStates(), this);
        Main.layoutManager.connectObject('monitors-changed', () => {
            this._positionDock();
            this._syncStrut();
        }, this);

        Main.overview.connectObject(
            'showing', () => this._syncOverviewVisibility(),
            'hiding', () => this._syncOverviewVisibility(),
            this
        );

        Main.overview.dash?.connectObject('notify::visible', () => {
            if (this._settings.get_boolean('replace-overview-dash') && Main.overview.dash.visible) {
                Main.overview.dash.hide();
                Main.overview.dash.set_height(0);
            }
        }, this);

        this._dockHitBox.connect('motion-event', (_actor, event) => {
            const [stageX] = event.get_coords();
            this._lastPointerX = stageX;
            this._magnifier.updateAtPointer(this._items, stageX);
            const item = this._findItemAtX(stageX);
            this._hoveredItem = item;
            if (item)
                this._showTooltipFor(item);
            return Clutter.EVENT_PROPAGATE;
        });

        this._dockHitBox.connect('enter-event', (_actor, event) => {
            this._intellihide.notifyDockHoverChanged(true);
            const [stageX] = event.get_coords();
            this._lastPointerX = stageX;
            this._magnifier.updateAtPointer(this._items, stageX);
            const item = this._findItemAtX(stageX);
            this._hoveredItem = item;
            if (item)
                this._showTooltipFor(item);
            return Clutter.EVENT_PROPAGATE;
        });

        this._dockHitBox.connect('leave-event', () => {
            this._hoveredItem = null;
            this._lastPointerX = null;
            this._magnifier.reset(this._items, true);
            this._hideTooltip();
            this._intellihide.notifyDockHoverChanged(false);
            return Clutter.EVENT_PROPAGATE;
        });

        // Route clicks in the bottom-margin strip below the pill directly to the icon above.
        this._dockHitBox.connect('button-press-event', (_actor, event) => {
            const [stageX] = event.get_coords();
            const item = this._findItemAtX(stageX);
            if (!item)
                return Clutter.EVENT_PROPAGATE;

            const btn = event.get_button();
            if (btn === 1) {
                item.triggerPrimaryClick?.();
                return Clutter.EVENT_STOP;
            }
            if (btn === 3) {
                item.triggerContextMenu?.();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this._dockPill.connect('notify::width', () => {
            this._positionDock();
            this._syncStrut();
        });
        this._dockPill.connect('notify::height', () => {
            this._positionDock();
            this._syncStrut();
        });
    }

    _findItemAtX(stageX) {
        let best = null;
        let bestDist = Infinity;
        for (const item of this._items) {
            if (!item.visible)
                continue;
            const [ix] = item.get_transformed_position();
            const iw = item.get_width();
            if (iw <= 0)
                continue;
            if (stageX >= ix && stageX <= ix + iw)
                return item;
            const dist = Math.abs(stageX - (ix + iw / 2));
            if (dist < bestDist) {
                bestDist = dist;
                best = item;
            }
        }
        return bestDist <= this._settings.get_int('icon-size') ? best : null;
    }

    _computeDesiredAppsAndSignature() {
        const favApps = this._appFavorites.getFavorites().filter(Boolean);
        const addedIds = new Set();
        const orderedApps = [];

        for (const app of favApps) {
            const id = app.get_id();
            if (id)
                addedIds.add(id);
            orderedApps.push(app);
        }

        if (this._settings.get_boolean('show-running-unpinned')) {
            for (const app of this._appSystem.get_running()) {
                if (!app)
                    continue;
                const id = app.get_id();
                if (id && addedIds.has(id))
                    continue;
                const visibleWins = app.get_windows().filter(w => !w.skip_taskbar);
                if (visibleWins.length === 0)
                    continue;
                orderedApps.push(app);
            }
        }

        const appSig = orderedApps.map(a => a.get_id() || a.get_name()).join(',');
        const utilSig = [
            this._settings.get_int('icon-size'),
            this._settings.get_string('apps-button-position'),
            this._settings.get_boolean('show-downloads-folder'),
            this._settings.get_boolean('show-trash'),
        ].join('|');

        return {orderedApps, signature: `${appSig}::${utilSig}`};
    }

    _scheduleRebuild(force = false) {
        if (force)
            this._lastDockSignature = '';
        if (this._rebuildIdleId)
            return;
        this._rebuildIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._rebuildIdleId = 0;
            this._rebuildDock();
            return GLib.SOURCE_REMOVE;
        });
    }

    _rebuildDock() {
        const {orderedApps, signature} = this._computeDesiredAppsAndSignature();
        if (signature === this._lastDockSignature && this._items.length > 0) {
            this._updateRunningStates();
            this._intellihide.scheduleEvaluate();
            return;
        }
        this._lastDockSignature = signature;

        this._hideTooltip();
        this._hoveredItem = null;
        this._lastDockRect = null;
        this._magnifier.clear();
        for (const item of this._items)
            item.destroy();
        this._items = [];
        this._appItems.clear();
        this._dockPill.destroy_all_children();

        const palette = resolveGlassPalette(this._settings, this._interfaceSettings);
        const hoverCb = (item, hovered) => this._onItemHover(item, hovered);

        const appsPos = this._settings.get_string('apps-button-position') || 'right';
        if (appsPos === 'left') {
            this._addUtilityItem(new DockActionItem({
                label: 'Show Applications',
                iconName: 'view-app-grid-symbolic',
                settings: this._settings,
                onActivate: () => this._toggleShowApps(),
                onHoverChanged: hoverCb,
            }));
        }

        for (const app of orderedApps)
            this._addAppItem(app, palette, hoverCb);

        // Right utility items
        const rightItems = [];
        if (appsPos === 'right') {
            rightItems.push(new DockActionItem({
                label: 'Show Applications',
                iconName: 'view-app-grid-symbolic',
                settings: this._settings,
                onActivate: () => this._toggleShowApps(),
                onHoverChanged: hoverCb,
            }));
        }
        if (this._settings.get_boolean('show-downloads-folder')) {
            rightItems.push(new DockActionItem({
                label: 'Downloads',
                iconName: 'folder-download',
                settings: this._settings,
                onActivate: () => this._openDownloads(),
                onHoverChanged: hoverCb,
            }));
        }
        if (this._settings.get_boolean('show-trash'))
            rightItems.push(new DockTrashItem(this._settings, hoverCb));

        if (rightItems.length > 0 && this._items.length > 0) {
            const iconSize = this._settings.get_int('icon-size');
            const divider = new St.Widget({
                y_align: Clutter.ActorAlign.CENTER,
                style_class: 'fgd-divider',
                style: `width: 1px; height: ${Math.round(iconSize * 0.72)}px; ` +
                    `background-color: ${palette.dividerColor}; margin: 0 4px;`,
            });
            this._dockPill.add_child(divider);
        }

        for (const util of rightItems)
            this._addUtilityItem(util);

        this._applyPillStyle();
        this._positionDock();
        this._syncStrut();
        this._intellihide.scheduleEvaluate();
    }

    _toggleShowApps() {
        if (Main.overview.visible) {
            if (Main.overview.dash?.showAppsButton?.checked)
                Main.overview.hide();
            else
                Main.overview.showApps();
        } else {
            Main.overview.showApps();
        }
    }

    _addAppItem(app, palette, hoverCb) {
        const item = new DockAppItem(app, this._settings, palette, hoverCb);
        this._items.push(item);
        this._appItems.set(app, item);
        this._dockPill.add_child(item);
    }

    _addUtilityItem(item) {
        this._items.push(item);
        this._dockPill.add_child(item);
    }

    _updateRunningStates() {
        const palette = resolveGlassPalette(this._settings, this._interfaceSettings);
        for (const item of this._appItems.values())
            item.updateRunningState(palette);
    }

    _applyPillStyle() {
        const palette = resolveGlassPalette(this._settings, this._interfaceSettings);
        const radius = this._settings.get_int('dock-radius');
        const spacing = this._settings.get_int('icon-spacing');
        const vPad = this._settings.get_int('dock-vpadding');
        // Keep visual top and bottom padding around icons balanced (indicator slot takes 8px below icon).
        const padTop = vPad;
        const padBottom = Math.max(2, vPad - 8);

        const blurOn = this._settings.get_boolean('enable-blur');
        const blurRadius = this._settings.get_int('blur-radius');
        const blurBrightness = this._settings.get_int('blur-brightness') / 100;
        const blurStyle = this._settings.get_string('blur-style') || 'gaussian';

        this._blurLayer.actor.visible = blurOn && blurRadius > 0;
        this._blurLayer.setCornerRadius(radius);
        this._blurLayer.setBlurStyle(blurStyle);
        this._blurLayer.setBlurRadius(blurRadius);
        this._blurLayer.setBrightness(blurBrightness);

        this._dockPill.set_style(
            `background-color: ${palette.dockBg}; ` +
            `${buildBorderCss(this._settings)} ${buildShadowCss(this._settings)} ` +
            `border-radius: ${radius}px; ` +
            `padding: ${padTop}px ${spacing + 4}px ${padBottom}px ${spacing + 4}px; ` +
            `spacing: ${spacing}px;`
        );

        this._tooltip.set_style(
            `background-color: ${palette.tooltipBg}; ` +
            `color: ${palette.tooltipFg}; ` +
            `border: 1px solid ${palette.tooltipBorder}; ` +
            `border-radius: 8px; padding: 4px 10px; font-size: 12px; font-weight: 600;`
        );
    }

    _getDockRect() {
        const idx = Main.layoutManager.primaryIndex;
        const monitor = Main.layoutManager.monitors[idx];
        if (!monitor)
            return {x: 0, y: 0, width: 200, height: 60, bottomMargin: 8};

        const [, natW] = this._dockPill.get_preferred_width(-1);
        const [, natH] = this._dockPill.get_preferred_height(-1);
        const width = Math.max(80, Math.round(natW));
        const height = Math.max(48, Math.round(natH));
        const bottomMargin = this._settings.get_int('bottom-margin');

        const x = Math.round(monitor.x + (monitor.width - width) / 2);
        const y = Math.round(monitor.y + monitor.height - height - bottomMargin);
        return {x, y, width, height, bottomMargin};
    }

    _positionDock() {
        const rect = this._getDockRect();
        if (
            this._lastDockRect &&
            this._lastDockRect.x === rect.x &&
            this._lastDockRect.y === rect.y &&
            this._lastDockRect.width === rect.width &&
            this._lastDockRect.height === rect.height &&
            this._lastDockRect.bottomMargin === rect.bottomMargin
        ) {
            return;
        }
        this._lastDockRect = rect;
        this._dockHitBox.set_position(rect.x, rect.y);
        this._dockHitBox.set_size(rect.width, rect.height + rect.bottomMargin);
        this._dockPill.set_position(0, 0);
        this._blurLayer.actor.set_position(0, 0);
        this._blurLayer.actor.set_size(rect.width, rect.height);
    }

    _syncStrut() {
        const wantStrut =
            this._settings.get_string('hide-mode') === 'always-visible' &&
            this._settings.get_boolean('reserve-space');

        if (!wantStrut) {
            this._lastStrutSignature = 'off';
            if (this._strutBox) {
                Main.layoutManager.removeChrome(this._strutBox);
                this._strutBox.destroy();
                this._strutBox = null;
                Main.layoutManager._queueUpdateRegions?.();
            }
            return;
        }

        const idx = Main.layoutManager.primaryIndex;
        const monitor = Main.layoutManager.monitors[idx];
        const rect = this._getDockRect();
        if (!monitor)
            return;

        const totalH = rect.height + rect.bottomMargin + 4;
        const sig = `${monitor.x},${monitor.y},${monitor.width},${monitor.height},${totalH}`;
        if (this._strutBox && this._lastStrutSignature === sig)
            return;
        this._lastStrutSignature = sig;

        if (!this._strutBox) {
            this._strutBox = new St.Widget({
                reactive: false,
                style: 'background-color: transparent;',
            });
            Main.layoutManager.addChrome(this._strutBox, {
                affectsStruts: true,
                trackFullscreen: true,
            });
        }

        this._strutBox.set_position(monitor.x, monitor.y + monitor.height - totalH);
        this._strutBox.set_size(monitor.width, totalH);
        Main.layoutManager._queueUpdateRegions?.();
    }

    _syncOverviewDash() {
        const dash = Main.overview.dash;
        if (!dash)
            return;
        if (this._settings.get_boolean('replace-overview-dash')) {
            dash.hide();
            dash.set_height(0);
        } else {
            dash.set_height(-1);
            dash.show();
        }
    }

    _onItemHover(item, hovered) {
        if (hovered) {
            this._showTooltipFor(item);
        } else if (!this._dockHitBox.hover) {
            this._hideTooltip();
        }
    }

    _showTooltipFor(item) {
        if (!item || item._isDestroyed || !item.get_parent?.() || !this._settings.get_boolean('show-tooltip'))
            return;
        const text = item.getTooltipText?.();
        if (!text)
            return;

        const wasHidden = !this._tooltip.visible;
        this._tooltip.text = text;
        if (wasHidden) {
            this._tooltip.remove_all_transitions();
            this._tooltip.opacity = 255;
            this._tooltip.show();
        }

        const [itemX] = item.get_transformed_position();
        const itemW = item.get_width();
        const [, dockY] = this._dockPill.get_transformed_position();
        const [, tipW] = this._tooltip.get_preferred_width(-1);
        const [, tipH] = this._tooltip.get_preferred_height(-1);

        const iconSize = this._settings.get_int('icon-size');
        const scale = this._settings.get_boolean('enable-magnification')
            ? this._magnifier.getScale(item)
            : 1.0;
        const extraLift = Math.round((scale - 1.0) * iconSize * 0.95);

        const tx = Math.round(itemX + itemW / 2 - tipW / 2);
        const ty = Math.round(dockY - tipH - 8 - extraLift);
        this._tooltip.set_position(tx, ty);
    }

    _hideTooltip() {
        this._tooltip.remove_all_transitions();
        this._tooltip.hide();
        this._tooltip.opacity = 255;
    }

    _syncOverviewVisibility() {
        const inOverview = Main.overview.visible;
        const keepInOverview = this._settings.get_boolean('replace-overview-dash');
        if (inOverview && !keepInOverview) {
            this._dockHitBox.visible = false;
            this._hideTooltip();
        } else {
            this._dockHitBox.visible = true;
            if (inOverview) {
                this._setHidden(false);
                if (this._dockHitBox.get_parent() === Main.layoutManager.uiGroup &&
                    Main.layoutManager.overviewGroup?.get_parent() === Main.layoutManager.uiGroup) {
                    Main.layoutManager.uiGroup.set_child_above_sibling(
                        this._dockHitBox,
                        Main.layoutManager.overviewGroup
                    );
                }
            }
        }
    }

    _setHidden(shouldHide) {
        if (Main.overview.visible && this._settings.get_boolean('replace-overview-dash'))
            shouldHide = false;

        if (shouldHide === this._isHidden)
            return;
        this._isHidden = shouldHide;

        const rect = this._getDockRect();
        const slideOffset = rect.height + rect.bottomMargin + 18;
        if (shouldHide)
            this._hideTooltip();

        this._dockHitBox.remove_all_transitions();
        this._dockHitBox.ease({
            translation_y: shouldHide ? slideOffset : 0,
            opacity: shouldHide ? 0 : 255,
            duration: 190,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _openDownloads() {
        try {
            const dir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD) ||
                GLib.get_home_dir();
            const uri = GLib.filename_to_uri(dir, null);
            Gio.AppInfo.launch_default_for_uri(uri, null);
        } catch (e) {
            Main.notifyError('Floating Glass Dock', `Failed to open Downloads: ${e.message}`);
        }
    }

    destroy() {
        if (this._rebuildIdleId) {
            GLib.source_remove(this._rebuildIdleId);
            this._rebuildIdleId = 0;
        }

        this._intellihide?.destroy();
        this._intellihide = null;

        this._magnifier?.destroy();
        this._magnifier = null;

        this._settings.disconnectObject(this);
        this._interfaceSettings.disconnectObject(this);
        this._appFavorites.disconnectObject(this);
        this._appSystem.disconnectObject(this);
        this._windowTracker.disconnectObject(this);
        global.display.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        Main.overview.dash?.disconnectObject(this);

        if (Main.overview.dash) {
            Main.overview.dash.set_height(-1);
            if (this._dashWasVisible)
                Main.overview.dash.show();
        }

        if (this._strutBox) {
            Main.layoutManager.removeChrome(this._strutBox);
            this._strutBox.destroy();
            this._strutBox = null;
            Main.layoutManager._queueUpdateRegions?.();
        }

        for (const item of this._items)
            item.destroy();
        this._items = [];
        this._appItems.clear();

        if (this._tooltip) {
            this._tooltip.destroy();
            this._tooltip = null;
        }

        if (this._dockHitBox) {
            Main.layoutManager.removeChrome(this._dockHitBox);
            this._dockHitBox.destroy();
            this._dockHitBox = null;
        }
        this._dockPill = null;
        this._blurLayer = null;
    }
}
