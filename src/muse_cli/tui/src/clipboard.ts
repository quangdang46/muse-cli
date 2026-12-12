import { spawn } from "node:child_process"
import { ATTACH_MAX_BYTES, ATTACH_MIMES, attachmentFromBytes, type Attachment } from "./attach"
import {
  createClipboard,
  createHostClipboard,
  createRendererClipboardAdapter,
  type CliRenderer,
  type ClipboardService,
} from "@opentui/core"

// Copying used to be OSC 52 only. That is unacknowledged, and a multiplexer
// (herdr/tmux) or terminal setting can silently drop it, which looked like
// "copy doesn't work". Now a local session also writes the host clipboard
// through OpenTUI's native service, and macOS additionally goes through
// pbcopy, so at least one path lands even if OSC 52 is swallowed. Over SSH
// the host clipboard belongs to the remote machine, so only OSC 52 is used.
const services = new WeakMap<CliRenderer, ClipboardService>()

function serviceFor(renderer: CliRenderer): ClipboardService {
  let service = services.get(renderer)
  if (!service) {
    service = createClipboard({
      host: createHostClipboard({ timeoutMs: 1500 }),
      terminal: createRendererClipboardAdapter(renderer),
    })
    services.set(renderer, service)
  }
  return service
}

export function isRemoteSession(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY || env.MOSH_CONNECTION)
}

/** Copy-on-select is on unless MUSE_CLI_COPY_ON_SELECT=0/false/off/no. */
export function copyOnSelectEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.MUSE_CLI_COPY_ON_SELECT?.trim().toLowerCase()
  return value === undefined || !["0", "false", "off", "no"].includes(value)
}

export interface CopyKey {
  name: string
  ctrl: boolean
  shift: boolean
  super?: boolean
}

/** Ctrl+Shift+C, or Cmd+C when the terminal reports the Super key. */
export function isCopyKey(key: CopyKey): boolean {
  return key.name === "c" && ((key.ctrl && key.shift) || key.super === true)
}

/** Pipe text to a clipboard command (pbcopy); true when it exits cleanly. */
export function spawnClipboardCommand(command: string, args: string[], text: string): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false
    const finish = (ok: boolean) => {
      if (!done) {
        done = true
        resolve(ok)
      }
    }
    try {
      const child = spawn(command, args, { stdio: ["pipe", "ignore", "ignore"] })
      const timer = setTimeout(() => {
        child.kill()
        finish(false)
      }, 2000)
      child.on("error", () => {
        clearTimeout(timer)
        finish(false)
      })
      child.on("close", (code) => {
        clearTimeout(timer)
        finish(code === 0)
      })
      child.stdin.on("error", () => {})
      child.stdin.end(text)
    } catch {
      finish(false)
    }
  })
}

export interface CopyDeps {
  platform?: string
  env?: NodeJS.ProcessEnv
  pbcopy?: (text: string) => Promise<boolean>
}

/**
 * Copy text to every clipboard that can take it: the host clipboard (local
 * sessions) and the terminal via OSC 52, plus pbcopy on a local Mac.
 * True when at least one path accepted the text. OSC 52 is never
 * acknowledged, so "attempted" counts, as before.
 */
export async function copyText(renderer: CliRenderer, text: string, deps: CopyDeps = {}): Promise<boolean> {
  if (!text) return false
  const env = deps.env ?? process.env
  const platform = deps.platform ?? process.platform
  const jobs: Promise<boolean>[] = [
    (async () => {
      try {
        const result = await serviceFor(renderer).writeText(text, { destination: "all-available" })
        return result.host.status === "written" || result.terminal.status === "attempted"
      } catch {
        // Older renderer doubles in tests may only implement OSC 52.
        try {
          return renderer.copyToClipboardOSC52(text)
        } catch {
          return false
        }
      }
    })(),
  ]
  if (platform === "darwin" && !isRemoteSession(env)) {
    jobs.push((deps.pbcopy ?? ((t: string) => spawnClipboardCommand("/usr/bin/pbcopy", [], t)))(text).catch(() => false))
  }
  const results = await Promise.all(jobs)
  return results.some(Boolean)
}

