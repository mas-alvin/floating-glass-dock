import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from 'gi://St';

const PIXEL_EPSILON = 1 / 1024;

const BLUR_STYLE_META = {
    gaussian: {mode: 0.0},
    frosted: {mode: 1.0},
    liquid: {mode: 2.0},
    motion: {mode: 3.0},
    radial: {mode: 4.0},
    box: {mode: 5.0},
};

const _paintBox = new Clutter.ActorBox();
const _paintColor = new Cogl.Color();

let _paintedView = null;
let _activeTrackerCount = 0;
let _beforePaintId = 0;
let _afterPaintId = 0;

function retainStageTracker() {
    _activeTrackerCount++;
    if (_beforePaintId === 0) {
        _beforePaintId = global.stage.connect('before-paint', (_stage, view) => {
            _paintedView = view;
        });
    }
    if (_afterPaintId === 0) {
        _afterPaintId = global.stage.connect('after-paint', () => {
            _paintedView = null;
        });
    }
}

function releaseStageTracker() {
    _activeTrackerCount = Math.max(0, _activeTrackerCount - 1);
    if (_activeTrackerCount === 0) {
        if (_beforePaintId) {
            global.stage.disconnect(_beforePaintId);
            _beforePaintId = 0;
        }
        if (_afterPaintId) {
            global.stage.disconnect(_afterPaintId);
            _afterPaintId = 0;
        }
        _paintedView = null;
    }
}

function createRenderTarget(context, width, height) {
    const texture = Cogl.Texture2D.new_with_size(context, width, height);
    texture.set_components(Cogl.TextureComponents.RGBA);
    texture.allocate();

    const framebuffer = Cogl.Offscreen.new_with_texture(texture);
    framebuffer.allocate();
    framebuffer.set_viewport(0, 0, width, height);
    framebuffer.orthographic(0, 0, width, height, -1, 1);
    framebuffer.clear4f(Cogl.BufferBit.COLOR, 0, 0, 0, 0);

    const layerPipeline = Cogl.Pipeline.new(context);
    layerPipeline.set_layer_texture(0, texture);

    return {texture, framebuffer, layerPipeline, width, height};
}

function geometryFromCorners(corners, framebuffer) {
    if (!corners.flat().every(Number.isFinite))
        return null;

    const xs = corners.map(p => p[0]);
    const ys = corners.map(p => p[1]);
    const sourceX = Math.floor(Math.min(...xs) + PIXEL_EPSILON);
    const sourceY = Math.floor(Math.min(...ys) + PIXEL_EPSILON);
    const width = Math.max(1, Math.ceil(Math.max(...xs) - PIXEL_EPSILON) - sourceX);
    const height = Math.max(1, Math.ceil(Math.max(...ys) - PIXEL_EPSILON) - sourceY);

    const clippedSourceX = Math.max(0, sourceX);
    const clippedSourceY = Math.max(0, sourceY);
    const destinationX = clippedSourceX - sourceX;
    const destinationY = clippedSourceY - sourceY;
    const copyWidth = Math.max(0, Math.min(
        width - destinationX,
        framebuffer.get_width() - clippedSourceX
    ));
    const copyHeight = Math.max(0, Math.min(
        height - destinationY,
        framebuffer.get_height() - clippedSourceY
    ));

    return {
        sourceX: clippedSourceX,
        sourceY: clippedSourceY,
        destinationX,
        destinationY,
        copyWidth,
        copyHeight,
        width,
        height,
    };
}

function captureGeometry(actor, framebuffer) {
    const m = framebuffer.get_modelview_matrix()
        .multiply(framebuffer.get_projection_matrix())
        .to_float();
    const vx = framebuffer.get_viewport_x();
    const vy = framebuffer.get_viewport_y();
    const vw = framebuffer.get_viewport_width();
    const vh = framebuffer.get_viewport_height();
    const corners = [[0, 0], [actor.width, 0], [0, actor.height], [actor.width, actor.height]]
        .map(([x, y]) => {
            const w = x * m[3] + y * m[7] + m[15];
            return [
                vx + ((x * m[0] + y * m[4] + m[12]) / w + 1) * vw / 2,
                vy + (1 - (x * m[1] + y * m[5] + m[13]) / w) * vh / 2,
            ];
        });
    return geometryFromCorners(corners, framebuffer);
}

