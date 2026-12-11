import GLib from 'gi://GLib';

const SPRING_OMEGA = 14.0;

/**
 * Applies critically-damped spring hover magnification, dynamic per-icon
 * horizontal spacing, and smooth dock width adaptation.
 */
export class DockMagnifier {
    /**
     * @param {import('gi://Gio').Settings} settings
     * @param {(() => void)|null} onFrame
     */
    constructor(settings, onFrame = null) {
        this._settings = settings;
        this._onFrame = onFrame;
        this._states = new WeakMap();
        this._trackedItems = [];
        this._animId = 0;
        this._lastTickUs = 0;
    }

    _stateFor(item) {
        let s = this._states.get(item);
        if (!s) {
            s = {current: 1.0, target: 1.0, velocity: 0.0, lastSlotWidth: -1};
            this._states.set(item, s);
        }
        return s;
    }

    getScale(item) {
        return this._states.get(item)?.current ?? 1.0;
    }

    /**
     * Set target scale for every dock item based on horizontal stage pointer position.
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
            const state = this._stateFor(item);
            if (!item.visible) {
                state.target = 1.0;
                continue;
            }

            const [actorX] = item.get_transformed_position();
            const width = item.get_width();
            if (width <= 0) {
                state.target = 1.0;
                continue;
            }

            const centerX = actorX + width / 2;
            const dist = Math.abs(stageX - centerX);

            if (dist < radius) {
                const wave = 0.5 * (1 + Math.cos((Math.PI * dist) / radius));
                state.target = 1.0 + (maxScale - 1.0) * wave;
            } else {
                state.target = 1.0;
            }
        }

        this._ensureTicker();
    }

    /**
     * Smoothly animate all dock items back to resting 1.0x scale and natural width.
     *
     * @param {Array<import('gi://St').Widget>} items
     * @param {boolean} animate
     */
    reset(items, animate = true) {
        this._trackedItems = items;
        for (const item of items) {
            const state = this._stateFor(item);
            state.target = 1.0;
            if (!animate) {
                state.current = 1.0;
                state.velocity = 0.0;
                if (state.lastSlotWidth !== -1) {
                    item.set_width(-1);
                    state.lastSlotWidth = -1;
                }
                const target = item.getMagnifyActor?.();
                if (target) {
                    target.set_scale(1.0, 1.0);
                    target.translation_y = 0;
                }
            }
        }
        if (animate) {
            this._ensureTicker();
        } else {
            this._stopTicker();
            this._onFrame?.();
        }
    }

    clear() {
        this._stopTicker();
        this._trackedItems = [];
    }

    _ensureTicker() {
        if (this._animId)
            return;

        this._lastTickUs = GLib.get_monotonic_time();
        this._animId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 8, () => {
            const nowUs = GLib.get_monotonic_time();
            const dt = Math.min(0.032, Math.max(0.001, (nowUs - this._lastTickUs) / 1000000));
            this._lastTickUs = nowUs;

            const iconSize = this._settings.get_int('icon-size');
            const hoverSpacing = Math.max(0, this._settings.get_int('hover-spacing'));
            const exp = Math.exp(-SPRING_OMEGA * dt);
            let settled = true;

            for (const item of this._trackedItems) {
                if (!item || item._isDestroyed || !item.get_parent?.())
                    continue;
                const targetActor = item.getMagnifyActor?.();
                if (!targetActor)
                    continue;

                const state = this._stateFor(item);
                const dx = state.current - state.target;
                const v = state.velocity;

                if (Math.abs(dx) > 0.0012 || Math.abs(v) > 0.004) {
                    const nextX = (dx + (v + SPRING_OMEGA * dx) * dt) * exp;
                    const nextV = (v - (v + SPRING_OMEGA * dx) * SPRING_OMEGA * dt) * exp;
                    state.current = Math.max(1.0, state.target + nextX);
                    state.velocity = nextV;
                    settled = false;
                } else {
                    state.current = state.target;
                    state.velocity = 0.0;
                }

                targetActor.set_scale(state.current, state.current);
                targetActor.translation_y = -((state.current - 1.0) * iconSize * 0.25);

                if (state.current <= 1.003) {
                    if (state.lastSlotWidth !== -1) {
                        item.set_width(-1);
                        state.lastSlotWidth = -1;
                    }
                } else {
                    const extraWidth = Math.round((state.current - 1.0) * (iconSize + hoverSpacing * 2));
                    const slotW = iconSize + extraWidth;
                    if (state.lastSlotWidth !== slotW) {
                        item.set_width(slotW);
                        state.lastSlotWidth = slotW;
                    }
                }
            }

            this._onFrame?.();

            if (settled) {
                this._animId = 0;
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopTicker() {
        if (this._animId) {
            GLib.source_remove(this._animId);
            this._animId = 0;
        }
    }

    destroy() {
        this._stopTicker();
        this._trackedItems = [];
    }
}
