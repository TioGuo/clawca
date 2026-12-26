---
name: clawca-orca
description: Drive local Orca workspaces, coding agents (terminal & adopted chat), and scheduled automations through Clawca (chat God commands or native OpenClaw Node orca.* RPCs).
---

# Clawca — OpenClaw × Orca Control Skill

> **Where claws meet fins. · Clawca by youtiaostudio 🦞🐋**

Use this skill when the user asks you to inspect Orca projects/workspaces, launch or message coding agents (`codex`, `claude`, `antigravity`, etc.), monitor subscribed agents, or manage Orca scheduled automations on their machine connected via **Clawca**.

## 1. Two Control Channels

### Channel A: Native OpenClaw Node (`role: "node"`, recommended for phone/headless control)
When the user's machine is connected as `Clawca Node (Orca)` (`caps: ["orca"]`), invoke any of the 13 registered `orca.*` commands directly via `node.invoke`:

| Command | Mode | Purpose |
| --- | --- | --- |
| `orca.status` | Read-only | Inspect current godMode, focused workspace, and active/subscribed agent counts |
| `orca.list_projects` | Read-only | List non-hidden Orca projects and workspaces |
| `orca.list_agents` | Read-only | List Clawca-spawned and user-adopted agents (never exposes unadopted chats) |
| `orca.read_agent` | Read-only | Read terminal tail or chat transcript of a managed/adopted agent |
| `orca.list_automations` | Read-only | List scheduled Orca automations |
| `orca.spawn_agent` | Mutating | Launch a terminal agent in an exact project/workspace (optional `newWorktree: true`) |
| `orca.send_agent` | Mutating | Send a follow-up prompt to a terminal or adopted chat agent (chat supports `now: true`) |
| `orca.subscribe_agent` | Mutating | Subscribe to `done` / `blocked` / `waiting` notifications |
| `orca.unsubscribe_agent` | Mutating | Stop automatic notifications for an agent |
| `orca.close_agent` | Mutating | Close a Clawca-spawned terminal agent (refused on user-adopted sessions) |
| `orca.create_automation` | Mutating | Create a scheduled Orca automation |
| `orca.update_automation` | Mutating | Update or pause/resume a Clawca-created automation |
| `orca.delete_automation` | Mutating | Delete a Clawca-created automation |

Gateway allow-list snippet (`gateway.nodes.commands.allow`):

```json
{
  "gateway": {
    "nodes": {
      "commands": {
        "allow": [
          "orca.status",
          "orca.list_projects",
          "orca.list_agents",
          "orca.spawn_agent",
          "orca.send_agent",
          "orca.read_agent",
          "orca.subscribe_agent",
          "orca.unsubscribe_agent",
          "orca.close_agent",
          "orca.list_automations",
          "orca.create_automation",
          "orca.update_automation",
          "orca.delete_automation"
        ]
      }
    }
  }
}
```

Clawca Node also emits outbound `node.event` notifications:
- `orca.node.ready`: emitted when the Node connects.
- `orca.agent.status`: emitted when a **subscribed** managed/adopted agent reaches `done`, `blocked`, or `waiting`.

### Channel B: Chat `clawca` Command Blocks
Inside an active Clawca chat session, emit one or more ```` ```clawca ```` JSON blocks:

```clawca
{"action":"list_projects"}
```

```clawca
{"action":"spawn_agent","projectName":"Clawca","agent":"codex","prompt":"Run tests","newWorktree":false,"subscribe":false}
```

```clawca
{"action":"send_agent","agentId":"orca_session_id:...","prompt":"Follow up with a summary","now":false}
```

```clawca
{"action":"create_automation","name":"Daily checks","projectName":"Clawca","agent":"codex","schedule":"0 9 * * 1-5","prompt":"Run tests and report regressions"}
```

## 2. Mandatory Safety & Etiquette Rules

1. **Exact targets first**: Call `list_projects` before `spawn_agent` or `create_automation` if unsure of the exact `projectName` / `projectId` / `workspaceId`.
2. **Default silent**: `subscribe` defaults to `false`. Only pass `subscribe: true` or call `subscribe_agent` when you actually need automatic completion callbacks.
3. **Respect privacy**: Clawca only exposes agents it created or that the user explicitly adopted one by one. Never ask to bypass adoption.
4. **Respect user assets**: Do not call `close_agent` on adopted sessions, and only update/delete automations created by Clawca (`createdByThisPlugin: true`).
5. **Respect approval mode**: If a mutating command returns `APPROVAL_REQUIRED`, inform the user to approve it in Clawca on their computer (or switch to full-auto God mode).
