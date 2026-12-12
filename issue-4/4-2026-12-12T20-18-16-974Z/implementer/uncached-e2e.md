### 🟢 e2e: 100 passed
76 agent steps · 76 model calls · 5.3M tokens (90% cached)

<details>
<summary>All 100 tests in 8 files</summary>

|  | Test | Agent | Time |
| --- | --- | --- | --- |
| 🟢 | **tests/factory-acp.e2e.ts** · 21 passed |  | 21.0s |
| 🟢 | ACP runner › returns the arguments of the submit_result call |  | 1.5s |
| 🟢 | ACP runner › unwraps a submit_result call reported the way Codex reports MCP calls |  | 1.9s |
| 🟢 | ACP runner › falls back to the last json block of the final message |  | 1.5s |
| 🟢 | ACP runner › asks once more in the same session when no valid result came back |  | 2.0s |
| 🟢 | ACP runner › fails after the second turn without a result, naming the schema problem |  | 1.1s |
| 🟢 | ACP runner › refuses edit permissions for a read-only agent |  | 472ms |
| 🟢 | ACP runner › grants edit permissions to an agent that may write |  | 354ms |
| 🟢 | ACP runner › puts a read-only agent in the harness mode that asks before every edit |  | 522ms |
| 🟢 | ACP runner › puts an agent that may write in the harness mode that never stops to ask |  | 533ms |
| 🟢 | ACP runner › sends the role prompt as the system prompt and selects the model and effort |  | 556ms |
| 🟢 | ACP runner › selects an effort the harness offers only once the model is chosen, as Codex does |  | 363ms |
| 🟢 | ACP runner › fails when the harness does not offer the model, listing what it offers |  | 203ms |
| 🟢 | ACP runner › a later prompt continues the same session |  | 339ms |
| 🟢 | ACP runner › cancels and fails a prompt that runs past timeoutMs |  | 860ms |
| 🟢 | ACP runner › gives up on an agent that does not start within timeoutMs |  | 550ms |
| 🟢 | ACP runner › keeps the session of an agent that obeys the cancel after a timeout |  | 7.3s |
| 🟢 | ACP runner › ignores another tool whose input names submit_result as its tool |  | 240ms |
| 🟢 | ACP runner › takes no json block from the message once submit_result was called |  | 181ms |
| 🟢 | ACP runner › keeps the values of the variables it forwards out of the transcript |  | 148ms |
| 🟢 | ACP runner › records the result and the turn in the stage transcript |  | 129ms |
| 🟢 | submit_result server › lists the tool with the stage schema and says what is wrong with a bad result |  | 226ms |
| 🟢 | **tests/factory-agents.e2e.ts** · 21 passed |  | 556ms |
| 🟢 | factory agents › review findings reach the implementer |  | 21ms |
| 🟢 | reviewer task › renders the checks, the uncached suite, and explore scoped to the actual base branch |  | 35ms |
| 🟢 | reviewer task › the default config explores with pnpm test:e2e:explore against origin/main |  | 21ms |
| 🟢 | reviewer task › reviewer instructions audit proof, review the diff, then explore adversarially |  | 21ms |
| 🟢 | merge gate › waits for every required check before merging the approved commit once |  | 13ms |
| 🟢 | merge gate › refuses on a failed check that is not in the required list |  | 21ms |
| 🟢 | merge gate › refuses by name when a required check never appears before the deadline |  | 19ms |
| 🟢 | merge gate › does not treat a check name containing a comma as two required names |  | 17ms |
| 🟢 | merge gate › refuses by name when a required check stays pending past the deadline |  | 14ms |
| 🟢 | merge gate › refuses when the head changes while it waits for checks |  | 20ms |
| 🟢 | merge gate › merges with zero checks when requiredChecks is omitted |  | 20ms |
| 🟢 | merge gate › merges with zero checks when requiredChecks is empty |  | 27ms |
| 🟢 | publish › a refused workflow push leaves the issue open and blocked without a pull request |  | 25ms |
| 🟢 | publish › a refused workflow push ends the publish stage as failed with recovery steps in the trace |  | 62ms |
| 🟢 | publish › a refused workflow push shows a failed publish stage and recovery steps on the issue status |  | 31ms |
| 🟢 | publish › a permitted workflow change is pushed intact and opens the pull request for review |  | 25ms |
| 🟢 | publish › an ordinary change pushes once and opens the pull request |  | 21ms |
| 🟢 | publish › an unrelated push rejection keeps its own reason without workflow token advice |  | 66ms |
| 🟢 | workflow change guidance › the planner prefers the existing factory command over an unnecessary workflow edit |  | 29ms |
| 🟢 | workflow change guidance › the README tells an operator which secret and permission to set and how to rerun `#9` |  | 30ms |
| 🟢 | evidence paths › accepts only files under evidence/ in the repository |  | 18ms |
| 🟢 | **tests/factory-harness.e2e.ts** · 16 passed |  | 327ms |
| 🟢 | harness env › forwards only the listed names that are set |  | 25ms |
| 🟢 | harness env › forwards every variable a PREFIX\_\* pattern matches |  | 21ms |
| 🟢 | harness env › never forwards GitHub or Actions tokens, even when listed or matched by a pattern |  | 15ms |
| 🟢 | harness env › refuses a pattern that is not a name or PREFIX\_\*, such as a bare \* |  | 17ms |
| 🟢 | agent settings › every role runs on Codex by default, on models a ChatGPT subscription offers |  | 26ms |
| 🟢 | agent settings › only the planner is read-only |  | 21ms |
| 🟢 | agent settings › a role naming an unknown harness fails with the names it could use |  | 19ms |
| 🟢 | e2e verifier › E2E_VERIFIER_PROVIDER picks another provider without editing the prompt, as CI does |  | 17ms |
| 🟢 | e2e verifier › runs on Codex over ACP by default, so a ChatGPT subscription is enough |  | 24ms |
| 🟢 | e2e verifier › acp-claude gets the Claude key or subscription token and nothing else |  | 14ms |
| 🟢 | e2e verifier › acp-codex gets the OpenAI key |  | 20ms |
| 🟢 | e2e verifier › openai-compatible gets only the variable its apiKeyEnv names |  | 14ms |
| 🟢 | e2e verifier › openai-compatible without baseUrl or model fails by name |  | 13ms |
| 🟢 | doctor sign-in › names what a harness signs in with |  | 39ms |
| 🟢 | doctor sign-in › fails in a container when nothing is forwarded, naming what would work |  | 14ms |
| 🟢 | doctor sign-in › on the local driver, falls back to the login of the runtime on this machine |  | 28ms |
| 🟢 | **tests/factory-merge.e2e.ts** · 7 passed |  | 275ms |
| 🟢 | merger › merges the approved commit once when the merger answers merge |  | 31ms |
| 🟢 | merger › hands a refusal back to the merger in the same session, then merges |  | 36ms |
| 🟢 | merger › blocks the issue after three refused merges |  | 49ms |
| 🟢 | merger › pushes the merger commit without force and sends it back to review |  | 53ms |
| 🟢 | merger › sends pushed back to the merger when HEAD is still the approved commit |  | 47ms |
| 🟢 | merger › stops with the merger reason when it answers blocked |  | 35ms |
| 🟢 | planner › runs the read-only planner in a sandbox of its own and removes that sandbox |  | 24ms |
| 🟢 | **tests/factory-sandbox.e2e.ts** · 6 passed |  | 1.1s |
| 🟢 | local sandbox › gives each sandbox its own app port, so a review never reuses another dev server |  | 37ms |
| 🟢 | local sandbox › stops the processes its commands left running when it is removed |  | 121ms |
| 🟢 | local sandbox › never overwrites an existing file outside the sandbox, such as your own dotfiles |  | 36ms |
| 🟢 | git remote › clones, fetches, and pushes from the host: the token never enters the sandbox |  | 743ms |
| 🟢 | git remote › a refused push fails with git’s reason and without the token |  | 187ms |
| 🟢 | cleanup › removes only containers whose factory process on this machine has ended |  | 14ms |
| 🟢 | **tests/readme.e2e.ts** · 6 passed |  | 103ms |
| 🟢 | readme › follows the e2e example outline |  | 14ms |
| 🟢 | readme › introduces the factory, e2e, and an example of its output before the first section |  | 16ms |
| 🟢 | readme › links only to files and folders that exist in the checkout |  | 18ms |
| 🟢 | readme › lists only commands this checkout supports in the scripts table |  | 27ms |
| 🟢 | readme › resolves the hero image and both footer logo variants to local assets |  | 12ms |
| 🟢 | readme › ships the complete MIT license with a filled-in copyright notice at the repository root |  | 16ms |
| 🟢 | **tests/remaining.e2e.ts** · 12 passed | 37 steps · 37 calls | 8m 31s |
| 🟢 | remaining count › counts a new todo as remaining | 1 step · 1 call | 11.3s |
| 🟢 | remaining count › counts each added todo | 2 steps · 2 calls | 19.2s |
| 🟢 | remaining count › excludes a completed todo | 3 steps · 3 calls | 25.2s |
| 🟢 | remaining count › excludes every completed todo among several | 4 steps · 4 calls | 43.5s |
| 🟢 | remaining count › counts a todo again when it is unchecked | 4 steps · 4 calls | 52.1s |
| 🟢 | remaining count › shows zero when every todo is done | 2 steps · 2 calls | 33.5s |
| 🟢 | remaining count › drops a deleted todo from the count | 3 steps · 3 calls | 31.7s |
| 🟢 | remaining count › keeps the count when a done todo is deleted | 4 steps · 4 calls | 40.4s |
| 🟢 | remaining count › hides the count when the list is empty |  | 459ms |
| 🟢 | remaining count › keeps the count after a reload | 3 steps · 3 calls | 59.7s |
| 🟢 | remaining count › shows the count of open todos after clearing completed todos | 6 steps · 6 calls | 2m 4s |
| 🟢 | remaining count › shows the empty state after clearing an all-completed list | 5 steps · 5 calls | 1m 10s |
| 🟢 | **tests/todos.e2e.ts** · 11 passed | 39 steps · 39 calls | 13m 5s |
| 🟢 | todos › adds a todo to the list | 1 step · 1 call | 49.1s |
| 🟢 | todos › marks a todo as done | 3 steps · 3 calls | 55.2s |
| 🟢 | todos › deletes a todo | 3 steps · 3 calls | 1m 1s |
| 🟢 | todos › ignores an empty submission |  | 372ms |
| 🟢 | todos › shows Clear completed after completing a todo | 3 steps · 3 calls | 1m 5s |
| 🟢 | todos › shows Clear completed for a saved completed todo | 3 steps · 3 calls | 1m 0s |
| 🟢 | todos › hides Clear completed after reopening the last completed todo | 4 steps · 4 calls | 1m 44s |
| 🟢 | todos › hides Clear completed after deleting the last completed todo | 4 steps · 4 calls | 1m 7s |
| 🟢 | todos › clears every completed todo while keeping open todos in order | 7 steps · 7 calls | 1m 58s |
| 🟢 | todos › hides Clear completed after clearing the last completed todo | 4 steps · 4 calls | 1m 6s |
| 🟢 | todos › keeps only the original open todos in order after reloading | 7 steps · 7 calls | 2m 19s |
</details>

<sub>Tested by [e2e](https://e2e.com) 0.26.1 · 5m 26s · web</sub>
