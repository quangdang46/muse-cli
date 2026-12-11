import { describe, expect, test } from "bun:test"
import { copyOnSelectEnabled, copyText, isCopyKey, isRemoteSession, spawnClipboardCommand } from "../src/clipboard"

describe("clipboard helpers", () => {
  test("copy-on-select defaults on and honours the opt-out env", () => {
    expect(copyOnSelectEnabled({})).toBe(true)
    expect(copyOnSelectEnabled({ MUSE_CLI_COPY_ON_SELECT: "1" })).toBe(true)
    for (const off of ["0", "false", "off", "no", " OFF "]) {
      expect(copyOnSelectEnabled({ MUSE_CLI_COPY_ON_SELECT: off })).toBe(false)
    }
  })

  test("copy keys are Ctrl+Shift+C and Cmd+C, not plain Ctrl+C", () => {
    expect(isCopyKey({ name: "c", ctrl: true, shift: true })).toBe(true)
    expect(isCopyKey({ name: "c", ctrl: false, shift: false, super: true })).toBe(true)
    expect(isCopyKey({ name: "c", ctrl: true, shift: false })).toBe(false)
    expect(isCopyKey({ name: "v", ctrl: true, shift: true })).toBe(false)
  })

  test("remote sessions are detected from SSH markers", () => {
    expect(isRemoteSession({})).toBe(false)
    expect(isRemoteSession({ SSH_CONNECTION: "x" })).toBe(true)
    expect(isRemoteSession({ MOSH_CONNECTION: "x" })).toBe(true)
  })

  test("spawnClipboardCommand reports exit status", async () => {
    expect(await spawnClipboardCommand("/bin/cat", [], "hello")).toBe(true)
    expect(await spawnClipboardCommand("/bin/false", [], "hello")).toBe(false)
    expect(await spawnClipboardCommand("/nonexistent/pbcopy", [], "hello")).toBe(false)
  })

  test("copyText falls back to pbcopy on a local Mac when OSC 52 fails", async () => {
    const renderer = { copyToClipboardOSC52: () => false, capabilities: null } as any
    let pbcopyText = ""
    const ok = await copyText(renderer, "xin chào", {
      platform: "darwin",
      env: {},
      pbcopy: async (t) => {
        pbcopyText = t
        return true
      },
    })
    expect(ok).toBe(true)
    expect(pbcopyText).toBe("xin chào")
  })

  test("copyText skips pbcopy over SSH and reports total failure", async () => {
    const renderer = { copyToClipboardOSC52: () => false, capabilities: null } as any
    let called = false
    const ok = await copyText(renderer, "text", {
      platform: "darwin",
      env: { SSH_CONNECTION: "x" },
      pbcopy: async () => {
        called = true
        return true
      },
    })
    expect(called).toBe(false)
    expect(ok).toBe(false)
    expect(await copyText(renderer, "")).toBe(false)
  })
})