function viewCaptureGeometry(actor, view) {
    const layout = view.layout;
    const scale = view.get_scale();
    const corners = actor.get_abs_allocation_vertices()
        .map(v => [(v.x - layout.x) * scale, (v.y - layout.y) * scale]);
    return geometryFromCorners(corners, view.get_framebuffer());
}

function captureRectangles(paintContext, view, geometry) {
    const {sourceX, sourceY, copyWidth, copyHeight} = geometry;
    const full = {x: sourceX, y: sourceY, width: copyWidth, height: copyHeight};
    const damage = paintContext.get_redraw_clip();
    if (!damage || !view)
        return [full];

    const layout = view.layout;
    const scale = view.get_scale();
    const inset = Number.isInteger(scale) ? 0 : 1;
    const start = (logical, limit) => Math.floor(logical * scale) <= limit
        ? limit : Math.ceil((logical + inset) * scale);
    const end = (logical, limit) => Math.ceil(logical * scale) >= limit
        ? limit : Math.floor((logical - inset) * scale);

    const rectangles = [];
    const iter = new Mtk.RegionIterator();
    for (iter.init(damage); !iter.at_end(); iter.next()) {
        const rect = iter.rectangle;
        const x = start(rect.x - layout.x, sourceX);
        const y = start(rect.y - layout.y, sourceY);
        const right = end(rect.x + rect.width - layout.x, sourceX + copyWidth);
        const bottom = end(rect.y + rect.height - layout.y, sourceY + copyHeight);
        if (right > x && bottom > y)
            rectangles.push({x, y, width: right - x, height: bottom - y});
    }
    return rectangles;
}

function coversCapture(rectangles, geometry) {
    if (rectangles.length === 1) {
        const r = rectangles[0];
        return r.x === geometry.sourceX && r.y === geometry.sourceY &&
            r.width === geometry.copyWidth && r.height === geometry.copyHeight;
    }
    const bounds = new Mtk.Rectangle({
        x: geometry.sourceX,
        y: geometry.sourceY,
        width: geometry.copyWidth,
        height: geometry.copyHeight,
    });
    const uncovered = Mtk.Region.create_rectangle(bounds);
    for (const rect of rectangles)
        uncovered.subtract_rectangle(new Mtk.Rectangle(rect));
    return uncovered.is_empty();
}

const PASS1_DECLARATIONS = `
uniform float u_width;
uniform float u_height;
uniform float u_blur_radius;
uniform float u_blur_mode;
`;

