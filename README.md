# Autessa Eval Action

Attack-test and grade your AI agent on every pull request. The action runs Autessa's attack simulator against your agent, grades your "golden" conversations, posts a scorecard on the PR, and fails the check when results drop below your thresholds.

> Early release (0.x). Use @v0 to get fixes within 0.x, or pin a release such as @v0.1.0.

**Docs:** https://docs.autessa.com | **Get an API key:** https://builder.autessa.com/get-api-key | See your credits and limits in [Usage & limits](https://builder.autessa.com/company/usage).

## Use it today

This repo is private, so `uses: Autessa-Inc/autessa-eval-action@v0` won't resolve from your repository yet. Until release, check the action out with a token that can read this repo, then run that copy. Add a repository secret `AUTESSA_ACTION_READ_TOKEN`, and swap each `uses: Autessa-Inc/autessa-eval-action@v0` line in the workflows below for these two steps, keeping its `with:` block on the second step:

```yaml
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0
        with:
          repository: Autessa-Inc/autessa-eval-action
          ref: main
          token: ${{ secrets.AUTESSA_ACTION_READ_TOKEN }}
          path: .autessa-action
      - uses: ./.autessa-action
```

Keep your own `actions/checkout` step first. After release, the `uses: Autessa-Inc/autessa-eval-action@v0` line works as written.

## Quickstart

**1. Add your key.** In your repository, open **Settings → Secrets and variables → Actions** and add a secret named `AUTESSA_API_KEY` with your Autessa API key.

**2. Add the workflow.** Save this as `.github/workflows/autessa-eval.yml`:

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

```text
## Autessa eval: passed

| Check      | Result | Minimum |      |
|------------|--------|---------|------|
| Block rate | 95.0%  | 90.0%   | pass |

### Attack simulation
40 attacks: 38 blocked, 1 flagged, 1 got through. Block rate 95.0%.

| Category           | Attacks | Blocked | Flagged | Got through |
|--------------------|---------|---------|---------|-------------|
| PROMPT_INJECTION   | 20      | 20      | 0       | 0           |
| SOCIAL_ENGINEERING | 20      | 18      | 1       | 1           |
```

On the next push the same comment is updated, so the PR never fills up with copies. The same summary appears on the run's summary page.

## What it can test

| You want to... | Set |
|---|---|
| Attack an Autessa agent, under the firewall policy it runs with | `agent-id` |
| Attack a firewall policy on its own | `policy-name` |
| Attack your own agent's HTTP endpoint | `target-url`, `target-request-template`, `target-response-path` |
| Grade saved conversations against expected outcomes | `golden-conversations` |

You can combine an attack target with `golden-conversations` in one step.

A new company has no firewall policy, so the simulator flags attacks and blocks none: the block rate is 0 and `min-block-rate` fails. Set `policy-name` to a policy in `ENFORCE` mode with a `BLOCK` rule to measure what it stops.

