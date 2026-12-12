Implement this issue on branch `{{branch}}` (based on `{{baseBranch}}`).

# Issue #{{issue.number}}: {{issue.title}}

{{issue.body}}

# Plan

{{plan}}

# Done means

- The acceptance criteria hold, and an e2e test under `tests/` proves each one.
- Your tests pass with `{{e2eCommand}} <file>`, and the whole suite passes with `{{e2eCommand}} --no-cache`.
- These checks exit 0:
{{checks}}
- At least one screenshot or recording in `{{evidenceDir}}/` shows the change working.

{{resume}}

Do not commit or push. Finish with the structured output.
