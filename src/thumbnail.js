// SPDX-License-Identifier: GPL-2.0-or-later
// Floating screenshot thumbnail.
//
// GNOME Shell draws the thumbnail itself, the instant a screenshot is captured
// (GNOME needs ~1 s more to encode the PNG file). Once the file exists, a small
// invisible helper window (thumb.js) is placed exactly on top of it: it handles
// hover, clicks and drag-and-drop of the file, and reports back on its stdout.
// All visuals and animations stay here in the shell, so nothing ever jumps.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Gettext from 'gettext';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const MAX_W = 200;          // thumbnail size limits (logical px)
const MAX_H = 130;
const EDGE_MARGIN = 20;     // distance from the screen edges
const RADIUS = 8;
const SHADOW_ROOM = 32;     // transparent padding so the shadow is part of the actor
const RESUME_MS = 2500;     // auto-hide after the pointer leaves
const SLIDE_MS = 320;
const FADE_MS = 180;
const PATH_WAIT_MS = 15000; // give up waiting for GNOME to save the file
const HELPER_APP_ID = 'io.github.polgiron.SnapPeek.Thumbnail';

const RoundedCornersEffect = GObject.registerClass(
class RoundedCornersEffect extends Clutter.ShaderEffect {
    vfunc_get_static_snippet() {
        const snippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT,
            'uniform sampler2D tex; uniform vec2 size; uniform float radius;', null);
        snippet.set_replace(`
            cogl_color_out = cogl_color_in * texture2D(tex, cogl_tex_coord_in[0].xy);
            vec2 p = cogl_tex_coord_in[0].xy * size;
            vec2 q = min(p, size - p);
            if (q.x < radius && q.y < radius) {
                float d = length(vec2(radius) - q);
                cogl_color_out *= 1.0 - smoothstep(radius - 1.0, radius, d);
            }`);
        return snippet;
    }

    setGeometry(width, height, radius) {
        this.set_uniform_float('size', 2, [width, height]);
        this.set_uniform_float('radius', 1, [radius]);
        this.queue_repaint();
    }
});

