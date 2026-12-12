// Pasted/dropped images for the composer.
//
// Why Ctrl+V is a key of our own: when the clipboard holds an image,
// WezTerm/herdr have no text to bracketed-paste, so Cmd+V reaches the app
// as nothing at all. The app therefore reads the host clipboard itself
// (OpenTUI's native clipboard service, with pbcopy-style fallbacks in
// clipboard.ts) and stages the image as an attachment chip. A dragged
// file arrives as bracketed-paste text holding its path, which the
// composer recognises here instead of inserting as text.

export const ATTACH_MAX_BYTES = 10 * 1024 * 1024
export const ATTACH_MAX_COUNT = 4
export const ATTACH_MIMES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const

export interface Attachment {
  id: string
  filename: string
  mime: string
  bytes: number
  /** Base64 payload sent to the bridge; also the chip thumbnail source. */
  dataBase64: string
}

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
}

export function mimeFromName(name: string): string | null {
  const ext = name.split(".").pop()?.toLowerCase() ?? ""
  return MIME_BY_EXT[ext] ?? null
}

export function isAttachMime(mime: string | undefined | null): mime is (typeof ATTACH_MIMES)[number] {
  return !!mime && (ATTACH_MIMES as readonly string[]).includes(mime)
}

let counter = 0

/** Stage raw image bytes as an attachment, or throw a user-facing reason. */
export function attachmentFromBytes(bytes: Uint8Array, mime: string, filename?: string): Attachment {
  if (!isAttachMime(mime)) throw new Error(`Unsupported image type ${mime || "(unknown)"}; use PNG, JPEG, GIF or WebP`)
  if (!bytes.length) throw new Error("That image is empty")
  if (bytes.length > ATTACH_MAX_BYTES) {
    throw new Error(`Image is ${(bytes.length / (1024 * 1024)).toFixed(1)} MB; the limit is 10 MB per image`)
  }
  const ext = mime.split("/")[1]!.replace("jpeg", "jpg")
  return {
    id: `att${Date.now()}-${++counter}`,
    filename: filename?.trim() || `pasted-image.${ext}`,
    mime,
    bytes: bytes.length,
    dataBase64: Buffer.from(bytes).toString("base64"),
  }
}

export interface PasteKey {
  name: string
  ctrl: boolean
  shift?: boolean
  super?: boolean
  meta?: boolean
}

/** Ctrl+V, or Cmd+V when the terminal reports the Super key. */
export function isPasteImageKey(key: PasteKey): boolean {
  return key.name === "v" && ((key.ctrl && !key.shift) || key.super === true)
}

/**
 * A dragged image file arrives as pasted text: a bare path, a quoted
 * path, a shell-escaped path (WezTerm escapes spaces), or a file:// URL.
 * Returns the filesystem path when the whole paste is one image path,
 * else null so ordinary text pastes stay text.
 */
export function imagePathFromPaste(text: string): string | null {
  let s = text.trim()
  if (!s || s.includes("\n")) return null
  if (s.startsWith("file://")) {
    try {
      s = decodeURIComponent(new URL(s).pathname)
    } catch {
      return null
    }
  } else if (/^'.*'$/.test(s) || /^".*"$/.test(s)) {
    s = s.slice(1, -1)
  } else {
    // Shell-escaped drag paths: \/Users/me/My\ Shot.png
    s = s.replace(/\\(.)/g, "$1")
  }
  if (!s.startsWith("/") && !s.startsWith("~/")) return null
  return mimeFromName(s) ? s : null
}
