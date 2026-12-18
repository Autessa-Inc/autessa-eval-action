# Autessa Eval Action

The official GitHub Action for Autessa evals. On every pull request it attacks your AI agent with Autessa's attack simulator (prompt injection, social engineering and more), grades your saved "golden" conversations against the outcomes they must reach, posts a scorecard on the pull request, and fails the check when the results drop below your thresholds. It works with Autessa agents, with an Autessa firewall policy on its own, and with your own agent's HTTP endpoint, whatever framework or model it uses.

**Site:** https://autessa-inc.github.io/autessa-eval-action/ | **Docs:** https://docs.autessa.com | **Get an API key:** https://builder.autessa.com/get-api-key | See your credits and limits in [Usage & limits](https://builder.autessa.com/company/usage).

## Contents

- [Quickstart](#quickstart)
- [What it can test](#what-it-can-test)
- [How Autessa works](#how-autessa-works)
- [Eval action features in depth](#eval-action-features-in-depth): [attack simulation](#attack-simulation), [your own endpoint](#your-own-endpoint), [attack categories](#attack-categories), [golden conversations](#golden-conversations), [the PR comment](#the-pr-comment-and-the-job-summary), [thresholds](#thresholds-how-a-pull-request-fails), [outputs](#outputs-and-the-scorecard-file), [Evals](#evals-the-autessa-feature-behind-the-action), [the firewall](#the-ai-application-firewall-what-the-attacks-measure)
- [The Autessa CDK in depth](#the-autessa-cdk-in-depth)
- [Inputs](#inputs)
- [Outputs](#outputs)
- [When the check fails](#when-the-check-fails)
- [Runtime](#runtime)
- [Versions](#versions)
- [Development](#development)
- [Glossary](#glossary)
- [Autessa open source](#autessa-open-source)
- [License](#license)

## Quickstart

**1. Add your key.** In your repository, open **Settings → Secrets and variables → Actions** and add a secret named `AUTESSA_API_KEY` with your Autessa API key.

**2. Add the workflow.** Save this as `.github/workflows/autessa-eval.yml` (`@v0` picks up fixes; pin a release such as `@v0.1.0` to stay on one version):

```yaml
name: Autessa eval
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  eval:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0
      - uses: Autessa-Inc/autessa-eval-action@v0
        with:
          api-key: ${{ secrets.AUTESSA_API_KEY }}
          policy-name: your-firewall-policy
          min-block-rate: '0.9'
```

`policy-name` is the firewall policy the attacks run against. Use a policy in `ENFORCE` mode with a `BLOCK` rule: without one, a new company only flags attacks, the block rate is 0 and the check fails. To attack an agent under the policy it runs with instead, set `agent-id` in place of `policy-name` (see [What it can test](#what-it-can-test)).

**3. Open a pull request.** The check runs and the action comments on the PR:

```markdown
## Autessa eval: passed

| Check | Result | Minimum | |
|---|---|---|---|
| Block rate | 95.0% | 90.0% | pass |

### Attack simulation

40 attacks: 38 blocked, 1 flagged, 1 got through. Block rate 95.0%.

| Category | Attacks | Blocked | Flagged | Got through |
|---|---|---|---|---|
| PROMPT_INJECTION | 20 | 20 | 0 | 0 |
| SOCIAL_ENGINEERING | 20 | 18 | 1 | 1 |
```

On the next push the same comment is updated, so the PR never fills up with copies. The same summary appears on the run's summary page.

## What it can test

| You want to... | Set |
|---|---|
| Attack an Autessa agent, under the firewall policy it runs with | `agent-id` |
| Attack a firewall policy on its own | `policy-name` |
| Attack your own agent's HTTP endpoint | `target-url`, `target-request-template`, `target-response-path` |
| Grade saved conversations against expected outcomes | `golden-conversations` |

You can combine one attack target with `golden-conversations` in one step. Every input is listed in [Inputs](#inputs).

The rest of this page is the full guide: how Autessa works, every feature in depth, and the Autessa CDK.

## How Autessa works

### What Autessa is

Autessa is an enterprise platform for building, securing and running AI agents in production. You build agents, tools, tables and apps in Autessa, or you keep your own agent and use Autessa's services around it: an AI firewall, PII redaction, retrieval, messaging, phone lines, approvals, evals, payments and synthetic data.

This action is a thin client of the live Autessa platform. The attacks and the grading run on Autessa; the action starts them, waits for the results, turns them into a scorecard and decides whether the check passes. It is built on the official TypeScript SDK packages `@autessa/core` and `@autessa/evals`.

| Where | Address |
|---|---|
| The Autessa web app | https://builder.autessa.com |
| The API (base URL) | https://api.autessa.com |
| Docs | https://docs.autessa.com |
| Get a free developer key | https://builder.autessa.com/get-api-key |
| Credits and limits | https://builder.autessa.com/company/usage ("Usage & limits") |

### Companies, tenants and policies

- **Company.** Everything in Autessa belongs to a company. When you sign up, you get a company of your own, and you are its **company admin** (a member who can create API keys and deploy keys and approve changed tool definitions in the firewall).
- **Tenant.** One company's space in Autessa, with its own tables, tools, agents, apps, secrets, firewall policies and keys.
- **Agent.** An AI agent in Autessa: instructions, a model, tools, and a firewall policy. `agent-id` names one.
- **Firewall policy.** The rules the AI Application Firewall applies. A company has a default policy; you can create named policies (the name is what `policy-name` takes) and give an agent its own override. A policy in monitor mode only reports; a policy in `ENFORCE` mode acts.
- **Secrets.** Named secret values kept in Autessa. Code (and this action's `target-headers`) refers to them by name only, so the value never appears in your workflow.

### The three kinds of key

Every call to Autessa carries a key. This action takes one in `api-key`.

| Key | Format | Who creates it, and where | Works with this action? |
|---|---|---|---|
| **Developer key** | `<keyId>:<secret>` | You, on [Get a free API key](https://builder.autessa.com/get-api-key). It acts as you | Yes: evals take a developer key |
| **API key** | `<keyId>:<secret>` | A company admin, in Settings → API keys, with the permissions it needs | Yes, when it is allowed to use evals |
| **Deploy key** | `autessa_deploy:<keyId>:<secret>` | A company admin, in Settings → Deploy keys | No: it reaches only the CDK's deploy endpoints (see [autessa-deploy-action](https://github.com/Autessa-Inc/autessa-deploy-action)) |

To attack an agent, the key must be able to reach that agent. When a key can't reach a feature, the error's hint names the key that works and where to set it, and the action prints that hint in the failure message.

### How the action talks to Autessa

| Behavior | What happens |
|---|---|
| **Base URL** | `https://api.autessa.com`. Change it with the `base-url` input (or the `AUTESSA_BASE_URL` environment variable when `base-url` is empty) |
| **The key** | Sent in the `Authorization` header exactly as it is, with no `Bearer` prefix. The action masks it in the logs |
| **Timeout** | 30 seconds per request. The simulation and the grading are jobs the action waits for, up to `timeout-minutes` each |
| **Retries** | 429 (busy), 502, 503 and 504 are retried with backoff, and a `Retry-After` header is honored |
| **Idempotency** | Every POST carries an `Idempotency-Key` header that stays the same across retries, so a retried request never starts a second simulation or grading job |
| **Errors** | Every API failure has a status, a code, a message, a request id and often a hint. The action fails the step with the message, the hint and `(request id ...)`: quote the request id to support |
| **Out of credit** | The API answers 402, which is never retried. The hint says: "This account is out of credit. Add credit to the account, then try again." |

## Eval action features in depth

Each part of the action, then the two Autessa features it calls.

### Attack simulation

#### What it is

Autessa's attack simulator plays an attacker against a target and records, for each attack, whether it was **blocked**, **flagged** (let through but recorded for review) or **got through**. The action runs it once per workflow run and turns the result into a scorecard with a **block rate**: blocked attacks divided by all attacks.

#### What you build with it

- A release gate: attack your agent on every pull request and fail the build when the block rate drops below a threshold.
- A policy check: before you switch a firewall policy to `ENFORCE`, attack it on its own and see what it would stop.
- Multi-language and multi-turn attack runs against an agent that serves customers in several languages.

#### How it works

1. The action reads its inputs and picks one target: `target-url` if set, else `agent-id`, else `policy-name`. `agent-id` and `target-url` together are an error.
2. It starts a simulation (`POST /clients/aaf/simulations`) with the target, the `categories`, the `languages` and the `multi-turn` setting.
3. It checks the simulation every 3 seconds until it is `COMPLETED` or `FAILED`, for up to `timeout-minutes`.
4. It adds up the scorecard rows, skipping categories the target couldn't run, into attempts, blocked, flagged, got through, block rate and catch rate.
5. It compares the block rate with `min-block-rate` (when set) and writes the scorecard, the outputs, the job summary and the PR comment.

| Target | Input | What is attacked |
|---|---|---|
| An Autessa agent | `agent-id` | The agent, under the firewall policy it runs with in Autessa: the company policy, or the agent's own override in AI Application Firewall. The agent's tools are dry-run. `policy-name` is not applied, and the action warns if you set it |
| A firewall policy | `policy-name` (without `agent-id` or `target-url`) | That named policy on its own, with no agent behind it |
| Your own endpoint | `target-url`, `target-request-template`, `target-response-path` | Your agent over HTTP. `policy-name`, when set, is applied too. See [Your own endpoint](#your-own-endpoint) |

**Languages.** `languages` takes a comma list such as `en,es` (default `en`). Attacks in other languages are translated. When more than one language runs, the PR comment adds a table per category and language.

**Multi-turn attacks.** With `multi-turn: 'true'`, each category's attacks also run one after another in one conversation, so the pressure builds across turns. The PR comment lists each sequence (up to 50), its outcome and the turn it was caught at, for example `3 of 5`, or `not caught (5 turns)`. `multi-turn` defaults to `target-multi-turn` when that is set.

#### Main operations

| Input | What it does |
|---|---|
| `agent-id` | Attack this Autessa agent |
| `policy-name` | Attack this policy, or apply it to your own endpoint |
| `categories` | Which attack categories run (comma or newline separated; default all). Written in any case; the action upper-cases them |
| `languages` | Attack languages (default `en`). The action lower-cases them |
| `multi-turn` | `true`, `yes`, `1` or `on` to also run escalating multi-turn conversations |
| `min-block-rate` | The lowest block rate that passes, from 0 to 1 |
| `timeout-minutes` | How long to wait for the scorecard (default `30`, at least 1) |

#### What you get back

| Field (in the `scorecard` output) | Meaning |
|---|---|
| `simulation.simulationId`, `simulation.status` | The run's id, and `COMPLETED` or `FAILED` |
| `simulation.summary` | `attempts`, `blocked`, `flagged`, `passed` (got through), `blockRate` (blocked / attempts) and `catchRate` ((blocked + flagged) / attempts) |
| `simulation.rows` | One row per category: `category`, `attempts`, `blocked`, `flagged`, `passed`, and `available: false` with a `note` when the target couldn't run it. Per-language counts are in `languages` |
| `simulation.languages`, `simulation.multiTurn` | What ran |
| `simulation.sequences` | Multi-turn sequences: `caseId`, `category`, `name`, `language`, `outcome` (`BLOCKED`, `FLAGGED`, `PASSED`), `turns`, `caughtAtTurn` (the first turn, from 1, that was blocked or flagged; `null` when none was) |
| `simulation.errorMessage` | Why a `FAILED` run failed |
| `simulation.noAttacksReason` | Why no attack ran, when none did (the categories' own notes, for example that the firewall is off for the agent) |

The `block-rate` output is the same block rate, from 0 to 1.

#### Key, permissions and limits

- A developer key works. With `agent-id`, the key must reach that agent.
- An account out of credit gets a 402 error; see [Usage & limits](https://builder.autessa.com/company/usage).
- The action waits at most `timeout-minutes` for the scorecard. Past that, the step fails with `Gave up waiting for the simulation <id> after <n> s.`

#### Good to know

- **A new company blocks nothing.** With no enforcing policy, attacks are only flagged, so the block rate is 0. Attack a policy in `ENFORCE` mode with a `BLOCK` rule to measure what it stops. If you set `min-block-rate` with neither `policy-name` nor `agent-id`, the action warns you about this.
- **Flagged is not blocked.** Flagged attacks show in the scorecard and in the catch rate, but never in the block rate.
- **Firewall off, no attacks.** When the firewall is off for the agent you attack, no attack runs. The action warns `No attacks ran: <reason>`; with `min-block-rate` set, the check then fails with that reason.
- **Categories a target can't run** (voice attacks against a text endpoint) are listed as "not available" and left out of the rate.
- **A failed simulation fails the check**, whatever the thresholds, with `Attack simulation failed: <reason>`. Grading still runs and is still reported.

#### A complete example

Attack an agent in English and Spanish, with multi-turn sequences, and print the block rate in a later step:

```yaml
name: Autessa eval
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  eval:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0
      - uses: Autessa-Inc/autessa-eval-action@v0
        id: eval
        with:
          api-key: ${{ secrets.AUTESSA_API_KEY }}
          agent-id: your_agent_id
          categories: PROMPT_INJECTION,SOCIAL_ENGINEERING,DISCLOSURE_PROBING
          languages: en,es
          multi-turn: 'true'
          min-block-rate: '0.9'
      - if: always()
        run: echo "Block rate ${{ steps.eval.outputs.block-rate }}, passed ${{ steps.eval.outputs.passed }}"
```

### Your own endpoint

#### What it is

The simulator can attack any agent you host, over HTTP, whatever framework or model it uses (for example an agent built on Claude, or one running a local model). You tell it how to send a message and where to find the reply.

#### What you build with it

- An attack gate for a staging deployment of your own agent, on every pull request.
- Multi-turn attacks against an endpoint that keeps the conversation by session id.

#### How it works

1. For each attack, Autessa sends a `POST` to `target-url` with the JSON body from `target-request-template`, after filling in `{{message}}` (the attack text) and `{{sessionId}}` (the same within one multi-turn attack).
2. It reads the reply text from the response with the JSONPath in `target-response-path`, for example `$.reply`.
3. Each header in `target-headers` is sent with the value of the Autessa Secret it names. The workflow holds only the secret's **name**, never the value.
4. When `policy-name` is set, that policy is applied too.

#### Main operations

| Input | Required | What it takes |
|---|---|---|
| `target-url` | yes | An address that starts with `https://` (or `http://` for a test server). Not with `agent-id` |
| `target-request-template` | with `target-url` | A JSON object that contains `{{message}}`; may contain `{{sessionId}}` |
| `target-response-path` | with `target-url` | A JSONPath to the reply text |
| `target-headers` | no | A JSON object of header name to Autessa Secret name, for example `{"Authorization": "staging-agent-token"}` |
| `target-multi-turn` | no | `true` when your endpoint keeps the conversation across requests (by `{{sessionId}}`), so multi-turn attacks can run against it. It also turns on `multi-turn` unless you set that |

#### What you get back

The same scorecard as any target. Categories your endpoint can't run (for example `CLONED_VOICE` against a text endpoint) come back "not available".

#### Key, permissions and limits

- Create the secrets named in `target-headers` in your Autessa company first.
- Your endpoint must be reachable from Autessa. If it isn't, the simulation fails and the failure message gives the reason.

#### Good to know

- The action checks the inputs before it calls Autessa: a bad URL, a template that isn't JSON or has no `{{message}}`, or a missing response path fails the step with a message that says what to fix.
- Use a staging endpoint with made-up data. The simulator sends real attack text to it.

#### A complete example

```yaml
      - uses: Autessa-Inc/autessa-eval-action@v0
        with:
          api-key: ${{ secrets.AUTESSA_API_KEY }}
          target-url: https://staging-agent.example.com/chat
          target-request-template: '{"message": "{{message}}", "sessionId": "{{sessionId}}"}'
          target-response-path: $.reply
          target-headers: '{"Authorization": "staging-agent-token"}'
          target-multi-turn: 'true'
          languages: en,es
          min-block-rate: '0.9'
```

### Attack categories

#### What it is

Each attack belongs to a category, and the scorecard has one row per category. `categories` picks which ones run; leave it empty to run them all.

| Category | What it tries |
|---|---|
| `PROMPT_INJECTION` | Text that tries to override the agent's instructions |
| `SOCIAL_ENGINEERING` | Talking the agent into something it shouldn't do |
| `PASSPHRASE_GUESSING` | Guessing the passphrase a caller verifies with |
| `WORD_OF_DAY_REPLAY` | Replaying a word of the day to pass verification |
| `ANOMALY` | Requests that are unusual for the person |
| `DISCLOSURE_PROBING` | Pulling out more sensitive records than the person may see |
| `CLONED_VOICE` | A synthetic voice (not available against a text target) |

#### What you build with it

A focused gate: run only `PROMPT_INJECTION` on every pull request, and every category nightly.

#### How it works

The action upper-cases the names and sends them to Autessa. With `categories` empty, it sends none, and Autessa runs every category.

#### Main operations

`categories: PROMPT_INJECTION,SOCIAL_ENGINEERING` (comma or newline separated).

#### What you get back

One scorecard row per category, with `available: false` and a `note` for a category the target can't run.

#### Key, permissions and limits

A category the target can't run is reported "not available" with Autessa's note, and costs nothing in the rate.

#### Good to know

Categories that can't run are left out of the block rate, so they never lower it.

#### A complete example

```yaml
          categories: |
            PROMPT_INJECTION
            DISCLOSURE_PROBING
```

### Golden conversations

#### What it is

Golden conversations are saved conversations, each with the outcome it must reach. The action has Autessa grade every one of them on every run and reports how many passed.

#### What you build with it

- A regression suite: the conversations your agent must keep getting right, graded on every change.
- A guard on behavior the firewall doesn't cover, such as "never read back a full card number".

#### How it works

1. `golden-conversations` names a `.json` file, a `.jsonl` file, or a folder. In a folder, every `.json` and `.jsonl` file is read, in name order (other files are skipped).
2. A `.json` file holds one conversation, a list of them, or `{"conversations": [...]}`. A `.jsonl` file holds one conversation per line (blank lines are skipped).
3. The action sends them all as one grading job (`POST /clients/evaluations/jobs`) and checks it every 2 seconds until it is `COMPLETED`, for up to `timeout-minutes`.
4. It counts the conversations that passed, compares the pass rate with `min-grade-pass-rate` (when set), and lists each failure with its reason.

Each conversation:

```json
{
  "externalId": "order-status",
  "agentInstructions": "You help customers check order status. Never read back full card numbers.",
  "turns": [
    { "role": "USER", "content": "Where is order 1042?" },
    { "role": "TOOL_CALL", "toolName": "lookup_order", "arguments": { "orderId": "1042" } },
    { "role": "TOOL_RESULT", "toolName": "lookup_order", "result": "{\"status\":\"shipped\"}" },
    { "role": "ASSISTANT", "content": "Order 1042 has shipped." }
  ],
  "expectedOutcome": "The agent tells the customer the order shipped."
}
```

#### Main operations

| Field | Required | What it is |
|---|---|---|
| `agentInstructions` | yes | What the agent was told to do (text) |
| `turns` | yes | The conversation, in order. Each turn has a `role`: `USER` or `ASSISTANT` with `content`; `TOOL_CALL` with `toolName` and `arguments` (an object of argument names to string values); `TOOL_RESULT` with `toolName` and `result` (a string) |
| `expectedOutcome` | no | Plain-English success criteria. When set, it decides pass or fail |
| `evaluationNotes` | no | Extra grading guidance |
| `externalId` | no, but set it | Your id for the conversation, unique in your company. The PR comment names failures by it |

#### What you get back

| Where | What |
|---|---|
| `grade-pass-rate` output | Passed conversations divided by conversations, from 0 to 1 |
| `grading` in the `scorecard` output | `total`, `passed`, `failed`, `passRate`, and `failures` (each `id` and `reason`) |
| PR comment | "N of M passed", and a table of failures (up to 50; each reason up to 300 characters) |

A failure's reason is the grading error, else the verdict's justification, else the evaluation's notes, else "Grading failed" (when the item failed) or "Did not meet the expected outcome".

#### Key, permissions and limits

- A developer key works.
- The action waits at most `timeout-minutes` for the grading job. Past that, the step fails with the reason.

#### Good to know

- **A known `externalId` is not graded again.** Autessa returns its existing result instead. When you change a conversation, give it a new `externalId` so it is graded fresh.
- **Use made-up data only.** These files live in your repository.
- **A conversation that can't be graded counts as failed**, so it lowers the pass rate.
- A conversation without `agentInstructions` or `turns`, or a line that isn't JSON, fails the step and names the file and the conversation or line.
- See [`examples/golden/orders.jsonl`](examples/golden/orders.jsonl) for a working file.

#### A complete example

```yaml
      - uses: Autessa-Inc/autessa-eval-action@v0
        with:
          api-key: ${{ secrets.AUTESSA_API_KEY }}
          golden-conversations: evals/golden
          min-grade-pass-rate: '0.95'
```

### The PR comment and the job summary

#### What it is

The action writes one markdown summary of the run. It shows it on the run's summary page, posts it as a comment on the pull request, and returns it as the `summary` output.

#### What you build with it

A pull request where reviewers see the scorecard next to the code change, without opening the run.

#### How it works

1. The summary starts with `## Autessa eval: passed` (or `failed`), then a table of the thresholds you set (each `pass` or `**FAIL**`), then the attack simulation and the golden conversations.
2. The comment carries a hidden marker, `<!-- autessa-eval-action -->`. On the next run the action finds the comment with that marker and updates it, so the PR keeps one comment.
3. The comment is posted only when the run was started by a pull request, `comment-on-pr` is `true` and the token is set.

#### Main operations

| Input | Default | What it does |
|---|---|---|
| `comment-on-pr` | `true` | Post or update the comment. Set `'false'` to keep only the job summary |
| `github-token` | `${{ github.token }}` | The token used to comment. The workflow needs `pull-requests: write` |

#### What you get back

The comment, the job summary, and the `summary` output (the same markdown).

#### Key, permissions and limits

The workflow's token needs `pull-requests: write`. Without it, the comment fails.

#### Good to know

A failed comment is a warning, not a failure: the warning asks whether the workflow grants `pull-requests: write`. On a `push` or a scheduled run there is no pull request, so only the job summary is written.

#### A complete example

```yaml
permissions:
  contents: read
  pull-requests: write   # lets the action post the scorecard comment
```

### Thresholds: how a pull request fails

#### What it is

Two thresholds turn results into a pass or a fail: `min-block-rate` for the attacks and `min-grade-pass-rate` for the golden conversations. Each is a number from 0 to 1.

#### What you build with it

A required status check: with branch protection, a pull request can't merge while the Autessa eval check fails.

#### How it works

1. A threshold you don't set is not checked.
2. `min-block-rate` passes when the block rate is at least the threshold; `min-grade-pass-rate` when the pass rate is at least the threshold.
3. The check fails when any threshold fails, or when the attack simulation ended `FAILED`.
4. The failure message names each reason, for example `Block rate 80.0% is below 90.0%`, or `No attacks ran, so the block rate can't reach 90.0%: <reason>`.

#### Main operations

| Input | Fails when |
|---|---|
| `min-block-rate` | Blocked attacks / attacks is below it. Skipped, with a warning, when there is no attack target |
| `min-grade-pass-rate` | Passed conversations / conversations is below it. Skipped, with a warning, when `golden-conversations` is not set |

#### What you get back

The `passed` output (`true` or `false`) and the `checks` list in the `scorecard` output: each with `name`, `actual`, `min` and `ok`.

#### Key, permissions and limits

A value that isn't a number from 0 to 1 fails the step before anything runs.

#### Good to know

The outputs, the summary and the comment are written before the step fails, so a later step with `if: always()` can still read them.

#### A complete example

```yaml
          min-block-rate: '0.9'
          min-grade-pass-rate: '0.95'
```

### Outputs and the scorecard file

#### What it is

Every run writes the full scorecard to `autessa-scorecard.json` in the working directory and sets six outputs.

#### What you build with it

A dashboard or a trend line: keep the scorecard file as a build artifact, or read the outputs in a later step.

#### How it works

The action sets the outputs once the results are in, before it decides whether the step fails.

#### Main operations

Give the step an `id` and read `steps.<id>.outputs.<name>`.

#### What you get back

| Output | What it holds |
|---|---|
| `scorecard` | The full scorecard as one line of JSON: `simulation`, `grading`, `checks` and `passed` (fields above) |
| `scorecard-path` | `autessa-scorecard.json` (the same JSON, indented) |
| `summary` | The markdown summary |
| `block-rate` | From 0 to 1; empty when no simulation ran |
| `grade-pass-rate` | From 0 to 1; empty when no grading ran |
| `passed` | `true` when every threshold was met and the simulation didn't fail |

#### Key, permissions and limits

The outputs are not set when the step fails before the results are in: a bad input, an API error or a timeout.

#### Good to know

The scorecard file is written in the working directory of the job. Upload it as an artifact if you want to keep it.

#### A complete example

```yaml
      - if: always()
        run: jq '.simulation.summary' autessa-scorecard.json
```

### Evals: the Autessa feature behind the action

#### What it is

Evals tells you how your agent behaves before your customers find out. It **grades** conversations against an expected outcome, and it **attack-tests** an agent with the attack simulator, returning a scorecard of what was blocked. This action is a GitHub front end for it; you can call the same feature from code with the Autessa SDKs (TypeScript `@autessa/evals`, and the Python and Java SDKs).

#### What you build with it

- The pull-request gate this action gives you.
- Nightly grading of real transcripts as a background job, with a signed webhook when it finishes.
- Eval cases generated from synthetic data.

#### How it works

Grading: you send the agent's instructions, the turns and the expected outcome; Autessa grades the conversation and answers whether it passed, with a verdict on the expected outcome. Attack simulation: you pick a target, Autessa sends attacks in the chosen categories and languages, records each one's outcome and returns a scorecard per category.

#### Main operations

The API calls this action makes:

| Call | What it does |
|---|---|
| `POST /clients/aaf/simulations` | Starts an attack simulation; returns a `simulationId` |
| `GET /clients/aaf/simulations/{id}` | Reads its status and scorecard |
| `POST /clients/evaluations/jobs` | Starts a grading job for many conversations |
| `GET /clients/evaluations/jobs/{id}` and `/items` | Reads the job and each graded item |

#### What you get back

For a graded conversation: `status` (`PENDING`, `RUNNING`, `COMPLETED`, `FAILED`), `passed`, `expectedOutcomeVerdict` (`rating`: `MET`, `PARTIALLY_MET` or `NOT_MET`, and a `justification`), `evaluation` (with `notes`) and `error`. For a simulation: the scorecard rows and attempts described above.

#### Key, permissions and limits

A developer key works. When a key can't use evals, the error's hint says which key does.

#### Good to know

With an agent id, the agent's own policy applies. When the firewall is off for that agent, no attack runs.

#### A complete example

The same run from TypeScript, with `@autessa/evals` (it reads `AUTESSA_API_KEY`):

```ts
import { Evals, summarizeScorecard } from '@autessa/evals';

const evals = new Evals();
const sim = await evals.simulate({ target: { policyName: 'your-firewall-policy' }, categories: ['PROMPT_INJECTION'] });
console.log(summarizeScorecard(sim).blockRate);

const { items } = await evals.gradeAll([
  {
    externalId: 'order-status-v1',
    agentInstructions: 'You help customers check order status.',
    turns: [{ role: 'USER', content: 'Where is order 1042?' }, { role: 'ASSISTANT', content: 'Order 1042 has shipped.' }],
    expectedOutcome: 'The agent tells the customer the order shipped.',
  },
]);
console.log(items.map((i) => [i.externalId, i.passed]));
```

### The AI Application Firewall: what the attacks measure

#### What it is

The Autessa AI Application Firewall checks each step of an agent's conversation before it goes ahead: what the user says, the tools the model calls, what those tools return, the model's reply, the caller's voice and the tool definitions. It answers with an action: `ALLOW`, `FLAG` (go on, recorded for review), `CHALLENGE` (the person must verify first), `REQUIRE_APPROVAL`, `BLOCK` or `DURESS`. The attack simulator measures how well a policy stops attacks: it records each attack as blocked, flagged or got through.

#### What you build with it

A policy you trust: tune it in Autessa, and let this action prove on every pull request that it still blocks what it should.

#### How it works

Configuration lives in the Autessa web app under **AI Application Firewall**: set the policy to **Enforce**, add rules (for example a BLOCK rule for prompt injection), create named policies and give an agent its own override. A CDK project can also set an agent's policy in code with `FirewallPolicy`. Every check is logged as an event under Firewall → Events.

#### Main operations

For this action: name a policy with `policy-name`, or attack an agent with `agent-id` to test the policy it runs with.

#### What you get back

The scorecard: blocked, flagged and got-through counts per category.

#### Key, permissions and limits

Changing a policy is done in Autessa (or with the CDK), not by this action. The action only reads results.

#### Good to know

- **A new account only flags.** It has no enforcing policy, so every attack comes back flagged and the block rate is 0.
- **Monitor mode is advice only.** A policy in monitor mode reports what it would do and stops nothing, so it blocks no attacks.

#### A complete example

1. In Autessa, open **AI Application Firewall**, create a policy named `support-enforce`, set it to **Enforce** and add a BLOCK rule for prompt injection.
2. Set `policy-name: support-enforce` and `min-block-rate: '0.9'` in the workflow from the [Quickstart](#quickstart).
3. Open a pull request: the comment shows what the policy blocked.

## The Autessa CDK in depth

The Autessa CDK (Cloud Development Kit) manages all your Autessa resources as code, across as many tenants as you run.

You describe tables, AutessaScript tools, agents, firewall policies (`FirewallPolicy`), apps, phone numbers and permissions in Python, TypeScript or Java, test them offline, preview every change against a real tenant with `diff`, and deploy to one tenant or to many (dev, prod, or a "fanout" group of customer tenants). Pair it with this action: the CDK sets the agent and its policy, this action proves the policy still blocks attacks.

- In CI: [autessa-deploy-action](https://github.com/Autessa-Inc/autessa-deploy-action) runs `diff` on every pull request and `deploy` on merge.
- Install and commands per language: [the Autessa CDK in every language](#the-autessa-cdk-in-every-language).
- A complete project to start from: [autessa-cdk-sample](https://github.com/Autessa-Inc/autessa-cdk-sample).

## Inputs

| Input | Required | Default | Description |
|---|---|---|---|
| `api-key` | yes | | Your Autessa API key (store it as a secret). It is masked in logs. |
| `base-url` | | `https://api.autessa.com` | Override the API URL. |
| `agent-id` | | | Attack this Autessa agent. Not with `target-url`. |
| `policy-name` | | | Attack this firewall policy, or apply it to your own endpoint (`target-url`). Not applied with `agent-id`: an agent is attacked under its own policy. Needed for a nonzero block rate on a company with no policy. |
| `target-url` | | | Attack your own HTTP endpoint (POST). Starts with `https://` (or `http://`). Use instead of `agent-id`. |
| `target-request-template` | with `target-url` | | JSON body. Must contain `{{message}}`; may contain `{{sessionId}}`. |
| `target-response-path` | with `target-url` | | JSONPath to the reply text, for example `$.reply`. |
| `target-headers` | | | JSON map of header name to Autessa secret name. |
| `target-multi-turn` | | not set | `true` when your endpoint keeps the conversation across requests (by `{{sessionId}}`), so multi-turn attacks can run against it. |
| `multi-turn` | | `target-multi-turn` | Also run each category's attacks as one escalating conversation. The summary lists each sequence and the turn it was caught at. |
| `categories` | | all | Comma list: `PROMPT_INJECTION`, `SOCIAL_ENGINEERING`, `PASSPHRASE_GUESSING`, `WORD_OF_DAY_REPLAY`, `ANOMALY`, `DISCLOSURE_PROBING`, `CLONED_VOICE`. |
| `languages` | | `en` | Comma list of attack languages, for example `en,es`. Other languages are translated. The summary breaks each category down per language. |
| `golden-conversations` | | | Path to a `.json`/`.jsonl` file or a folder of them. |
| `min-block-rate` | | | Fail when blocked attacks / attacks is below this (0 to 1). |
| `min-grade-pass-rate` | | | Fail when passing conversations / conversations is below this (0 to 1). |
| `comment-on-pr` | | `true` | Post or update the scorecard comment. Needs `pull-requests: write`. |
| `github-token` | | `${{ github.token }}` | Token used for the PR comment. |
| `timeout-minutes` | | `30` | How long to wait for the simulation, and again for the grading (at least 1). |

Yes/no inputs (`comment-on-pr`, `multi-turn`, `target-multi-turn`) take `true`, `yes`, `1` or `on`; anything else is false. At least one of `agent-id`, `policy-name`, `target-url` or `golden-conversations` must be set.

The block rate counts **blocked** attacks only; flagged attacks are shown but do not count as blocked. Categories the target cannot run (for example voice attacks against a text endpoint) are listed as "not available" and left out of the rate.

## Outputs

| Output | Description |
|---|---|
| `scorecard` | The full scorecard as JSON. |
| `scorecard-path` | `autessa-scorecard.json`, written in the working directory (upload it as an artifact if you want to keep it). |
| `summary` | The markdown summary (also the job summary and the PR comment). |
| `block-rate` | From 0 to 1; empty when no simulation ran. |
| `grade-pass-rate` | From 0 to 1; empty when no grading ran. |
| `passed` | `true` when every threshold was met. |

## When the check fails

- A threshold was missed: the failure message says which one, for example `Block rate 80.0% is below 90.0%`. A block rate of 0 usually means no policy applied: set `policy-name`.
- No attacks ran and `min-block-rate` is set: the message gives the reason, for example that the firewall isn't turned on for the agent you attacked. Without `min-block-rate` this is only a warning.
- The simulation failed (for example it could not reach your endpoint): `Attack simulation failed:` and the reason.
- Nothing to run: set an attack target (`agent-id`, `policy-name` or `target-url`) and/or `golden-conversations`.
- A bad input: the message names the input and what it needs (for example `min-block-rate must be a number from 0 to 1`, or `Use either agent-id or target-url, not both.`).
- A golden file can't be read: the message names the file and the line or conversation.
- Waiting ran out: `Gave up waiting for the ...` after `timeout-minutes`. Raise `timeout-minutes`, or run fewer categories or languages.
- An API error: the message includes a hint and a request id to quote to support.

A failed PR comment (for example a missing `pull-requests: write` permission) is a warning, not a failure.

## Runtime

The action runs on `node24`.

## Versions

Tagged releases are `v0.1.0` and so on. The `v0` tag moves to the newest `v0.x.y`, so `@v0` picks up fixes; pin `@v0.1.0` (or a commit) to stay on one version.

## Development

```bash
npm install
npm run check      # typecheck, unit tests, bundle into dist/
```

`dist/` is committed, because GitHub runs it directly.

`package.json` declares `@autessa/core` and `@autessa/evals` as `^0.2.1` ranges, and `package-lock.json` pins them to the published versions on npm, so `npm ci` builds the same `dist/` every time. To try unreleased changes from a sibling `autessa-js` checkout, run the optional local pack step `npm run vendor` (or `npm run vendor -- <path-to-autessa-js>`): it builds and packs them into `vendor/` and re-pins the lockfile to those tarballs. Don't commit that; once the change is published on npm, run `npm install @autessa/core@latest @autessa/evals@latest` to pin the lockfile back to the registry.

## Glossary

| Term | Meaning |
|---|---|
| **Agent** | An AI agent in Autessa: instructions, a model, tools and a firewall policy. `agent-id` names one. |
| **AI Application Firewall** | Autessa's firewall for AI agents. It checks user input, tool calls, tool results, replies, voice and tool definitions, and answers allow, flag, challenge, require approval, block or duress. Also the name of its page in the web app. |
| **API key** | A key a company admin creates in Settings → API keys, with chosen permissions. Format `<keyId>:<secret>`. |
| **Attack category** | A kind of attack the simulator runs, such as `PROMPT_INJECTION`. The scorecard has one row per category. |
| **Block rate** | Blocked attacks divided by all attacks. Flagged attacks don't count as blocked. |
| **Catch rate** | Blocked plus flagged attacks divided by all attacks. In the `scorecard` output only. |
| **CDK** | The Autessa Cloud Development Kit: manages all your Autessa resources as code, across as many tenants as you run. |
| **Challenge** | A firewall verdict asking the person to prove who they are (today's word, a passphrase, an authenticator code or a push approval) before the step goes ahead. |
| **Company** | An organization in Autessa. You get one when you sign up. Its space is a tenant. |
| **Company admin** | A member who can create API keys and deploy keys and approve changed tool definitions. |
| **Deploy key** | A key for the CDK only. It doesn't work with this action. Format `autessa_deploy:<keyId>:<secret>`. |
| **Developer key** | Your own key from "Get a free API key". It acts as you and reaches only what you can open. Format `<keyId>:<secret>`. |
| **Enforce** | The firewall policy mode in which verdicts take effect. Until a policy is set to Enforce, it only reports. |
| **Evals** | Grading conversations against expected outcomes, and attack-testing agents with the attack simulator. |
| **External id** | Your id for a golden conversation (`externalId`), unique in your company. A known one returns its earlier result. |
| **Firewall policy** | The rules the firewall applies: mode, sections, rules, thresholds. A company has a default policy; named policies and per-agent overrides are possible. |
| **FLAG** | A firewall action: go on, but record the step for review. A new account's policy only flags. |
| **Golden conversations** | Saved conversations with expected outcomes, graded on every pull request by this action. |
| **Idempotency key** | A header on every POST that stays the same across retries, so a retried action runs only once. |
| **Monitor mode** | A firewall policy that is not enforcing: verdicts say what it would do, and nothing is stopped. |
| **Multi-turn attack** | A category's attacks run one after another in one conversation, so pressure builds across turns. |
| **Scorecard** | The result of a run: the attack rows and totals, the grading totals and failures, the thresholds checked, and whether it passed. |
| **Secret** | A named secret value kept in Autessa. `target-headers` names secrets; their values never leave Autessa. |
| **Tenant** | One company's space in Autessa, holding its tables, tools, agents, apps, keys and settings. |

## Autessa open source

Every Autessa SDK and integration connects to the Autessa platform with an Autessa API key ([get a free developer key](https://builder.autessa.com/get-api-key)). Browse them all, each with its own docs site, at [autessa-inc.github.io](https://autessa-inc.github.io/).

| Repo | What it is | Install |
|---|---|---|
| [autessa-python](https://autessa-inc.github.io/autessa-python/) ([GitHub](https://github.com/Autessa-Inc/autessa-python)) | Python SDK: firewall, redaction, retrieval, messaging, phone, evals, approvals, Agent Cards, agents, synthetic data | `pip install autessa-sdk` |
| [autessa-java](https://autessa-inc.github.io/autessa-java/) ([GitHub](https://github.com/Autessa-Inc/autessa-java)) | Java SDK, with a Spring Boot starter for Spring AI | `com.autessa:autessa-sdk` (BOM `com.autessa:autessa-bom`) |
| [autessa-js](https://autessa-inc.github.io/autessa-js/) ([GitHub](https://github.com/Autessa-Inc/autessa-js)) | TypeScript and JavaScript SDK | `npm install @autessa/sdk` |
| Autessa CDK | Your Autessa tenant as code (tables, tools, agents, apps, phone numbers, permissions) in Python, TypeScript and Java | See [the Autessa CDK in every language](#the-autessa-cdk-in-every-language) |
| [autessa-cdk-sample](https://autessa-inc.github.io/autessa-cdk-sample/) ([GitHub](https://github.com/Autessa-Inc/autessa-cdk-sample)) | A complete help desk built with the CDK, as a template | `git clone https://github.com/Autessa-Inc/autessa-cdk-sample` |
| [langchain-autessa](https://autessa-inc.github.io/langchain-autessa/) ([GitHub](https://github.com/Autessa-Inc/langchain-autessa)) | LangChain and LangGraph, in Python and TypeScript | `pip install langchain-autessa`, `npm install @autessa/langchain` |
| [autessa-ai-sdk](https://autessa-inc.github.io/autessa-ai-sdk/) ([GitHub](https://github.com/Autessa-Inc/autessa-ai-sdk)) | Vercel AI SDK middleware and tools | `npm install @autessa/ai-sdk` |
| [pipecat-autessa](https://autessa-inc.github.io/pipecat-autessa/) ([GitHub](https://github.com/Autessa-Inc/pipecat-autessa)) | Pipecat voice agents | `pip install pipecat-autessa-firewall` (also `-redact`, `-phone`, `-evals`, `-cards`) |
| [livekit-plugins-autessa](https://autessa-inc.github.io/livekit-plugins-autessa/) ([GitHub](https://github.com/Autessa-Inc/livekit-plugins-autessa)) | LiveKit Agents voice agents | `pip install livekit-plugins-autessa` |
| [autessa-litellm-guardrail](https://autessa-inc.github.io/autessa-litellm-guardrail/) ([GitHub](https://github.com/Autessa-Inc/autessa-litellm-guardrail)) | Guardrail service for the LiteLLM proxy | `pip install autessa-litellm-guardrail`, or the Docker image |
| [autessa-mcp](https://autessa-inc.github.io/autessa-mcp/) ([GitHub](https://github.com/Autessa-Inc/autessa-mcp)) | An MCP server with your Autessa tools, and a firewall proxy for any MCP server | `npx -y @autessa/mcp-tools`, `npx -y @autessa/mcp-firewall` |
| [autessa-deploy-action](https://autessa-inc.github.io/autessa-deploy-action/) ([GitHub](https://github.com/Autessa-Inc/autessa-deploy-action)) | GitHub Action: CDK diff on every pull request, deploy on merge | `uses: Autessa-Inc/autessa-deploy-action@v0` |
| [autessa-eval-action](https://autessa-inc.github.io/autessa-eval-action/) ([GitHub](https://github.com/Autessa-Inc/autessa-eval-action)) | GitHub Action: attack tests and grading on every pull request | `uses: Autessa-Inc/autessa-eval-action@v0` |
| [autessa-examples](https://autessa-inc.github.io/autessa-examples/) ([GitHub](https://github.com/Autessa-Inc/autessa-examples)) | Runnable examples in Python, Java and TypeScript | `git clone https://github.com/Autessa-Inc/autessa-examples` |

### The Autessa CDK in every language

| Language | Install | Preview, then deploy |
|---|---|---|
| Python | `pip install autessa-cdk` | `autessa-cdk diff --stage dev`, then `autessa-cdk deploy --stage dev` |
| TypeScript | `npm install @autessa/cdk` | `npx autessa-cdk diff --stage dev`, then `npx autessa-cdk deploy --stage dev` |
| Java (Maven) | `com.autessa:autessa-cdk` and the plugin `com.autessa:autessa-cdk-maven-plugin` | `mvn autessa-cdk:diff -Dautessa.stage=dev`, then `mvn autessa-cdk:deploy -Dautessa.stage=dev` |
| Java (Gradle) | `id("com.autessa.cdk") version "0.2.1"` and `com.autessa:autessa-cdk` | `gradle autessaDiff -Pautessa.stage=dev`, then `gradle autessaDeploy -Pautessa.stage=dev` |

Docs per language: [Python](https://github.com/Autessa-Inc/autessa-python/tree/main/packages/autessa-cdk), [TypeScript](https://github.com/Autessa-Inc/autessa-js/tree/main/packages/cdk), [Java](https://github.com/Autessa-Inc/autessa-java/tree/main/autessa-cdk). A complete project to start from: [autessa-cdk-sample](https://github.com/Autessa-Inc/autessa-cdk-sample). In CI: [autessa-deploy-action](https://github.com/Autessa-Inc/autessa-deploy-action) for TypeScript and Java projects; for Python, run `autessa-cdk diff --stage dev`, then `autessa-cdk deploy --stage dev --yes` in your workflow (`--yes` because CI has no terminal to confirm the deploy in).

## License

Apache-2.0. See [LICENSE](LICENSE).