/** Capture a command's stdout as bytes (xclip/wl-paste image reads). */
export function spawnCapture(command: string, args: string[], maxBytes = ATTACH_MAX_BYTES + 1): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    let done = false
    const chunks: Buffer[] = []
    let total = 0
    const finish = (out: Uint8Array | null) => {
      if (!done) {
        done = true
        resolve(out)
      }
    }
    try {
      const child = spawn(command, args, { stdio: ["ignore", "pipe", "ignore"] })
      const timer = setTimeout(() => {
        child.kill()
        finish(null)
      }, 5000)
      child.on("error", () => {
        clearTimeout(timer)
        finish(null)
      })
      child.stdout.on("data", (chunk: Buffer) => {
        total += chunk.length
        if (total > maxBytes) {
          clearTimeout(timer)
          child.kill()
          finish(new Uint8Array(total)) // oversize marker; validation reports it
          return
        }
        chunks.push(chunk)
      })
      child.on("close", (code) => {
        clearTimeout(timer)
        finish(code === 0 && total ? new Uint8Array(Buffer.concat(chunks)) : null)
      })
    } catch {
      finish(null)
    }
  })
}

export interface ReadImageDeps {
  platform?: string
  env?: NodeJS.ProcessEnv
  /** Host-clipboard read override for tests; null means "no image there". */
  hostRead?: () => Promise<{ mime: string; bytes: Uint8Array } | null>
  capture?: (command: string, args: string[]) => Promise<Uint8Array | null>
}

/**
 * Read an image off the system clipboard, or null when there is none.
 * OpenTUI's native host clipboard is the main path (macOS screenshot
 * clipboard included); Linux falls back to wl-paste/xclip, and macOS to
 * osascript writing the PNG pasteboard flavour to a temp file when the
 * native read is unsupported. Over SSH the clipboard is the remote
 * machine's, so nothing is read.
 */
export async function readClipboardImage(renderer: CliRenderer, deps: ReadImageDeps = {}): Promise<Attachment | null> {
  const env = deps.env ?? process.env
  const platform = deps.platform ?? process.platform
  if (isRemoteSession(env)) return null
  const capture = deps.capture ?? spawnCapture
  if (deps.hostRead) {
    const got = await deps.hostRead().catch(() => null)
    return got ? attachmentFromBytes(got.bytes, got.mime) : null
  }
  try {
    const result = await serviceFor(renderer).read({ preferredTypes: [...ATTACH_MIMES] })
    if (result.status === "read") {
      return attachmentFromBytes(result.representation.bytes, result.representation.mimeType)
    }
    if (result.status === "empty") return null
    if (result.status === "limit-exceeded") {
      throw new Error("Clipboard image is over the 10 MB limit")
    }
  } catch (e) {
    if (e instanceof Error && /10 MB|Unsupported|empty/.test(e.message)) throw e
    // Unsupported native read: fall through to the platform tools.
  }
  if (platform === "darwin") {
    const { tmpdir } = await import("node:os")
    const { join } = await import("node:path")
    const { readFile, rm } = await import("node:fs/promises")
    const file = join(tmpdir(), `muse-paste-${process.pid}-${Date.now()}.png`)
    const script = [
      `set pngData to the clipboard as «class PNGf»`,
      `set f to open for access POSIX file ${JSON.stringify(file)} with write permission`,
      `write pngData to f`,
      `close access f`,
    ].join("\n")
    const ran = await capture("/usr/bin/osascript", ["-e", script])
    if (ran === null) {
      // osascript prints nothing on success; spawnCapture needs output,
      // so probe the file either way before giving up.
    }
    try {
      const bytes = new Uint8Array(await readFile(file))
      return attachmentFromBytes(bytes, "image/png")
    } catch {
      return null
    } finally {
      await rm(file, { force: true }).catch(() => {})
    }
  }
  if (platform === "linux") {
    const wayland = await capture("wl-paste", ["--type", "image/png"])
    if (wayland) return attachmentFromBytes(wayland, "image/png")
    const x11 = await capture("xclip", ["-selection", "clipboard", "-t", "image/png", "-o"])
    if (x11) return attachmentFromBytes(x11, "image/png")
  }
  return null
}
