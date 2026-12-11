// Which terminal-graphics protocol to ask OpenTUI's <image> for.
//
// OpenTUI 0.9 renders images itself (kitty graphics, sixel, or Unicode
// quadrant blocks) and probes the terminal, so "auto" is right almost
// everywhere. The exceptions this module exists for:
//
// - WezTerm (the user's terminal) speaks kitty graphics, iTerm2 OSC 1337
//   and sixel; OpenTUI has no OSC 1337 path, so kitty is the one to use.
//   Direct WezTerm is named explicitly so a failed probe still gets kitty.
// - herdr (the multiplexer the user runs inside WezTerm) only passes
//   kitty graphics through, and only when its experimental renderer is
//   enabled ([experimental] kitty_graphics = true in herdr's config);
//   by default it drops graphics escapes, so forcing kitty there would
//   make images vanish. Inside herdr we use blocks — always visible —
//   unless the environment says kitty was enabled on purpose
//   (PI_FORCE_IMAGE_PROTOCOL=kitty, which herdr sets for panes when its
//   kitty renderer is on, or our own override below).
// - tmux: OpenTUI's auto already picks blocks (passthrough needs
//   allow-passthrough and misplaces kitty images), named here for clarity.
// - iTerm2: no kitty graphics; its sixel sizing is unreliable, so blocks
//   unless overridden.
//
// Override with MUSE_CLI_IMAGE_PROTOCOL=auto|kitty|sixel|blocks|off.
// "off" keeps the old file-chip-only transcript.

export type ImageProtocolChoice = "auto" | "kitty" | "sixel" | "blocks" | "off"

export interface ImageProtocolDecision {
  protocol: ImageProtocolChoice
  terminal: string
  multiplexer: "herdr" | "tmux" | "none"
  note: string
}

type Env = Record<string, string | undefined>

const CHOICES = new Set(["auto", "kitty", "sixel", "blocks", "off", "none"])

export function detectImageProtocol(env: Env = process.env): ImageProtocolDecision {
  const herdr = env.HERDR_ENV === "1" || !!env.HERDR_PANE_ID || !!env.HERDR_SESSION
  const multiplexer = herdr ? "herdr" : env.TMUX ? "tmux" : "none"
  const program = env.TERM_PROGRAM ?? ""
  const terminal =
    program === "WezTerm" || env.WEZTERM_PANE ? "WezTerm"
    : env.KITTY_WINDOW_ID || program === "kitty" || env.TERM === "xterm-kitty" ? "kitty"
    : program === "ghostty" || env.GHOSTTY_RESOURCES_DIR ? "Ghostty"
    : program === "iTerm.app" || env.ITERM_SESSION_ID ? "iTerm2"
    : program || env.TERM || "unknown"

  const override = (env.MUSE_CLI_IMAGE_PROTOCOL ?? "").toLowerCase()
  if (CHOICES.has(override)) {
    return {
      protocol: override === "none" ? "off" : (override as ImageProtocolChoice),
      terminal, multiplexer,
      note: `MUSE_CLI_IMAGE_PROTOCOL=${override}`,
    }
  }
  if ((env.PI_FORCE_IMAGE_PROTOCOL ?? "").toLowerCase() === "kitty") {
    return { protocol: "kitty", terminal, multiplexer, note: "PI_FORCE_IMAGE_PROTOCOL=kitty" }
  }
  if (herdr) {
    return {
      protocol: "blocks", terminal, multiplexer,
      note: "herdr drops graphics escapes unless [experimental] kitty_graphics=true; blocks always show. Enable it and set MUSE_CLI_IMAGE_PROTOCOL=kitty for real pixels",
    }
  }
  if (multiplexer === "tmux") {
    return { protocol: "blocks", terminal, multiplexer, note: "tmux: blocks (kitty passthrough misplaces images)" }
  }
  if (terminal === "WezTerm" || terminal === "kitty" || terminal === "Ghostty") {
    return { protocol: "kitty", terminal, multiplexer, note: `${terminal} speaks kitty graphics` }
  }
  if (terminal === "iTerm2") {
    return { protocol: "blocks", terminal, multiplexer, note: "iTerm2 has no kitty graphics and unreliable sixel sizing; blocks (override with MUSE_CLI_IMAGE_PROTOCOL=sixel)" }
  }
  return { protocol: "auto", terminal, multiplexer, note: "OpenTUI probes kitty, then sixel, then blocks" }
}

const IMAGE_EXT = /\.(png|jpe?g|webp|gif)(\?|$)/i

export function isImageFile(f: { kind?: string; mime?: string; path: string }): boolean {
  if (f.mime) return f.mime.startsWith("image/")
  if (f.kind) return f.kind.replace(/s$/, "") === "image"
  return IMAGE_EXT.test(f.path)
}

/** Preview box in terminal cells; <image fit="fit"> letterboxes inside it. */
export const IMAGE_PREVIEW_CELLS = { width: 56, height: 16 } as const

export function base64ToBytes(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
}
