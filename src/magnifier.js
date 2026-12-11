import GLib from 'gi://GLib';

const ENTER_DURATION_US = 150000;
const LEAVE_DURATION_US = 160000;

/**
 * Combines a smooth enter/leave activation envelope (so icons grow and lift
 * smoothly when the cursor enters/leaves the dock) with instant 0ms-delay
 * horizontal cursor tracking when sweeping sideways across icons.
 */
export class DockMagnifier {
    /**
     * @param {import('gi://Gio').Settings} settings
     * @param {(() => void)|null} onFrame
     */
    constructor(settings, onFrame = null) {
        this._settings = settings;
        this._onFrame = onFrame;
        this._trackedItems = [];
        this._targetScales = new WeakMap();
        this._currentScales = new WeakMap();
        this._lastSlotWidths = new WeakMap();

        this._isHovered = false;
        this._hoverStrength = 0.0;
        this._envelopeStartStrength = 0.0;
        this._envelopeTarget = 0.0;
        this._envelopeStartUs = 0;
        this._envelopeDurationUs = ENTER_DURATION_US;
        this._animId = 0;
    }

    getScale(item) {
        return this._currentScales.get(item) ?? 1.0;
    }

    _easeOutCubic(t) {
        const inv = 1.0 - t;
        return 1.0 - inv * inv * inv;
    }

    _applyAllItems() {
        const iconSize = this._settings.get_int('icon-size');
        const hoverSpacing = Math.max(0, this._settings.get_int('hover-spacing'));

        for (const item of this._trackedItems) {
            if (!item || item._isDestroyed || !item.get_parent?.())
                continue;

            const targetScale = this._targetScales.get(item) ?? 1.0;
            const scale = 1.0 + (targetScale - 1.0) * this._hoverStrength;
            this._currentScales.set(item, scale);

            const targetActor = item.getMagnifyActor?.();
            if (targetActor) {
                targetActor.set_scale(scale, scale);
                targetActor.translation_y = scale <= 1.001
                    ? 0
                    : -((scale - 1.0) * iconSize * 0.25);
            }

            const prevSlotW = this._lastSlotWidths.get(item) ?? -1;
            if (scale <= 1.003) {
                if (prevSlotW !== -1) {
                    item.set_width(-1);
                    this._lastSlotWidths.set(item, -1);
                }
            } else {
                const extraWidth = Math.round((scale - 1.0) * (iconSize + hoverSpacing * 2));
                const slotW = iconSize + extraWidth;
                if (prevSlotW !== slotW) {
                    item.set_width(slotW);
                    this._lastSlotWidths.set(item, slotW);
                }
            }
        }

        this._onFrame?.();
    }

    _startEnvelope(targetStrength, baseDurationUs) {
        if (Math.abs(this._hoverStrength - targetStrength) <= 0.001) {
            this._hoverStrength = targetStrength;
            this._stopTicker();
            this._applyAllItems();
            return;
        }

        const dist = Math.abs(targetStrength - this._hoverStrength);
        this._envelopeStartStrength = this._hoverStrength;
        this._envelopeTarget = targetStrength;
        this._envelopeStartUs = GLib.get_monotonic_time();
        this._envelopeDurationUs = Math.max(40000, Math.round(baseDurationUs * dist));

        if (this._animId)
            return;

        this._animId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 8, () => {
            const elapsed = GLib.get_monotonic_time() - this._envelopeStartUs;
            const progress = Math.min(1.0, Math.max(0.0, elapsed / this._envelopeDurationUs));
            const eased = this._easeOutCubic(progress);

            this._hoverStrength = this._envelopeStartStrength +
                (this._envelopeTarget - this._envelopeStartStrength) * eased;

            this._applyAllItems();

            if (progress >= 1.0) {
                this._hoverStrength = this._envelopeTarget;
                this._animId = 0;
                if (this._envelopeTarget === 0.0) {
                    for (const item of this._trackedItems) {
                        if (item && !item._isDestroyed)
                            this._targetScales.set(item, 1.0);
                    }
                    this._applyAllItems();
                }
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    /**
     * Update horizontal wave immediately (0ms delay sideways) while smoothly ramping
     * the vertical lift & scale envelope when first entering the dock.
     *
     * @param {Array<import('gi://St').Widget>} items
     * @param {number} stageX
     */
    updateAtPointer(items, stageX) {
        this._trackedItems = items;
        if (!this._settings.get_boolean('enable-magnification')) {
            this.reset(items, false);
            return;
        }

        const iconSize = this._settings.get_int('icon-size');
        const maxScale = Math.max(1.0, Math.min(1.8, this._settings.get_double('magnification-scale')));
        const radius = Math.max(iconSize * 2.8, 120);

        for (const item of items) {
            if (!item || item._isDestroyed || !item.get_parent?.() || !item.visible) {
                this._targetScales.set(item, 1.0);
                continue;
            }

            const [actorX] = item.get_transformed_position();
            const width = item.get_width();
            if (width <= 0) {
                this._targetScales.set(item, 1.0);
                continue;
            }

            const centerX = actorX + width / 2;
            const dist = Math.abs(stageX - centerX);

            if (dist < radius) {
                const wave = 0.5 * (1 + Math.cos((Math.PI * dist) / radius));
                this._targetScales.set(item, 1.0 + (maxScale - 1.0) * wave);
            } else {
                this._targetScales.set(item, 1.0);
            }
        }

        if (!this._isHovered || this._envelopeTarget !== 1.0) {
            this._isHovered = true;
            this._startEnvelope(1.0, ENTER_DURATION_US);
        }

        // Apply horizontal wave update instantaneously on the current frame.
        this._applyAllItems();
    }

    /**
     * Smoothly animate the activation envelope back down to resting 1.0x when leaving.
     *
     * @param {Array<import('gi://St').Widget>} items
     * @param {boolean} animate
     */
    reset(items, animate = true) {
        this._trackedItems = items;
        this._isHovered = false;

        if (!animate) {
            this._stopTicker();
            this._hoverStrength = 0.0;
            this._envelopeTarget = 0.0;
            for (const item of items) {
                if (item && !item._isDestroyed)
                    this._targetScales.set(item, 1.0);
            }
            this._applyAllItems();
            return;
        }

        this._startEnvelope(0.0, LEAVE_DURATION_US);
    }

    _stopTicker() {
        if (this._animId) {
            GLib.source_remove(this._animId);
            this._animId = 0;
        }
    }

    clear() {
        this._stopTicker();
        this._isHovered = false;
        this._hoverStrength = 0.0;
        this._envelopeTarget = 0.0;
        this._trackedItems = [];
    }

    destroy() {
        this.clear();
    }
}
