# Future Features

Status: backlog. Not scheduled. Each item needs a Plan-mode pass before build.

## 1. Print History for Members

Signed-in members can see a log of their past prints and exports and reprint a previous set.

Open questions (unanswered):
- Which actions are recorded: every print/export, or only PDF, LBX and Print Preview? Store the label set, part IDs and print profile?
- Retention: keep forever, or purge after N days?
- Placement: a Print History section on the `/account` page with a "Reprint" action that restores the saved set into the workspace?
- Scope: members only, like other account data. Guests get nothing.

Likely touches: a new member print-history table (`member_*` pattern in Neon), export hooks in the existing member export telemetry (`member_export_parts`), an account API route, and the `/account` page.
