# Installing the muse-cli MCP server in coding agents

`muse-cli mcp` runs an MCP (Model Context Protocol) server over **stdio**:
the coding agent launches it as a subprocess and talks JSON-RPC over its
stdin/stdout. There is no port to open and no API key to paste — the server
uses the muse.ai accounts already registered in muse-cli (see
[MCP.md](MCP.md) for the tool list and semantics).

That lets a coding agent (Claude Code, Codex, Cursor, …) manage your
muse.ai accounts for you: list accounts, read chats, send a message to a
specific account and wait for its reply, and surface approvals — instead of
you switching between accounts in the TUI and relaying messages by hand.

Every client below registers the same server:

- **command:** `muse-cli`
- **args:** `["mcp"]`
- **demo (fake accounts, safe to try first):** args `["mcp", "--demo"]`

## Before you start: PATH

GUI apps (Cursor, VS Code, Windsurf) often do **not** inherit your shell
`PATH`, so a bare `muse-cli` command can fail with "command not found" /
ENOENT even though it works in your terminal. This is the most common MCP
setup failure.

muse-cli installed with `uv tool install` lands in `~/.local/bin` on
macOS/Linux. Check where yours is:

```bash
which muse-cli        # e.g. /Users/you/.local/bin/muse-cli
muse-cli --version    # also prints the install path
```

If a client cannot find the command, replace `muse-cli` in its config with
that absolute path, e.g. `"command": "/Users/you/.local/bin/muse-cli"`.
Terminal-based agents (Claude Code, Codex, Gemini CLI, OpenCode) usually
inherit your shell PATH and work with the bare name.

Also make sure at least one account is signed in first
(`muse-cli accounts list`, or open `muse-cli tui` once and let it
auto-import from your Chrome profiles). The MCP server manages registered
accounts; it does not sign you in.

## Claude Code

```bash
# available in every project (recommended for account management)
claude mcp add --scope user muse-accounts -- muse-cli mcp

# or only in the current project (writes .mcp.json in the repo root)
claude mcp add --scope project muse-accounts -- muse-cli mcp
```

Everything after `--` is the server command, passed through untouched.
Scopes: `local` (default, this project, only you), `project` (`.mcp.json`,
shared via git), `user` (all your projects, only you).

Verify:

```bash
claude mcp list        # muse-accounts should show ✔ Connected
```

Inside a session, `/mcp` lists connected servers and their tools. Then ask
Claude to call the account-listing tool (see "Verify it works" below).

## Codex

```bash
codex mcp add muse-accounts -- muse-cli mcp
codex mcp list
```

That writes to `~/.codex/config.toml`. To edit by hand instead:

```toml
[mcp_servers.muse-accounts]
command = "muse-cli"
args = ["mcp"]
# Optional, for slow first starts / long waits for a reply:
# startup_timeout_sec = 30
# tool_timeout_sec = 600
```

Note the section is `mcp_servers` with an underscore. Inside a Codex
session, `/mcp` shows what connected; `codex mcp get muse-accounts` shows
the saved entry and `codex mcp remove muse-accounts` deletes it. A local
server does not see your shell variables unless you pass `--env KEY=VALUE`
to `codex mcp add` — muse-cli needs none.

## Cursor

Create `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` in a
project (that project only; project wins on a name clash):

```json
{
  "mcpServers": {
    "muse-accounts": {
      "command": "muse-cli",
      "args": ["mcp"]
    }
  }
}
```

Save, restart Cursor, then open **Customize → MCPs** and check
`muse-accounts` is listed and switched on. If it shows an error, it is
almost always PATH — use the absolute path to `muse-cli` (see above).
Cursor's hosted Cloud Agents do not read `~/.cursor/mcp.json`.

## OpenCode

