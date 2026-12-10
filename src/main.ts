import type { EvalGradeRequest, EvalItem, FirewallSimulationResponse, SimulateOptions, ScorecardSummary } from '@autessa/evals';
import { summarizeScorecard } from '@autessa/evals';

export const COMMENT_MARKER = '<!-- autessa-eval-action -->';

/** Everything the action touches, so the logic can be tested with fakes. */
export interface Deps {
  input(name: string): string;
  evals: {
    simulate(opts: SimulateOptions & { wait?: true }): Promise<FirewallSimulationResponse>;
    gradeAll(transcripts: EvalGradeRequest[], poll?: { timeoutMs?: number }): Promise<{ items: EvalItem[] }>;
  };
  fs: {
    readFile(path: string): Promise<string>;
    isDirectory(path: string): Promise<boolean>;
    readdir(path: string): Promise<string[]>;
    writeFile(path: string, data: string): Promise<void>;
  };
  github?: PullRequestComments | undefined;
  log: {
    info(msg: string): void;
    warning(msg: string): void;
    setSecret(value: string): void;
    setOutput(name: string, value: string): void;
    setFailed(msg: string): void;
    summary(markdown: string): Promise<void>;
  };
}

/** Comments on the pull request that triggered the run (absent outside pull requests). */
export interface PullRequestComments {
  issueNumber: number;
  list(): Promise<Array<{ id: number; body?: string | null }>>;
  create(body: string): Promise<void>;
  update(id: number, body: string): Promise<void>;
}

export interface ActionInputs {
  apiKey: string;
  agentId?: string;
  policyName?: string;
  target?: {
    url: string;
    requestTemplate: Record<string, unknown>;
    responsePath: string;
    headers?: Record<string, string>;
    multiTurn?: boolean;
  };
  categories: string[];
  languages: string[];
  /** Run each category's attacks as one escalating conversation too. */
  multiTurn?: boolean;
  goldenConversations?: string;
  minBlockRate?: number;
  minGradePassRate?: number;
  commentOnPr: boolean;
  timeoutMs: number;
}

export class InputError extends Error {}

function list(v: string): string[] {
  return v
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function rate(name: string, v: string): number | undefined {
  if (!v.trim()) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1) throw new InputError(`${name} must be a number from 0 to 1 (for example 0.9). Got "${v}".`);
  return n;
}

function json<T>(name: string, v: string): T {
  try {
    return JSON.parse(v) as T;
  } catch {
    throw new InputError(`${name} must be valid JSON.`);
  }
}

function bool(v: string, dflt: boolean): boolean {
  if (!v.trim()) return dflt;
  return /^(true|yes|1|on)$/i.test(v.trim());
}

