# Local Notes

A browser-based Markdown editor that saves each note as a plain text file on your computer. It supports live Markdown formatting, tables, code blocks, paste and drag-and-drop images, autosave, and light and dark themes.

## Run locally

Install Node.js 22 or newer, then run this from the project directory.

```sh
npm ci
npm start
```

Open [http://127.0.0.1:4317](http://127.0.0.1:4317). Local Notes opens an existing note or creates a blank one. Move the pointer to the left edge to open the sidebar. On a touch screen, tap the left edge. Use **New note** to start another note.

The server binds to the loopback address for single-user use on the same machine. It has no authentication. Keep the server local.

## Storage and configuration

Notes appear under `notes/` as timestamped Markdown files. The app stores pasted images under `notes/media/` and recent revisions under `.local-notes-history/`. Back up those folders to preserve your notes, images, and revision history.

Set `MAIN_NOTES_DIR` to put both storage folders in a different directory. Set `MAIN_NOTES_PORT` to change the listening port.

```sh
MAIN_NOTES_DIR="$HOME/local-notes-data" MAIN_NOTES_PORT=4318 npm start
```

## Development

Run `npm test` for the Node.js test suite. Run `npm run build:editor` to rebuild the generated browser bundle after editing `browser-app/src/`. The start command also builds the bundle.

## License

[MIT](LICENSE)