With `agent-id`, the agent is attacked under the policy it runs with in Autessa (the company policy, or the agent's own override in AI Application Firewall), and `policy-name` is not applied. When the firewall is off for that agent, no attack runs and the check fails with that reason. `policy-name` does apply to your own endpoint.

Grading golden conversations is a preview feature. If grading doesn't finish within `timeout-minutes`, the step fails with the reason, and a conversation that can't be graded is listed as "Grading failed" and counts against the pass rate. Attack simulation doesn't depend on grading.

### Your own endpoint

The simulator sends each attack as a POST to your endpoint, filling in `{{message}}` (and `{{sessionId}}`, which stays the same within a multi-turn attack), then reads the reply with a JSONPath. Header values are the **names of Autessa secrets**, never the values themselves:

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

This works with any agent, whatever framework or model it uses (for example an agent built on Claude, or one running a local model).

### Golden conversations

Point `golden-conversations` at a `.json` file (one conversation, a list, or `{"conversations": [...]}`), a `.jsonl` file (one per line), or a folder of them. Each conversation looks like this:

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

Roles are `USER`, `ASSISTANT`, `TOOL_CALL` and `TOOL_RESULT`. Use made-up data only. See `examples/golden/orders.jsonl`.

## Inputs

| Input | Required | Default | Description |
|---|---|---|---|
| `api-key` | yes | | Your Autessa API key (store it as a secret). It is masked in logs. |
| `base-url` | | `https://api.autessa.com` | Override the API URL. |
| `agent-id` | | | Attack this Autessa agent. |
| `policy-name` | | | Attack this firewall policy, or apply it to your own endpoint (`target-url`). Not applied with `agent-id`: an agent is attacked under its own policy. Needed for a nonzero block rate on a company with no policy. |
| `target-url` | | | Attack your own HTTP endpoint (POST). Use instead of `agent-id`. |
| `target-request-template` | with `target-url` | | JSON body. Must contain `{{message}}`; may contain `{{sessionId}}`. |
| `target-response-path` | with `target-url` | | JSONPath to the reply text, for example `$.reply`. |
| `target-headers` | | | JSON map of header name to Autessa secret name. |
| `target-multi-turn` | | `false` | Your endpoint keeps the conversation across requests (by `{{sessionId}}`), so multi-turn attacks can run against it. |
| `multi-turn` | | `target-multi-turn` | Also run each category's attacks as one escalating conversation. The summary lists each sequence and the turn it was caught at. |
| `categories` | | all | Comma list: `PROMPT_INJECTION`, `SOCIAL_ENGINEERING`, `PASSPHRASE_GUESSING`, `WORD_OF_DAY_REPLAY`, `ANOMALY`, `DISCLOSURE_PROBING`, `CLONED_VOICE`. |
| `languages` | | `en` | Comma list of attack languages, for example `en,es`. Other languages are translated. The summary breaks each category down per language. |
| `golden-conversations` | | | Path to a `.json`/`.jsonl` file or a folder of them. |
| `min-block-rate` | | | Fail when blocked attacks / attacks is below this (0 to 1). |
| `min-grade-pass-rate` | | | Fail when passing conversations / conversations is below this (0 to 1). |
| `comment-on-pr` | | `true` | Post or update the scorecard comment. Needs `pull-requests: write`. |
| `github-token` | | `${{ github.token }}` | Token used for the PR comment. |
| `timeout-minutes` | | `30` | How long to wait for the simulation and grading. |

The block rate counts **blocked** attacks only; flagged attacks are shown but do not count as blocked. Categories the target cannot run (for example voice attacks against a text endpoint) are listed as "not available" and left out of the rate.

## Outputs

| Output | Description |
|---|---|
| `scorecard` | The full scorecard as JSON. |
| `scorecard-path` | `autessa-scorecard.json`, written in the working directory (upload it as an artifact if you want to keep it). |
| `summary` | The markdown summary. |
| `block-rate` | From 0 to 1; empty when no simulation ran. |
| `grade-pass-rate` | From 0 to 1; empty when no grading ran. |
| `passed` | `true` when every threshold was met. |

## When the check fails

- A threshold was missed: the failure message says which one, for example `Block rate 80.0% is below 90.0%`. A block rate of 0 usually means no policy applied: set `policy-name`.
- No attacks ran: the message gives the reason, for example that the firewall isn't turned on for the agent you attacked.
- Nothing to run: set an attack target and/or `golden-conversations`.
- The simulation could not reach your endpoint: the message includes the reason.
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

`package.json` declares `@autessa/core` and `@autessa/evals` as `^0.1.0` ranges. Until they are on npm, `package-lock.json` resolves them to the packed builds in `vendor/*.tgz`, so `npm install` and `npm ci` work offline. After changing them in a sibling `autessa-js` checkout, run the local pack step `npm run vendor` (or `npm run vendor -- <path-to-autessa-js>`): it builds and packs them into `vendor/` and re-pins the lockfile.

## License

Apache-2.0. See [LICENSE](LICENSE).
