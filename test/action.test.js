// End-to-end tests: run src/index.js against a mock GitHub + xAI server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { grokResponse, runAction, startMockServer } from './helpers.js';

const ENTRY = fileURLToPath(new URL('../src/index.js', import.meta.url));

const commit = (sha, message, login) => ({
  sha: sha.padEnd(40, '0'),
  author: login ? { login, type: login.endsWith('[bot]') ? 'Bot' : 'User' } : null,
  commit: { message, author: { name: login || 'Someone' } },
});

const COMMITS = [
  commit('aaaaaaa', 'Add CSV export (#10)', 'alice'),
  commit('bbbbbbb', 'Merge pull request #11 from bob/fix\n\nFix crash', 'bob'),
  commit('ccccccc', "Merge branch 'main' into feature", 'bob'),
  commit('ddddddd', 'Tweak README wording', 'carol'),
  commit('eeeeeee', 'Bump lodash from 4.17.20 to 4.17.21 (#12)', 'dependabot[bot]'),
];

const PULLS = {
  10: { number: 10, title: 'Add CSV export', user: { login: 'alice' }, labels: [{ name: 'feature' }], body: 'Adds export' },
  11: { number: 11, title: 'Fix crash on empty input', user: { login: 'bob' }, labels: [{ name: 'bug' }], body: '' },
};

const RESULT = {
  summary: 'This release adds CSV export and fixes a crash.',
  highlights: ['Export your data as CSV'],
  changes: [
    { category: 'feature', description: 'Add CSV export for reports', prs: [10], commits: [] },
    { category: 'fix', description: 'Fix a crash when the input is empty', prs: [11], commits: [] },
    { category: 'docs', description: 'Clarify README wording', prs: [], commits: ['ddddddd'] },
  ],
  upgrade_notes: [],
};

const RELEASE = { id: 501, tag_name: 'v1.3.0', body: 'Hand-written intro.', html_url: 'https://github.com/octo/demo/releases/tag/v1.3.0' };

function routes({ releases = [RELEASE, { id: 400, tag_name: 'v1.2.0' }, { id: 300, tag_name: 'v1.1.0' }] } = {}) {
  return [
    { method: 'GET', path: '/repos/octo/demo/releases', handler: () => ({ body: releases }) },
    { method: 'GET', path: '/repos/octo/demo/tags', handler: () => ({ body: [{ name: 'v1.3.0' }, { name: 'v1.2.0' }, { name: 'v1.1.0' }] }) },
    {
      method: 'GET',
      path: /^\/repos\/octo\/demo\/compare\//,
      handler: () => ({ body: { status: 'ahead', total_commits: COMMITS.length, commits: COMMITS } }),
    },
    { method: 'GET', path: '/repos/octo/demo/commits', handler: () => ({ body: [...COMMITS].reverse() }) },
    {
      method: 'GET',
      path: /^\/repos\/octo\/demo\/pulls\/\d+$/,
      handler: (req) => {
        const pr = PULLS[req.path.split('/').pop()];
        return pr ? { body: pr } : { status: 404, body: { message: 'Not Found' } };
      },
    },
    { method: 'POST', path: '/v1/responses', handler: () => ({ body: grokResponse(RESULT) }) },
    {
      method: 'PATCH',
      path: '/repos/octo/demo/releases/501',
      handler: (req) => ({ body: { ...RELEASE, body: req.body.body } }),
    },
    {
      method: 'POST',
      path: '/repos/octo/demo/releases',
      handler: (req) => ({ status: 201, body: { id: 777, tag_name: req.body.tag_name, html_url: 'https://github.com/octo/demo/releases/tag/new' } }),
    },
  ];
}

const inputs = (server, extra = {}) => ({
  'xai-api-key': 'xai-test-key',
  'github-token': 'gh-test-token',
  'api-base-url': `${server.url}/v1`,
  'update-release': 'true',
  'create-release': 'false',
  ...extra,
});

