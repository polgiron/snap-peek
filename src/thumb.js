// SPDX-License-Identifier: GPL-2.0-or-later
// Invisible drag-and-drop handle for the floating screenshot thumbnail.
//
// GNOME Shell draws the thumbnail (see thumbnail.js); this helper only puts a
// transparent window exactly over it so the file can be dragged into apps.
// It stays running between screenshots so it reacts instantly.
//
// stdin commands:  show<TAB>path<TAB>width<TAB>height    hide
// stdout events:   enter  leave  drag-begin  drag-cancel  drag-end  open  dismiss
import Gtk from 'gi://Gtk?version=4.0';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import System from 'system';

// Nearly transparent, not fully: a window that draws nothing is never shown by
// GNOME, and then it can't receive the pointer. 1/255 alpha is invisible.
const CSS = 'window.screenshot-handle { background: rgba(0,0,0,0.004); box-shadow: none; }';

const out = new GioUnix.OutputStream({fd: 1, close_fd: false});
function emit(event) {
    try {
        out.write_all(new TextEncoder().encode(`${event}\n`), null);
        out.flush(null);
    } catch (e) {
        // The extension went away.
    }
}

const app = new Gtk.Application({
    application_id: 'io.github.polgiron.SnapPeek.Thumbnail',
    flags: Gio.ApplicationFlags.NON_UNIQUE,
});

let current = null;

function hide() {
    current?.destroy();
    current = null;
}

function show(path, w, h) {
    hide();
    const file = Gio.File.new_for_path(path);

    const win = new Gtk.ApplicationWindow({
        application: app,
        title: 'Screenshot',
        decorated: false,
        css_classes: ['screenshot-handle'],
    });
    win.set_default_size(w, h);
    current = win;

    const target = new Gtk.Box({width_request: w, height_request: h});
    win.set_child(target);

    // Drag icon: a thumbnail-sized copy of the screenshot.
    let icon = null;
    const dragIcon = () => {
        if (!icon) {
            const texture = Gdk.Texture.new_from_file(file);
            const snapshot = new Gtk.Snapshot();
            texture.snapshot(snapshot, w, h);
            icon = snapshot.to_paintable(null);
        }
        return icon;
    };

    const motion = new Gtk.EventControllerMotion();
    motion.connect('enter', () => emit('enter'));
    motion.connect('leave', () => emit('leave'));
    win.add_controller(motion);

    let dragging = false;
    let cancelled = false;
    const drag = new Gtk.DragSource({actions: Gdk.DragAction.COPY});
    drag.connect('prepare', () => {
        const uriBytes = new GLib.Bytes(new TextEncoder().encode(`${file.get_uri()}\r\n`));
        const [, pngBytes] = file.load_contents(null);
        return Gdk.ContentProvider.new_union([
            Gdk.ContentProvider.new_for_bytes('text/uri-list', uriBytes),
            Gdk.ContentProvider.new_for_bytes('image/png', new GLib.Bytes(pngBytes)),
        ]);
    });
    drag.connect('drag-begin', source => {
        dragging = true;
        cancelled = false;
        try {
            source.set_icon(dragIcon(), w / 2, h / 2);
        } catch (e) {
            logError(e);
        }
        emit('drag-begin');
    });
    drag.connect('drag-cancel', () => {
        cancelled = true;
        return false;
    });
    drag.connect('drag-end', () => {
        dragging = false;
        emit(cancelled ? 'drag-cancel' : 'drag-end');
    });
    target.add_controller(drag);

    // Left click opens the screenshot; right click dismisses it.
    const click = new Gtk.GestureClick({button: 0});
    click.connect('released', gesture => {
        if (dragging)
            return;
        if (gesture.get_current_button() === Gdk.BUTTON_SECONDARY) {
            emit('dismiss');
            return;
        }
        new Gtk.FileLauncher({file}).launch(win, null, () => {});
        emit('open');
    });
    target.add_controller(click);

    win.connect('destroy', () => {
        if (current === win)
            current = null;
    });
    win.present();
}

function readCommands(stream) {
    stream.read_line_async(GLib.PRIORITY_DEFAULT, null, (s, res) => {
        let line;
        try {
            [line] = s.read_line_finish_utf8(res);
        } catch (e) {
            line = null;
        }
        if (line === null) { // stdin closed: the extension went away
            app.quit();
            return;
        }
        const [cmd, path, w, h] = line.trim().split('\t');
        if (cmd === 'show' && path)
            show(path, Number(w) || 200, Number(h) || 120);
        else if (cmd === 'hide')
            hide();
        readCommands(s);
    });
}

app.connect('startup', () => {
    const provider = new Gtk.CssProvider();
    provider.load_from_string(CSS);
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(),
        provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
    app.hold(); // stay alive between screenshots
});

app.connect('activate', () => {
    readCommands(new Gio.DataInputStream({
        base_stream: new GioUnix.InputStream({fd: 0, close_fd: false}),
    }));
});

app.run([System.programInvocationName]);
