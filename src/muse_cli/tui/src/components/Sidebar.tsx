import { TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { useEffect, useRef, useState } from "react"
import { accountActivity, accountStatusCompact, accountStatusLabel, accountsStatusSummary, isWorkingKind } from "../account-status"
import { useApp, useDims, useNow, useS, useTick } from "../context"
import { ago, truncate, truncateTitle, usageBadge, usageLevel, usageSummary, width } from "../format"
import { mix, theme } from "../theme"
import { Kbd, spinner } from "./common"

export const SIDEBAR_WIDTH = 32

export function Sidebar({ width: columns = SIDEBAR_WIDTH, picker = false }: { width?: number; picker?: boolean }) {
  const { ctl } = useApp()
  const accounts = useS((s) => s.accounts)
  const activeAccountId = useS((s) => s.activeAccountId)
  const sessions = useS((s) => s.sessions)
  const chat = useS((s) => s.chat)
  const view = useS((s) => s.view)
  const focus = useS((s) => s.focus)
  const index = useS((s) => s.sidebarIndex)
  const accountIndex = useS((s) => s.sidebarAccountIndex)
  const version = useS((s) => s.version)
  const bridgePath = useS((s) => s.bridgePath)
  const [hoverAction, setHoverAction] = useState<string | null>(null)
  const syncBusy = useS((st) => st.syncBusy)
  // Working durations tick here only — the rest of the app does not
  // re-render for a sidebar clock. The blink tick runs only while some
  // account is actually working.
  const now = useNow(15_000)
  const anyWorking = accounts.some((a) => isWorkingKind(accountActivity(a)))
  const blink = useTick(700, anyWorking)
  const loading = sessions.status === "loading" && !sessions.data
  const tick = useTick(80, loading)
  const scroll = useRef<ScrollBoxRenderable>(null)
  const focused = focus === "sidebar"
  const dims = useDims()
  // Short terminals: the status lines stay, the hint/version footer go,
  // so the chat list keeps its rows.
  const short = dims.height > 0 && dims.height <= 28
  const list = sessions.data ?? []
  const contentWidth = columns - (picker ? 2 : 1)
  const rows = list.map((s) => {
    const main = !s.is_thread && !s.session_id
    const title = main ? "Main chat" : s.title || "Untitled chat"
    const unread = s.unread > 99 ? "99+" : s.unread > 0 ? String(s.unread) : ""
    const activity = picker ? ago(s.updated_at_ms, now) : ""
    const group = picker || main ? "" : s.pinned ? "PINNED" : now - s.updated_at_ms < 7 * 86_400_000 ? "PAST 7 DAYS" : "EARLIER"
    return { s, main, title, unread, activity, group }
  })
  const dateLabel = "Active"
  const dateWidth = Math.max(dateLabel.length, ...rows.map(({ activity }) => width(activity)))
  const unreadLabel = "Unread"
  const unreadWidth = unreadLabel.length
  const metadataGap = picker ? 3 : 0
  const titleInset = picker ? 4 : 3
  // Fleet summary under Accounts; when the full counts don't fit, the
  // idle/connecting tail drops instead of truncating mid-count.
  const fleetFull = accountsStatusSummary(accounts)
  const fleetAvail = Math.max(6, contentWidth - titleInset - 1)
  const fleetSummary = width(fleetFull) <= fleetAvail ? fleetFull
    : accountsStatusSummary(accounts, { short: true }) || fleetFull
  const titleWidths = rows.map(({ unread }) => contentWidth - titleInset - (picker ? 3 + unreadWidth + metadataGap + dateWidth : unread ? 4 + width(unread) : 2))
  const titles = rows.map(({ title }, i) => truncate(title, titleWidths[i]!))
  const labels = new Map<string, number>()
  for (const label of titles) labels.set(label, (labels.get(label) ?? 0) + 1)
  useEffect(() => {
    const sb = scroll.current
    if (sb && list[index]) sb.scrollChildIntoView(`side-${index}`)
  }, [index, list.length, focused, columns])

  return (
    <box
      width={columns}
      flexShrink={0}
      flexDirection="column"
      backgroundColor={theme.bg}
      {...(picker ? { paddingX: 1 } : { border: ["right"] as const, borderColor: focused ? theme.metaBlue : theme.divider })}
    >
      {accounts.length > 1 || !picker ? (
        <box flexDirection="column" flexShrink={0} paddingBottom={1} border={["bottom"]} borderColor={theme.divider}>
          <box flexDirection="row" paddingLeft={titleInset} paddingRight={1} paddingTop={1} height={2}>
            <box onMouseDown={() => ctl.openAccountsOverview()}>
              <text fg={theme.text} attributes={TextAttributes.BOLD} selectable={false}>Accounts ›</text>
            </box>
            <box flexGrow={1} />
            <box onMouseDown={() => { if (!syncBusy) void ctl.syncChromeAccounts() }}>
              <text fg={syncBusy ? theme.textFaint : theme.link} selectable={false}>{syncBusy ? "⟳ …" : "⟳ Import"}</text>
            </box>
            <box marginLeft={1} onMouseDown={() => ctl.setOverlay({ kind: "prompt", title: "Add account", placeholder: "Label, e.g. work", initial: "", action: "add_account" })}>
              <text fg={theme.link} selectable={false}>+ Add</text>
            </box>
          </box>
          {fleetSummary ? (
            <box flexDirection="row" height={1} flexShrink={0} paddingLeft={titleInset} paddingRight={1}
              onMouseDown={() => ctl.openAccountsOverview()}>
              <text fg={accounts.some((a) => accountActivity(a) === "approval") ? theme.red
                  : anyWorking ? theme.yellow : theme.textMuted}
                selectable={false} wrapMode="none">
                {truncate(fleetSummary, fleetAvail)}
              </text>
            </box>
          ) : null}
          {accounts.map((a, i) => {
            const on = a.id === activeAccountId
            const selected = focused && accountIndex === i
            const kind = accountActivity(a)
            // Green idle, gently blinking yellow while working, red for
            // approval/offline, steady yellow when sign-in is needed.
            const dot = kind === "idle" ? theme.green
              : isWorkingKind(kind) ? (blink % 2 ? mix(theme.yellow, theme.bg, 0.55) : theme.yellow)
              : kind === "approval" || kind === "offline" ? theme.red
              : kind === "auth" ? theme.yellow : theme.textFaint
            const statusColor = isWorkingKind(kind) ? theme.yellow
              : kind === "approval" || kind === "offline" ? theme.red
              : kind === "auth" ? theme.yellow
              : kind === "idle" ? theme.textMuted : theme.textFaint
            const badges = a.unread ? String(a.unread > 99 ? "99+" : a.unread) : ""
            const usage = usageBadge(a.usage)
            const level = usageLevel(a.usage)
            const usageColor = level === "crit" ? theme.red : level === "warn" ? theme.yellow : theme.textMuted
            const summary = on ? usageSummary(a.usage) : ""
            // Status under the label, unread beside it; a row too narrow
            // for the words falls back to icon + duration.
            const statusAvail = Math.max(6, contentWidth - titleInset - 2)
            const unreadText = a.unread ? `${a.unread > 99 ? "99+" : a.unread} unread` : ""
            const fullStatus = [accountStatusLabel(a, now), unreadText].filter(Boolean).join(" · ")
            const status = width(fullStatus) <= statusAvail ? fullStatus
              : [accountStatusCompact(a, now), a.unread ? String(a.unread > 99 ? "99+" : a.unread) : ""]
                  .filter(Boolean).join(" · ")
            const labelWidth = Math.max(6, contentWidth - titleInset - width(badges) - (badges ? 1 : 0) - width(usage) - (usage ? 1 : 0) - 16)
            const hoveredRemove = hoverAction === `remove:${a.id}`
            const hoveredRename = hoverAction === `rename:${a.id}`
            return (
              <box key={a.id} flexDirection="column" flexShrink={0} backgroundColor={selected ? theme.selection : on ? theme.card : undefined}>
                <box flexDirection="row" height={1} flexShrink={0}
                  {...(picker ? {} : { border: ["left"] as const, borderStyle: "heavy" as const, borderColor: on ? theme.link : theme.bg })}
                  onMouseDown={() => { ctl.store.set({ sidebarAccountIndex: i, focus: "sidebar" }); void ctl.switchAccount(a.id) }}>
                  <text width={titleInset - (picker ? 0 : 1)} flexShrink={0} selectable={false} wrapMode="none">
                    <span fg={selected ? theme.metaBlue : dot}>{selected ? "›" : "●"}</span><span>{picker ? "  " : " "}</span>
                  </text>
                  <text fg={on ? theme.text : theme.textMuted} attributes={on ? TextAttributes.BOLD : 0}
                    selectable={false} wrapMode="none" maxWidth={labelWidth}>
                    {truncate(a.label, labelWidth)}
                  </text>
                  <box flexGrow={1} />
                  {usage ? <text fg={usageColor} attributes={level === "warn" || level === "crit" ? TextAttributes.BOLD : 0} selectable={false} marginRight={1}>{usage}</text> : null}
                  {badges ? <text fg={theme.link} attributes={TextAttributes.BOLD} selectable={false} marginRight={1}>{badges}</text> : null}
                  <text fg={theme.textFaint} selectable={false} marginRight={1}>{`^${i + 1}`}</text>
                  <box flexShrink={0} backgroundColor={hoveredRename || selected ? theme.selection : undefined}
                    onMouseOver={() => setHoverAction(`rename:${a.id}`)}
                    onMouseOut={() => setHoverAction((h) => (h === `rename:${a.id}` ? null : h))}
                    onMouseDown={(e) => {
                      // Rename this account without switching to it first.
                      e.stopPropagation()
                      ctl.store.set({ sidebarAccountIndex: i, focus: "sidebar" })
                      ctl.promptRenameAccount(a.id)
                    }}>
                    <text fg={hoveredRename || selected ? theme.link : theme.textMuted}
                      attributes={TextAttributes.BOLD} selectable={false}>{` ✎ `}</text>
                  </box>
                  <box flexShrink={0} backgroundColor={hoveredRemove || selected ? theme.selection : undefined}
                    onMouseOver={() => setHoverAction(`remove:${a.id}`)}
                    onMouseOut={() => setHoverAction((h) => (h === `remove:${a.id}` ? null : h))}
                    onMouseDown={(e) => {
                      // Remove this account without switching to it first.
                      e.stopPropagation()
                      ctl.store.set({ sidebarAccountIndex: i, focus: "sidebar" })
                      ctl.confirmRemoveAccount(a.id)
                    }}>
                    <text fg={hoveredRemove || selected ? theme.red : theme.textMuted}
                      attributes={TextAttributes.BOLD} selectable={false}>{` ✕ `}</text>
                  </box>
                </box>
                <box flexDirection="row" height={1} flexShrink={0} paddingLeft={titleInset + (picker ? 0 : 1)}
                  {...(picker ? {} : { border: ["left"] as const, borderStyle: "heavy" as const, borderColor: on ? theme.link : theme.bg })}
                  onMouseDown={() => { ctl.store.set({ sidebarAccountIndex: i, focus: "sidebar" }); void ctl.switchAccount(a.id) }}>
                  <text fg={statusColor}
                    attributes={kind === "approval" || isWorkingKind(kind) ? TextAttributes.BOLD : 0}
                    selectable={false} wrapMode="none" flexShrink={0}>
                    {truncate(status, statusAvail)}
                  </text>
                  {summary ? (
                    <box flexShrink={1} marginLeft={1}
                      onMouseDown={(e) => { e.stopPropagation(); void ctl.showUsage(a.id) }}>
                      <text fg={theme.textFaint} selectable={false} wrapMode="none">
                        {truncate(`· ${summary}`, Math.max(0, statusAvail - width(status) - 1))}
                      </text>
                    </box>
                  ) : null}
                </box>
              </box>
            )
          })}
          {!short ? (
            <box flexDirection="row" height={1} flexShrink={0} paddingLeft={titleInset + (picker ? 0 : 1)} onMouseDown={() => ctl.openAccountsOverview()}>
              <text fg={theme.textFaint} selectable={false} wrapMode="none">
                {truncate("⟳ import · ✎ rename · ✕ remove", Math.max(6, contentWidth - titleInset - 1))}
              </text>
            </box>
          ) : null}
        </box>
      ) : null}
      <box flexDirection="row" paddingLeft={titleInset} paddingRight={1} paddingTop={1} height={2} flexShrink={0}>
        <text fg={theme.text} attributes={TextAttributes.BOLD} selectable={false}>
          Chats
        </text>
        <box flexGrow={1} />
        <box onMouseDown={() => ctl.setOverlay({ kind: "prompt", title: "New chat", placeholder: "What's it about?", initial: "", action: "new_chat" })}>
          <text fg={theme.link} selectable={false}>
            + New chat
          </text>
        </box>
      </box>
      {loading ? (
        <text fg={theme.textMuted} paddingX={1}>
          {`${spinner(tick)} loading chats`}
        </text>
      ) : null}
      {sessions.status === "error" && !sessions.data ? (
        <text fg={theme.red} paddingX={1} wrapMode="word">
          {sessions.error ?? "Couldn't load chats"}
        </text>
      ) : null}
      {rows.length ? (
        <box flexDirection="row" flexShrink={0} height={2} paddingLeft={titleInset} paddingRight={1} border={["bottom"]} borderColor={theme.divider}>
          {picker ? <text fg={theme.textFaint} flexGrow={1}>Conversation</text> : (
            <box flexGrow={1} onMouseDown={() => ctl.store.set({ sidebarPeek: true, focus: "sidebar" })}>
              <text fg={theme.link} selectable={false}>Browse all ›</text>
            </box>
          )}
          <text fg={theme.textFaint} width={unreadWidth} marginRight={metadataGap}>{unreadLabel}</text>
          {picker ? <text fg={theme.textFaint} width={dateWidth}>{dateLabel.padStart(dateWidth)}</text> : null}
        </box>
      ) : null}
      <scrollbox ref={scroll} flexGrow={1} flexBasis={0} minHeight={0} scrollbarOptions={{ visible: false }}>
        {rows.flatMap(({ s, main, title, unread, activity, group }, i) => {
          const active = view === "chat" && (s.session_id ?? null) === (chat.session_id ?? null)
          const selected = focused && i === index
          const icon = main ? "⌂" : s.pinned ? "★" : " "
          const iconColor = s.pinned ? theme.yellow : theme.textMuted
          const label = titles[i]!
          const titleWidth = titleWidths[i]!
          const titleColor = active || selected || s.unread ? theme.text : focused ? theme.textSoft : theme.textMuted
          const bold = active || selected ? TextAttributes.BOLD : 0
          return [
            group && group !== rows[i - 1]?.group ? (
              <text key={`group-${group}`} fg={theme.textFaint} attributes={TextAttributes.BOLD} marginTop={1} paddingLeft={titleInset} height={1} flexShrink={0} selectable={false}>{group}</text>
            ) : null,
            <box
              key={s.session_id ?? "main"}
              id={`side-${i}`}
              flexDirection="row"
              flexShrink={0}
              height={1}
              backgroundColor={selected ? theme.selection : active ? theme.card : undefined}
              {...(picker ? {} : { border: ["left"] as const, borderStyle: "heavy" as const, borderColor: active ? theme.link : selected ? theme.metaBlue : theme.bg })}
              onMouseDown={() => {
                ctl.store.set({ sidebarIndex: i })
                ctl.openChat({ session_id: s.session_id, title: s.title })
              }}
            >
              <text width={titleInset - (picker ? 0 : 1)} flexShrink={0} selectable={false} wrapMode="none">
                {picker ? <span fg={theme.link}>{active ? "▌" : " "}</span> : null}
                {picker ? <span fg={theme.metaBlue} attributes={TextAttributes.BOLD}>{selected ? "›" : " "}</span> : null}
                <span fg={!picker && selected ? theme.metaBlue : iconColor}>{`${!picker && selected ? "›" : icon} `}</span>
              </text>
              <text fg={titleColor} attributes={bold} selectable={false} wrapMode="none" maxWidth={titleWidth}>
                {label !== title && labels.get(label)! > 1 ? truncateTitle(title, titleWidth, true) : label}
              </text>
              <box flexGrow={1} minWidth={picker ? 2 : unread ? 3 : 1} />
              {picker || unread ? (
                <text fg={theme.link} attributes={TextAttributes.BOLD} width={picker ? unreadWidth : undefined} marginRight={picker ? metadataGap : 1} flexShrink={0} selectable={false}>
                  {picker ? unread.padStart(unreadWidth) : unread}
                </text>
              ) : null}
              {picker ? (
                <text fg={theme.metadata} width={dateWidth} selectable={false} flexShrink={0} marginRight={1}>
                  {activity.padStart(dateWidth + activity.length - width(activity))}
                </text>
              ) : null}
            </box>,
          ]
        })}
      </scrollbox>
      {version && !short ? (
        <box flexShrink={0} paddingLeft={titleInset} paddingRight={1} paddingTop={1} paddingBottom={focused ? 0 : 1} height={focused ? 2 : 3}>
          <text fg={theme.textFaint} selectable={false} wrapMode="none">
            {truncate(`muse-cli ${version}${bridgePath ? ` · ${bridgePath}` : ""}`,
              Math.max(6, contentWidth - titleInset - 1))}
          </text>
        </box>
      ) : null}
      {focused ? (
        <box flexShrink={0} paddingX={2} paddingTop={1} paddingBottom={picker ? 0 : 1} flexDirection="row" gap={2}>
          <Kbd k="↑↓" label="Move" dim />
          <Kbd k="↵" label={accountIndex !== null ? "Switch" : "Open"} dim />
          {accountIndex !== null ? <><Kbd k="x" label="Remove" dim /><Kbd k="r" label="Rename" dim /></> : null}
          <Kbd k="Esc" label="Back" dim />
          {picker ? (
            <>
              <box flexGrow={1} />
              <Kbd k="Ctrl+K" label="Palette" dim />
              <Kbd k="F1" label="Help" dim />
            </>
          ) : null}
        </box>
      ) : null}
    </box>
  )
}
