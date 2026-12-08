UUID := snap-peek@polgiron.github.io
ZIP  := dist/$(UUID).shell-extension.zip

.PHONY: pack install uninstall lint clean

# Build the zip to upload to https://extensions.gnome.org/upload/
pack: $(ZIP)

$(ZIP): src/*.js src/metadata.json src/schemas/*.xml
	mkdir -p dist
	gnome-extensions pack src --force --out-dir=dist \
		--extra-source=thumbnail.js \
		--extra-source=thumb.js

# Install locally (log out and back in on Wayland to load it the first time)
install: pack
	gnome-extensions install --force $(ZIP)
	@echo "Installed. Log out and back in, then: gnome-extensions enable $(UUID)"

uninstall:
	gnome-extensions uninstall $(UUID)

# Quick syntax check of the JS modules
lint:
	glib-compile-schemas --strict --dry-run src/schemas

clean:
	rm -rf dist
