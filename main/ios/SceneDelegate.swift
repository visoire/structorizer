// SPDX-License-Identifier: GPL-3.0-or-later
// Replaces ios/App/App/SceneDelegate.swift of the Capacitor 8 project (copied by prepare.mjs).
// Adds what WKWebView does not do itself: handing files from the Files app to the page, saving back
// into them, and saving new files. The page side is main/web/src/ui/nativeBridge.ts.
import UIKit
import WebKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let files = DiagramFiles()

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let controller = CAPBridgeViewController()
        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = controller
        window?.makeKeyAndVisible()
        controller.loadViewIfNeeded()
        files.attach(to: controller)
        files.open(connectionOptions.urlContexts)
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        files.open(URLContexts)
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

final class DiagramFiles: NSObject, WKScriptMessageHandlerWithReply, UIDocumentPickerDelegate {
    private weak var controller: CAPBridgeViewController?
    /// Files the page may write back to. It only knows the token, never the path.
    private var places: [String: URL] = [:]
    private var pendingReply: ((Any?, String?) -> Void)?

    func attach(to controller: CAPBridgeViewController) {
        self.controller = controller
        controller.webView?.configuration.userContentController
            .addScriptMessageHandler(self, contentWorld: .page, name: "structorizerSave")
    }

    // MARK: files from the Files app -> page

    func open(_ contexts: Set<UIOpenURLContext>) {
        for context in contexts where context.url.isFileURL {
            let url = context.url
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            var data: Data?
            NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: nil) { data = try? Data(contentsOf: $0) }
            guard let data = data else { continue }
            var file = ["name": url.lastPathComponent, "base64": data.base64EncodedString()]
            if context.options.openInPlace { file["token"] = remember(url) }
            if let json = try? JSONSerialization.data(withJSONObject: file), let text = String(data: json, encoding: .utf8) {
                send(text, attempts: 100)
            }
        }
    }

    /// The page may still be loading: try again until it is there.
    private func send(_ json: String, attempts: Int) {
        let script = """
        (() => {
          if (location.protocol !== 'capacitor:' || document.readyState === 'loading') return false;
          (window.__structorizerOpen ??= []).push(\(json));
          window.dispatchEvent(new Event('structorizer:open'));
          return true;
        })()
        """
        controller?.webView?.evaluateJavaScript(script) { [weak self] result, _ in
            guard result as? Bool != true, attempts > 0 else { return }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { self?.send(json, attempts: attempts - 1) }
        }
    }

    private func remember(_ url: URL) -> String {
        if let known = places.first(where: { $0.value == url }) { return known.key }
        let token = UUID().uuidString
        places[token] = url
        return token
    }

    // MARK: page -> files

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame,
              let body = message.body as? [String: Any],
              let name = body["name"] as? String,
              let data = (body["base64"] as? String).flatMap({ Data(base64Encoded: $0) }) else {
            return replyHandler(nil, "Invalid save request")
        }
        if let token = body["token"] as? String, let url = places[token] {
            do {
                try write(data, to: url)
                replyHandler(["name": url.lastPathComponent, "token": token], nil)
            } catch {
                replyHandler(nil, error.localizedDescription)
            }
            return
        }
        guard pendingReply == nil, let controller = controller else { return replyHandler(nil, "Another file is being saved") }
        do {
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let copy = folder.appendingPathComponent((name as NSString).lastPathComponent)
            try data.write(to: copy)
            let picker = UIDocumentPickerViewController(forExporting: [copy], asCopy: true)
            picker.delegate = self
            pendingReply = replyHandler
            controller.present(picker, animated: true)
        } catch {
            replyHandler(nil, error.localizedDescription)
        }
    }

    private func write(_ data: Data, to url: URL) throws {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        var coordination: NSError?
        var failure: Error?
        NSFileCoordinator().coordinate(writingItemAt: url, options: .forReplacing, error: &coordination) { target in
            do { try data.write(to: target) } catch { failure = error }
        }
        if let error = failure ?? coordination { throw error }
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        let reply = urls.first.map { ["name": $0.lastPathComponent, "token": remember($0)] }
        pendingReply?(reply ?? NSNull(), nil)
        pendingReply = nil
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        pendingReply?(NSNull(), nil)
        pendingReply = nil
    }
}
