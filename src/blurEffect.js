import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

const BLUR_STYLE_META = {
    gaussian: {mode: 0.0, baseScale: 1.0},
    frosted: {mode: 1.0, baseScale: 0.72},
    liquid: {mode: 2.0, baseScale: 0.50},
    motion: {mode: 3.0, baseScale: 0.18},
    radial: {mode: 4.0, baseScale: 0.18},
    box: {mode: 5.0, baseScale: 0.28},
};

/**
 * Applies selectable blur stylization (Gaussian, Frosted Crystal, Liquid Glass,
 * Motion Streak, Radial Zoom, Soft Box) and rounded-corner SDF clipping via GLSL.
 */
export const RoundedClipEffect = GObject.registerClass({
    GTypeName: 'FgdRoundedClipEffect',
}, class RoundedClipEffect extends Shell.GLSLEffect {
    _init(radius = 20, blurRadius = 28, blurStyle = 'gaussian') {
        super._init();
        this._radius = radius;
        this._blurRadius = blurRadius;
        this._blurMode = (BLUR_STYLE_META[blurStyle] ?? BLUR_STYLE_META.gaussian).mode;
    }

    setRadius(radius) {
        this._radius = Math.max(0, Number(radius) || 0);
        this.get_actor()?.queue_redraw();
    }

    setBlurParams(blurRadius, blurStyle) {
        this._blurRadius = Math.max(0, Math.min(64, Number(blurRadius) || 0));
        this._blurMode = (BLUR_STYLE_META[blurStyle] ?? BLUR_STYLE_META.gaussian).mode;
        this.get_actor()?.queue_redraw();
    }

    vfunc_build_pipeline() {
        const declarations = `
            uniform float u_width;
            uniform float u_height;
            uniform float u_radius;
            uniform float u_active;
            uniform float u_blur_mode;
            uniform float u_blur_radius;

            float fgdHash(vec2 p) {
                return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
            }

            float fgdRoundedSdf(vec2 p, vec2 size, float r) {
                vec2 q = abs(p) - size * 0.5 + vec2(r);
                return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - r;
            }
        `;
        const code = `
            vec2 uv = cogl_tex_coord.xy;
            vec2 size = vec2(max(1.0, u_width), max(1.0, u_height));
            vec2 texel = 1.0 / size;
            float strength = clamp(u_blur_radius, 0.0, 128.0);
            vec4 col = texture2D(cogl_sampler, uv);

            if (u_blur_mode > 0.5 && u_blur_mode < 1.5) {
                vec2 pxCoord = uv * size;
                vec2 cell = floor(pxCoord * 0.65);
                float h1 = fgdHash(cell) - 0.5;
                float h2 = fgdHash(cell + vec2(19.3, 47.1)) - 0.5;
                vec2 jitter = vec2(h1, h2) * max(2.0, strength * 0.36) * texel;
                float s = max(1.5, strength * 0.16);
                vec4 acc = texture2D(cogl_sampler, clamp(uv + jitter, vec2(0.002), vec2(0.998))) * 0.40;
                acc += texture2D(cogl_sampler, clamp(uv + jitter + vec2( s,  s) * texel, vec2(0.002), vec2(0.998))) * 0.15;
                acc += texture2D(cogl_sampler, clamp(uv + jitter + vec2(-s,  s) * texel, vec2(0.002), vec2(0.998))) * 0.15;
                acc += texture2D(cogl_sampler, clamp(uv + jitter + vec2( s, -s) * texel, vec2(0.002), vec2(0.998))) * 0.15;
                acc += texture2D(cogl_sampler, clamp(uv + jitter + vec2(-s, -s) * texel, vec2(0.002), vec2(0.998))) * 0.15;
                col = acc;
            } else if (u_blur_mode >= 1.5 && u_blur_mode < 2.5) {
                if (u_active > 0.5) {
                    vec2 p = uv * size - size * 0.5;
                    float r = min(u_radius, min(size.x, size.y) * 0.5);
                    float dist = fgdRoundedSdf(p, size, r);
                    float innerDist = max(0.0, -dist);
                    float reach = max(10.0, min(26.0, min(size.x, size.y) * 0.34));
                    float edgeT = 1.0 - smoothstep(0.0, reach, innerDist);
                    float ex = fgdRoundedSdf(p + vec2(1.0, 0.0), size, r) - dist;
                    float ey = fgdRoundedSdf(p + vec2(0.0, 1.0), size, r) - dist;
                    vec2 gradRaw = vec2(ex, ey);
                    float gLen = length(gradRaw);
                    vec2 normal = gLen > 0.0001 ? gradRaw / gLen : vec2(0.0, 1.0);
                    float bendPx = (4.0 + strength * 0.24) * pow(edgeT, 1.4);
                    vec2 baseUv = clamp(uv - normal * bendPx * texel, vec2(0.002), vec2(0.998));
                    vec2 dispUv = normal * (1.2 + strength * 0.05) * texel * edgeT;
                    float rr = texture2D(cogl_sampler, clamp(baseUv + dispUv, vec2(0.002), vec2(0.998))).r;
                    float gg = texture2D(cogl_sampler, baseUv).g;
                    float bb = texture2D(cogl_sampler, clamp(baseUv - dispUv, vec2(0.002), vec2(0.998))).b;
                    col = vec4(rr, gg, bb, col.a);
                    float specRim = smoothstep(2.5, 0.0, abs(innerDist - 1.5)) * 0.16;
                    float topSheen = smoothstep(0.0, -size.y * 0.35, p.y) * 0.05;
                    col.rgb = clamp(col.rgb + vec3((specRim + topSheen) * col.a), vec3(0.0), vec3(col.a));
                }
            } else if (u_blur_mode >= 2.5 && u_blur_mode < 3.5) {
                vec2 mDir = normalize(vec2(1.0, 0.14)) * max(3.0, strength * 1.15) * texel;
                vec4 mAcc = vec4(0.0);
                mAcc += texture2D(cogl_sampler, clamp(uv - mDir * 1.00, vec2(0.002), vec2(0.998))) * 0.06;
                mAcc += texture2D(cogl_sampler, clamp(uv - mDir * 0.75, vec2(0.002), vec2(0.998))) * 0.09;
                mAcc += texture2D(cogl_sampler, clamp(uv - mDir * 0.50, vec2(0.002), vec2(0.998))) * 0.12;
                mAcc += texture2D(cogl_sampler, clamp(uv - mDir * 0.25, vec2(0.002), vec2(0.998))) * 0.15;
                mAcc += col * 0.16;
                mAcc += texture2D(cogl_sampler, clamp(uv + mDir * 0.25, vec2(0.002), vec2(0.998))) * 0.15;
                mAcc += texture2D(cogl_sampler, clamp(uv + mDir * 0.50, vec2(0.002), vec2(0.998))) * 0.12;
                mAcc += texture2D(cogl_sampler, clamp(uv + mDir * 0.75, vec2(0.002), vec2(0.998))) * 0.09;
                mAcc += texture2D(cogl_sampler, clamp(uv + mDir * 1.00, vec2(0.002), vec2(0.998))) * 0.06;
                col = mAcc;
            } else if (u_blur_mode >= 3.5 && u_blur_mode < 4.5) {
                if (u_active > 0.5) {
                    vec2 toCenter = (vec2(0.5) - uv) * clamp(strength / 48.0, 0.04, 0.24);
                    vec4 rAcc = vec4(0.0);
                    rAcc += col * 0.20;
                    rAcc += texture2D(cogl_sampler, clamp(uv + toCenter * 0.16, vec2(0.002), vec2(0.998))) * 0.17;
                    rAcc += texture2D(cogl_sampler, clamp(uv + toCenter * 0.33, vec2(0.002), vec2(0.998))) * 0.15;
                    rAcc += texture2D(cogl_sampler, clamp(uv + toCenter * 0.50, vec2(0.002), vec2(0.998))) * 0.14;
                    rAcc += texture2D(cogl_sampler, clamp(uv + toCenter * 0.66, vec2(0.002), vec2(0.998))) * 0.12;
                    rAcc += texture2D(cogl_sampler, clamp(uv + toCenter * 0.83, vec2(0.002), vec2(0.998))) * 0.11;
                    rAcc += texture2D(cogl_sampler, clamp(uv + toCenter * 1.00, vec2(0.002), vec2(0.998))) * 0.11;
                    col = rAcc;
                }
            } else if (u_blur_mode >= 4.5) {
                vec2 bOff = max(2.0, strength * 0.42) * texel;
                vec4 bAcc = col;
                bAcc += texture2D(cogl_sampler, clamp(uv + vec2(-bOff.x, -bOff.y), vec2(0.002), vec2(0.998)));
                bAcc += texture2D(cogl_sampler, clamp(uv + vec2( 0.0,    -bOff.y), vec2(0.002), vec2(0.998)));
                bAcc += texture2D(cogl_sampler, clamp(uv + vec2( bOff.x, -bOff.y), vec2(0.002), vec2(0.998)));
                bAcc += texture2D(cogl_sampler, clamp(uv + vec2(-bOff.x,  0.0),    vec2(0.002), vec2(0.998)));
                bAcc += texture2D(cogl_sampler, clamp(uv + vec2( bOff.x,  0.0),    vec2(0.002), vec2(0.998)));
                bAcc += texture2D(cogl_sampler, clamp(uv + vec2(-bOff.x,  bOff.y), vec2(0.002), vec2(0.998)));
                bAcc += texture2D(cogl_sampler, clamp(uv + vec2( 0.0,     bOff.y), vec2(0.002), vec2(0.998)));
                bAcc += texture2D(cogl_sampler, clamp(uv + vec2( bOff.x,  bOff.y), vec2(0.002), vec2(0.998)));
                col = bAcc / 9.0;
            }

            if (u_active > 0.5) {
                vec2 p = uv * size - size * 0.5;
                float r = min(u_radius, min(size.x, size.y) * 0.5);
                float dist = fgdRoundedSdf(p, size, r);
                float alpha = 1.0 - smoothstep(-0.75, 0.75, dist);
                col *= alpha;
            }
            cogl_texel = col;
        `;
        this.add_glsl_snippet(Cogl.SnippetHook.TEXTURE_LOOKUP, declarations, code, true);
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
            const locBm = this.get_uniform_location('u_blur_mode');
            const locBr = this.get_uniform_location('u_blur_radius');
            if (locW >= 0)
                this.set_uniform_float(locW, 1, [w * scale]);
            if (locH >= 0)
                this.set_uniform_float(locH, 1, [h * scale]);
            if (locR >= 0)
                this.set_uniform_float(locR, 1, [this._radius * scale]);
            if (locA >= 0)
                this.set_uniform_float(locA, 1, [isFullTarget ? 1.0 : 0.0]);
            if (locBm >= 0)
                this.set_uniform_float(locBm, 1, [this._blurMode]);
            if (locBr >= 0)
                this.set_uniform_float(locBr, 1, [this._blurRadius * scale]);
        }
        super.vfunc_paint_target(node, context);
    }
});

