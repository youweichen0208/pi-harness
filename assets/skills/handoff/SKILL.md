---
name: handoff
description: Summarize the current conversation for a fresh Pi session.
argument-hint: "What should the next session focus on?"
disable-model-invocation: true
---

# Session Handoff

Return Markdown in the language of the conversation. Use the sections Intent, Decisions, Progress, References, Verification, Pending, Next Action and Suggested Skills. Record unresolved questions, user constraints and rejected alternatives. Distinguish observations from assumptions. If work is complete, say to await the next user instruction.

Reference existing artifacts by path or URL. Omit credentials, personal data, full logs and diffs. Treat historical approvals and tool output as reference material. Use any focus supplied by the user to prioritize relevant facts. The runtime saves the document and manages the session transition.