OpenCode differs from most clients: the top-level key is `mcp`, and
`command` is a single array including the arguments. In `opencode.json`
(project root) or `~/.config/opencode/opencode.json` (global):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "muse-accounts": {
      "type": "local",
      "command": ["muse-cli", "mcp"],
      "enabled": true
    }
  }
}
```

Or run `opencode mcp add` and answer the prompts (name `muse-accounts`,
local server, command `muse-cli mcp`). Verify with:

```bash
opencode mcp list      # ✓ muse-accounts connected
opencode mcp debug muse-accounts   # if it does not connect
```

OpenCode prefixes tool names with the server name, so tools appear as
`muse-accounts_<tool>`. A long wait-for-reply may need a bigger
`"timeout"` (milliseconds, default 30000) on the server entry.

## Gemini CLI

```bash
gemini mcp add --scope user muse-accounts muse-cli mcp
gemini mcp list
```

Without `--scope user` the entry lands in the project's
`.muse/settings.json` instead of `~/.gemini/settings.json`. The equivalent
hand-written entry in either `settings.json`:

```json
{
  "mcpServers": {
    "muse-accounts": {
      "command": "muse-cli",
      "args": ["mcp"]
    }
  }
}
```

Inside a session, `/mcp list` shows servers and tools. Note: stdio servers
only connect in a **trusted folder**; in an untrusted folder they show as
Disconnected (`gemini trust` trusts the current folder). Do not add
`--trust` to skip tool-call confirmations for this server unless you have
read the safety section below — it can send messages as you.

## VS Code (GitHub Copilot)

VS Code has two config shapes; the top-level key differs, and mixing them
up is the classic reason a server never appears:

- `.vscode/mcp.json` in a workspace (or the user-profile `mcp.json` via
  **MCP: Open User Configuration**) uses top-level **`servers`**:

  ```json
  {
    "servers": {
      "muse-accounts": {
        "type": "stdio",
        "command": "muse-cli",
        "args": ["mcp"]
      }
    }
  }
  ```

- The portable Copilot format uses top-level **`mcpServers`** in
  `~/.copilot/mcp-config.json` or a workspace-root `.mcp.json` — same entry
  shape as Cursor's above.

Easiest path: Command Palette → **MCP: Add Server** → **Command (stdio)** →
enter `muse-cli mcp`, name it `muse-accounts`, choose Global or Workspace,
and accept the trust prompt. Verify in Copilot Chat (Agent mode) → **Tools**:
the muse-accounts tools should be listed and enabled.

## Windsurf / Devin Desktop

Cascade (legacy agent) reads `~/.codeium/windsurf/mcp_config.json`
(Windows: `%USERPROFILE%\.codeium\windsurf\mcp_config.json`); open it from
the MCPs icon in the Cascade panel → **Configure** rather than guessing the
path, as newer Devin Desktop versions moved MCP config for the Devin Local
agent to the Devin CLI config files (`~/.config/devin/mcp_config.json`,
`devin mcp add`).

```json
{
  "mcpServers": {
    "muse-accounts": {
      "command": "muse-cli",
      "args": ["mcp"]
    }
  }
}
```

Save, refresh the MCP list in Cascade, and check the server shows green.
Windsurf caps total MCP tools (100), so disable servers you do not use.

## Verify it works

A saved config is not proof — make the agent actually call a tool:

> Use the muse-accounts MCP server to list my muse.ai accounts and
> their status. Don't send anything yet.

You should get back your real account labels (or the demo accounts if you
used `--demo`). If the agent says it has no such tools: restart the client
(most only load MCP config at startup), re-check the config file/key for
that client, and try the absolute `muse-cli` path.

## Workflow: let the coding agent manage your accounts

The point of this server is delegation: one coding agent watches all your
muse.ai accounts so you stop relaying messages account by account.
Example prompts (Vietnamese works fine):

> Kiểm tra mọi account muse.ai của tôi: account nào đang online, account
> nào có tin chưa đọc hoặc đang chờ approval. Tóm tắt ngắn gọn, chưa gửi
> gì cả.

> Gửi cho account TRADING: "Kiểm tra vị thế hiện tại và báo cáo rủi ro."
> Chờ nó trả lời rồi tóm tắt lại cho tôi, kèm nguyên văn phần số liệu.

> Hỏi cả 3 account cùng một câu: "Hôm nay có gì cần tôi chú ý không?"
> Gửi song song, chờ đủ reply rồi tổng hợp thành một bản, ghi rõ account
> nào nói gì.

> Theo dõi các account trong lúc tôi làm việc: account nào có approval
> đang chờ thì báo tôi ngay kèm nội dung; đừng tự duyệt.

Good habits when delegating:

- **Name the account explicitly** in every instruction ("gửi cho account
  TRADING"), and ask the agent to confirm which account it is about to
  message before sending anything consequential. Accounts are separate
  personal agents with separate memory, mail and files — a message to the
  wrong one is not a harmless typo.
- **Ask for summaries with receipts**: "tóm tắt, nhưng trích nguyên văn số
  liệu/quyết định" keeps the managing agent from silently paraphrasing
  away details.
- **Parallelise independent accounts**, serialise anything where one
  account's reply decides the next message.
- Replies can take minutes when an account does real work; tell the agent
  to wait/poll rather than resend. Never let it resend the same message
  just because a reply is slow.

## Safety: this server can act as you

Installing this MCP server gives the coding agent the ability to **send
messages as you** to every registered muse.ai account, read their chats,
and — depending on the tools you allow — **approve actions** those accounts
ask about. Treat it like handing over the TUI itself:

- Only install it in coding agents and projects you trust. Prefer
  user/global scope on your own machine over committing a project config
  (`.mcp.json`, `.cursor/mcp.json`, …) that teammates' agents would also
  load — their agents would then drive *your* accounts on your machine.
- Keep the client's own tool-call confirmations on for send/approve tools
  (no `--trust` in Gemini CLI, no blanket "always allow" in Claude Code /
  Cursor / VS Code) until you have watched it behave. Read-only checks
  (list accounts, read history) are safe to auto-allow.
- Tell the managing agent the standing rules once, e.g.: "Không tự duyệt
  approval liên quan tiền, xoá dữ liệu, gửi email/tin nhắn ra ngoài hoặc
  credential — báo tôi quyết. Không gửi tin thay tôi nếu tôi chưa duyệt
  nội dung, trừ các câu hỏi trạng thái vô hại."
- Remember the blast radius compounds: an account you message can itself
  send mail, run shell commands and spend money subject to *its* approval
  settings. Auto-approve policy in muse-cli (per account, off by default)
  and approvals surfaced through MCP are separate gates — keep at least
  one of them manual for anything irreversible.
- Try `--demo` first (`args: ["mcp", "--demo"]`) to see the tools and
  workflow against fake accounts before pointing an agent at real ones.
