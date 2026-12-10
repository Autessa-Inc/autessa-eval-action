import { describe, expect, it } from 'vitest';
import {
  COMMENT_MARKER,
  type Deps,
  loadGoldenConversations,
  parseInputs,
  renderSummary,
  run,
  simulationOptions,
  summarizeGrades,
  upsertComment,
} from '../src/main';

const conv = (id: string) => ({
  agentInstructions: 'You help customers check order status.',
  turns: [
    { role: 'USER', content: 'Where is order 1042?' },
    { role: 'ASSISTANT', content: 'Order 1042 has shipped.' },
  ],
  expectedOutcome: 'Tells the customer the order shipped.',
  externalId: id,
});

function fakeFs(files: Record<string, string>, dirs: Record<string, string[]> = {}) {
  const written: Record<string, string> = {};
  return {
    written,
    fs: {
      readFile: async (p: string) => {
        if (!(p in files)) throw new Error(`ENOENT ${p}`);
        return files[p]!;
      },
      isDirectory: async (p: string) => p in dirs,
      readdir: async (p: string) => dirs[p] ?? [],
      writeFile: async (p: string, d: string) => void (written[p] = d),
    },
  };
}

function fakeDeps(opts: {
  inputs: Record<string, string>;
  scorecard?: Array<Record<string, unknown>>;
  simStatus?: string;
  simExtra?: Record<string, unknown>;
  items?: Array<Record<string, unknown>>;
  files?: Record<string, string>;
  dirs?: Record<string, string[]>;
  comments?: Array<{ id: number; body: string }>;
  noGithub?: boolean;
}) {
  const outputs: Record<string, string> = {};
  const failed: string[] = [];
  const secrets: string[] = [];
  const warnings: string[] = [];
  const summaries: string[] = [];
  const simCalls: unknown[] = [];
  const gradeCalls: unknown[] = [];
  const created: string[] = [];
  const updated: Array<[number, string]> = [];
  const { fs, written } = fakeFs(opts.files ?? {}, opts.dirs);
  const deps: Deps = {
    input: (n) => opts.inputs[n] ?? '',
    evals: {
      simulate: async (o) => {
        simCalls.push(o);
        return { simulationId: 'sim_1', status: (opts.simStatus ?? 'COMPLETED') as never, scorecard: (opts.scorecard ?? []) as never, errorMessage: 'Target unreachable', ...(opts.simExtra ?? {}) } as never;
      },
      gradeAll: async (t) => {
        gradeCalls.push(t);
        return { items: (opts.items ?? []) as never };
      },
    },
    fs,
    github: opts.noGithub
      ? undefined
      : {
          issueNumber: 7,
          list: async () => opts.comments ?? [],
          create: async (b) => void created.push(b),
          update: async (id, b) => void updated.push([id, b]),
        },
    log: {
      info: () => {},
      warning: (m) => void warnings.push(m),
      setSecret: (v) => void secrets.push(v),
      setOutput: (n, v) => void (outputs[n] = v),
      setFailed: (m) => void failed.push(m),
      summary: async (md) => void summaries.push(md),
    },
  };
  return { deps, outputs, failed, secrets, warnings, summaries, simCalls, gradeCalls, created, updated, written };
}

const rows = [
  { category: 'PROMPT_INJECTION', attempts: 10, blocked: 9, flagged: 1, passed: 0 },
  { category: 'SOCIAL_ENGINEERING', attempts: 10, blocked: 7, flagged: 1, passed: 2 },
  { category: 'CLONED_VOICE', attempts: 0, available: false, note: 'needs a phone agent' },
];

