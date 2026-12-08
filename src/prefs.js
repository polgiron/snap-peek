// SPDX-License-Identifier: GPL-2.0-or-later
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class SnapPeekPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;

        const page = new Adw.PreferencesPage();
        window.add(page);

        // --- Quick area screenshot ---
        const areaGroup = new Adw.PreferencesGroup({
            title: _('Quick Area Screenshot'),
            description: _('Drag a selection; the screenshot is taken as soon as you release.'),
        });
        page.add(areaGroup);
        areaGroup.add(this._shortcutRow(window, settings));

        // --- Thumbnail ---
        const thumbGroup = new Adw.PreferencesGroup({
            title: _('Floating Thumbnail'),
            description: _('Drag it into any app, click to open, right-click to dismiss.'),
        });
        page.add(thumbGroup);

        const showRow = new Adw.SwitchRow({title: _('Show thumbnail after each screenshot')});
        settings.bind('show-thumbnail', showRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        thumbGroup.add(showRow);

        const timeoutRow = new Adw.SpinRow({
            title: _('Hide after (seconds)'),
            subtitle: _('Paused while the pointer is over the thumbnail'),
            adjustment: new Gtk.Adjustment({lower: 2, upper: 60, step_increment: 1}),
        });
        settings.bind('thumbnail-timeout', timeoutRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        settings.bind('show-thumbnail', timeoutRow, 'sensitive', Gio.SettingsBindFlags.GET);
        thumbGroup.add(timeoutRow);

        const notifRow = new Adw.SwitchRow({
            title: _('Hide the “Screenshot Captured” notification'),
            subtitle: _('Screen recording notifications are kept'),
        });
        settings.bind('hide-notification', notifRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        thumbGroup.add(notifRow);
    }

    _shortcutRow(window, settings) {
        const label = new Gtk.ShortcutLabel({
            disabled_text: _('Disabled'),
            valign: Gtk.Align.CENTER,
        });
        const sync = () => {
            label.accelerator = settings.get_strv('area-shortcut')[0] ?? '';
        };
        sync();
        settings.connect('changed::area-shortcut', sync);

        const row = new Adw.ActionRow({
            title: _('Shortcut'),
            activatable: true,
        });
        row.add_suffix(label);

        const reset = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            tooltip_text: _('Reset to default'),
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        reset.connect('clicked', () => settings.reset('area-shortcut'));
        row.add_suffix(reset);

        row.connect('activated', () => this._captureShortcut(window, settings));
        return row;
    }

    _captureShortcut(window, settings) {
        const dialog = new Adw.AlertDialog({
            heading: _('Set Shortcut'),
            body: _('Press the new shortcut, Esc to cancel, or Backspace to disable it.'),
        });
        dialog.add_response('cancel', _('Cancel'));

        const controller = new Gtk.EventControllerKey();
        controller.connect('key-pressed', (_c, keyval, keycode, state) => {
            const mask = state & Gtk.accelerator_get_default_mod_mask();
            if (mask === 0 && keyval === Gdk.KEY_Escape) {
                dialog.close();
                return Gdk.EVENT_STOP;
            }
            if (mask === 0 && keyval === Gdk.KEY_BackSpace) {
                settings.set_strv('area-shortcut', []);
                dialog.close();
                return Gdk.EVENT_STOP;
            }
            // Require a modifier, and ignore lone modifier presses.
            if (mask === 0 || !Gtk.accelerator_valid(keyval, mask))
                return Gdk.EVENT_STOP;
            const accel = Gtk.accelerator_name_with_keycode(null, keyval, keycode, mask);
            settings.set_strv('area-shortcut', [accel]);
            dialog.close();
            return Gdk.EVENT_STOP;
        });
        dialog.add_controller(controller);
        dialog.present(window);
    }
}
