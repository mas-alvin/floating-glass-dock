import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

/**
 * Shared base item for Floating Glass Dock icons (handles hover tooltip,
 * independent click/launch bounce wrapper, and fixed-height alignment slot).
 */
const BaseDockItem = GObject.registerClass({
    GTypeName: 'FgdBaseDockItem',
}, class BaseDockItem extends St.BoxLayout {
    _init(labelText, settings, onHoverChanged) {
        super._init({
            vertical: true,
            reactive: true,
            can_focus: false,
            track_hover: false,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.END,
            style_class: 'fgd-item',
            style: 'background-color: transparent; background-image: none; border: none; box-shadow: none; outline: none;',
        });

        this._labelText = labelText;
        this._settings = settings;
        this._onHoverChanged = onHoverChanged;
        this._contextMenu = null;
        this._menuManager = null;
        this._isDestroyed = false;
        this._bounceGen = 0;

        this._iconBin = new St.Bin({
            can_focus: false,
            track_hover: false,
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'fgd-icon-bin',
            style: 'background-color: transparent; background-image: none; border: none; box-shadow: none; outline: none;',
        });
        this._iconBin.set_pivot_point(0.5, 1.0);

        this._clickWrapper = new St.Widget({
            can_focus: false,
            track_hover: false,
            layout_manager: new Clutter.FixedLayout(),
            style: 'background-color: transparent; background-image: none; border: none; box-shadow: none; outline: none;',
        });
        this._clickWrapper.set_pivot_point(0.5, 0.5);
        this._iconBin.set_child(this._clickWrapper);

        // Fixed-height slot ensures running and non-running icons always align identically.
        this._indicatorSlot = new St.Bin({
            can_focus: false,
            track_hover: false,
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            height: 6,
            style: 'margin-top: 2px; background-color: transparent; border: none; box-shadow: none;',
        });
        this._indicator = new St.Widget({
            can_focus: false,
            width: 4,
            height: 4,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'background-color: transparent; border-radius: 999px; border: none; box-shadow: none;',
        });
        this._indicatorSlot.set_child(this._indicator);

        this.add_child(this._iconBin);
        this.add_child(this._indicatorSlot);
    }

    _resolveHdIconSize(displaySize) {
        return displaySize > 64 ? 256 : 128;
    }

    _applyTrilinearFiltering(actor) {
        if (!actor)
            return;
        actor.minification_filter = Clutter.ScalingFilter.TRILINEAR;
        actor.magnification_filter = Clutter.ScalingFilter.LINEAR;
        for (const ch of actor.get_children?.() ?? [])
            this._applyTrilinearFiltering(ch);
    }

    setIconChild(actor, slotSize, displaySize = slotSize, hdSize = displaySize) {
        this._clickWrapper.destroy_all_children();
        if (!actor)
            return;
        actor.reactive = false;
        actor.can_focus = false;
        actor.track_hover = false;
        actor.set_style?.('background-color: transparent; background-image: none; border: none; box-shadow: none; outline: none;');
        actor.set_size(hdSize, hdSize);
        actor.set_position((slotSize - hdSize) / 2, (slotSize - hdSize) / 2);
        actor.set_pivot_point(0.5, 0.5);
        const ratio = hdSize > 0 ? displaySize / hdSize : 1.0;
        actor.set_scale(ratio, ratio);
        this._applyTrilinearFiltering(actor);
        actor.connect('child-added', (_parent, child) => this._applyTrilinearFiltering(child));
        this._clickWrapper.add_child(actor);
    }

    _clearFocusAndPseudoClasses() {
        this.set_style_pseudo_class(null);
        this._iconBin?.set_style_pseudo_class(null);
        this._clickWrapper?.set_style_pseudo_class(null);
        this._indicatorSlot?.set_style_pseudo_class(null);
    }

    getTooltipText() {
        return this._labelText;
    }

    getMagnifyActor() {
        return this._iconBin;
    }

    playClickFeedback(strongBounce = false) {
        if (strongBounce && this._settings.get_boolean('enable-launch-bounce')) {
            this.startLaunchBounce();
            return;
        }

        const iconSize = this._settings.get_int('icon-size');
        const jump = Math.max(4, Math.round(iconSize * 0.10));

        this._bounceGen++;
        this._clickWrapper.remove_all_transitions();
        this._clickWrapper.ease({
            scale_x: 0.90,
            scale_y: 0.90,
            translation_y: 2,
            duration: 75,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (this._isDestroyed || !this._clickWrapper)
                    return;
                this._clickWrapper.ease({
                    scale_x: 1.0,
                    scale_y: 1.0,
                    translation_y: -jump,
                    duration: 165,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    onComplete: () => {
                        if (this._isDestroyed || !this._clickWrapper)
                            return;
                        this._clickWrapper.ease({
                            translation_y: 0,
                            duration: 185,
                            mode: Clutter.AnimationMode.EASE_IN_QUAD,
                        });
                    },
                });
            },
        });
    }

    startLaunchBounce(isStillStartingFn = null) {
        if (!this._settings.get_boolean('enable-launch-bounce')) {
            this.playClickFeedback(false);
            return;
        }

        const gen = ++this._bounceGen;
        const jump = Math.max(6, this._settings.get_int('bounce-height'));
        const minBounces = Math.max(1, this._settings.get_int('bounce-count'));
        const cycleMs = Math.max(280, Math.min(1200, this._settings.get_int('bounce-duration')));
        const upMs = Math.round(cycleMs * 0.48);
        const downMs = Math.round(cycleMs * 0.52);
        const maxBounces = Math.max(minBounces, 8);
        let completed = 0;

        const runOneBounce = () => {
            if (this._isDestroyed || !this._clickWrapper || gen !== this._bounceGen)
                return;

            this._clickWrapper.remove_all_transitions();
            this._clickWrapper.ease({
                scale_x: 1.0,
                scale_y: 1.0,
                translation_y: -jump,
                duration: upMs,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => {
                    if (this._isDestroyed || !this._clickWrapper || gen !== this._bounceGen)
                        return;
                    this._clickWrapper.ease({
                        translation_y: 0,
                        duration: downMs,
                        mode: Clutter.AnimationMode.EASE_IN_QUAD,
                        onComplete: () => {
                            if (this._isDestroyed || !this._clickWrapper || gen !== this._bounceGen)
                                return;
                            completed++;
                            const keepGoing = completed < minBounces ||
                                (completed < maxBounces && Boolean(isStillStartingFn?.()));
                            if (keepGoing) {
                                runOneBounce();
                            } else {
                                this._clickWrapper.translation_y = 0;
                            }
                        },
                    });
                },
            });
        };

        this._clickWrapper.remove_all_transitions();
        this._clickWrapper.ease({
            scale_x: 0.90,
            scale_y: 0.90,
            translation_y: 2,
            duration: 85,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (this._isDestroyed || !this._clickWrapper || gen !== this._bounceGen)
                    return;
                runOneBounce();
            },
        });
    }

    stopLaunchBounce() {
        this._bounceGen++;
        if (this._clickWrapper) {
            this._clickWrapper.remove_all_transitions();
            this._clickWrapper.set_scale(1.0, 1.0);
            this._clickWrapper.translation_y = 0;
        }
    }

    triggerPrimaryClick() {}

    triggerContextMenu() {}

    _ensureContextMenu() {
        if (this._contextMenu)
            return this._contextMenu;

        this._contextMenu = new PopupMenu.PopupMenu(this, 0.5, St.Side.BOTTOM);
        this._contextMenu.actor.add_style_class_name('fgd-popup-menu');
        this._contextMenu.connect('open-state-changed', (_m, isOpen) => {
            if (!isOpen)
                this._clearFocusAndPseudoClasses();
        });
        Main.uiGroup.add_child(this._contextMenu.actor);
        this._contextMenu.actor.hide();

        this._menuManager = new PopupMenu.PopupMenuManager(this);
        this._menuManager.addMenu(this._contextMenu);
        return this._contextMenu;
    }

    closeContextMenu() {
        this._contextMenu?.close(false);
    }

    destroy() {
        this._isDestroyed = true;
        this._bounceGen++;
        this._clickWrapper?.remove_all_transitions();
        this._iconBin?.remove_all_transitions();
        if (this._contextMenu) {
            this._menuManager?.removeMenu(this._contextMenu);
            this._contextMenu.destroy();
            this._contextMenu = null;
            this._menuManager = null;
        }
        this._clickWrapper = null;
        this._iconBin = null;
        super.destroy();
    }
});