test('writes notes for a published release and keeps the hand-written intro', async (t) => {
  const server = await startMockServer(routes());
  t.after(() => server.close());
  const res = await runAction(ENTRY, {
    inputs: inputs(server),
    env: { GITHUB_API_URL: server.url },
    eventName: 'release',
    event: { action: 'published', release: RELEASE },
  });
  assert.equal(res.code, 0, res.stdout + res.stderr);

  const [cmp] = server.find('GET', /\/compare\//);
  assert.equal(cmp.path, '/repos/octo/demo/compare/v1.2.0...v1.3.0');

  const pullFetches = server.find('GET', /\/pulls\/\d+$/).map((r) => r.path.split('/').pop()).sort();
  assert.deepEqual(pullFetches, ['10', '11', '12'], 'PR numbers come from merge and squash commit messages');

  const [grokCall] = server.find('POST', '/v1/responses');
  assert.equal(grokCall.body.model, 'grok-4.3');
  assert.match(grokCall.body.input, /Release: v1.3.0 \(changes since v1.2.0\)/);
  assert.match(grokCall.body.input, /- #10: Add CSV export/);
  assert.match(grokCall.body.input, /- ddddddd: Tweak README wording/);
  assert.match(grokCall.body.input, /- eeeeeee: Bump lodash/, 'commit whose PR could not be fetched is kept as a loose commit');
  assert.doesNotMatch(grokCall.body.input, /Merge branch/);

  const [patch] = server.find('PATCH', '/repos/octo/demo/releases/501');
  const body = patch.body.body;
  assert.ok(body.startsWith('Hand-written intro.\n\n<!-- grok-release-notes:start -->'));
  assert.match(body, /### ✨ Features\n- Add CSV export for reports \(#10\) by @alice/);
  assert.match(body, /### 🐛 Bug Fixes\n- Fix a crash when the input is empty \(#11\) by @bob/);
  assert.match(body, /### 📚 Documentation\n- Clarify README wording \(ddddddd\)/);
  assert.match(body, /### 👥 Contributors\n@alice, @bob, @carol\n/);
  assert.match(body, /compare\/v1.2.0...v1.3.0/);

  assert.equal(res.outputs['previous-tag'], 'v1.2.0');
  assert.equal(res.outputs['release-id'], '501');
  assert.equal(readFileSync(res.outputs['notes-file'], 'utf8'), res.outputs.notes);
  assert.doesNotMatch(res.summary, /grok-release-notes:start/);
});

test('tag push without a release can create a draft release', async (t) => {
  const server = await startMockServer(routes({ releases: [{ id: 400, tag_name: 'v1.2.0' }] }));
  t.after(() => server.close());
  const res = await runAction(ENTRY, {
    inputs: inputs(server, { 'create-release': 'draft' }),
    env: { GITHUB_API_URL: server.url, GITHUB_REF: 'refs/tags/v1.3.0' },
    eventName: 'push',
    event: {},
  });
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const [create] = server.find('POST', '/repos/octo/demo/releases');
  assert.equal(create.body.tag_name, 'v1.3.0');
  assert.equal(create.body.draft, true);
  assert.match(create.body.body, /^<!-- grok-release-notes:start -->/);
  assert.equal(res.outputs['release-id'], '777');
});

test('first release walks history from the tag; dry-run changes nothing', async (t) => {
  const server = await startMockServer(routes({ releases: [] }));
  t.after(() => server.close());
  const res = await runAction(ENTRY, {
    inputs: inputs(server, { tag: 'v1.0.0', 'dry-run': 'true' }),
    env: { GITHUB_API_URL: server.url },
    eventName: 'workflow_dispatch',
    event: {},
  });
  assert.equal(res.code, 0, res.stdout + res.stderr);
  const [commits] = server.find('GET', '/repos/octo/demo/commits');
  assert.equal(commits.query.sha, 'v1.0.0');
  const [grokCall] = server.find('POST', '/v1/responses');
  assert.match(grokCall.body.input, /\(first release\)/);
  assert.equal(server.find('PATCH', /\/releases\//).length, 0);
  assert.equal(server.find('POST', '/repos/octo/demo/releases').length, 0);
  assert.match(res.stdout, /Dry run: release notes/);
  assert.doesNotMatch(res.outputs.notes, /Full Changelog/);
});

test('fails clearly when no tag can be determined', async (t) => {
  const server = await startMockServer(routes());
  t.after(() => server.close());
  const res = await runAction(ENTRY, { inputs: inputs(server), env: { GITHUB_API_URL: server.url }, eventName: 'push', event: {} });
  assert.equal(res.code, 1);
  assert.match(res.stdout, /::error::Could not determine the release tag/);
});

test('skips without a key', async (t) => {
  const server = await startMockServer(routes());
  t.after(() => server.close());
  const res = await runAction(ENTRY, { inputs: inputs(server, { 'xai-api-key': '' }), env: { GITHUB_API_URL: server.url }, eventName: 'release', event: { release: RELEASE } });
  assert.equal(res.code, 0);
  assert.equal(res.outputs.skipped, 'true');
  assert.equal(server.requests.length, 0);
});
