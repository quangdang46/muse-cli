import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { redirectStderrToLog } from "../src/stderr-log"

describe("redirectStderrToLog", () => {
  test("stderr writes land in the log file, restore brings them back", () => {
    const path = join(mkdtempSync(join(tmpdir(), "muse-tui-")), "tui.log")
    const restore = redirectStderrToLog(path)
    try {
      process.stderr.write("leak detected. 11 resize listeners\n")
      console.error("stray warning")
    } finally {
      restore()
    }
    const log = readFileSync(path, "utf8")
    expect(log).toContain("leak detected")
    expect(log).toContain("stray warning")
  })
})