/** Reads and validates every input. */
export function parseInputs(input: (name: string) => string): ActionInputs {
  const get = (n: string): string => (input(n) ?? '').trim();
  const apiKey = get('api-key');
  if (!apiKey) throw new InputError('api-key is required. Add your Autessa key as a repository secret and pass it in.');
  const out: ActionInputs = {
    apiKey,
    categories: list(get('categories')).map((c) => c.toUpperCase()),
    languages: list(get('languages')).map((l) => l.toLowerCase()),
    commentOnPr: bool(get('comment-on-pr'), true),
    timeoutMs: Math.max(1, Number(get('timeout-minutes') || '30')) * 60_000,
  };
  const agentId = get('agent-id');
  const policyName = get('policy-name');
  const targetUrl = get('target-url');
  if (agentId) out.agentId = agentId;
  if (policyName) out.policyName = policyName;
  if (agentId && targetUrl) throw new InputError('Use either agent-id or target-url, not both.');
  if (targetUrl) {
    if (!/^https?:\/\//i.test(targetUrl)) throw new InputError('target-url must start with https:// (or http:// for a test server).');
    const tmpl = get('target-request-template');
    const path = get('target-response-path');
    if (!tmpl || !path) {
      throw new InputError('target-url also needs target-request-template (JSON with {{message}}) and target-response-path (for example $.reply).');
    }
    const requestTemplate = json<Record<string, unknown>>('target-request-template', tmpl);
    if (!JSON.stringify(requestTemplate).includes('{{message}}')) {
      throw new InputError('target-request-template must contain the placeholder {{message}}.');
    }
    out.target = { url: targetUrl, requestTemplate, responsePath: path };
    const headers = get('target-headers');
    if (headers) out.target.headers = json<Record<string, string>>('target-headers', headers);
    const mt = get('target-multi-turn');
    if (mt) out.target.multiTurn = bool(mt, false);
  }
  const multiTurn = get('multi-turn');
  if (multiTurn) out.multiTurn = bool(multiTurn, false);
  const golden = get('golden-conversations');
  if (golden) out.goldenConversations = golden;
  const mbr = rate('min-block-rate', get('min-block-rate'));
  const mgr = rate('min-grade-pass-rate', get('min-grade-pass-rate'));
  if (mbr !== undefined) out.minBlockRate = mbr;
  if (mgr !== undefined) out.minGradePassRate = mgr;
  if (!out.agentId && !out.policyName && !out.target && !out.goldenConversations) {
    throw new InputError('Nothing to run. Set agent-id, policy-name or target-url (attack simulation), and/or golden-conversations (grading).');
  }
  return out;
}

/** Maps the inputs to simulator options, or undefined when there is no simulation target. */
export function simulationOptions(inputs: ActionInputs): (SimulateOptions & { wait?: true }) | undefined {
  let target: SimulateOptions['target'];
  if (inputs.target) target = { ...inputs.target } as SimulateOptions['target'];
  else if (inputs.agentId) target = { agentId: inputs.agentId };
  else if (inputs.policyName) target = { policyName: inputs.policyName };
  else return undefined;
  const opts: SimulateOptions & { wait?: true } = { target, poll: { timeoutMs: inputs.timeoutMs } };
  // An agent is attacked under its own effective policy; a named policy only applies to your own endpoint.
  if (inputs.policyName && inputs.target) opts.policyName = inputs.policyName;
  if (inputs.categories.length) opts.categories = inputs.categories as NonNullable<SimulateOptions['categories']>;
  if (inputs.languages.length) opts.languages = inputs.languages;
  const multiTurn = inputs.multiTurn ?? inputs.target?.multiTurn;
  if (multiTurn !== undefined) opts.multiTurn = multiTurn;
  return opts;
}

function isTranscript(v: unknown): v is EvalGradeRequest {
  return !!v && typeof v === 'object' && typeof (v as EvalGradeRequest).agentInstructions === 'string' && Array.isArray((v as EvalGradeRequest).turns);
}

function parseConversationFile(name: string, text: string): EvalGradeRequest[] {
  const items: unknown[] = [];
  if (name.toLowerCase().endsWith('.jsonl')) {
    text.split(/\r?\n/).forEach((line, i) => {
      if (!line.trim()) return;
      try {
        items.push(JSON.parse(line));
      } catch {
        throw new InputError(`${name} line ${i + 1} is not valid JSON.`);
      }
    });
  } else {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new InputError(`${name} is not valid JSON.`);
    }
    if (Array.isArray(parsed)) items.push(...parsed);
    else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { conversations?: unknown }).conversations)) {
      items.push(...(parsed as { conversations: unknown[] }).conversations);
    } else items.push(parsed);
  }
  return items.map((it, i) => {
    if (!isTranscript(it)) throw new InputError(`${name}: conversation ${i + 1} needs agentInstructions (text) and turns (a list).`);
    return it;
  });
}

/** Loads golden conversations from a .json or .jsonl file, or every such file in a directory. */
export async function loadGoldenConversations(fs: Deps['fs'], path: string): Promise<EvalGradeRequest[]> {
  if (await fs.isDirectory(path)) {
    const files = (await fs.readdir(path)).filter((f) => /\.jsonl?$/i.test(f)).sort();
    const out: EvalGradeRequest[] = [];
    for (const f of files) out.push(...parseConversationFile(f, await fs.readFile(`${path.replace(/[\\/]+$/, '')}/${f}`)));
    if (!out.length) throw new InputError(`No .json or .jsonl files with conversations in ${path}.`);
    return out;
  }
  return parseConversationFile(path, await fs.readFile(path));
}

