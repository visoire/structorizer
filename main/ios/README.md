# iPadOS app (Capacitor)

Status: prepared and checked as far as possible without a Mac. **It has never been compiled,
signed or run on an iPad.** `SceneDelegate.swift` in particular is untested.

| File | Purpose |
|---|---|
| `../web/capacitor.config.json` | Capacitor settings (app id, web folder `dist`) |
| `Info.additions.plist` | document types `.nsd`, `.arrz`, `.arr`, opening in place, visible folder in Files |
| `SceneDelegate.swift` | hands files from the Files app to the page and saves back into them |
| `prepare.mjs` | adds both to the project made by `npx cap add ios` |
| `ExportOptions.plist` | options for `xcodebuild -exportArchive` (App Store / TestFlight) |
| `ipados-build.workflow.yml` | template for GitHub Actions; copy it to `.github/workflows/`, start it by hand |

Local build (Mac with Xcode):

```bash
cd main/web
npm ci && npm run build
npm install --no-save @capacitor/core@8.7.2 @capacitor/cli@8.7.2 @capacitor/ios@8.7.2
npx cap add ios
node ../ios/prepare.mjs ios
npx cap open ios        # choose your team under Signing & Capabilities, then Run
```

After changes of the web app: `npm run build && npx cap sync ios`. Capacitor 8 is pinned because the
project of Capacitor 9 is built differently (SwiftUI), so `SceneDelegate.swift` would not fit.
The generated folder `main/web/ios` is not part of the repository.

Why native code is needed: WKWebView does not save `blob:` downloads, so "Save" and all exports go
through the message handler `structorizerSave` (page side: `main/web/src/ui/nativeBridge.ts`).
