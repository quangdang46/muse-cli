import { spawn } from "node:child_process"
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