/**
 * Dock item representing a pinned or running Shell.App.
 */
export const DockAppItem = GObject.registerClass({
    GTypeName: 'FgdDockAppItem',
}, class DockAppItem extends BaseDockItem {
    _init(app, settings, palette, onHoverChanged) {
        super._init(app.get_name() || app.get_id(), settings, onHoverChanged);

        this._app = app;
        this._palette = palette;

        this.updateVisuals(palette);

        this.connect('button-press-event', (_actor, event) => {
            this._clearFocusAndPseudoClasses();
            const btn = event.get_button();
            if (btn === 1) {
                this.triggerPrimaryClick();
                return Clutter.EVENT_STOP;
            }
            if (btn === 2) {
                this.startLaunchBounce(() => this._app.state === Shell.AppState.STARTING);
                this._app.open_new_window(-1);
                return Clutter.EVENT_STOP;
            }
            if (btn === 3) {
                this.triggerContextMenu();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this.connect('button-release-event', () => {
            this._clearFocusAndPseudoClasses();
            return Clutter.EVENT_PROPAGATE;
        });
    }

    get app() {
        return this._app;
    }

    updateVisuals(palette) {
        this._palette = palette;
        const iconSize = this._settings.get_int('icon-size');
        const hdSize = this._resolveHdIconSize(iconSize);

        const tex = this._app.create_icon_texture(hdSize);
        this._iconBin.set_size(iconSize, iconSize);
        this._clickWrapper.set_size(iconSize, iconSize);
        this.setIconChild(tex, iconSize, iconSize, hdSize);

        this.updateRunningState(palette);
    }

    updateRunningState(palette = this._palette) {
        this._palette = palette;
        const windows = this._app.get_windows().filter(w => !w.skip_taskbar);
        const isRunning = windows.length > 0 || this._app.state === Shell.AppState.RUNNING;
        const focusApp = Shell.WindowTracker.get_default().focus_app;
        const isFocused = focusApp === this._app;

        const styleMode = this._settings.get_string('indicator-style') || 'dot';
        if (!isRunning || styleMode === 'none') {
            this._indicator.set_size(4, 4);
            this._indicator.set_style('background-color: transparent; border-radius: 999px;');
            return;
        }

        const color = isFocused ? palette.dotActive : palette.dotInactive;
        const w = styleMode === 'pill' ? (isFocused ? 14 : 8) : 4;
        const h = styleMode === 'pill' ? 3 : 4;

        this._indicator.set_size(w, h);
        this._indicator.set_style(`background-color: ${color}; border-radius: 999px;`);
    }

    triggerPrimaryClick() {
        const windows = this._app.get_windows().filter(w => !w.skip_taskbar);
        if (windows.length === 0) {
            this.startLaunchBounce(() => this._app.state === Shell.AppState.STARTING);
            this._app.open_new_window(-1);
            return;
        }

        const action = this._settings.get_string('click-action') || 'focus-or-cycle';
        if (action === 'launch-new') {
            this.startLaunchBounce(() => this._app.state === Shell.AppState.STARTING);
            this._app.open_new_window(-1);
            return;
        }

        this.playClickFeedback(false);

        const focusWin = global.display.focus_window;
        const appHasFocus = focusWin && windows.includes(focusWin);

        if (action === 'minimize-or-focus' && appHasFocus && focusWin.can_minimize?.()) {
            focusWin.minimize();
            return;
        }

        if (appHasFocus && windows.length > 1) {
            const idx = windows.indexOf(focusWin);
            const nextWin = windows[(idx + 1) % windows.length];
            Main.activateWindow(nextWin);
            return;
        }

        Main.activateWindow(windows[0]);
    }

    triggerContextMenu() {
        const menu = this._ensureContextMenu();
        menu.removeAll();

        const windows = this._app.get_windows().filter(w => !w.skip_taskbar);
        if (windows.length > 0) {
            for (const win of windows) {
                const title = win.get_title() || this._app.get_name();
                const short = title.length > 36 ? `${title.slice(0, 33)}…` : title;
                const winItem = new PopupMenu.PopupMenuItem(short);
                if (win === global.display.focus_window)
                    winItem.setOrnament(PopupMenu.Ornament.DOT);
                winItem.connect('activate', () => Main.activateWindow(win));
                menu.addMenuItem(winItem);
            }
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        }

        if (this._app.can_open_new_window?.()) {
            const newWin = new PopupMenu.PopupMenuItem('New Window');
            newWin.connect('activate', () => {
                this.startLaunchBounce(() => this._app.state === Shell.AppState.STARTING);
                this._app.open_new_window(-1);
            });
            menu.addMenuItem(newWin);
        }

        const favs = AppFavorites.getAppFavorites();
        const appId = this._app.get_id();
        if (appId) {
            const isPinned = favs.isFavorite(appId);
            const pinItem = new PopupMenu.PopupMenuItem(isPinned ? 'Remove from Dock' : 'Pin to Dock');
            pinItem.connect('activate', () => {
                if (isPinned)
                    favs.removeFavorite(appId);
                else
                    favs.addFavorite(appId);
            });
            menu.addMenuItem(pinItem);
        }

        if (windows.length > 0) {
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            const quitItem = new PopupMenu.PopupMenuItem(`Quit ${this._app.get_name()}`);
            quitItem.connect('activate', () => this._app.request_quit());
            menu.addMenuItem(quitItem);
        }

        menu.toggle();
    }
});

/**
 * Utility dock button (e.g. Show Applications grid or Downloads folder).
 */
export const DockActionItem = GObject.registerClass({
    GTypeName: 'FgdDockActionItem',
}, class DockActionItem extends BaseDockItem {
    _init({label, iconName, settings, onActivate, onHoverChanged}) {
        super._init(label, settings, onHoverChanged);
        this._iconName = iconName;
        this._onActivate = onActivate;

        this.updateVisuals();

        this.connect('button-press-event', (_actor, event) => {
            this._clearFocusAndPseudoClasses();
            if (event.get_button() === 1) {
                this.triggerPrimaryClick();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this.connect('button-release-event', () => {
            this._clearFocusAndPseudoClasses();
            return Clutter.EVENT_PROPAGATE;
        });
    }

    triggerPrimaryClick() {
        this.playClickFeedback(false);
        this._onActivate?.();
    }

    updateVisuals() {
        const iconSize = this._settings.get_int('icon-size');
        const displaySize = Math.round(iconSize * 0.88);
        const hdSize = this._resolveHdIconSize(displaySize);
        const icon = new St.Icon({
            icon_name: this._iconName,
            icon_size: hdSize,
            style_class: 'fgd-utility-icon',
        });
        this._iconBin.set_size(iconSize, iconSize);
        this._clickWrapper.set_size(iconSize, iconSize);
        this.setIconChild(icon, iconSize, displaySize, hdSize);
    }
});

/**
 * Live Trash bin dock item monitoring trash:/// contents with Open & Empty Trash menu.
 */
export const DockTrashItem = GObject.registerClass({
    GTypeName: 'FgdDockTrashItem',
}, class DockTrashItem extends BaseDockItem {
    _init(settings, onHoverChanged) {
        super._init('Trash', settings, onHoverChanged);

        this._hasItems = false;
        this._cancellable = new Gio.Cancellable();
        this._trashFile = Gio.File.new_for_uri('trash:///');
        this._monitor = null;

        try {
            this._monitor = this._trashFile.monitor_directory(Gio.FileMonitorFlags.NONE, null);
            this._monitor.connect('changed', () => this._refreshTrashState());
        } catch (_e) {
            // Ignore if trash:// monitor unsupported.
        }

        this.updateVisuals();
        this._refreshTrashState();

        this.connect('button-press-event', (_actor, event) => {
            this._clearFocusAndPseudoClasses();
            const btn = event.get_button();
            if (btn === 1) {
                this.triggerPrimaryClick();
                return Clutter.EVENT_STOP;
            }
            if (btn === 3) {
                this.triggerContextMenu();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this.connect('button-release-event', () => {
            this._clearFocusAndPseudoClasses();
            return Clutter.EVENT_PROPAGATE;
        });
    }

    triggerPrimaryClick() {
        this.playClickFeedback(false);
        this._openTrash();
    }

    triggerContextMenu() {
        const menu = this._ensureContextMenu();
        menu.removeAll();

        const openItem = new PopupMenu.PopupMenuItem('Open Trash');
        openItem.connect('activate', () => this._openTrash());
        menu.addMenuItem(openItem);

        const emptyItem = new PopupMenu.PopupMenuItem('Empty Trash…');
        emptyItem.setSensitive(this._hasItems);
        emptyItem.connect('activate', () => this._emptyTrash());
        menu.addMenuItem(emptyItem);

        menu.toggle();
    }

    updateVisuals() {
        const iconSize = this._settings.get_int('icon-size');
        const displaySize = Math.round(iconSize * 0.90);
        const hdSize = this._resolveHdIconSize(displaySize);
        const iconName = this._hasItems ? 'user-trash-full' : 'user-trash';
        const icon = new St.Icon({
            gicon: new Gio.ThemedIcon({
                name: iconName,
                use_default_fallbacks: true,
            }),
            icon_size: hdSize,
            style_class: 'fgd-utility-icon',
        });
        this._iconBin.set_size(iconSize, iconSize);
        this._clickWrapper.set_size(iconSize, iconSize);
        this.setIconChild(icon, iconSize, displaySize, hdSize);
    }

    _refreshTrashState() {
        this._cancellable.cancel();
        this._cancellable = new Gio.Cancellable();
        const cancellable = this._cancellable;

        this._trashFile.enumerate_children_async(
            'standard::name',
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable,
            (file, res) => {
                try {
                    const enumerator = file.enumerate_children_finish(res);
                    const next = enumerator.next_file(cancellable);
                    const full = next !== null;
                    enumerator.close(null);
                    if (full !== this._hasItems) {
                        this._hasItems = full;
                        this.updateVisuals();
                    }
                } catch (_e) {
                    // Cancelled or unavailable.
                }
            }
        );
    }

    _openTrash() {
        try {
            Gio.AppInfo.launch_default_for_uri('trash:///', null);
        } catch (e) {
            Main.notifyError('Floating Glass Dock', `Failed to open Trash: ${e.message}`);
        }
    }

    _emptyTrash() {
        try {
            Gio.DBus.session.call(
                'org.gnome.Nautilus',
                '/org/gnome/Nautilus/FileOperations2',
                'org.gnome.Nautilus.FileOperations2',
                'EmptyTrash',
                new GLib.Variant('(ba{sv})', [true, {}]),
                null,
                Gio.DBusCallFlags.NONE,
                3000,
                null,
                (_conn, res) => {
                    try {
                        Gio.DBus.session.call_finish(res);
                    } catch (_err) {
                        this._emptyTrashDirect();
                    }
                }
            );
        } catch (_e) {
            this._emptyTrashDirect();
        }
    }

    _emptyTrashDirect() {
        try {
            const enumerator = this._trashFile.enumerate_children(
                'standard::name',
                Gio.FileQueryInfoFlags.NONE,
                null
            );
            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                const child = this._trashFile.get_child(info.get_name());
                child.delete(null);
            }
            enumerator.close(null);
            this._refreshTrashState();
        } catch (_e) {
            // Ignore deletion error.
        }
    }

    destroy() {
        this._cancellable.cancel();
        if (this._monitor) {
            this._monitor.cancel();
            this._monitor = null;
        }
        super.destroy();
    }
});
