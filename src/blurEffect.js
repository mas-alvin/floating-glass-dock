import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

/**
 * Clips an actor's painted output to rounded corners via GLSL.
 */
export const RoundedClipEffect = GObject.registerClass({
    GTypeName: 'FgdRoundedClipEffect',
}, class RoundedClipEffect extends Shell.GLSLEffect {
    _init(radius = 20) {
        super._init();
        this._radius = radius;
    }

    setRadius(radius) {
        this._radius = Math.max(0, Number(radius) || 0);
        this.get_actor()?.queue_redraw();
    }

    vfunc_build_pipeline() {
        const declarations = `
            uniform float u_width;
            uniform float u_height;
            uniform float u_radius;
            uniform float u_active;
        `;
        const code = `
            if (u_active > 0.5) {
                vec2 uv = cogl_tex_coord_in[0].xy;
                vec2 size = vec2(max(1.0, u_width), max(1.0, u_height));
                vec2 p = uv * size - size * 0.5;
                float r = min(u_radius, min(size.x, size.y) * 0.5);
                vec2 q = abs(p) - size * 0.5 + vec2(r);
                float dist = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - r;
                float alpha = 1.0 - smoothstep(-0.75, 0.75, dist);
                cogl_color_out *= alpha;
            }
        `;
        this.add_glsl_snippet(Cogl.SnippetHook.FRAGMENT, declarations, code, false);
    }

    vfunc_paint_target(node, context) {
        const actor = this.get_actor();
        if (actor) {
            const [w, h] = actor.get_transformed_size();
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;
            const [hasTarget, tw, th] = this.get_target_size();
            const isFullTarget = !hasTarget || (tw >= w * scale - 3 && th >= h * scale - 3);

            const locW = this.get_uniform_location('u_width');
            const locH = this.get_uniform_location('u_height');
            const locR = this.get_uniform_location('u_radius');
            const locA = this.get_uniform_location('u_active');
            if (locW >= 0)
                this.set_uniform_float(locW, 1, [w]);
            if (locH >= 0)
                this.set_uniform_float(locH, 1, [h]);
            if (locR >= 0)
                this.set_uniform_float(locR, 1, [this._radius * scale]);
            if (locA >= 0)
                this.set_uniform_float(locA, 1, [isFullTarget ? 1.0 : 0.0]);
        }
        super.vfunc_paint_target(node, context);
    }
});

/**
 * Create a non-reactive rounded background blur actor using Shell.BlurEffect.
 *
 * @param {number} radius
 * @param {number} blurRadius
 * @param {number} brightness
 * @returns {{actor: St.Widget, setCornerRadius: (r: number) => void, setBlurRadius: (r: number) => void, setBrightness: (b: number) => void}}
 */
export function createRoundedBlurLayer(radius = 20, blurRadius = 28, brightness = 0.92) {
    const actor = new St.Widget({
        reactive: false,
        style: 'background-color: transparent; border: none; box-shadow: none;',
        x_expand: true,
        y_expand: true,
    });

    let blur = null;
    try {
        blur = new Shell.BlurEffect({
            mode: Shell.BlurMode.BACKGROUND,
            radius: blurRadius,
            brightness,
        });
        actor.add_effect(blur);
    } catch (_e) {
        blur = null;
    }

    let clipEffect = null;
    try {
        clipEffect = new RoundedClipEffect(radius);
        actor.add_effect(clipEffect);
    } catch (_e) {
        clipEffect = null;
    }

    return {
        actor,
        setCornerRadius(r) {
            clipEffect?.setRadius(r);
        },
        setBlurRadius(r) {
            if (blur)
                blur.radius = Math.max(0, Math.min(64, r));
        },
        setBrightness(b) {
            if (blur)
                blur.brightness = Math.max(0.2, Math.min(1.0, b));
        },
    };
}
