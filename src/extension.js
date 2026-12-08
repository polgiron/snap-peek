// SPDX-License-Identifier: GPL-2.0-or-later
// Snap Peek
// - Quick area screenshot (Ctrl+Shift+4 by default): GNOME's screenshot UI in
//   selection mode, captured as soon as the drag ends; no preset rectangle and
//   no toolbar.
// - A floating, draggable thumbnail after every screenshot (thumbnail.js).
//
// Note: this relies on private parts of GNOME Shell's screenshot UI
// (ui/screenshot.js), so it targets specific GNOME Shell versions.
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {ThumbnailManager} from './thumbnail.js';

const OFFSCREEN = -100000;

export default class SnapPeekExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._armed = false;
        this._dragging = false;
        this._quickMode = false;

        const ui = Main.screenshotUI;
        const selector = ui._areaSelector;

        this._dragStartedId = selector.connect('drag-started', () => {
            if (!this._armed)
                return;
            this._dragging = true;
            this._setSelectionVisible(true);
        });
        this._dragEndedId = selector.connect('drag-ended', () => {
            // reset() also emits drag-ended, so only react to a real drag.
            if (!this._armed || !this._dragging)
                return;
            this._armed = false;
            this._dragging = false;
            // Cancelled mid-drag (Escape, right click): the UI is already
            // closing, so don't capture on release.
            if (!ui._grabHelper.grabbed)
                return;
            if (!ui._selectionButton.checked || !ui._shotButton.checked)
                return;
            ui._onCaptureButtonClicked().catch(logError);
        });
        this._closedId = ui.connect('closed', () => this._endQuickMode());

        this._thumbnails = new ThumbnailManager(this.path, this._settings);
        this._thumbnails.enable();

        Main.wm.addKeybinding('area-shortcut', this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            () => this._start().catch(logError));
    }

    disable() {
        Main.wm.removeKeybinding('area-shortcut');
        this._endQuickMode();
        this._thumbnails?.disable();
        this._thumbnails = null;
        const ui = Main.screenshotUI;
        ui._areaSelector.disconnect(this._dragStartedId);
        ui._areaSelector.disconnect(this._dragEndedId);
        ui.disconnect(this._closedId);
        this._settings = null;
    }

    _selectionActors() {
        const s = Main.screenshotUI._areaSelector;
        return [s._areaIndicator, s._topLeftHandle, s._topRightHandle,
            s._bottomLeftHandle, s._bottomRightHandle];
    }

    _setSelectionVisible(visible) {
        for (const actor of this._selectionActors())
            actor.visible = visible;
    }

    _setChromeVisible(visible) {
        const ui = Main.screenshotUI;
        ui._panel.visible = visible;
        ui._closeButton.visible = visible;
    }

    async _start() {
        const ui = Main.screenshotUI;
        if (ui.visible || ui.screencast_in_progress)
            return;

        const s = ui._areaSelector;
        this._quickMode = true;
        // Remember the normal tool's selection so Print keeps it.
        this._savedArea = [s._startX, s._startY, s._lastX, s._lastY];
        // Park the selection off-screen: no preset rectangle, and every click
        // starts a fresh selection (crosshair) instead of moving the old one.
        s._startX = s._lastX = OFFSCREEN;
        s._startY = s._lastY = OFFSCREEN;
        s._updateSelectionRect();
        this._setSelectionVisible(false);
        this._setChromeVisible(false);

        await ui.open();
        if (!ui.visible) {
            this._endQuickMode();
            return;
        }
        ui._shotButton.checked = true;
        ui._selectionButton.checked = true;
        this._dragging = false;
        this._armed = true;

        // Cancel on Escape or a right click (GNOME would otherwise start a
        // new selection). Clutter delivers these to actions/gestures, so use
        // a capture-phase key controller and a secondary-button click gesture.
        // While a selection is being dragged, GNOME's drag gesture grabs the
        // area selector, so the handlers go on it as well as on the UI.
        this._cancelActions = [];
        this._capturedIds = [];
        for (const actor of [ui, ui._areaSelector]) {
            const keys = new Clutter.KeyController();
            keys.connect('key-press', () => {
                const [, key] = keys.get_key();
                if (key !== Clutter.KEY_Escape)
                    return Clutter.EVENT_PROPAGATE;
                this._cancel();
                return Clutter.EVENT_STOP;
            });
            actor.add_action_full('snap-peek-cancel-keys', Clutter.EventPhase.CAPTURE, keys);
            this._cancelActions.push([actor, keys]);
            // A right click while the left button is held is not a new
            // gesture sequence, so catch that press directly.
            this._capturedIds.push([actor, actor.connect('captured-event', (_a, event) => {
                if (event.type() !== Clutter.EventType.BUTTON_PRESS ||
                    event.get_button() !== Clutter.BUTTON_SECONDARY)
                    return Clutter.EVENT_PROPAGATE;
                this._cancel();
                return Clutter.EVENT_STOP;
            })]);
        }
        const click = new Clutter.ClickGesture({recognize_on_press: true});
        click.connect('should-handle-sequence', (_g, event) =>
            event.get_button() === Clutter.BUTTON_SECONDARY);
        click.connect('recognize', () => this._cancel());
        ui.add_action_full('snap-peek-cancel-click', Clutter.EventPhase.CAPTURE, click);
        this._cancelActions.push([ui, click]);
        if (!ui.contains(global.stage.key_focus))
            ui.grab_key_focus();
    }

    _cancel() {
        this._armed = false;
        this._dragging = false;
        Main.screenshotUI.close();
    }

    _endQuickMode() {
        this._armed = false;
        this._dragging = false;
        for (const [actor, id] of this._capturedIds ?? [])
            actor.disconnect(id);
        this._capturedIds = null;
        for (const [actor, action] of this._cancelActions ?? [])
            actor.remove_action(action);
        this._cancelActions = null;
        if (!this._quickMode)
            return;
        this._quickMode = false;
        this._setSelectionVisible(true);
        this._setChromeVisible(true);
        if (this._savedArea) {
            const s = Main.screenshotUI._areaSelector;
            [s._startX, s._startY, s._lastX, s._lastY] = this._savedArea;
            s._updateSelectionRect();
            this._savedArea = null;
        }
    }
}
