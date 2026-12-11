import { createCliRenderer } from "@opentui/core"
import { createRoot } from "@opentui/react"
import { App } from "./app"
import { Bridge, logPath, spawnPythonBridge, type Transport } from "./bridge"
import { AppContext } from "./context"
import { Controller } from "./controller"
import { redirectStderrToLog } from "./stderr-log"
import { Store } from "./store"
import { theme } from "./theme"

const demo = process.env.MUSE_CLI_DEMO === "1"

let transport: Transport
if (process.env.MUSE_CLI_TUI_FAKE === "1") {
  const { createFakeTransport } = await import("../test/fake")
  transport = createFakeTransport()
} else {
  transport = spawnPythonBridge(demo)
}

const bridge = new Bridge(transport)
const store = new Store()
const ctl = new Controller(bridge, store)

let exitCode = 0
// Warnings must land in tui.log, not paint over the UI (the launcher
// inherits stderr). Restored on destroy so post-exit errors stay visible.
const restoreStderr = redirectStderrToLog(logPath())
const renderer = await createCliRenderer({
  exitOnCtrlC: false,
  backgroundColor: theme.bg,
  useMouse: true,
  selectionBg: "#2F4B7C",
  selectionFg: "#FFFFFF",
  targetFps: 60,
  onDestroy: () => {
    restoreStderr()
    bridge.close()
    setTimeout(() => process.exit(exitCode), 30)
  },
})
// One resize subscription is shared via DimsContext, but overlays and
// selection handlers legitimately add more; the default cap of 10 is low
// for a full-screen app and its warning used to paint over the UI.
renderer.setMaxListeners(64)
renderer.setTerminalTitle("muse")

const latest = process.env.MUSE_CLI_UPDATE_AVAILABLE

ctl.onQuit = () => {
  if (renderer.isDestroyed) return
  // An empty title hands the tab name back to the shell.
  renderer.setTerminalTitle("")
  renderer.destroy()
}

createRoot(renderer).render(
  <AppContext.Provider value={{ ctl, store }}>
    {latest ? (
      <box width="100%" height="100%" flexDirection="column" backgroundColor={theme.bg}>
        <box flexGrow={1} minHeight={0}>
          <App />
        </box>
        <text fg={theme.yellow} flexShrink={0} width="100%" wrapMode="word">
          {`Update ${latest} available · run muse-cli update after quitting`}
        </text>
      </box>
    ) : <App />}
  </AppContext.Provider>,
)

void ctl.boot()