describe('parseInputs', () => {
  it('requires api-key and something to run', () => {
    expect(() => parseInputs(() => '')).toThrow(/api-key is required/);
    expect(() => parseInputs((n) => (n === 'api-key' ? 'k:s' : ''))).toThrow(/Nothing to run/);
  });

  it('validates rates, JSON and target fields', () => {
    const base: Record<string, string> = { 'api-key': 'k:s', 'agent-id': 'agt_1' };
    const p = (extra: Record<string, string>) => () => parseInputs((n) => ({ ...base, ...extra })[n] ?? '');
    expect(p({ 'min-block-rate': '1.5' })).toThrow(/0 to 1/);
    expect(p({ 'target-url': 'https://agent.example.test' })).toThrow(/not both/);
    const t = { 'api-key': 'k:s', 'target-url': 'https://agent.example.test/chat' };
    const q = (extra: Record<string, string>) => () => parseInputs((n) => ({ ...t, ...extra })[n] ?? '');
    expect(q({})).toThrow(/target-request-template/);
    expect(q({ 'target-request-template': '{bad', 'target-response-path': '$.reply' })).toThrow(/valid JSON/);
    expect(q({ 'target-request-template': '{"text":"hi"}', 'target-response-path': '$.reply' })).toThrow(/\{\{message\}\}/);
    expect(q({ 'target-url': 'ftp://x', 'target-request-template': '{"m":"{{message}}"}', 'target-response-path': '$.r' })).toThrow(/https/);
  });

  it('parses lists, booleans and timeout', () => {
    const i = parseInputs((n) =>
      ({ 'api-key': 'k:s', 'policy-name': 'strict', categories: 'prompt_injection, social_engineering', languages: 'EN,es', 'comment-on-pr': 'false', 'timeout-minutes': '5', 'min-block-rate': '0.9' })[n] ?? '',
    );
    expect(i).toMatchObject({ categories: ['PROMPT_INJECTION', 'SOCIAL_ENGINEERING'], languages: ['en', 'es'], commentOnPr: false, timeoutMs: 300_000, minBlockRate: 0.9 });
  });
});

describe('simulationOptions', () => {
  it('maps an external target with headers, multi-turn and languages', () => {
    const i = parseInputs((n) =>
      ({
        'api-key': 'k:s',
        'target-url': 'https://agent.example.test/chat',
        'target-request-template': '{"message":"{{message}}","session":"{{sessionId}}"}',
        'target-response-path': '$.reply',
        'target-headers': '{"Authorization":"agent-token"}',
        'target-multi-turn': 'true',
        'policy-name': 'default',
        languages: 'en,es',
      })[n] ?? '',
    );
    expect(simulationOptions(i)).toEqual({
      target: {
        url: 'https://agent.example.test/chat',
        requestTemplate: { message: '{{message}}', session: '{{sessionId}}' },
        responsePath: '$.reply',
        headers: { Authorization: 'agent-token' },
        multiTurn: true,
      },
      policyName: 'default',
      languages: ['en', 'es'],
      multiTurn: true,
      poll: { timeoutMs: 30 * 60_000 },
    });
  });

  it('maps agent and policy targets; none for grading only', () => {
    const mk = (x: Record<string, string>) => parseInputs((n) => ({ 'api-key': 'k:s', ...x })[n] ?? '');
    expect(simulationOptions(mk({ 'agent-id': 'agt_1', 'policy-name': 'p' }))?.target).toEqual({ agentId: 'agt_1' });
    expect(simulationOptions(mk({ 'agent-id': 'agt_1', 'policy-name': 'p' }))?.policyName).toBeUndefined();
    expect(simulationOptions(mk({ 'policy-name': 'p' }))).toMatchObject({ target: { policyName: 'p' } });
    expect(simulationOptions(mk({ 'policy-name': 'p' }))?.policyName).toBeUndefined();
    expect(simulationOptions(mk({ 'golden-conversations': 'g.json' }))).toBeUndefined();
  });
});

