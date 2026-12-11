import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const SHADOW_MODES = [
    {nick: 'none', label: 'None (No Shadow)'},
    {nick: 'outside', label: 'Outside Drop Shadow'},
    {nick: 'inside', label: 'Inside Inner Shadow'},
];

const BLUR_STYLES = [
    {nick: 'gaussian', label: 'Gaussian Blur (Smooth Standard)'},
    {nick: 'frosted', label: 'Frosted Crystal (Fine Grain)'},
    {nick: 'liquid', label: 'Liquid Glass (Edge Refraction)'},
    {nick: 'motion', label: 'Motion Blur (Directional Streak)'},
    {nick: 'radial', label: 'Radial Zoom Blur'},
    {nick: 'box', label: 'Soft Mist (Box / Bokeh Blur)'},
];

const GLASS_THEMES = [
    {nick: 'auto', label: 'Auto (Follow System Light/Dark)'},
    {nick: 'light', label: 'Light Frosted Glass'},
    {nick: 'dark', label: 'Dark Frosted Glass'},
];

const HIDE_MODES = [
    {nick: 'always-visible', label: 'Always Visible (Stay Above Apps)'},
    {nick: 'intellihide', label: 'Smart Intellihide (Hide on Overlap)'},
    {nick: 'autohide', label: 'Always Auto-Hide'},
];

const CLICK_ACTIONS = [
    {nick: 'focus-or-cycle', label: 'Focus or Cycle Windows'},
    {nick: 'minimize-or-focus', label: 'Minimize or Focus'},
    {nick: 'launch-new', label: 'Launch New Window'},
];

const INDICATOR_STYLES = [
    {nick: 'dot', label: 'Dot'},
    {nick: 'pill', label: 'Pill Bar'},
    {nick: 'none', label: 'Hidden'},
];

const APPS_POSITIONS = [
    {nick: 'right', label: 'Right Side (macOS Launcher)'},
    {nick: 'left', label: 'Left Side'},
    {nick: 'hidden', label: 'Hidden'},
];

