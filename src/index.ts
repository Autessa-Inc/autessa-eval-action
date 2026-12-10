import * as core from '@actions/core';
import * as github from '@actions/github';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { AutessaClient } from '@autessa/core';
import { Evals } from '@autessa/evals';
import { run, type PullRequestComments } from './main';

function prComments(token: string): PullRequestComments | undefined {
  const ctx = github.context;
  const issueNumber = ctx.payload.pull_request?.number;
  if (!token || !issueNumber) return undefined;
  const octokit = github.getOctokit(token);
  const { owner, repo } = ctx.repo;
  return {
    issueNumber,
    async list() {
      const all = await octokit.paginate(octokit.rest.issues.listComments, { owner, repo, issue_number: issueNumber, per_page: 100 });
      return all.map((c) => ({ id: c.id, body: c.body ?? null }));
    },
    async create(body) {
      await octokit.rest.issues.createComment({ owner, repo, issue_number: issueNumber, body });
    },
    async update(id, body) {
      await octokit.rest.issues.updateComment({ owner, repo, comment_id: id, body });
    },
  };
}

const input = (name: string): string => core.getInput(name);
const apiKey = input('api-key');
if (apiKey) core.setSecret(apiKey);
const baseUrl = input('base-url');

const client = new AutessaClient({ apiKey, ...(baseUrl ? { baseUrl } : {}), feature: 'eval-action' });
const evals = new Evals(client);

await run({
  input,
  evals: {
    simulate: (opts) => evals.simulate(opts),
    gradeAll: (t, poll) => evals.gradeAll(t, poll),
  },
  fs: {
    readFile: (p) => readFile(p, 'utf8'),
    isDirectory: async (p) => (await stat(p)).isDirectory(),
    readdir: (p) => readdir(p),
    writeFile: (p, d) => writeFile(p, d),
  },
  github: prComments(input('github-token')),
  log: {
    info: (m) => core.info(m),
    warning: (m) => core.warning(m),
    setSecret: (v) => core.setSecret(v),
    setOutput: (n, v) => core.setOutput(n, v),
    setFailed: (m) => core.setFailed(m),
    summary: async (md) => {
      await core.summary.addRaw(md, true).write();
    },
  },
});