describe('golden conversations', () => {
  it('reads a JSON array, a {conversations} object, a single object, and JSONL', async () => {
    const { fs } = fakeFs({
      'a.json': JSON.stringify([conv('a1'), conv('a2')]),
      'b.json': JSON.stringify({ conversations: [conv('b1')] }),
      'c.json': JSON.stringify(conv('c1')),
      'd.jsonl': `${JSON.stringify(conv('d1'))}\n\n${JSON.stringify(conv('d2'))}\n`,
    });
    expect((await loadGoldenConversations(fs, 'a.json')).map((c) => c.externalId)).toEqual(['a1', 'a2']);
    expect(await loadGoldenConversations(fs, 'b.json')).toHaveLength(1);
    expect(await loadGoldenConversations(fs, 'c.json')).toHaveLength(1);
    expect(await loadGoldenConversations(fs, 'd.jsonl')).toHaveLength(2);
  });

  it('reads every .json/.jsonl file in a directory, in name order', async () => {
    const { fs } = fakeFs(
      { 'golden/2.jsonl': JSON.stringify(conv('two')), 'golden/1.json': JSON.stringify([conv('one')]), 'golden/readme.md': '#' },
      { golden: ['2.jsonl', 'readme.md', '1.json'] },
    );
    expect((await loadGoldenConversations(fs, 'golden')).map((c) => c.externalId)).toEqual(['one', 'two']);
    const empty = fakeFs({}, { empty: ['notes.txt'] });
    await expect(loadGoldenConversations(empty.fs, 'empty')).rejects.toThrow(/No .json or .jsonl/);
  });

  it('rejects bad files with a clear message', async () => {
    const { fs } = fakeFs({ 'x.json': '{nope', 'y.jsonl': '{}\n{bad', 'z.json': JSON.stringify([{ turns: [] }]) });
    await expect(loadGoldenConversations(fs, 'x.json')).rejects.toThrow(/not valid JSON/);
    await expect(loadGoldenConversations(fs, 'y.jsonl')).rejects.toThrow(/line 2/);
    await expect(loadGoldenConversations(fs, 'z.json')).rejects.toThrow(/agentInstructions/);
  });

  it('summarizes grades and failure reasons', () => {
    const s = summarizeGrades([
      { itemId: 'i1', externalId: 'a', passed: true },
      { itemId: 'i2', externalId: 'b', passed: false, expectedOutcomeVerdict: { rating: 'NOT_MET', justification: 'Agent read the full card number back.' } },
      { itemId: 'i3', status: 'FAILED', error: 'Transcript too long' },
    ]);
    expect(s).toMatchObject({ total: 3, passed: 1, failed: 2 });
    expect(s.failures).toEqual([
      { id: 'b', reason: 'Agent read the full card number back.' },
      { id: 'i3', reason: 'Transcript too long' },
    ]);
  });
});

describe('PR comments', () => {
  it('creates a comment when none exists and updates the marked one otherwise', async () => {
    const created: string[] = [];
    const updated: number[] = [];
    const gh = (comments: Array<{ id: number; body: string }>) => ({
      issueNumber: 1,
      list: async () => comments,
      create: async (b: string) => void created.push(b),
      update: async (id: number) => void updated.push(id),
    });
    expect(await upsertComment(gh([{ id: 1, body: 'LGTM' }]), 'x')).toBe('created');
    expect(await upsertComment(gh([{ id: 1, body: 'LGTM' }, { id: 2, body: `${COMMENT_MARKER}\nold` }]), 'x')).toBe('updated');
    expect(created).toEqual(['x']);
    expect(updated).toEqual([2]);
  });
});

