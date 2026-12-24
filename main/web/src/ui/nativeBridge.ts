// SPDX-License-Identifier: GPL-3.0-or-later
// Contact with the native wrappers (main/desktop, main/ios). In a browser nothing here does anything.
//   Opening: the wrapper pushes files into window.__structorizerOpen and fires "structorizer:open".
//   Saving:  WKWebView cannot save blob downloads, so the iPad wrapper provides the message handler
//            "structorizerSave" ({name, base64, token?} -> {name, token?}, or null when cancelled).

interface NativeFile { name: string; base64: string; token?: string }
export interface NativeSaved { name: string; token?: string }
type SaveHandler = { postMessage(m: NativeFile): Promise<NativeSaved | null> };
type NativeWindow = Window & {
  __structorizerOpen?: NativeFile[];
  webkit?: { messageHandlers?: { structorizerSave?: SaveHandler } };
};

const win = () => window as NativeWindow;
const saver = () => win().webkit?.messageHandlers?.structorizerSave;

/** The place a file came from, so that saving writes it back there ("open in place"). */
const tokens = new WeakMap<object, string>();

export const hasNativeSave = (): boolean => !!saver();

/** The document `key` was read from `file`. */
export function adoptNativeFile(key: object, file: File): void {
  const token = tokens.get(file);
  if (token) tokens.set(key, token); else tokens.delete(key);
}

function takeFiles(): File[] {
  return (win().__structorizerOpen?.splice(0) ?? []).map(({ name, base64, token }) => {
    const file = new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], name);
    if (token) tokens.set(file, token);
    return file;
  });
}

/** Calls `open` with the files waiting already and with all later ones. */
export function bindNativeFiles(open: (files: File[]) => void): () => void {
  const take = () => { const files = takeFiles(); if (files.length) open(files); };
  take();
  window.addEventListener('structorizer:open', take);
  return () => window.removeEventListener('structorizer:open', take);
}

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  // in parts: String.fromCharCode takes only a limited number of arguments
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Saves through the wrapper: into the original file of `key`, or where the user chooses. */
export async function nativeSave(blob: Blob, name: string, key?: object, saveAs = false): Promise<NativeSaved | null> {
  const token = key && !saveAs ? tokens.get(key) : undefined;
  const saved = await saver()!.postMessage({ name, base64: await toBase64(blob), ...(token ? { token } : {}) });
  if (key && saved?.token) tokens.set(key, saved.token);
  return saved;
}
