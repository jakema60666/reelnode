[English](AGENT_RUNBOOK.md) | [简体中文](AGENT_RUNBOOK.zh-CN.md)

# ReelNode Agent Runbook (Subscription-First Live Studio)

Drop-in operating guide for **Meta Muse**, `agy`, **Codex**, and **Claude** to drive the ReelNode infinite-canvas video studio using their **built-in subscription capabilities** (zero per-call API fees) while the user monitors every node live and approves key review gates.

> Note: Replace `<host>` in the examples below with your loopback host (`localhost` or your local IP).

## 1. Core Loop
1. **List pending tasks**: `GET /api/agent/tasks?status=pending` or MCP tool `list_pending_tasks`.
2. **Claim atomically**: `POST /api/agent/tasks/:taskId/claim` with `{ "agentId": "muse-1", "leaseSec": 300 }` or MCP tool `claim_task`. Returns `409` if already claimed.
3. **Report live progress**: `POST /api/agent/tasks/:taskId/progress` with `{ "agentId": "muse-1", "percent": 65, "stage": "generating", "message": "Rendering keyframe..." }` or MCP tool `report_progress`. `percent` must be `0..100`.
4. **Submit generated asset**: Save the file under `projects/<projectId>/bridge/inbox/` (or `projects/<projectId>/media/`), then call `POST /api/agent/tasks/:taskId/submit` with `{ "agentId": "muse-1", "filePath": "bridge/inbox/<filename>", "mediaType": "video" }` or MCP tool `submit_asset`.
   - Path traversal, absolute paths, symlink escapes, disallowed extensions, and 0-byte files are rejected.
   - If the node or task has `requireReview: true`, the task parks at `awaiting_review` instead of `done`.
5. **Request explicit human review** (optional): `POST /api/agent/tasks/:taskId/review` with `{ "agentId": "muse-1", "summary": "Key lighting adjusted" }` or MCP tool `request_review`.
6. **Handle human decisions**: The user approves or rejects in the UI (calling `POST /api/agent/reviews/:nodeId/decision` with `{ "decision": "approve" | "reject", "feedback": "..." }`).
   - `approve` transitions the task to `done`.
   - `reject` re-queues the task to `pending` with `lastFeedback` attached so the next poll picks it up for rework.

## 2. HTTP Endpoints (Auth Required)
Pass `Authorization: Bearer <REELNODE_ACCESS_TOKEN>` (or `X-Reelnode-Token`) when configured. Base URL: `http://<host>:8787`.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/agent/tasks?status=&projectId=` | List tasks |
| `POST` | `/api/agent/tasks` | Create / enqueue a new node task |
| `POST` | `/api/agent/tasks/seed` | 1-click seed pending tasks from a project's nodes (also supported via `POST /api/projects/import-story` with `"enqueueTasks": true`) |
| `POST` | `/api/agent/tasks/:taskId/claim` | Atomically claim a pending task (`409` on active lease; expired leases can be reclaimed with `reclaimedFrom` recorded) |
| `POST` | `/api/agent/tasks/:taskId/progress` | Report `0..100` progress & stage (`409` if claimed by another agent or already `awaiting_review`/`done`) |
| `POST` | `/api/agent/tasks/:taskId/submit` | Validate file and attach take to node (`409 TASK_ALREADY_DONE` on double-submit after `done`) |
| `POST` | `/api/agent/tasks/:taskId/review` | Park task at Human-in-the-Loop review gate |
| `POST` | `/api/agent/reviews/:nodeId/decision` | Approve (`done`) or reject (`pending` + feedback) |
| `GET` | `/api/agent/events?limit=200` | Read recent action log ring buffer |
| `GET` | `/api/events?projectId=` | Live SSE stream (`agent.claimed`, `agent.progress`, `agent.submitted`, `agent.review_requested`, `agent.review_decided`) |

## 3. MCP Tools (stdio & HTTP `/mcp`)
In addition to the 7 canvas/script/export tools, ReelNode exposes:
- `list_pending_tasks`
- `claim_task`
- `report_progress`
- `submit_asset`
- `request_review`

## 4. Security Rules for Agents
- Never write passwords, raw cookies, or API tokens into task payloads, prompts, or project JSON.
- Always submit relative paths inside `projects/<projectId>/`.
- Respect `awaiting_review` gates and wait for user approval before moving to dependent export steps.