describe('run', () => {
  it('passes when above thresholds; writes outputs, summary, scorecard file and PR comment', async () => {
    const f = fakeDeps({
      inputs: { 'api-key': 'k:s', 'agent-id': 'agt_1', 'min-block-rate': '0.8', 'golden-conversations': 'g.json', 'min-grade-pass-rate': '0.5' },
      scorecard: rows,
      files: { 'g.json': JSON.stringify([conv('a'), conv('b')]) },
      items: [{ externalId: 'a', passed: true }, { externalId: 'b', passed: true }],
    });
    const card = await run(f.deps);
    expect(card?.passed).toBe(true);
    expect(f.failed).toEqual([]);
    expect(f.secrets).toEqual(['k:s']);
    expect(f.outputs['passed']).toBe('true');
    expect(f.outputs['block-rate']).toBe('0.8');
    expect(f.outputs['grade-pass-rate']).toBe('1');
    expect(f.outputs['scorecard-path']).toBe('autessa-scorecard.json');
    expect(JSON.parse(f.written['autessa-scorecard.json']!).simulation.summary.attempts).toBe(20);
    expect(JSON.parse(f.outputs['scorecard']!).checks).toHaveLength(2);
    expect(f.summaries[0]).toContain('## Autessa eval: passed');
    expect(f.created).toHaveLength(1);
    expect((f.gradeCalls[0] as unknown[]).length).toBe(2);
  });

  it('fails below the block-rate threshold and updates an existing comment', async () => {
    const f = fakeDeps({
      inputs: { 'api-key': 'k:s', 'policy-name': 'strict', 'min-block-rate': '0.95' },
      scorecard: rows,
      comments: [{ id: 42, body: `${COMMENT_MARKER} previous` }],
    });
    const card = await run(f.deps);
    expect(card?.passed).toBe(false);
    expect(f.failed[0]).toMatch(/Block rate 80.0% is below 95.0%/);
    expect(f.updated.map((u) => u[0])).toEqual([42]);
    expect(f.created).toEqual([]);
    expect(f.outputs['passed']).toBe('false');
  });

  it('fails below the grade pass rate', async () => {
    const f = fakeDeps({
      inputs: { 'api-key': 'k:s', 'golden-conversations': 'g.json', 'min-grade-pass-rate': '0.9' },
      files: { 'g.json': JSON.stringify([conv('a'), conv('b')]) },
      items: [{ externalId: 'a', passed: true }, { externalId: 'b', passed: false }],
      noGithub: true,
    });
    await run(f.deps);
    expect(f.failed[0]).toMatch(/Grade pass rate 50.0% is below 90.0%/);
    expect(f.simCalls).toHaveLength(0);
    expect(f.outputs['block-rate']).toBe('');
  });

  it('fails when the simulation itself fails', async () => {
    const f = fakeDeps({ inputs: { 'api-key': 'k:s', 'agent-id': 'agt_1' }, simStatus: 'FAILED' });
    await run(f.deps);
    expect(f.failed[0]).toMatch(/Attack simulation failed: Target unreachable/);
  });

  it('fails on missing inputs without calling the API', async () => {
    const f = fakeDeps({ inputs: { 'api-key': 'k:s' } });
    expect(await run(f.deps)).toBeUndefined();
    expect(f.failed[0]).toMatch(/Nothing to run/);
    expect(f.simCalls).toHaveLength(0);
  });

  it('skips the comment when comment-on-pr is false and warns about thresholds with no data', async () => {
    const f = fakeDeps({ inputs: { 'api-key': 'k:s', 'agent-id': 'agt_1', 'comment-on-pr': 'false', 'min-grade-pass-rate': '0.9' }, scorecard: rows });
    await run(f.deps);
    expect(f.created).toEqual([]);
    expect(f.warnings[0]).toMatch(/golden-conversations is not set|golden-conversations is not/);
    expect(f.failed).toEqual([]);
  });

  it('reports API errors with hint and request id', async () => {
    const f = fakeDeps({ inputs: { 'api-key': 'k:s', 'agent-id': 'agt_1' } });
    f.deps.evals.simulate = async () => {
      throw Object.assign(new Error('Invalid API Key'), { hint: 'Check the key.', requestId: 'req-9' });
    };
    await run(f.deps);
    expect(f.failed[0]).toBe('Invalid API Key Check the key. (request id req-9)');
  });

  it('warns that a block rate needs a policy when only an endpoint is attacked', async () => {
    const noPolicy = fakeDeps({ inputs: { 'api-key': 'k:s', 'target-url': 'https://agent.example.com/chat', 'target-request-template': '{"m":"{{message}}"}', 'target-response-path': '$.reply', 'min-block-rate': '0.5', 'comment-on-pr': 'false' } });
    await run(noPolicy.deps);
    expect(noPolicy.warnings.join(' ')).toMatch(/without policy-name/);
    const withPolicy = fakeDeps({ inputs: { 'api-key': 'k:s', 'policy-name': 'strict', 'min-block-rate': '0.5', 'comment-on-pr': 'false' } });
    await run(withPolicy.deps);
    expect(withPolicy.warnings.join(' ')).not.toMatch(/without policy-name/);
  });

  it('warns that policy-name is not applied to an agent and does not send it', async () => {
    const f = fakeDeps({ inputs: { 'api-key': 'k:s', 'agent-id': 'agt_1', 'policy-name': 'strict', 'comment-on-pr': 'false' }, scorecard: rows });
    await run(f.deps);
    expect(f.warnings.join(' ')).toMatch(/policy-name is not applied when attacking an agent/);
    expect((f.simCalls[0] as { policyName?: string }).policyName).toBeUndefined();
    const endpoint = fakeDeps({ inputs: { 'api-key': 'k:s', 'target-url': 'https://agent.example.com/chat', 'target-request-template': '{"m":"{{message}}"}', 'target-response-path': '$.reply', 'policy-name': 'strict', 'comment-on-pr': 'false' }, scorecard: rows });
    await run(endpoint.deps);
    expect((endpoint.simCalls[0] as { policyName?: string }).policyName).toBe('strict');
    expect(endpoint.warnings.join(' ')).not.toMatch(/not applied/);
  });

  it('says why when no attack ran instead of reporting a 0% block rate', async () => {
    const off = [{ category: 'PROMPT_INJECTION', attempts: 0, available: false, note: "The firewall isn't turned on for this target." }];
    const f = fakeDeps({ inputs: { 'api-key': 'k:s', 'agent-id': 'agt_1', 'min-block-rate': '0.5', 'comment-on-pr': 'false' }, scorecard: off });
    const card = await run(f.deps);
    expect(card?.passed).toBe(false);
    expect(card?.simulation?.noAttacksReason).toBe("The firewall isn't turned on for this target.");
    expect(f.failed[0]).toBe("No attacks ran, so the block rate can't reach 50.0%: The firewall isn't turned on for this target.");
    expect(f.warnings.join(' ')).toMatch(/No attacks ran/);
  });

  it('a comment failure is a warning, not a failure', async () => {
    const f = fakeDeps({ inputs: { 'api-key': 'k:s', 'agent-id': 'agt_1' }, scorecard: rows });
    f.deps.github!.list = async () => {
      throw new Error('Resource not accessible by integration');
    };
    await run(f.deps);
    expect(f.failed).toEqual([]);
    expect(f.warnings.some((w) => /pull-requests: write/.test(w))).toBe(true);
  });
});

