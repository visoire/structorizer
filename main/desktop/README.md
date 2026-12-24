# Desktop program (Tauri 2)

A window around the web build in `main/web/dist`. The page works as in a browser; `src/main.rs` adds
saving, web links and files opened by a double click.

Needs Rust and the [system packages of Tauri](https://tauri.app/start/prerequisites/)
(Debian/Ubuntu: `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev`).

```bash
(cd main/web && npm ci && npm run build)     # first: the page is compiled into the program
cd main/desktop
cargo test
npx @tauri-apps/cli@2 build                  # installers in target/release/bundle
```

- **Security:** strict Content Security Policy (`connect-src 'none'`), and the page has a single
  permission, the print dialog (`capabilities/main.json`). It has no access to files, programs or the
  network. Other web pages never open in the window; https links go to the default browser.
- **Saving:** files go to the Downloads folder and never replace an existing file. With the WebView2 of
  Windows the page can offer its own save dialog, as in Chrome.
- **Opening:** `.nsd` and `.arrz` are registered by the installers. Saving such a file writes a
  new one to Downloads, not into the original.
- **Icons** come from `main/web/public/icon-512.png`: `npx @tauri-apps/cli@2 icon ../web/public/icon-512.png`.
- The installers are not signed: Windows and macOS warn before the first start.
