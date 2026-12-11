/**
 * Applies zero-delay macOS-style hover magnification, per-icon horizontal spacing,
 * and dynamic dock width adaptation directly synchronized with pointer movement.
 */
export class DockMagnifier {
    /**
     * @param {import('gi://Gio').Settings} settings
     * @param {(() => void)|null} onFrame
     */
    constructor(settings, onFrame = null) {
        this._settings = settings;
        this._onFrame = onFrame;
        this._scales = new WeakMap();
        this._lastSlotWidths = new WeakMap();
    }

    getScale(item) {
        return this._scales.get(item) ?? 1.0;
    }

    _applyItem(item, scale, iconSize, hoverSpacing) {
        this._scales.set(item, scale);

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

    /**
     * Immediately apply target scale and spacing based on horizontal stage pointer position.
     *
     * @param {Array<import('gi://St').Widget>} items
     * @param {number} stageX
     */
    updateAtPointer(items, stageX) {
        if (!this._settings.get_boolean('enable-magnification')) {
            this.reset(items);
            return;
        }

        const iconSize = this._settings.get_int('icon-size');
        const hoverSpacing = Math.max(0, this._settings.get_int('hover-spacing'));
        const maxScale = Math.max(1.0, Math.min(1.8, this._settings.get_double('magnification-scale')));
        const radius = Math.max(iconSize * 2.8, 120);

        for (const item of items) {
            if (!item || item._isDestroyed || !item.get_parent?.())
                continue;

            if (!item.visible) {
                this._applyItem(item, 1.0, iconSize, hoverSpacing);
                continue;
            }

            const [actorX] = item.get_transformed_position();
            const width = item.get_width();
            if (width <= 0) {
                this._applyItem(item, 1.0, iconSize, hoverSpacing);
                continue;
            }

            const centerX = actorX + width / 2;
            const dist = Math.abs(stageX - centerX);

            let scale = 1.0;
            if (dist < radius) {
                const wave = 0.5 * (1 + Math.cos((Math.PI * dist) / radius));
                scale = 1.0 + (maxScale - 1.0) * wave;
            }
            this._applyItem(item, scale, iconSize, hoverSpacing);
        }

        this._onFrame?.();
    }

    /**
     * Immediately reset all dock items back to resting 1.0x scale and natural width.
     *
     * @param {Array<import('gi://St').Widget>} items
     */
    reset(items) {
        const iconSize = this._settings.get_int('icon-size');
        const hoverSpacing = Math.max(0, this._settings.get_int('hover-spacing'));
        for (const item of items) {
            if (!item || item._isDestroyed)
                continue;
            this._applyItem(item, 1.0, iconSize, hoverSpacing);
        }
        this._onFrame?.();
    }

    clear() {}

    destroy() {}
}