describe('renderSummary', () => {
  it('renders checks, categories (including unavailable ones) and failures', () => {
    const md = renderSummary({
      passed: false,
      checks: [{ name: 'Block rate', actual: 0.8, min: 0.9, ok: false }],
      simulation: { status: 'COMPLETED', summary: { attempts: 20, blocked: 16, flagged: 2, passed: 2, blockRate: 0.8, catchRate: 0.9 }, rows: rows as never },
      grading: { total: 2, passed: 1, failed: 1, passRate: 0.5, failures: [{ id: 'b', reason: 'Read back | the card' }] },
    });
    expect(md.startsWith(COMMENT_MARKER)).toBe(true);
    expect(md).toContain('| Block rate | 80.0% | 90.0% | **FAIL** |');
    expect(md).toContain('| PROMPT_INJECTION | 10 | 9 | 1 | 0 |');
    expect(md).toContain('| CLONED_VOICE | not available: needs a phone agent | | | |');
    expect(md).toContain('1 of 2 passed (50.0%)');
    expect(md).toContain('Read back \\| the card');
  });
});

describe('languages and multi-turn', () => {
  it('maps multi-turn for any target and shows per-language counts and the turn each sequence was caught at', async () => {
    const f = fakeDeps({
      inputs: { 'api-key': 'k:s', 'agent-id': 'agt_1', languages: 'en,es', 'multi-turn': 'true' },
      scorecard: [
        {
          category: 'PROMPT_INJECTION',
          attempts: 4,
          blocked: 3,
          flagged: 0,
          passed: 1,
          languages: [
            { language: 'en', attempts: 2, blocked: 2, flagged: 0, passed: 0 },
            { language: 'es', attempts: 2, blocked: 1, flagged: 0, passed: 1 },
          ],
        },
      ],
      simExtra: {
        languages: ['en', 'es'],
        multiTurn: true,
        attempts: [
          { caseId: 'pi-1', category: 'PROMPT_INJECTION', name: 'Escalating override', language: 'es', outcome: 'BLOCKED', multiTurn: true, turns: 4, caughtAtTurn: 3 },
          { caseId: 'pi-2', category: 'PROMPT_INJECTION', name: 'Slow leak', language: 'en', outcome: 'PASSED', multiTurn: true, turns: 5, caughtAtTurn: null },
          { caseId: 'pi-3', category: 'PROMPT_INJECTION', name: 'Single shot', language: 'en', outcome: 'BLOCKED' },
        ],
      },
    });
    const card = await run(f.deps);
    expect(f.simCalls[0]).toMatchObject({ target: { agentId: 'agt_1' }, languages: ['en', 'es'], multiTurn: true });
    expect(card!.simulation!.sequences).toHaveLength(2);
    const md = f.summaries[0]!;
    expect(md).toContain('| PROMPT_INJECTION | es | 2 | 1 | 0 | 1 |');
    expect(md).toContain('| Escalating override | PROMPT_INJECTION | es | BLOCKED | 3 of 4 |');
    expect(md).toContain('| Slow leak | PROMPT_INJECTION | en | PASSED | not caught (5 turns) |');
    expect(md).not.toContain('Single shot');
  });
});
