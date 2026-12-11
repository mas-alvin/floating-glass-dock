import Gio from 'gi://Gio';

/**
 * Resolve dock glass styling based on settings and GNOME desktop color-scheme.
 *
 * @param {Gio.Settings} settings
 * @param {Gio.Settings|null} interfaceSettings
 * @returns {{
 *   isDark: boolean,
 *   dockBg: string,
 *   dockBorder: string,
 *   dividerColor: string,
 *   dotActive: string,
 *   dotInactive: string,
 *   tooltipBg: string,
 *   tooltipFg: string,
 *   tooltipBorder: string,
 * }}
 */
export function resolveGlassPalette(settings, interfaceSettings) {
    const mode = settings.get_string('glass-theme') || 'auto';
    let isDark = false;

    if (mode === 'dark') {
        isDark = true;
    } else if (mode === 'auto' && interfaceSettings) {
        const scheme = interfaceSettings.get_string('color-scheme');
        isDark = scheme === 'prefer-dark';
    }

    const alpha = Math.max(0.10, Math.min(0.90, settings.get_int('glass-opacity') / 100));

    if (isDark) {
        return {
            isDark: true,
            dockBg: `rgba(26, 28, 34, ${alpha.toFixed(2)})`,
            dockBorder: 'rgba(255, 255, 255, 0.22)',
            dividerColor: 'rgba(255, 255, 255, 0.26)',
            dotActive: 'rgba(255, 255, 255, 0.96)',
            dotInactive: 'rgba(255, 255, 255, 0.52)',
            tooltipBg: 'rgba(24, 26, 32, 0.92)',
            tooltipFg: '#ffffff',
            tooltipBorder: 'rgba(255, 255, 255, 0.16)',
        };
    }

    return {
        isDark: false,
        dockBg: `rgba(245, 247, 252, ${alpha.toFixed(2)})`,
        dockBorder: 'rgba(255, 255, 255, 0.48)',
        dividerColor: 'rgba(30, 35, 45, 0.28)',
        dotActive: 'rgba(255, 255, 255, 0.96)',
        dotInactive: 'rgba(255, 255, 255, 0.65)',
        tooltipBg: 'rgba(248, 249, 252, 0.94)',
        tooltipFg: '#1c1c1e',
        tooltipBorder: 'rgba(0, 0, 0, 0.12)',
    };
}
