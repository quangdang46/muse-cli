import { appendFileSync } from "node:fs"

// The launcher inherits stderr, so a runtime warning (Bun's MaxListeners
// leak warning, a stray console.error) paints straight over the full-screen
// UI. Once the renderer owns the terminal, stderr belongs in tui.log —
// the same file the bridge's stderr already goes to. Returns a restore fn.
export function redirectStderrToLog(path: string): () => void {
  const write = (chunk: unknown) => {
    try {
      appendFileSync(path, typeof chunk === "string" ? chunk : String(chunk))
    } catch { /* log unwritable: still never paint over the UI */ }
  }
  const original = process.stderr.write.bind(process.stderr)
  process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => {
    write(chunk)
    const cb = rest.find((a) => typeof a === "function") as ((err?: Error) => void) | undefined
    cb?.()
    return true
  }) as typeof process.stderr.write
  // Bun's console.* writes natively, bypassing process.stderr.write.
  const levels = ["log", "info", "warn", "error", "debug"] as const
  const originals = levels.map((level) => console[level])
  for (const level of levels) {
    console[level] = (...args: unknown[]) => {
      write(args.map((a) => (a instanceof Error ? a.stack ?? a.message : String(a))).join(" ") + "\n")
    }
  }
  return () => {
    process.stderr.write = original as typeof process.stderr.write
    levels.forEach((level, i) => { console[level] = originals[i]! })
  }
}