const PASS1_CODE = `
vec2 uv = cogl_tex_coord_in[0].xy;
vec2 texel = 1.0 / vec2(max(1.0, u_width), max(1.0, u_height));
float radius = clamp(u_blur_radius, 0.0, 64.0);
vec4 col = texture2D(cogl_sampler0, uv);

if (u_blur_mode >= 4.5) {
    float stepX = max(1.0, radius * 0.20) * texel.x;
    vec4 sum = col;
    sum += texture2D(cogl_sampler0, clamp(uv + vec2(-4.0 * stepX, 0.0), vec2(0.001), vec2(0.999)));
    sum += texture2D(cogl_sampler0, clamp(uv + vec2(-3.0 * stepX, 0.0), vec2(0.001), vec2(0.999)));
    sum += texture2D(cogl_sampler0, clamp(uv + vec2(-2.0 * stepX, 0.0), vec2(0.001), vec2(0.999)));
    sum += texture2D(cogl_sampler0, clamp(uv + vec2(-1.0 * stepX, 0.0), vec2(0.001), vec2(0.999)));
    sum += texture2D(cogl_sampler0, clamp(uv + vec2( 1.0 * stepX, 0.0), vec2(0.001), vec2(0.999)));
    sum += texture2D(cogl_sampler0, clamp(uv + vec2( 2.0 * stepX, 0.0), vec2(0.001), vec2(0.999)));
    sum += texture2D(cogl_sampler0, clamp(uv + vec2( 3.0 * stepX, 0.0), vec2(0.001), vec2(0.999)));
    sum += texture2D(cogl_sampler0, clamp(uv + vec2( 4.0 * stepX, 0.0), vec2(0.001), vec2(0.999)));
    cogl_color_out = vec4(sum.rgb / 9.0, 1.0);
} else {
    float spread = radius * (
        u_blur_mode < 0.5 ? 1.0 :
        u_blur_mode < 1.5 ? 0.72 :
        u_blur_mode < 2.5 ? 0.48 : 0.25
    );
    float o1 = max(0.5, spread * 0.28) * texel.x;
    float o2 = max(1.0, spread * 0.56) * texel.x;
    float o3 = max(1.5, spread * 0.85) * texel.x;
    float o4 = max(2.0, spread * 1.15) * texel.x;
    vec4 sum = col * 0.22;
    sum += (texture2D(cogl_sampler0, clamp(uv - vec2(o1, 0.0), vec2(0.001), vec2(0.999))) +
            texture2D(cogl_sampler0, clamp(uv + vec2(o1, 0.0), vec2(0.001), vec2(0.999)))) * 0.18;
    sum += (texture2D(cogl_sampler0, clamp(uv - vec2(o2, 0.0), vec2(0.001), vec2(0.999))) +
            texture2D(cogl_sampler0, clamp(uv + vec2(o2, 0.0), vec2(0.001), vec2(0.999)))) * 0.12;
    sum += (texture2D(cogl_sampler0, clamp(uv - vec2(o3, 0.0), vec2(0.001), vec2(0.999))) +
            texture2D(cogl_sampler0, clamp(uv + vec2(o3, 0.0), vec2(0.001), vec2(0.999)))) * 0.06;
    sum += (texture2D(cogl_sampler0, clamp(uv - vec2(o4, 0.0), vec2(0.001), vec2(0.999))) +
            texture2D(cogl_sampler0, clamp(uv + vec2(o4, 0.0), vec2(0.001), vec2(0.999)))) * 0.03;
    cogl_color_out = vec4(sum.rgb, 1.0);
}
`;

const OUTPUT_DECLARATIONS = `
uniform float u_width;
uniform float u_height;
uniform float u_radius;
uniform float u_blur_mode;
uniform float u_blur_radius;
uniform float u_brightness;

float fgdHash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float fgdRoundedSdf(vec2 p, vec2 halfSize, float r) {
    vec2 q = abs(p) - halfSize + vec2(r);
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - r;
}
`;

