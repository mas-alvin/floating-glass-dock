/**
 * Convert a hex color string (#RGB or #RRGGBB) and opacity (0-100) into rgba().
 *
 * @param {string} hex
 * @param {number} opacityPct
 * @returns {string}
 */
export function hexToRgba(hex, opacityPct) {
    const clean = (hex || '#ffffff').trim().replace('#', '');
    let r = 255;
    let g = 255;
    let b = 255;
    if (clean.length === 3) {
        r = parseInt(clean[0] + clean[0], 16);
        g = parseInt(clean[1] + clean[1], 16);
        b = parseInt(clean[2] + clean[2], 16);
    } else if (clean.length >= 6) {
        r = parseInt(clean.slice(0, 2), 16);
        g = parseInt(clean.slice(2, 4), 16);
        b = parseInt(clean.slice(4, 6), 16);
    }
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
        r = 255;
        g = 255;
        b = 255;
    }
    const alpha = Math.max(0, Math.min(1, opacityPct / 100)).toFixed(2);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Build inline CSS border declaration from settings.
 *
 * @param {import('gi://Gio').Settings} settings
 * @returns {string}
 */
export function buildBorderCss(settings) {
    if (!settings.get_boolean('border-enabled'))
        return 'border: none;';
    const width = settings.get_int('border-width');
    if (width <= 0)
        return 'border: none;';
    const color = settings.get_string('border-color') || '#ffffff';
    const opacity = settings.get_int('border-opacity');
    return `border: ${width}px solid ${hexToRgba(color, opacity)};`;
}

/**
 * Build inline CSS box-shadow declaration (none, outside, or inside) from settings.
 *
 * @param {import('gi://Gio').Settings} settings
 * @returns {string}
 */
export function buildShadowCss(settings) {
    const mode = settings.get_string('shadow-mode') || 'none';
    if (mode === 'none')
        return 'box-shadow: none;';

    const blur = Math.max(0, settings.get_int('shadow-blur'));
    const intensity = Math.max(0, Math.min(100, settings.get_int('shadow-intensity')));
    const color = settings.get_string('shadow-color') || '#000000';
    const rgba = hexToRgba(color, intensity);

    if (mode === 'inside') {
        const spread = Math.max(1, Math.round(blur * 0.16));
        return `box-shadow: inset 0 0 ${blur}px ${spread}px ${rgba};`;
    }

    const offsetY = Math.max(2, Math.round(blur * 0.28));
    return `box-shadow: 0 ${offsetY}px ${blur}px 0 ${rgba};`;
}