class Thumb {
    constructor(manager, content, imageW, imageH, timeoutMs) {
        this._manager = manager;
        this.path = null;
        this.closing = false;
        this._hoverActor = false;
        this._hoverWindow = false;
        this._timer = 0;

        const scale = Math.min(MAX_W / imageW, MAX_H / imageH, 1);
        this.width = Math.max(40, Math.round(imageW * scale));
        this.height = Math.max(30, Math.round(imageH * scale));

        // Outer actor = thumbnail + transparent room around it for the shadow,
        // so the shadow moves and fades with everything else (no leftovers).
        this.actor = new St.Widget({
            width: this.width + 2 * SHADOW_ROOM,
            height: this.height + 2 * SHADOW_ROOM,
        });
        // Shadow + background, then the rounded image, then a hairline border.
        this._card = new St.Widget({
            style: `border-radius: ${RADIUS}px; background-color: rgba(30,30,30,0.9);` +
                'box-shadow: 0 6px 16px 0 rgba(0,0,0,0.45);',
            x: SHADOW_ROOM,
            y: SHADOW_ROOM,
            width: this.width,
            height: this.height,
            reactive: true,
            track_hover: true,
        });
        this.actor.add_child(this._card);
        const image = new Clutter.Actor({
            content,
            content_gravity: Clutter.ContentGravity.RESIZE_ASPECT,
            width: this.width,
            height: this.height,
        });
        const effect = new RoundedCornersEffect();
        effect.setGeometry(this.width, this.height, RADIUS);
        image.add_effect(effect);
        this._card.add_child(image);
        this._card.add_child(new St.Widget({
            style: `border-radius: ${RADIUS}px; border: 1px solid rgba(255,255,255,0.18);`,
            width: this.width,
            height: this.height,
        }));

        Main.layoutManager.uiGroup.add_child(this.actor);
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        this.x = area.x + area.width - this.width - EDGE_MARGIN;
        this.y = area.y + area.height - this.height - EDGE_MARGIN;
        this.actor.set_position(this.x - SHADOW_ROOM, this.y - SHADOW_ROOM);

        // Before the helper window covers it, the shell actor gets the pointer.
        this._card.connect('notify::hover', () => {
            this._hoverActor = this._card.hover;
            this._syncTimer();
        });
        this._card.connect('button-release-event', (_a, event) => {
            if (event.get_button() === Clutter.BUTTON_SECONDARY)
                this.leave('slide');
            return Clutter.EVENT_STOP;
        });

        // Slide in from the right edge.
        this.actor.translation_x = this.width + EDGE_MARGIN + 30;
        this.actor.opacity = 0;
        this.actor.ease({
            translation_x: 0,
            opacity: 255,
            duration: SLIDE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUINT,
        });
        this._startTimer(timeoutMs);
        this._pathTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PATH_WAIT_MS, () => {
            this._pathTimeout = 0;
            if (!this.path)
                this.leave('fade');
            return GLib.SOURCE_REMOVE;
        });
    }

    _startTimer(ms) {
        this._stopTimer();
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timer = 0;
            this.leave('slide');
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopTimer() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
    }

    _syncTimer() {
        if (this.closing || this._dragging)
            return;
        if (this._hoverActor || this._hoverWindow)
            this._stopTimer();
        else
            this._startTimer(RESUME_MS);
    }

    attachWindow() {
        // Let the pointer reach the helper window underneath.
        this._card.reactive = false;
        this._hoverActor = false;
    }

    // Events reported by the helper window.
    onHelperEvent(event) {
        switch (event) {
        case 'enter':
            this._hoverWindow = true;
            this._syncTimer();
            break;
        case 'leave':
            this._hoverWindow = false;
            this._syncTimer();
            break;
        case 'drag-begin':
            this._dragging = true;
            this._stopTimer();
            this.actor.ease({opacity: 110, duration: 120, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            break;
        case 'drag-cancel':
            this._dragging = false;
            this.actor.ease({opacity: 255, duration: 120, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            this._syncTimer();
            break;
        case 'drag-end':
        case 'open':
            this._dragging = false;
            this.leave('fade');
            break;
        case 'dismiss':
            this.leave('slide');
            break;
        }
    }

    leave(kind) {
        if (this.closing)
            return;
        this.closing = true;
        this._stopTimer();
        this._manager.thumbClosing(this);
        const params = kind === 'slide'
            ? {translation_x: this.width + EDGE_MARGIN + 30, opacity: 0, duration: SLIDE_MS,
                mode: Clutter.AnimationMode.EASE_IN_CUBIC}
            : {opacity: 0, duration: FADE_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD};
        this.actor.ease({...params, onStopped: () => {
            this.destroy();
            this._manager.thumbGone(this);
        }});
    }

    destroy() {
        this.closing = true;
        this._stopTimer();
        if (this._pathTimeout)
            GLib.source_remove(this._pathTimeout);
        this._pathTimeout = 0;
        this.actor?.destroy();
        this.actor = null;
    }
}

export class ThumbnailManager {
    constructor(extensionPath, settings) {
        this._extensionPath = extensionPath;
        this._settings = settings;
        this._thumb = null;
        this._leaving = new Set(); // thumbnails still animating out
        this._sources = new Set();
    }

    // GLib timeouts/idles that must not outlive disable().
    _addSource(id) {
        this._sources.add(id);
        return id;
    }

    _timeout(ms, callback) {
        const id = this._addSource(GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._sources.delete(id);
            callback();
            return GLib.SOURCE_REMOVE;
        }));
    }

    _idle(callback) {
        const id = this._addSource(GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._sources.delete(id);
            callback();
            return GLib.SOURCE_REMOVE;
        }));
    }

    enable() {
        this._startHelper();
        this._watchScreenshots();

        const self = this;
        this._origComposite = Shell.Screenshot.composite_to_stream;
        Shell.Screenshot.composite_to_stream = function (texture, x, y, w, h, ...rest) {
            try {
                self._onCapture(texture, x, y, w, h);
            } catch (e) {
                logError(e, 'Snap Peek: thumbnail failed');
            }
            return self._origComposite.call(this, texture, x, y, w, h, ...rest);
        };

        for (const source of Main.messageTray.getSources())
            this._patchNotificationSource(source);
        this._sourceAddedId = Main.messageTray.connect('source-added',
            (_tray, source) => this._patchNotificationSource(source));

        this._createdId = global.display.connect('window-created',
            (_d, win) => this._onWindowCreated(win));
        this._mapId = global.window_manager.connect('map',
            (_wm, actor) => this._onMap(actor));
    }

    disable() {
        Shell.Screenshot.composite_to_stream = this._origComposite;
        global.display.disconnect(this._createdId);
        global.window_manager.disconnect(this._mapId);
        Main.messageTray.disconnect(this._sourceAddedId);
        this._unpatchNotificationSources();
        this._monitor?.disconnect(this._monitorId);
        this._monitor?.cancel();
        this._monitor = null;
        this._thumb?.destroy();
        this._thumb = null;
        for (const thumb of this._leaving)
            thumb.destroy();
        this._leaving.clear();
        for (const id of this._sources)
            GLib.source_remove(id);
        this._sources.clear();
        this._stopHelper();
        this._prevFocus = null;
    }

    // ---- Capture → shell-drawn thumbnail ----

    _onCapture(texture, x, y, w, h) {
        if (!this._settings.get_boolean('show-thumbnail'))
            return;
        const imageW = w > 0 ? w : texture.get_width();
        const imageH = h > 0 ? h : texture.get_height();
        if (!imageW || !imageH)
            return;
        const clip = w > 0 ? new Mtk.Rectangle({x, y, width: w, height: h}) : null;
        const content = Clutter.TextureContent.new_from_texture(texture, clip);

        // The new thumbnail replaces the current one at once.
        if (this._thumb) {
            this._send('hide');
            this._thumb.destroy();
        }
        this._prevFocus = global.display.focus_window;
        const timeoutMs = this._settings.get_int('thumbnail-timeout') * 1000;
        this._thumb = new Thumb(this, content, imageW, imageH, timeoutMs);
    }

    thumbClosing(thumb) {
        this._leaving.add(thumb);
        if (thumb === this._thumb) {
            this._send('hide');
            this._thumb = null;
        }
    }

    thumbGone(thumb) {
        this._leaving.delete(thumb);
    }

    // ---- File saved → invisible helper window for drag & drop ----

    _watchScreenshots() {
        const pictures = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) ||
            GLib.get_home_dir();
        const dir = Gio.File.new_for_path(
            GLib.build_filenamev([pictures, Gettext.dgettext('gnome-shell', 'Screenshots')]));
        try {
            dir.make_directory_with_parents(null);
        } catch (e) {
            // Already exists.
        }
        this._monitor = dir.monitor_directory(Gio.FileMonitorFlags.NONE, null);
        this._monitor.set_rate_limit(50);
        this._monitorId = this._monitor.connect('changed', (_m, file, _other, event) => {
            if (event !== Gio.FileMonitorEvent.CREATED &&
                event !== Gio.FileMonitorEvent.CHANGED &&
                event !== Gio.FileMonitorEvent.CHANGES_DONE_HINT)
                return;
            const path = file.get_path();
            const thumb = this._thumb;
            if (!path?.toLowerCase().endsWith('.png') || !thumb || thumb.path || thumb.closing)
                return;
            // GNOME writes the PNG in one go but never closes the file, so the
            // "done" event only comes seconds later. Check for the PNG end marker.
            if (!this._isCompletePng(file))
                return;
            thumb.path = path;
            this._send(`show\t${path}\t${thumb.width}\t${thumb.height}`);
        });
    }

    _isCompletePng(file) {
        try {
            const stream = file.read(null);
            const size = file.query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null).get_size();
            if (size < 20) {
                stream.close(null);
                return false;
            }
            stream.seek(size - 12, GLib.SeekType.SET, null);
            const tail = stream.read_bytes(12, null).toArray();
            stream.close(null);
            // Last chunk: length 0, type "IEND", CRC.
            return tail[4] === 0x49 && tail[5] === 0x45 && tail[6] === 0x4e && tail[7] === 0x44;
        } catch (e) {
            return false;
        }
    }

    _isHelperWindow(win) {
        if (!win)
            return false;
        // Match by process id, or by the helper's app id as a fallback.
        return (this._helperPid && win.get_pid() === this._helperPid) ||
            win.get_gtk_application_id?.() === HELPER_APP_ID ||
            win.get_wm_class() === HELPER_APP_ID;
    }

    _onWindowCreated(win) {
        // Keep the helper window out of Alt+Tab, the dash and the dock.
        if (this._isHelperWindow(win) && win.get_window_type() !== Meta.WindowType.SPLASHSCREEN)
            win.set_type(Meta.WindowType.SPLASHSCREEN);
    }

    _onMap(actor) {
        const win = actor.meta_window;
        if (!this._isHelperWindow(win))
            return;
        this._onWindowCreated(win);
        const thumb = this._thumb;
        if (!thumb || thumb.closing) {
            this._send('hide');
            return;
        }
        win.make_above();
        win.stick();
        win.move_frame(true, thumb.x, thumb.y);
        // The size can settle after the first frame; keep it in place meanwhile.
        const sizeId = win.connect('size-changed', () => win.move_frame(true, thumb.x, thumb.y));
        this._timeout(500, () => win.disconnect(sizeId));
        thumb.attachWindow();
        // Don't steal focus from what the user was doing.
        const prev = this._prevFocus;
        this._prevFocus = null;
        if (prev && prev !== win)
            this._idle(() => prev.activate(global.get_current_time()));
    }

    // ---- Helper process ----

    _startHelper() {
        if (this._helper)
            return true;
        try {
            const proc = Gio.Subprocess.new(
                ['gjs', '-m', GLib.build_filenamev([this._extensionPath, 'thumb.js'])],
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
            this._helper = proc;
            this._helperPid = Number(proc.get_identifier());
            this._helperIn = proc.get_stdin_pipe();
            this._readEvents(new Gio.DataInputStream({base_stream: proc.get_stdout_pipe()}), proc);
            proc.wait_async(null, () => {
                if (this._helper === proc) {
                    this._helper = null;
                    this._helperPid = 0;
                    this._helperIn = null;
                }
            });
            return true;
        } catch (e) {
            logError(e, 'Snap Peek: could not start the thumbnail helper');
            return false;
        }
    }

    _readEvents(stream, proc) {
        stream.read_line_async(GLib.PRIORITY_DEFAULT, null, (s, res) => {
            let line = null;
            try {
                [line] = s.read_line_finish_utf8(res);
            } catch (e) {}
            if (line === null || this._helper !== proc)
                return;
            this._thumb?.onHelperEvent(line.trim());
            this._readEvents(s, proc);
        });
    }

    _send(command) {
        if (!this._startHelper())
            return;
        const bytes = new TextEncoder().encode(`${command}\n`);
        try {
            this._helperIn.write_all(bytes, null);
            this._helperIn.flush(null);
        } catch (e) {
            this._stopHelper();
            if (this._startHelper())
                this._helperIn.write_all(bytes, null);
        }
    }

    _stopHelper() {
        try {
            this._helperIn?.close(null);
        } catch (e) {}
        this._helper?.force_exit();
        this._helper = null;
        this._helperPid = 0;
        this._helperIn = null;
    }

    // ---- Hide GNOME's "Screenshot Captured" notification ----
    // Screen-recording notifications (same source) are kept.

    _patchNotificationSource(source) {
        if (source._snapPeekPatched ||
            source.title !== Gettext.dgettext('gnome-shell', 'Screen Capture'))
            return;
        const title = Gettext.dgettext('gnome-shell', 'Screenshot Captured');
        const orig = source.addNotification;
        const settings = this._settings;
        source._snapPeekPatched = true;
        source.addNotification = function (notification) {
            if (notification.title === title && settings.get_boolean('hide-notification')) {
                notification.destroy();
                return;
            }
            orig.call(this, notification);
        };
    }

    _unpatchNotificationSources() {
        for (const source of Main.messageTray.getSources()) {
            if (source._snapPeekPatched) {
                delete source.addNotification;
                delete source._snapPeekPatched;
            }
        }
    }
}