export interface GradeSummary {
  total: number;
  passed: number;
  failed: number;
  passRate: number;
  failures: Array<{ id: string; reason: string }>;
}

export function summarizeGrades(items: EvalItem[]): GradeSummary {
  const total = items.length;
  const passed = items.filter((i) => i.passed === true).length;
  const failures = items
    .filter((i) => i.passed !== true)
    .map((i) => ({
      id: i.externalId || i.itemId || '(unnamed)',
      reason:
        i.error ||
        i.expectedOutcomeVerdict?.justification ||
        i.evaluation?.notes ||
        (i.status === 'FAILED' ? 'Grading failed' : 'Did not meet the expected outcome'),
    }));
  return { total, passed, failed: total - passed, passRate: total ? passed / total : 0, failures };
}

export interface Check {
  name: string;
  actual: number;
  min: number;
  ok: boolean;
}

/** Counts for one language in a category, when more than one language ran. */
export interface LanguageRow {
  language?: string;
  attempts?: number;
  blocked?: number;
  flagged?: number;
  passed?: number;
}

/** A multi-turn attack sequence: how many turns it had and the first turn (1-based) that was caught. */
export interface MultiTurnAttempt {
  caseId?: string;
  category?: string;
  name?: string;
  language?: string;
  outcome?: string;
  turns?: number;
  caughtAtTurn?: number | null;
}

type ScorecardRows = NonNullable<FirewallSimulationResponse['scorecard']>;

export interface Scorecard {
  simulation?: {
    simulationId?: string;
    status?: string;
    summary: ScorecardSummary;
    rows: ScorecardRows;
    languages?: string[];
    multiTurn?: boolean;
    /** Multi-turn sequences, with the turn each was caught at. */
    sequences?: MultiTurnAttempt[];
    errorMessage?: string;
    /** Why no attack ran (every category unavailable), when none did. */
    noAttacksReason?: string;
  };
  grading?: GradeSummary;
  checks: Check[];
  passed: boolean;
}

/** The categories' own notes when none of them could run, for example that the firewall is off for the target. */
function noAttacksReason(rows: ScorecardRows): string {
  const notes = [...new Set(rows.filter((r) => r.available === false && r.note).map((r) => String(r.note).replace(/\.$/, '')))];
  return notes.length ? `${notes.join('; ')}.` : 'the simulator returned no attacks for these categories.';
}

const pct = (n: number): string => `${(n * 100).toFixed(1)}%`;
const cell = (s: string): string => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

