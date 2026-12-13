Implement this issue on branch `{{branch}}` (based on `{{baseBranch}}`).

# Issue #{{issue.number}}: {{issue.title}}

{{issue.body}}

# Plan

{{plan}}

# Done means

- The acceptance criteria hold, and {{testing.aTest}} under `tests/` proves each one.
- Your tests pass with `{{testing.command}} <file>`, and the whole suite passes with `{{testing.liveCommand}}`.
- These checks exit 0:
{{checks}}
- At least one screenshot or recording in `{{evidenceDir}}/` shows the change working.

{{resume}}

Do not commit or push. Finish with the structured output.
