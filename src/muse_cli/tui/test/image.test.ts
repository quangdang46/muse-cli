import { describe, expect, test } from "bun:test"
import { base64ToBytes, detectImageProtocol, isImageFile, previewCells } from "../src/terminal-image"

describe("detectImageProtocol", () => {
  test("WezTerm direct gets kitty graphics", () => {
    const d = detectImageProtocol({ TERM_PROGRAM: "WezTerm", WEZTERM_PANE: "3" })
    expect(d.protocol).toBe("kitty")
    expect(d.terminal).toBe("WezTerm")
    expect(d.multiplexer).toBe("none")
  })

  test("herdr inside WezTerm falls back to blocks by default", () => {
    const d = detectImageProtocol({ TERM_PROGRAM: "WezTerm", HERDR_ENV: "1" })
    expect(d.protocol).toBe("blocks")
    expect(d.multiplexer).toBe("herdr")
    expect(d.note).toContain("kitty_graphics")
  })

  test("herdr with kitty explicitly enabled gets kitty", () => {
    expect(detectImageProtocol({ HERDR_ENV: "1", PI_FORCE_IMAGE_PROTOCOL: "kitty" }).protocol).toBe("kitty")
    expect(detectImageProtocol({ HERDR_ENV: "1", MUSE_CLI_IMAGE_PROTOCOL: "kitty" }).protocol).toBe("kitty")
  })

  test("override wins everywhere, off disables", () => {
    expect(detectImageProtocol({ TERM_PROGRAM: "WezTerm", MUSE_CLI_IMAGE_PROTOCOL: "off" }).protocol).toBe("off")
    expect(detectImageProtocol({ MUSE_CLI_IMAGE_PROTOCOL: "sixel" }).protocol).toBe("sixel")
    expect(detectImageProtocol({ MUSE_CLI_IMAGE_PROTOCOL: "bogus", TERM_PROGRAM: "WezTerm" }).protocol).toBe("kitty")
  })

  test("kitty and Ghostty get kitty; iTerm2 and tmux get blocks; unknown is auto", () => {
    expect(detectImageProtocol({ KITTY_WINDOW_ID: "1" }).protocol).toBe("kitty")
    expect(detectImageProtocol({ TERM_PROGRAM: "ghostty" }).protocol).toBe("kitty")
    expect(detectImageProtocol({ TERM_PROGRAM: "iTerm.app" }).protocol).toBe("blocks")
    expect(detectImageProtocol({ TERM_PROGRAM: "WezTerm", TMUX: "/tmp/tmux" }).protocol).toBe("blocks")
    expect(detectImageProtocol({ TERM: "xterm-256color" }).protocol).toBe("auto")
  })
})

describe("isImageFile", () => {
  test("mime, kind and extension", () => {
    expect(isImageFile({ path: "sandbox://a/b", mime: "image/png" })).toBe(true)
    expect(isImageFile({ path: "sandbox://a/b", mime: "application/pdf" })).toBe(false)
    expect(isImageFile({ path: "sandbox://a/b", kind: "images" })).toBe(true)
    expect(isImageFile({ path: "sandbox://a/photo.JPG" })).toBe(true)
    expect(isImageFile({ path: "sandbox://a/notes.md" })).toBe(false)
  })
})

test("base64ToBytes round-trips PNG magic", () => {
  const bytes = base64ToBytes("iVBORw0KGgo=")
  expect([...bytes]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
})

describe("previewCells", () => {
  test("16:9 image fills the pane width at true aspect (cell = 1:2)", () => {
    // 96 cols * 0.5 cell-width / 27 rows ≈ 1.78 aspect, undistorted.
    expect(previewCells(120, 1920, 1080)).toEqual({ width: 96, height: 27 })
    expect(previewCells(72, 1920, 1080)).toEqual({ width: 72, height: 20 })
  })

  test("portrait image is height-capped and narrows instead of distorting", () => {
    expect(previewCells(120, 720, 1280)).toEqual({ width: 34, height: 30 })
  })

  test("square and unknown sizes stay bounded", () => {
    expect(previewCells(120, 800, 800)).toEqual({ width: 60, height: 30 })
    expect(previewCells(120)).toEqual({ width: 72, height: 20 })
    expect(previewCells(40, 1920, 1080).width).toBe(40)
  })
})