export default class FloatingGlassDockPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(620, 700);

        window.add(this._buildAppearancePage(settings));
        window.add(this._buildBehaviorPage(window, settings));
        window.add(this._buildItemsPage(window, settings));
    }

    _buildAppearancePage(settings) {
        const page = new Adw.PreferencesPage({
            title: 'Appearance',
            icon_name: 'applications-graphics-symbolic',
        });

        const glassGroup = new Adw.PreferencesGroup({
            title: 'Glass Style & Dimensions',
            description: 'Customize the macOS-style floating dock container in real time.',
        });

        glassGroup.add(this._comboRow(settings, 'glass-theme', 'Glass Theme', null, GLASS_THEMES));
        glassGroup.add(this._scaleRow(
            settings, 'glass-opacity', 'Background Opacity (%)', null, 10, 90, 2, [20, 35, 55, 75]
        ));
        glassGroup.add(this._switchRow(
            settings,
            'enable-blur',
            'Background Glass Blur',
            'Apply real-time background blur behind the dock pill.'
        ));
        const blurStyleRow = this._comboRow(
            settings,
            'blur-style',
            'Blur Style',
            'Choose Gaussian, Frosted Crystal, Liquid Glass, Motion, Radial, or Box blur.',
            BLUR_STYLES
        );
        const blurRadiusRow = this._scaleRow(
            settings, 'blur-radius', 'Blur Intensity (px)', null, 0, 64, 2, [0, 16, 28, 44, 60]
        );
        const blurBrightRow = this._scaleRow(
            settings, 'blur-brightness', 'Blur Brightness (%)', null, 40, 100, 2, [60, 80, 90, 100]
        );
        const syncBlurSensitive = () => {
            const blurOn = settings.get_boolean('enable-blur');
            blurStyleRow.set_sensitive(blurOn);
            blurRadiusRow.set_sensitive(blurOn);
            blurBrightRow.set_sensitive(blurOn);
        };
        syncBlurSensitive();
        settings.connect('changed::enable-blur', syncBlurSensitive);
        glassGroup.add(blurStyleRow);
        glassGroup.add(blurRadiusRow);
        glassGroup.add(blurBrightRow);

        glassGroup.add(this._scaleRow(
            settings, 'icon-size', 'Icon Size (px)', null, 32, 72, 2, [38, 46, 56, 64]
        ));
        glassGroup.add(this._scaleRow(
            settings, 'dock-radius', 'Corner Radius (px)', null, 8, 32, 1, [12, 16, 20, 26]
        ));
        glassGroup.add(this._scaleRow(
            settings, 'bottom-margin', 'Bottom Edge Margin (px)', null, 0, 28, 1, [4, 8, 14, 20]
        ));
        glassGroup.add(this._scaleRow(
            settings, 'icon-spacing', 'Icon Spacing (px)', null, 2, 16, 1, [4, 6, 10, 14]
        ));
        glassGroup.add(this._scaleRow(
            settings, 'dock-vpadding', 'Vertical Padding (px)',
            'Symmetric top & bottom padding around dock icons.',
            4, 18, 1, [6, 10, 14, 18]
        ));
        page.add(glassGroup);

        // --- Border Management ---
        const borderGroup = new Adw.PreferencesGroup({
            title: 'Border Management',
            description: 'Customize dock outline thickness, color, and opacity.',
        });
        borderGroup.add(this._switchRow(
            settings, 'border-enabled', 'Show Border', 'Draw an outline border around the dock pill.'
        ));
        const borderWidthRow = this._scaleRow(
            settings, 'border-width', 'Border Thickness (px)', null, 0, 6, 1, [0, 1, 2, 4, 6]
        );
        const borderOpacityRow = this._scaleRow(
            settings, 'border-opacity', 'Border Opacity (%)', null, 0, 100, 5, [0, 25, 50, 75, 100]
        );
        const borderColorRow = this._colorRow(settings, 'border-color', 'Border Color');
        const syncBorderSens = () => {
            const on = settings.get_boolean('border-enabled');
            borderWidthRow.set_sensitive(on);
            borderOpacityRow.set_sensitive(on);
            borderColorRow.set_sensitive(on);
        };
        syncBorderSens();
        settings.connect('changed::border-enabled', syncBorderSens);
        borderGroup.add(borderWidthRow);
        borderGroup.add(borderOpacityRow);
        borderGroup.add(borderColorRow);
        page.add(borderGroup);

        // --- Shadow Management ---
        const shadowGroup = new Adw.PreferencesGroup({
            title: 'Shadow Management',
            description: 'Configure outside drop shadow or inner shadow for the dock.',
        });
        shadowGroup.add(this._comboRow(settings, 'shadow-mode', 'Shadow Type', null, SHADOW_MODES));
        const shadowIntensityRow = this._scaleRow(
            settings, 'shadow-intensity', 'Shadow Intensity (%)', null, 0, 100, 5, [10, 35, 60, 85]
        );
        const shadowBlurRow = this._scaleRow(
            settings, 'shadow-blur', 'Shadow Blur Spread (px)', null, 0, 48, 2, [0, 12, 24, 36]
        );
        const shadowColorRow = this._colorRow(settings, 'shadow-color', 'Shadow Color');
        const syncShadowSens = () => {
            const active = settings.get_string('shadow-mode') !== 'none';
            shadowIntensityRow.set_sensitive(active);
            shadowBlurRow.set_sensitive(active);
            shadowColorRow.set_sensitive(active);
        };
        syncShadowSens();
        settings.connect('changed::shadow-mode', syncShadowSens);
        shadowGroup.add(shadowIntensityRow);
        shadowGroup.add(shadowBlurRow);
        shadowGroup.add(shadowColorRow);
        page.add(shadowGroup);

        const effectsGroup = new Adw.PreferencesGroup({
            title: 'Hover Magnification & Indicators',
        });

        effectsGroup.add(this._switchRow(
            settings,
            'enable-magnification',
            'Hover Magnification',
            'Scale hovered icons smoothly upward with a macOS-style wave.'
        ));

        const magScaleRow = this._doubleScaleRow(
            settings,
            'magnification-scale',
            'Magnification Factor',
            null,
            1.1,
            1.8,
            0.05,
            [1.2, 1.4, 1.6]
        );
        const hoverSpacingRow = this._scaleRow(
            settings,
            'hover-spacing',
            'Expanded Hover Spacing (px)',
            'Extra horizontal gap between magnified icons (dock length expands dynamically).',
            0,
            24,
            1,
            [0, 6, 12, 18, 24]
        );
        const syncMagSensitive = () => {
            const on = settings.get_boolean('enable-magnification');
            magScaleRow.set_sensitive(on);
            hoverSpacingRow.set_sensitive(on);
        };
        syncMagSensitive();
        settings.connect('changed::enable-magnification', syncMagSensitive);
        effectsGroup.add(magScaleRow);
        effectsGroup.add(hoverSpacingRow);

        effectsGroup.add(this._comboRow(
            settings, 'indicator-style', 'Running App Indicator', null, INDICATOR_STYLES
        ));
        effectsGroup.add(this._switchRow(
            settings, 'show-tooltip', 'Show Hover Label', 'Display app name above the hovered icon.'
        ));

        effectsGroup.add(this._switchRow(
            settings,
            'enable-launch-bounce',
            'Launch Bounce Animation',
            'Bounce the dock icon up and down repeatedly when launching an application.'
        ));
        const bounceHeightRow = this._scaleRow(
            settings, 'bounce-height', 'Bounce Height (px)', null, 6, 32, 1, [8, 16, 24, 30]
        );
        const bounceCountRow = this._scaleRow(
            settings, 'bounce-count', 'Bounce Count',
            'Number of jumps when opening an app (continues longer if still loading).',
            1, 8, 1, [1, 3, 5, 8]
        );
        const bounceDurationRow = this._scaleRow(
            settings, 'bounce-duration', 'Bounce Cycle Duration (ms)',
            'Higher values make each jump slower and more relaxed.',
            280, 1200, 20, [360, 680, 960, 1200]
        );
        const syncBounceSens = () => {
            const on = settings.get_boolean('enable-launch-bounce');
            bounceHeightRow.set_sensitive(on);
            bounceCountRow.set_sensitive(on);
            bounceDurationRow.set_sensitive(on);
        };
        syncBounceSens();
        settings.connect('changed::enable-launch-bounce', syncBounceSens);
        effectsGroup.add(bounceHeightRow);
        effectsGroup.add(bounceCountRow);
        effectsGroup.add(bounceDurationRow);

        page.add(effectsGroup);
        return page;
    }

    _buildBehaviorPage(window, settings) {
        const page = new Adw.PreferencesPage({
            title: 'Behavior',
            icon_name: 'preferences-system-symbolic',
        });

        const group = new Adw.PreferencesGroup({
            title: 'Visibility & Interaction',
        });

        group.add(this._comboRow(
            settings,
            'hide-mode',
            'Visibility Mode',
            'Choose whether the dock stays visible over apps or hides automatically.',
            HIDE_MODES
        ));

        const reserveRow = this._switchRow(
            settings,
            'reserve-space',
            'Reserve Bottom Screen Space',
            'Prevent maximized windows from going behind the dock (available in Always Visible mode).'
        );
        const syncReserveSensitive = () => {
            reserveRow.set_sensitive(settings.get_string('hide-mode') === 'always-visible');
        };
        syncReserveSensitive();
        settings.connect('changed::hide-mode', syncReserveSensitive);
        group.add(reserveRow);

        group.add(this._switchRow(
            settings,
            'replace-overview-dash',
            'Keep This Dock in Show Apps & Overview',
            'Hide GNOME\'s oversized default Overview dash and keep Floating Glass Dock uniform everywhere.'
        ));

        group.add(this._comboRow(
            settings,
            'click-action',
            'Click Running Application',
            'Behavior when clicking an icon that already has open windows.',
            CLICK_ACTIONS
        ));

        page.add(group);

        const resetGroup = new Adw.PreferencesGroup({
            title: 'Reset',
        });
        const resetRow = new Adw.ActionRow({
            title: 'Reset All Settings to Default',
            subtitle: 'Restore every dock appearance, border, shadow, blur, and behavior setting.',
        });
        const resetBtn = new Gtk.Button({
            label: 'Reset to Default',
            css_classes: ['destructive-action'],
            valign: Gtk.Align.CENTER,
        });
        resetBtn.connect('clicked', () => this._confirmResetAll(window, settings));
        resetRow.add_suffix(resetBtn);
        resetGroup.add(resetRow);
        page.add(resetGroup);

        return page;
    }

    _buildItemsPage(window, settings) {
        const page = new Adw.PreferencesPage({
            title: 'Dock Items',
            icon_name: 'view-app-grid-symbolic',
        });

        const group = new Adw.PreferencesGroup({
            title: 'Apps & Utilities',
            description: 'Pinned apps sync automatically with GNOME Favorites (right-click any icon to pin/unpin).',
        });

        group.add(this._switchRow(
            settings,
            'show-running-unpinned',
            'Show Running Unpinned Apps',
            'Display open apps that are not pinned to your dock.'
        ));
        group.add(this._comboRow(
            settings,
            'apps-button-position',
            'Show Applications Button',
            null,
            APPS_POSITIONS
        ));
        group.add(this._switchRow(
            settings,
            'show-downloads-folder',
            'Show Downloads Folder',
            'Display a quick Downloads folder shortcut next to Trash.'
        ));
        group.add(this._switchRow(
            settings,
            'show-trash',
            'Show Trash Bin',
            'Display a live Trash bin with Open and Empty Trash actions.'
        ));

        page.add(group);

        const resetGroup = new Adw.PreferencesGroup({
            title: 'Reset',
        });
        const resetRow = new Adw.ActionRow({
            title: 'Reset All Settings to Default',
            subtitle: 'Restore every dock appearance, border, shadow, blur, and behavior setting.',
        });
        const resetBtn = new Gtk.Button({
            label: 'Reset to Default',
            css_classes: ['destructive-action'],
            valign: Gtk.Align.CENTER,
        });
        resetBtn.connect('clicked', () => this._confirmResetAll(window, settings));
        resetRow.add_suffix(resetBtn);
        resetGroup.add(resetRow);
        page.add(resetGroup);

        return page;
    }

    _comboRow(settings, key, title, subtitle, options) {
        const row = new Adw.ComboRow({
            title,
            model: new Gtk.StringList({strings: options.map(o => o.label)}),
        });
        if (subtitle)
            row.set_subtitle(subtitle);

        const syncFromSettings = () => {
            const nick = settings.get_string(key);
            const idx = options.findIndex(o => o.nick === nick);
            if (idx >= 0 && row.get_selected() !== idx)
                row.set_selected(idx);
        };
        syncFromSettings();
        settings.connect(`changed::${key}`, syncFromSettings);

        row.connect('notify::selected', () => {
            const entry = options[row.get_selected()];
            if (entry && settings.get_string(key) !== entry.nick)
                settings.set_string(key, entry.nick);
        });
        return row;
    }

    _colorRow(settings, key, title) {
        const row = new Adw.ActionRow({
            title,
            subtitle: settings.get_string(key),
        });
        const dialog = new Gtk.ColorDialog({with_alpha: false});
        const btn = new Gtk.ColorDialogButton({
            dialog,
            valign: Gtk.Align.CENTER,
        });

        const syncColorBtn = () => {
            const hex = settings.get_string(key) || '#ffffff';
            row.set_subtitle(hex);
            const rgba = new Gdk.RGBA();
            if (rgba.parse(hex))
                btn.set_rgba(rgba);
        };
        syncColorBtn();
        settings.connect(`changed::${key}`, syncColorBtn);

        btn.connect('notify::rgba', () => {
            const c = btn.get_rgba();
            const toHex = v => Math.max(0, Math.min(255, Math.round(v * 255)))
                .toString(16)
                .padStart(2, '0');
            const hex = `#${toHex(c.red)}${toHex(c.green)}${toHex(c.blue)}`;
            if (settings.get_string(key).toLowerCase() !== hex.toLowerCase())
                settings.set_string(key, hex);
        });

        row.add_suffix(btn);
        return row;
    }

    _confirmResetAll(window, settings) {
        const resetKeys = () => {
            for (const key of settings.settings_schema.list_keys())
                settings.reset(key);
        };
        if (typeof Adw.MessageDialog === 'function') {
            const dlg = new Adw.MessageDialog({
                transient_for: window,
                heading: 'Reset All Settings?',
                body: 'All Floating Glass Dock options will be restored to their defaults.',
            });
            dlg.add_response('cancel', 'Cancel');
            dlg.add_response('reset', 'Reset');
            dlg.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
            dlg.connect('response', (_d, resp) => {
                if (resp === 'reset')
                    resetKeys();
            });
            dlg.present();
        } else {
            resetKeys();
        }
    }

    _scaleRow(settings, key, title, subtitle, min, max, step, marks = []) {
        const row = new Adw.ActionRow({title});
        if (subtitle)
            row.set_subtitle(subtitle);

        const scale = new Gtk.Scale({
            orientation: Gtk.Orientation.HORIZONTAL,
            adjustment: new Gtk.Adjustment({
                lower: min,
                upper: max,
                step_increment: step,
                page_increment: step * 2,
                value: settings.get_int(key),
            }),
            draw_value: true,
            digits: 0,
            value_pos: Gtk.PositionType.TOP,
            hexpand: true,
            width_request: 220,
        });
        for (const mark of marks)
            scale.add_mark(mark, Gtk.PositionType.BOTTOM, null);

        scale.connect('value-changed', () => {
            const val = Math.round(scale.get_value());
            if (settings.get_int(key) !== val)
                settings.set_int(key, val);
        });
        settings.connect(`changed::${key}`, () => {
            const val = settings.get_int(key);
            if (Math.round(scale.get_value()) !== val)
                scale.set_value(val);
        });

        row.add_suffix(scale);
        return row;
    }

    _doubleScaleRow(settings, key, title, subtitle, min, max, step, marks = []) {
        const row = new Adw.ActionRow({title});
        if (subtitle)
            row.set_subtitle(subtitle);

        const scale = new Gtk.Scale({
            orientation: Gtk.Orientation.HORIZONTAL,
            adjustment: new Gtk.Adjustment({
                lower: min,
                upper: max,
                step_increment: step,
                page_increment: step * 2,
                value: settings.get_double(key),
            }),
            draw_value: true,
            digits: 2,
            value_pos: Gtk.PositionType.TOP,
            hexpand: true,
            width_request: 220,
        });
        for (const mark of marks)
            scale.add_mark(mark, Gtk.PositionType.BOTTOM, null);

        scale.connect('value-changed', () => {
            const val = Math.round(scale.get_value() * 100) / 100;
            if (Math.abs(settings.get_double(key) - val) > 0.005)
                settings.set_double(key, val);
        });
        settings.connect(`changed::${key}`, () => {
            const val = settings.get_double(key);
            if (Math.abs(scale.get_value() - val) > 0.005)
                scale.set_value(val);
        });

        row.add_suffix(scale);
        return row;
    }

    _switchRow(settings, key, title, subtitle) {
        const row = new Adw.SwitchRow({title, subtitle});
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }
}