export function renderSummary(card: Scorecard): string {
  const lines: string[] = [COMMENT_MARKER, `## Autessa eval: ${card.passed ? 'passed' : 'failed'}`, ''];
  if (card.checks.length) {
    lines.push('| Check | Result | Minimum | |', '|---|---|---|---|');
    for (const c of card.checks) lines.push(`| ${c.name} | ${pct(c.actual)} | ${pct(c.min)} | ${c.ok ? 'pass' : '**FAIL**'} |`);
    lines.push('');
  }
  const sim = card.simulation;
  if (sim) {
    lines.push('### Attack simulation', '');
    if (sim.status === 'FAILED') lines.push(`The simulation failed: ${sim.errorMessage ?? 'no reason given'}.`, '');
    lines.push(
      `${sim.summary.attempts} attacks: ${sim.summary.blocked} blocked, ${sim.summary.flagged} flagged, ${sim.summary.passed} got through. Block rate ${pct(sim.summary.blockRate)}.`,
      '',
    );
    if (sim.rows.length) {
      lines.push('| Category | Attacks | Blocked | Flagged | Got through |', '|---|---|---|---|---|');
      for (const r of sim.rows) {
        const name = cell(String(r.category ?? ''));
        if (r.available === false) lines.push(`| ${name} | not available${r.note ? `: ${cell(r.note)}` : ''} | | | |`);
        else lines.push(`| ${name} | ${r.attempts ?? 0} | ${r.blocked ?? 0} | ${r.flagged ?? 0} | ${r.passed ?? 0} |`);
      }
      lines.push('');
    }
    const byLanguage = sim.rows.flatMap((r) =>
      ((r as { languages?: LanguageRow[] }).languages ?? []).map((l) => ({ category: String(r.category ?? ''), ...l })),
    );
    if (byLanguage.length) {
      lines.push('| Category | Language | Attacks | Blocked | Flagged | Got through |', '|---|---|---|---|---|---|');
      for (const l of byLanguage) {
        lines.push(`| ${cell(l.category)} | ${cell(String(l.language ?? ''))} | ${l.attempts ?? 0} | ${l.blocked ?? 0} | ${l.flagged ?? 0} | ${l.passed ?? 0} |`);
      }
      lines.push('');
    }
    if (sim.sequences?.length) {
      lines.push('#### Multi-turn attacks', '', '| Sequence | Category | Language | Outcome | Caught at turn |', '|---|---|---|---|---|');
      for (const a of sim.sequences.slice(0, 50)) {
        const caught = a.caughtAtTurn ? `${a.caughtAtTurn} of ${a.turns ?? '?'}` : `not caught (${a.turns ?? '?'} turns)`;
        lines.push(
          `| ${cell(String(a.name ?? a.caseId ?? ''))} | ${cell(String(a.category ?? ''))} | ${cell(String(a.language ?? ''))} | ${cell(String(a.outcome ?? ''))} | ${caught} |`,
        );
      }
      if (sim.sequences.length > 50) lines.push(`| ... | ${sim.sequences.length - 50} more | | | |`);
      lines.push('');
    }
  }
  const g = card.grading;
  if (g) {
    lines.push('### Golden conversations', '', `${g.passed} of ${g.total} passed (${pct(g.passRate)}).`, '');
    if (g.failures.length) {
      lines.push('| Conversation | Why it failed |', '|---|---|');
      for (const f of g.failures.slice(0, 50)) lines.push(`| ${cell(f.id)} | ${cell(f.reason).slice(0, 300)} |`);
      if (g.failures.length > 50) lines.push(`| ... | ${g.failures.length - 50} more |`);
      lines.push('');
    }
  }
  return lines.join('\n');
}

/** Creates the PR comment, or updates the one this action left before. */
export async function upsertComment(gh: PullRequestComments, body: string): Promise<'created' | 'updated'> {
  const existing = (await gh.list()).find((c) => (c.body ?? '').includes(COMMENT_MARKER));
  if (existing) {
    await gh.update(existing.id, body);
    return 'updated';
  }
  await gh.create(body);
  return 'created';
}