const OUTPUT_CODE = `
vec2 uv = cogl_tex_coord_in[0].xy;
vec2 size = vec2(max(1.0, u_width), max(1.0, u_height));
vec2 texel = 1.0 / size;
float strength = clamp(u_blur_radius, 0.0, 64.0);
vec4 smoothCol = texture2D(cogl_sampler0, uv);
vec4 sharpCol = texture2D(cogl_sampler1, uv);
vec4 col = smoothCol;

if (u_blur_mode < 0.5) {
    float o1 = max(0.5, strength * 0.28) * texel.y;
    float o2 = max(1.0, strength * 0.56) * texel.y;
    float o3 = max(1.5, strength * 0.85) * texel.y;
    float o4 = max(2.0, strength * 1.15) * texel.y;
    vec4 sum = smoothCol * 0.22;
    sum += (texture2D(cogl_sampler0, clamp(uv - vec2(0.0, o1), vec2(0.001), vec2(0.999))) +
            texture2D(cogl_sampler0, clamp(uv + vec2(0.0, o1), vec2(0.001), vec2(0.999)))) * 0.18;
    sum += (texture2D(cogl_sampler0, clamp(uv - vec2(0.0, o2), vec2(0.001), vec2(0.999))) +
            texture2D(cogl_sampler0, clamp(uv + vec2(0.0, o2), vec2(0.001), vec2(0.999)))) * 0.12;
    sum += (texture2D(cogl_sampler0, clamp(uv - vec2(0.0, o3), vec2(0.001), vec2(0.999))) +
            texture2D(cogl_sampler0, clamp(uv + vec2(0.0, o3), vec2(0.001), vec2(0.999)))) * 0.06;
    sum += (texture2D(cogl_sampler0, clamp(uv - vec2(0.0, o4), vec2(0.001), vec2(0.999))) +
            texture2D(cogl_sampler0, clamp(uv + vec2(0.0, o4), vec2(0.001), vec2(0.999)))) * 0.03;
    col = sum;
} else if (u_blur_mode < 1.5) {
    float o1 = max(0.5, strength * 0.22) * texel.y;
    float o2 = max(1.0, strength * 0.45) * texel.y;
    vec4 vBlur = smoothCol * 0.36;
    vBlur += (texture2D(cogl_sampler0, clamp(uv - vec2(0.0, o1), vec2(0.001), vec2(0.999))) +
              texture2D(cogl_sampler0, clamp(uv + vec2(0.0, o1), vec2(0.001), vec2(0.999)))) * 0.20;
    vBlur += (texture2D(cogl_sampler0, clamp(uv - vec2(0.0, o2), vec2(0.001), vec2(0.999))) +
              texture2D(cogl_sampler0, clamp(uv + vec2(0.0, o2), vec2(0.001), vec2(0.999)))) * 0.12;
    vec2 cell = floor(uv * size * 0.65);
    float h1 = fgdHash(cell) - 0.5;
    float h2 = fgdHash(cell + vec2(19.3, 47.1)) - 0.5;
    vec2 jitter = vec2(h1, h2) * max(2.0, strength * 0.34) * texel;
    vec4 crystal = mix(
        texture2D(cogl_sampler0, clamp(uv + jitter, vec2(0.001), vec2(0.999))),
        texture2D(cogl_sampler1, clamp(uv + jitter, vec2(0.001), vec2(0.999))),
        0.25
    );
    col = mix(vBlur, crystal, 0.45);
} else if (u_blur_mode < 2.5) {
    float o1 = max(0.5, strength * 0.18) * texel.y;
    vec4 midBlur = smoothCol * 0.44 +
        (texture2D(cogl_sampler0, clamp(uv - vec2(0.0, o1), vec2(0.001), vec2(0.999))) +
         texture2D(cogl_sampler0, clamp(uv + vec2(0.0, o1), vec2(0.001), vec2(0.999)))) * 0.28;
    vec2 p = uv * size - size * 0.5;
    vec2 halfS = max(vec2(1.0), size * 0.5 - vec2(0.5));
    float rad = clamp(u_radius - 0.5, 0.0, min(halfS.x, halfS.y));
    float d = fgdRoundedSdf(p, halfS, rad);
    float innerDist = max(0.0, -d);
    float reach = max(10.0, min(26.0, min(size.x, size.y) * 0.34));
    float edgeT = 1.0 - smoothstep(0.0, reach, innerDist);
    float ex = fgdRoundedSdf(p + vec2(1.0, 0.0), halfS, rad) - d;
    float ey = fgdRoundedSdf(p + vec2(0.0, 1.0), halfS, rad) - d;
    vec2 gradRaw = vec2(ex, ey);
    float gLen = length(gradRaw);
    vec2 normal = gLen > 0.0001 ? gradRaw / gLen : vec2(0.0, 1.0);
    float bendPx = (4.0 + strength * 0.26) * pow(edgeT, 1.4);
    vec2 baseUv = clamp(uv - normal * bendPx * texel, vec2(0.001), vec2(0.999));
    vec2 dispUv = normal * (1.2 + strength * 0.05) * texel * edgeT;
    float rr = mix(texture2D(cogl_sampler0, clamp(baseUv + dispUv, vec2(0.001), vec2(0.999))).r,
                   texture2D(cogl_sampler1, clamp(baseUv + dispUv, vec2(0.001), vec2(0.999))).r, 0.35);
    float gg = mix(texture2D(cogl_sampler0, baseUv).g, texture2D(cogl_sampler1, baseUv).g, 0.35);
    float bb = mix(texture2D(cogl_sampler0, clamp(baseUv - dispUv, vec2(0.001), vec2(0.999))).b,
                   texture2D(cogl_sampler1, clamp(baseUv - dispUv, vec2(0.001), vec2(0.999))).b, 0.35);
    col = mix(midBlur, vec4(rr, gg, bb, 1.0), 0.30 + 0.70 * edgeT);
    float specRim = smoothstep(2.5, 0.0, abs(innerDist - 1.5)) * 0.16;
    float topSheen = smoothstep(0.0, -size.y * 0.35, p.y) * 0.05;
    col.rgb += vec3(specRim + topSheen);
} else if (u_blur_mode < 3.5) {
    vec2 mDir = normalize(vec2(1.0, 0.14)) * max(3.0, strength * 1.15) * texel;
    vec4 mAcc = vec4(0.0);
    mAcc += mix(texture2D(cogl_sampler1, clamp(uv - mDir * 1.00, vec2(0.001), vec2(0.999))),
                texture2D(cogl_sampler0, clamp(uv - mDir * 1.00, vec2(0.001), vec2(0.999))), 0.25) * 0.06;
    mAcc += mix(texture2D(cogl_sampler1, clamp(uv - mDir * 0.75, vec2(0.001), vec2(0.999))),
                texture2D(cogl_sampler0, clamp(uv - mDir * 0.75, vec2(0.001), vec2(0.999))), 0.25) * 0.09;
    mAcc += mix(texture2D(cogl_sampler1, clamp(uv - mDir * 0.50, vec2(0.001), vec2(0.999))),
                texture2D(cogl_sampler0, clamp(uv - mDir * 0.50, vec2(0.001), vec2(0.999))), 0.25) * 0.12;
    mAcc += mix(texture2D(cogl_sampler1, clamp(uv - mDir * 0.25, vec2(0.001), vec2(0.999))),
                texture2D(cogl_sampler0, clamp(uv - mDir * 0.25, vec2(0.001), vec2(0.999))), 0.25) * 0.15;
    mAcc += mix(sharpCol, smoothCol, 0.25) * 0.16;
    mAcc += mix(texture2D(cogl_sampler1, clamp(uv + mDir * 0.25, vec2(0.001), vec2(0.999))),
                texture2D(cogl_sampler0, clamp(uv + mDir * 0.25, vec2(0.001), vec2(0.999))), 0.25) * 0.15;
    mAcc += mix(texture2D(cogl_sampler1, clamp(uv + mDir * 0.50, vec2(0.001), vec2(0.999))),
                texture2D(cogl_sampler0, clamp(uv + mDir * 0.50, vec2(0.001), vec2(0.999))), 0.25) * 0.12;
    mAcc += mix(texture2D(cogl_sampler1, clamp(uv + mDir * 0.75, vec2(0.001), vec2(0.999))),
                texture2D(cogl_sampler0, clamp(uv + mDir * 0.75, vec2(0.001), vec2(0.999))), 0.25) * 0.09;
    mAcc += mix(texture2D(cogl_sampler1, clamp(uv + mDir * 1.00, vec2(0.001), vec2(0.999))),
                texture2D(cogl_sampler0, clamp(uv + mDir * 1.00, vec2(0.001), vec2(0.999))), 0.25) * 0.06;
    col = mAcc;
} else if (u_blur_mode < 4.5) {
    vec2 toCenter = (vec2(0.5) - uv) * clamp(strength / 48.0, 0.04, 0.24);
    vec4 rAcc = mix(sharpCol, smoothCol, 0.25) * 0.20;
    rAcc += mix(texture2D(cogl_sampler1, clamp(uv + toCenter * 0.16, vec2(0.001), vec2(0.999))),
                texture2D(cogl_sampler0, clamp(uv + toCenter * 0.16, vec2(0.001), vec2(0.999))), 0.25) * 0.17;
    rAcc += mix(texture2D(cogl_sampler1, clamp(uv + toCenter * 0.33, vec2(0.001), vec2(0.999))),
                texture2D(cogl_sampler0, clamp(uv + toCenter * 0.33, vec2(0.001), vec2(0.999))), 0.25) * 0.15;
    rAcc += mix(texture2D(cogl_sampler1, clamp(uv + toCenter * 0.50, vec2(0.001), vec2(0.999))),
                texture2D(cogl_sampler0, clamp(uv + toCenter * 0.50, vec2(0.001), vec2(0.999))), 0.25) * 0.14;
    rAcc += mix(texture2D(cogl_sampler1, clamp(uv + toCenter * 0.66, vec2(0.001), vec2(0.999))),
                texture2D(cogl_sampler0, clamp(uv + toCenter * 0.66, vec2(0.001), vec2(0.999))), 0.25) * 0.12;
    rAcc += mix(texture2D(cogl_sampler1, clamp(uv + toCenter * 0.83, vec2(0.001), vec2(0.999))),
                texture2D(cogl_sampler0, clamp(uv + toCenter * 0.83, vec2(0.001), vec2(0.999))), 0.25) * 0.11;
    rAcc += mix(texture2D(cogl_sampler1, clamp(uv + toCenter * 1.00, vec2(0.001), vec2(0.999))),
                texture2D(cogl_sampler0, clamp(uv + toCenter * 1.00, vec2(0.001), vec2(0.999))), 0.25) * 0.11;
    col = rAcc;
} else {
    float stepY = max(1.0, strength * 0.20) * texel.y;
    vec4 bSum = smoothCol;
    bSum += texture2D(cogl_sampler0, clamp(uv + vec2(0.0, -4.0 * stepY), vec2(0.001), vec2(0.999)));
    bSum += texture2D(cogl_sampler0, clamp(uv + vec2(0.0, -3.0 * stepY), vec2(0.001), vec2(0.999)));
    bSum += texture2D(cogl_sampler0, clamp(uv + vec2(0.0, -2.0 * stepY), vec2(0.001), vec2(0.999)));
    bSum += texture2D(cogl_sampler0, clamp(uv + vec2(0.0, -1.0 * stepY), vec2(0.001), vec2(0.999)));
    bSum += texture2D(cogl_sampler0, clamp(uv + vec2(0.0,  1.0 * stepY), vec2(0.001), vec2(0.999)));
    bSum += texture2D(cogl_sampler0, clamp(uv + vec2(0.0,  2.0 * stepY), vec2(0.001), vec2(0.999)));
    bSum += texture2D(cogl_sampler0, clamp(uv + vec2(0.0,  3.0 * stepY), vec2(0.001), vec2(0.999)));
    bSum += texture2D(cogl_sampler0, clamp(uv + vec2(0.0,  4.0 * stepY), vec2(0.001), vec2(0.999)));
    col = bSum / 9.0;
}

col.rgb = clamp(col.rgb * u_brightness, vec3(0.0), vec3(1.0));
vec2 p = uv * size - size * 0.5;
vec2 halfSize = max(vec2(1.0), size * 0.5 - vec2(0.5));
float r = clamp(u_radius - 0.5, 0.0, min(halfSize.x, halfSize.y));
float dist = fgdRoundedSdf(p, halfSize, r);
float alpha = 1.0 - smoothstep(-0.75, 0.75, dist);
float outAlpha = alpha * cogl_color_in.a;
cogl_color_out = vec4(col.rgb * outAlpha, outAlpha);
`;

