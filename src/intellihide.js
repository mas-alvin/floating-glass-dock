import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

/**
 * Monitors active workspace windows and a bottom-edge hover trigger
 * to drive smart intellihide and auto-hide visibility.
 */
export class IntellihideController {
    /**
     * @param {{
     *   settings: import('gi://Gio').Settings,
     *   getDockRect: () => {x: number, y: number, width: number, height: number},
     *   isDockHovered: () => boolean,
     *   onVisibilityChange: (shouldHide: boolean) => void,
     * }} deps
     */
    constructor(deps) {
        this._settings = deps.settings;
        this._getDockRect = deps.getDockRect;
        this._isDockHovered = deps.isDockHovered;
        this._onVisibilityChange = deps.onVisibilityChange;

        this._trackedWindows = new Set();
        this._edgeHovered = false;
        this._leaveTimerId = 0;
        this._evalIdleId = 0;

        this._sensor = new St.Widget({
            reactive: true,
            track_hover: true,
            style_class: 'fgd-edge-sensor',
        });
        Main.layoutManager.addChrome(this._sensor, {
            affectsStruts: false,
            trackFullscreen: true,
        });

        this._sensor.connect('enter-event', () => {
            this._clearLeaveTimer();
            this._edgeHovered = true;
            this.evaluate();
        });
        this._sensor.connect('leave-event', () => {
            this._scheduleHoverLeaveCheck();
        });

        this._connectSignals();
        this._syncSensorGeometry();
        this._trackExistingWindows();
        this.evaluate();
    }

    _connectSignals() {
        global.display.connectObject(
            'window-created', (_d, win) => this._trackWindow(win),
            'notify::focus-window', () => this.scheduleEvaluate(),
            'restacked', () => this.scheduleEvaluate(),
            this
        );
        global.workspace_manager.connectObject(
            'active-workspace-changed', () => this.scheduleEvaluate(),
            this
        );
        Main.layoutManager.connectObject('monitors-changed', () => {
            this._syncSensorGeometry();
            this.scheduleEvaluate();
        }, this);
        this._settings.connectObject('changed', (_s, key) => {
            if ([
                'hide-mode', 'icon-size', 'bottom-margin',
            ].includes(key)) {
                this._syncSensorGeometry();
                this.scheduleEvaluate();
            }
        }, this);
    }

    _syncSensorGeometry() {
        const idx = Main.layoutManager.primaryIndex;
        const monitor = Main.layoutManager.monitors[idx];
        if (!monitor)
            return;
        this._sensor.set_position(monitor.x, monitor.y + monitor.height - 3);
        this._sensor.set_size(monitor.width, 3);
    }

    _trackExistingWindows() {
        for (const actor of global.get_window_actors()) {
            if (actor.meta_window)
                this._trackWindow(actor.meta_window);
        }
    }

    _trackWindow(win) {
        if (!win || this._trackedWindows.has(win))
            return;
        this._trackedWindows.add(win);

        win.connectObject(
            'position-changed', () => this.scheduleEvaluate(),
            'size-changed', () => this.scheduleEvaluate(),
            'notify::minimized', () => this.scheduleEvaluate(),
            'workspace-changed', () => this.scheduleEvaluate(),
            'unmanaging', () => this._untrackWindow(win),
            this
        );
        this.scheduleEvaluate();
    }

    _untrackWindow(win) {
        if (!this._trackedWindows.has(win))
            return;
        win.disconnectObject(this);
        this._trackedWindows.delete(win);
        this.scheduleEvaluate();
    }

    notifyDockHoverChanged(hovered) {
        if (hovered) {
            this._clearLeaveTimer();
            this.evaluate();
        } else {
            this._scheduleHoverLeaveCheck();
        }
    }

    _scheduleHoverLeaveCheck() {
        this._clearLeaveTimer();
        this._leaveTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 260, () => {
            this._leaveTimerId = 0;
            this._edgeHovered = this._sensor.hover;
            this.evaluate();
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearLeaveTimer() {
        if (this._leaveTimerId) {
            GLib.source_remove(this._leaveTimerId);
            this._leaveTimerId = 0;
        }
    }

    scheduleEvaluate() {
        if (this._evalIdleId)
            return;
        this._evalIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._evalIdleId = 0;
            this.evaluate();
            return GLib.SOURCE_REMOVE;
        });
    }

    evaluate() {
        const mode = this._settings.get_string('hide-mode') || 'intellihide';
        if (this._sensor)
            this._sensor.visible = mode !== 'always-visible';
        if (mode === 'always-visible') {
            this._onVisibilityChange(false);
            return;
        }

        if (this._edgeHovered || this._sensor.hover || this._isDockHovered()) {
            this._onVisibilityChange(false);
            return;
        }

        if (mode === 'autohide') {
            this._onVisibilityChange(true);
            return;
        }

        // Intellihide: hide only if any active-workspace window overlaps the dock zone.
        const dock = this._getDockRect();
        const pad = 6;
        const dx1 = dock.x - pad;
        const dy1 = dock.y - pad;
        const dx2 = dock.x + dock.width + pad;
        const dy2 = dock.y + dock.height + pad;

        const activeWs = global.workspace_manager.get_active_workspace();
        const primaryIdx = Main.layoutManager.primaryIndex;

        let overlaps = false;
        for (const win of activeWs.list_windows()) {
            if (!win || win.minimized || win.skip_taskbar)
                continue;
            const type = win.get_window_type();
            if (type === Meta.WindowType.DESKTOP || type === Meta.WindowType.DOCK)
                continue;
            if (win.get_monitor() !== primaryIdx)
                continue;

            const rect = win.get_frame_rect();
            const hitsX = rect.x < dx2 && rect.x + rect.width > dx1;
            const hitsY = rect.y < dy2 && rect.y + rect.height > dy1;
            if (hitsX && hitsY) {
                overlaps = true;
                break;
            }
        }

        this._onVisibilityChange(overlaps);
    }

    destroy() {
        this._clearLeaveTimer();
        if (this._evalIdleId) {
            GLib.source_remove(this._evalIdleId);
            this._evalIdleId = 0;
        }

        for (const win of this._trackedWindows)
            win.disconnectObject(this);
        this._trackedWindows.clear();

        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._settings.disconnectObject(this);

        if (this._sensor) {
            Main.layoutManager.removeChrome(this._sensor);
            this._sensor.destroy();
            this._sensor = null;
        }
    }
}
