---
name: small-change
description: Implement a localized request for new wording, styling or behavior (文案、样式、小调整) with a clear acceptance outcome.
---

# small-change

**Choose the workflow first.** If the request involves a public contract, persistence, cross-module design, or high risk, immediately use the read tool on the active engineering skill and follow its Feature or Complex Change design workflow. This applies to explicit invocations and plan-only requests.

A plan-only request (只做计划) applies to this entire request, including explicit skill calls and risk upgrades. Investigate read-only. Call `engineering_todo` with `action: "create"` and one pending item per future implementation outcome. The tool saves the list in the task panel. Put findings in the answer and any required design document. Deliver the plan and stop with every new item pending for a later implementation request.

Before making edits, call engineering_todo with action=create when the user specifies multiple deliverables or can accept at least three distinct steps. Include every requested outcome. An explicit request for a plan also requires a list. Reading, changing and testing one fix count as one deliverable. Use the list already in context across tool turns. Read it once after compaction or when item IDs are missing. Resume once when a new user request explicitly continues an unbound list. Update items explicitly as evidence arrives, and reopen failed acceptance with a reason.

State the observable result requested. Change only the requested behavior or wording, preserving surrounding text, and check the affected entry point. For copy or styling, inspect the rendered result when appropriate.