let _pass1Snippet = null;
let _outputSnippet = null;

function getPass1Snippet() {
    if (!_pass1Snippet) {
        _pass1Snippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, PASS1_DECLARATIONS, null);
        _pass1Snippet.set_replace(PASS1_CODE);
    }
    return _pass1Snippet;
}

function getOutputSnippet() {
    if (!_outputSnippet) {
        _outputSnippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, OUTPUT_DECLARATIONS, null);
        _outputSnippet.set_replace(OUTPUT_CODE);
    }
    return _outputSnippet;
}

/**
 * Full-bounds backdrop capture + 2-pass stylized blur + exact rounded SDF clip effect.
 */
const BackdropBlurEffect = GObject.registerClass({
    GTypeName: 'FgdBackdropBlurEffect',
}, class BackdropBlurEffect extends Clutter.Effect {
    _init(cornerRadius = 20, blurRadius = 28, brightness = 0.90, blurStyle = 'gaussian') {
        super._init();
        this._cornerRadius = Math.max(0, Number(cornerRadius) || 0);
        this._blurRadius = Math.max(0, Math.min(64, Number(blurRadius) || 0));
        this._brightness = Math.max(0.2, Math.min(1.0, Number(brightness) || 0.90));
        this._blurMode = (BLUR_STYLE_META[blurStyle] ?? BLUR_STYLE_META.gaussian).mode;

        this._views = new Map();
        this._viewDestroyIds = new Map();
        this._lastTarget = null;
        this._actorGeometry = null;
        this._laterId = 0;
        this._trackerActive = false;
    }

    setCornerRadius(r) {
        this._cornerRadius = Math.max(0, Number(r) || 0);
        this.get_actor()?.queue_redraw();
    }

    setBlurRadius(r) {
        this._blurRadius = Math.max(0, Math.min(64, Number(r) || 0));
        this.get_actor()?.queue_redraw();
    }

    setBrightness(b) {
        this._brightness = Math.max(0.2, Math.min(1.0, Number(b) || 0.90));
        this.get_actor()?.queue_redraw();
    }

    setBlurStyle(style) {
        this._blurMode = (BLUR_STYLE_META[style] ?? BLUR_STYLE_META.gaussian).mode;
        this.get_actor()?.queue_redraw();
    }

    _ensureViewEntry(view, context, width, height) {
        let entry = this._views.get(view) ?? null;
        if (entry && entry.context === context && entry.width === width && entry.height === height)
            return entry;

        const capture = createRenderTarget(context, width, height);
        const p1W = Math.max(1, Math.ceil(width * 0.5));
        const p1H = Math.max(1, Math.ceil(height * 0.5));
        const pass1 = createRenderTarget(context, p1W, p1H);

        const pass1Pipeline = Cogl.Pipeline.new(context);
        pass1Pipeline.set_layer_texture(0, capture.texture);
        pass1Pipeline.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
        pass1Pipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
        pass1Pipeline.add_snippet(getPass1Snippet());

        const outputPipeline = Cogl.Pipeline.new(context);
        outputPipeline.set_layer_texture(0, pass1.texture);
        outputPipeline.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
        outputPipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
        outputPipeline.set_layer_texture(1, capture.texture);
        outputPipeline.set_layer_filters(1, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
        outputPipeline.set_layer_wrap_mode(1, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
        outputPipeline.add_snippet(getOutputSnippet());

        entry = {
            context,
            width,
            height,
            p1W,
            p1H,
            capture,
            pass1,
            pass1Pipeline,
            outputPipeline,
            hasCapture: false,
        };
        this._views.set(view, entry);

        if (view && !this._viewDestroyIds.has(view))
            this._viewDestroyIds.set(view, view.connect('destroy', () => this._releaseView(view)));

        return entry;
    }

    _releaseView(view) {
        const entry = this._views.get(view);
        if (entry && entry === this._lastTarget)
            this._lastTarget = null;
        this._views.delete(view);
        const id = this._viewDestroyIds.get(view);
        if (id)
            view.disconnect(id);
        this._viewDestroyIds.delete(view);
    }

    _scheduleFullRedraw(actor) {
        if (this._laterId)
            return;
        this._laterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._laterId = 0;
            actor.queue_redraw();
            return false;
        });
    }

    vfunc_paint_node(node, paintContext, flags) {
        const actor = this.get_actor();
        if (!actor || actor.width <= 0 || actor.height <= 0 || (flags & Clutter.EffectPaintFlags.BYPASS_EFFECT))
            return;

        let srcFb = _paintedView ? paintContext.get_framebuffer() : null;
        let view = null;
        let geometry = null;
        let entry = null;

        if (srcFb) {
            view = _paintedView.get_framebuffer() === srcFb ? _paintedView : _paintedView;
            if (_paintedView.get_framebuffer() !== srcFb) {
                srcFb = view.get_framebuffer();
                geometry = viewCaptureGeometry(actor, view);
            } else {
                geometry = captureGeometry(actor, srcFb);
            }

            if (!geometry || geometry.copyWidth <= 0 || geometry.copyHeight <= 0)
                return;

            const actorGeom = actor.get_abs_allocation_vertices().flatMap(v => [v.x, v.y, v.z]);
            const movedOrResized = !this._actorGeometry ||
                this._actorGeometry.length !== actorGeom.length ||
                !this._actorGeometry.every((val, i) => val === actorGeom[i]);

            const context = srcFb.get_context();
            entry = this._ensureViewEntry(view, context, geometry.width, geometry.height);

            if (movedOrResized || !entry.hasCapture) {
                this._actorGeometry = actorGeom;
                entry.capture.framebuffer.clear4f(Cogl.BufferBit.COLOR, 0, 0, 0, 0);
                srcFb.blit(
                    entry.capture.framebuffer,
                    geometry.sourceX,
                    geometry.sourceY,
                    geometry.destinationX,
                    geometry.destinationY,
                    geometry.copyWidth,
                    geometry.copyHeight
                );
                entry.hasCapture = true;
            } else {
                const rectangles = captureRectangles(paintContext, view, geometry);
                for (const rect of rectangles) {
                    if (rect.width <= 0 || rect.height <= 0)
                        continue;
                    srcFb.blit(
                        entry.capture.framebuffer,
                        rect.x,
                        rect.y,
                        geometry.destinationX + rect.x - geometry.sourceX,
                        geometry.destinationY + rect.y - geometry.sourceY,
                        rect.width,
                        rect.height
                    );
                }
                if (rectangles.length > 0 && !coversCapture(rectangles, geometry))
                    this._scheduleFullRedraw(actor);
            }

            this._lastTarget = entry;
        } else {
            entry = this._lastTarget;
            if (!entry || !entry.hasCapture)
                return;
        }

        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;
        const p1 = entry.pass1Pipeline;
        p1.set_uniform_1f(p1.get_uniform_location('u_width'), entry.width);
        p1.set_uniform_1f(p1.get_uniform_location('u_height'), entry.height);
        p1.set_uniform_1f(p1.get_uniform_location('u_blur_radius'), this._blurRadius * scale);
        p1.set_uniform_1f(p1.get_uniform_location('u_blur_mode'), this._blurMode);

        const layerNode = Clutter.LayerNode.new_to_framebuffer(
            entry.pass1.framebuffer,
            entry.pass1.layerPipeline
        );
        layerNode.set_name('FgdBlurPass1');
        node.add_child(layerNode);

        const p1Node = new Clutter.PipelineNode(p1);
        p1Node.set_name('FgdBlurPass1Sample');
        _paintBox.init(0, 0, entry.p1W, entry.p1H);
        p1Node.add_rectangle(_paintBox);
        layerNode.add_child(p1Node);

        const out = entry.outputPipeline;
        out.set_uniform_1f(out.get_uniform_location('u_width'), entry.width);
        out.set_uniform_1f(out.get_uniform_location('u_height'), entry.height);
        out.set_uniform_1f(out.get_uniform_location('u_radius'), this._cornerRadius * scale);
        out.set_uniform_1f(out.get_uniform_location('u_blur_mode'), this._blurMode);
        out.set_uniform_1f(out.get_uniform_location('u_blur_radius'), this._blurRadius * scale);
        out.set_uniform_1f(out.get_uniform_location('u_brightness'), this._brightness);

        const op = actor.get_paint_opacity() / 255;
        _paintColor.init_from_4f(op, op, op, op);
        out.set_color(_paintColor);

        const outNode = new Clutter.PipelineNode(out);
        outNode.set_name('FgdBlurOutput');
        _paintBox.init(0, 0, actor.width, actor.height);
        outNode.add_rectangle(_paintBox);
        node.add_child(outNode);
    }

    vfunc_set_actor(actor) {
        if (!actor)
            this._release();
        super.vfunc_set_actor(actor);
        if (actor && !this._trackerActive) {
            retainStageTracker();
            this._trackerActive = true;
        }
    }

    _release() {
        if (this._laterId) {
            global.compositor.get_laters().remove(this._laterId);
            this._laterId = 0;
        }
        if (this._trackerActive) {
            releaseStageTracker();
            this._trackerActive = false;
        }
        for (const view of [...this._viewDestroyIds.keys()])
            this._releaseView(view);
        this._views.clear();
        this._lastTarget = null;
        this._actorGeometry = null;
    }
});

/**
 * Create a non-reactive rounded background blur actor with selectable blur styles.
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
export function createRoundedBlurLayer(radius = 20, blurRadius = 28, brightness = 0.90, blurStyle = 'gaussian') {
    const actor = new St.Widget({
        reactive: false,
        can_focus: false,
        style: 'background-color: transparent; border: none; box-shadow: none;',
        x_expand: true,
        y_expand: true,
    });

    let effect = null;
    try {
        effect = new BackdropBlurEffect(radius, blurRadius, brightness, blurStyle);
        actor.add_effect(effect);
    } catch (_e) {
        effect = null;
    }

    return {
        actor,
        setCornerRadius(r) {
            effect?.setCornerRadius(r);
        },
        setBlurRadius(r) {
            effect?.setBlurRadius(r);
        },
        setBrightness(b) {
            effect?.setBrightness(b);
        },
        setBlurStyle(s) {
            effect?.setBlurStyle(s);
        },
    };
}
