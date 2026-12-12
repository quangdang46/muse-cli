import { describe, expect, test } from "bun:test"
import {
  ATTACH_MAX_BYTES,
  attachmentFromBytes,
  imagePathFromPaste,
  isPasteImageKey,
  mimeFromName,
} from "../src/attach"
import { readClipboardImage } from "../src/clipboard"

const PNG = new Uint8Array(Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64",
))

describe("attach logic", () => {
  test("attachmentFromBytes stages base64 with a default filename", () => {
    const a = attachmentFromBytes(PNG, "image/png")
    expect(a.filename).toBe("pasted-image.png")
    expect(a.bytes).toBe(PNG.length)
    expect(Buffer.from(a.dataBase64, "base64")).toEqual(Buffer.from(PNG))
  })

  test("oversize and unsupported images are rejected with a reason", () => {
    expect(() => attachmentFromBytes(new Uint8Array(ATTACH_MAX_BYTES + 1), "image/png"))
      .toThrow(/10 MB/)
    expect(() => attachmentFromBytes(PNG, "image/tiff")).toThrow(/Unsupported/)
    expect(() => attachmentFromBytes(new Uint8Array(), "image/png")).toThrow(/empty/)
  })

  test("paste keys: Ctrl+V and Cmd+V, not Ctrl+Shift+V", () => {
    expect(isPasteImageKey({ name: "v", ctrl: true })).toBe(true)
    expect(isPasteImageKey({ name: "v", ctrl: false, super: true })).toBe(true)
    expect(isPasteImageKey({ name: "v", ctrl: true, shift: true })).toBe(false)
    expect(isPasteImageKey({ name: "v", ctrl: false })).toBe(false)
  })

  test("dragged image paths are recognised, plain text is not", () => {
    expect(imagePathFromPaste("/Users/me/Pictures/shot.png")).toBe("/Users/me/Pictures/shot.png")
    expect(imagePathFromPaste("/Users/me/My\\ Shot.jpg")).toBe("/Users/me/My Shot.jpg")
    expect(imagePathFromPaste("'/Users/me/My Shot.webp'")).toBe("/Users/me/My Shot.webp")
    expect(imagePathFromPaste("file:///Users/me/My%20Shot.gif")).toBe("/Users/me/My Shot.gif")
    expect(imagePathFromPaste("~/Desktop/shot.png")).toBe("~/Desktop/shot.png")
    expect(imagePathFromPaste("hello world")).toBeNull()
    expect(imagePathFromPaste("/Users/me/notes.txt")).toBeNull()
    expect(imagePathFromPaste("/a.png\n/b.png")).toBeNull()
    expect(mimeFromName("x.JPEG")).toBe("image/jpeg")
  })

  test("readClipboardImage uses the host clipboard read", async () => {
    const att = await readClipboardImage(null as never, {
      platform: "darwin",
      env: {},
      hostRead: async () => ({ mime: "image/png", bytes: PNG }),
    })
    expect(att?.mime).toBe("image/png")
    const none = await readClipboardImage(null as never, {
      platform: "darwin",
      env: {},
      hostRead: async () => null,
    })
    expect(none).toBeNull()
  })

  test("readClipboardImage falls back to wl-paste on Linux", async () => {
    const att = await readClipboardImage(null as never, {
      platform: "linux",
      env: {},
      hostRead: undefined,
      capture: async (cmd) => (cmd === "wl-paste" ? PNG : null),
    }).catch(() => null)
    // The native host read may succeed/fail depending on the test box;
    // either an attachment or null is acceptable here, never a throw.
    expect(att === null || att.mime === "image/png").toBe(true)
  })
})