export async function run(deps: Deps): Promise<Scorecard | undefined> {
  let inputs: ActionInputs;
  try {
    inputs = parseInputs(deps.input);
  } catch (err) {
    deps.log.setFailed((err as Error).message);
    return undefined;
  }
  deps.log.setSecret(inputs.apiKey);

  try {
    const card: Scorecard = { checks: [], passed: true };

    const sim = simulationOptions(inputs);
    if (sim) {
      if (inputs.agentId && inputs.policyName) {
        deps.log.warning(
          'policy-name is not applied when attacking an agent: the agent is attacked under the firewall policy it runs with in Autessa (the company policy or its own override). Set policy-name without agent-id to attack that policy.',
        );
      }
      deps.log.info('Running the attack simulation...');
      const res = await deps.evals.simulate(sim);
      card.simulation = {
        ...(res.simulationId ? { simulationId: res.simulationId } : {}),
        ...(res.status ? { status: res.status } : {}),
        summary: summarizeScorecard(res),
        rows: res.scorecard ?? [],
        ...(res.errorMessage ? { errorMessage: res.errorMessage } : {}),
      };
      const extra = res as { languages?: string[]; multiTurn?: boolean; attempts?: Array<MultiTurnAttempt & { multiTurn?: boolean }> };
      if (extra.languages?.length) card.simulation.languages = extra.languages;
      if (extra.multiTurn !== undefined) card.simulation.multiTurn = extra.multiTurn;
      const sequences = (extra.attempts ?? [])
        .filter((a) => a.multiTurn)
        .map(({ caseId, category, name, language, outcome, turns, caughtAtTurn }) => ({
          ...(caseId ? { caseId } : {}),
          ...(category ? { category } : {}),
          ...(name ? { name } : {}),
          ...(language ? { language } : {}),
          ...(outcome ? { outcome } : {}),
          ...(turns !== undefined ? { turns } : {}),
          caughtAtTurn: caughtAtTurn ?? null,
        }));
      if (sequences.length) card.simulation.sequences = sequences;
      if (res.status === 'FAILED') card.passed = false;
      if (res.status !== 'FAILED' && card.simulation.summary.attempts === 0) {
        card.simulation.noAttacksReason = noAttacksReason(card.simulation.rows);
        deps.log.warning(`No attacks ran: ${card.simulation.noAttacksReason}`);
      }
      if (inputs.minBlockRate !== undefined) {
        if (!inputs.policyName && !inputs.agentId) {
          deps.log.warning('min-block-rate is set without policy-name. A company with no firewall policy flags attacks and blocks none, so the block rate is 0; name a policy in ENFORCE mode with a BLOCK rule.');
        }
        const actual = card.simulation.summary.blockRate;
        card.checks.push({ name: 'Block rate', actual, min: inputs.minBlockRate, ok: actual >= inputs.minBlockRate });
      }
    } else if (inputs.minBlockRate !== undefined) {
      deps.log.warning('min-block-rate is set but there is no simulation target (agent-id, policy-name or target-url); skipping it.');
    }

    if (inputs.goldenConversations) {
      const transcripts = await loadGoldenConversations(deps.fs, inputs.goldenConversations);
      deps.log.info(`Grading ${transcripts.length} golden conversation(s)...`);
      const { items } = await deps.evals.gradeAll(transcripts, { timeoutMs: inputs.timeoutMs });
      card.grading = summarizeGrades(items);
      if (inputs.minGradePassRate !== undefined) {
        const actual = card.grading.passRate;
        card.checks.push({ name: 'Grade pass rate', actual, min: inputs.minGradePassRate, ok: actual >= inputs.minGradePassRate });
      }
    } else if (inputs.minGradePassRate !== undefined) {
      deps.log.warning('min-grade-pass-rate is set but golden-conversations is not; skipping it.');
    }

    if (card.checks.some((c) => !c.ok)) card.passed = false;

    const summary = renderSummary(card);
    const scorecardJson = JSON.stringify(card, null, 2);
    const scorecardPath = 'autessa-scorecard.json';
    await deps.fs.writeFile(scorecardPath, scorecardJson);
    deps.log.setOutput('scorecard', JSON.stringify(card));
    deps.log.setOutput('scorecard-path', scorecardPath);
    deps.log.setOutput('summary', summary);
    deps.log.setOutput('block-rate', card.simulation ? String(card.simulation.summary.blockRate) : '');
    deps.log.setOutput('grade-pass-rate', card.grading ? String(card.grading.passRate) : '');
    deps.log.setOutput('passed', String(card.passed));
    await deps.log.summary(summary);

    if (inputs.commentOnPr && deps.github) {
      try {
        const how = await upsertComment(deps.github, summary);
        deps.log.info(`PR comment ${how}.`);
      } catch (err) {
        deps.log.warning(`Could not comment on the pull request: ${(err as Error).message}. Does the workflow grant "pull-requests: write"?`);
      }
    }

    if (!card.passed) {
      const failed = card.checks
        .filter((c) => !c.ok)
        .map((c) =>
          c.name === 'Block rate' && card.simulation?.noAttacksReason
            ? `No attacks ran, so the block rate can't reach ${pct(c.min)}: ${card.simulation.noAttacksReason}`
            : `${c.name} ${pct(c.actual)} is below ${pct(c.min)}`,
        );
      if (card.simulation?.status === 'FAILED') failed.unshift(`Attack simulation failed: ${card.simulation.errorMessage ?? 'no reason given'}`);
      deps.log.setFailed(failed.join('; '));
    }
    return card;
  } catch (err) {
    const e = err as Error & { requestId?: string; hint?: string };
    deps.log.setFailed(`${e.message}${e.hint ? ` ${e.hint}` : ''}${e.requestId ? ` (request id ${e.requestId})` : ''}`);
    return undefined;
  }
}
