import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {DockController} from './src/dockController.js';

export default class FloatingGlassDockExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._dock = new DockController(this._settings);
    }

    disable() {
        this._dock?.destroy();
        this._dock = null;
        this._settings = null;
    }
}