/**
 * Create a non-reactive rounded background blur actor using Shell.BlurEffect
 * paired with GLSL stylization and rounded-corner clipping.
 *
 * @param {number} radius
 * @param {number} blurRadius
 * @param {number} brightness
 * @param {string} blurStyle
 * @returns {{
 *   actor: St.Widget,
 *   setCornerRadius: (r: number) => void,
 *   setBlurRadius: (r: number) => void,
 *   setBrightness: (b: number) => void,
 *   setBlurStyle: (s: string) => void,
 * }}
 */
export function createRoundedBlurLayer(radius = 20, blurRadius = 28, brightness = 0.92, blurStyle = 'gaussian') {
    const actor = new St.Widget({
        reactive: false,
        style: 'background-color: transparent; border: none; box-shadow: none;',
        x_expand: true,
        y_expand: true,
    });

    let currentRadius = Math.max(0, Math.min(64, Number(blurRadius) || 0));
    let currentStyle = BLUR_STYLE_META[blurStyle] ? blurStyle : 'gaussian';

    const resolveBaseRadius = () => {
        if (currentRadius <= 0)
            return 0;
        const meta = BLUR_STYLE_META[currentStyle] ?? BLUR_STYLE_META.gaussian;
        return Math.max(1, Math.min(64, Math.round(currentRadius * meta.baseScale)));
    };

    let blur = null;
    try {
        blur = new Shell.BlurEffect({
            mode: Shell.BlurMode.BACKGROUND,
            radius: resolveBaseRadius(),
            brightness,
        });
        actor.add_effect(blur);
    } catch (_e) {
        blur = null;
    }

    let clipEffect = null;
    try {
        clipEffect = new RoundedClipEffect(radius, currentRadius, currentStyle);
        actor.add_effect(clipEffect);
    } catch (_e) {
        clipEffect = null;
    }

    const syncEffects = () => {
        if (blur)
            blur.radius = resolveBaseRadius();
        clipEffect?.setBlurParams(currentRadius, currentStyle);
        actor.queue_redraw();
    };

    return {
        actor,
        setCornerRadius(r) {
            clipEffect?.setRadius(r);
        },
        setBlurRadius(r) {
            currentRadius = Math.max(0, Math.min(64, Number(r) || 0));
            syncEffects();
        },
        setBrightness(b) {
            if (blur) {
                blur.brightness = Math.max(0.2, Math.min(1.0, b));
                actor.queue_redraw();
            }
        },
        setBlurStyle(style) {
            currentStyle = BLUR_STYLE_META[style] ? style : 'gaussian';
            syncEffects();
        },
    };
}
