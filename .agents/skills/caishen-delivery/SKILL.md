---
name: caishen-delivery
description: Prepare a Caishen worktree, hand off a UI change or phone preview, or finish an authorized push or PR. Use for instructions to another agent as well as direct delivery.
---

# Deliver a Caishen change

## Starting a checkout

Use the [development guide](../../../docs/agents/development.md) for the clean install. If lint reports many missing modules at once, check the install log and the local dependency tree before changing application code. In a nested worktree, a command may find the parent checkout's tools.

## Passing work to another agent

Carry forward the approved test boundaries and the next step in the red/green cycle. If the UI has changed, name the version the user saw, the current version, the approved browser scenarios and whether execution is permitted. State explicitly when nothing has been presented or approved. Include the applicable [UI passes](../../../docs/agents/ui-review.md) in order. A redesign needs its own passes and sign-off.

## Sharing a phone preview

- Check the lifetime of the dev process. Choose a session that will last through review and recheck the link when resuming.
- Inspect `tailscale serve status`. Reuse the HTTPS mapping to this checkout or proxy its loopback port on an unused HTTPS port. Preserve other worktrees' mappings.
- Open the exact feature URL in a private session. Check that Clerk loads in a secure context for a signed-out user. A plain HTTP tailnet IP can return 200 while Google sign-in fails.
- For touch changes, check what receives the tap or scroll in the actual viewport. Programmatic clicks bypass hit testing. Describe which browser and input method you verified.

## Publishing when requested

Confirm the intended author before committing. If Git has no identity, use a verified author for that command only. Stop on a failed commit. Confirm the new HEAD and check the remote points to it after pushing.

If you chose draft solely for outstanding verification, revisit it when those checks pass. Update the evidence and finish the requested review handoff. Keep user-requested drafts intact. Readiness does not grant merge permission.
