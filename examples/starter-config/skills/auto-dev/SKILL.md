---
name: auto-dev
description: Coordinate multiple Paseo agents to implement features, debug issues, and independently verify changes across hosts.
---

# Auto Dev Multi-Agent Workflow

Use this skill when orchestrating multi-agent implementation or debugging tasks in Paseo.

## 1. Establish Ground Truth First
- Confirm the exact target workspace path, git status, and acceptance criteria before delegating work.
- Preserve pre-existing uncommitted changes and separate unrelated issues from the current task.
- Discover available providers, models, and profiles on the target host at runtime instead of guessing model IDs.

## 2. Clear Delegation & Single-Writer Discipline
- Keep at most one writer per working directory; use isolated git worktrees for parallel edits.
- Every delegation prompt must specify: objective, scope boundaries, exact files/facts, target host and working directory, and required verification evidence.
- Prefer one coordinator + one implementer by default; add an independent read-only reviewer for risky changes.

## 3. Verification & Delivery
- Require real command/test output as evidence for every fix or feature.
- Do not claim completion while verification fails or delegated subtasks remain unfinished.
- Summarize concrete changes, test results, and any remaining limitations clearly.
