import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  END,
  START,
  buildPrompt,
  compareVersions,
  contributors,
  findPreviousTag,
  isNoiseCommit,
  mergeReleaseBody,
  normalizeChanges,
  parseVersion,
  prNumbersFromMessage,
  renderNotes,
  simplifyCommit,
} from '../src/notes.js';

test('parseVersion handles prefixes, v, two-part and prereleases', () => {
  assert.deepEqual(parseVersion('v1.2.3'), { prefix: '', major: 1, minor: 2, patch: 3, prerelease: [] });
  assert.deepEqual(parseVersion('pkg@2.0.0-beta.1'), { prefix: 'pkg@', major: 2, minor: 0, patch: 0, prerelease: ['beta', '1'] });
  assert.deepEqual(parseVersion('api-v1.4'), { prefix: 'api-', major: 1, minor: 4, patch: 0, prerelease: [] });
  assert.equal(parseVersion('nightly'), null);
});

test('compareVersions follows semver precedence', () => {
  const order = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.0.1', '1.1.0', '2.0.0'];
  for (let i = 0; i < order.length - 1; i++) {
    assert.ok(compareVersions(parseVersion(order[i]), parseVersion(order[i + 1])) < 0, `${order[i]} < ${order[i + 1]}`);
  }
  assert.equal(compareVersions(parseVersion('v1.2.3'), parseVersion('1.2.3')), 0);
});

test('findPreviousTag picks the previous version with the same prefix', () => {
  const releases = [
    { tag_name: 'v1.3.0-rc.1', prerelease: true },
    { tag_name: 'v1.2.1' },
    { tag_name: 'v1.10.0', draft: true },
    { tag_name: 'other@9.0.0' },
  ];
  const tags = [{ name: 'v1.2.0' }, { name: 'v1.1.0' }, { name: 'v1.3.0' }];
  assert.equal(findPreviousTag('v1.3.0', { releases, tags }), 'v1.2.1', 'skips prereleases and drafts by default');
  assert.equal(findPreviousTag('v1.3.0', { releases, tags, includePrereleases: true }), 'v1.3.0-rc.1');
  assert.equal(findPreviousTag('v1.3.0-rc.2', { releases, tags }), 'v1.3.0-rc.1', 'prerelease compares with prereleases');
  assert.equal(findPreviousTag('other@9.1.0', { releases, tags }), 'other@9.0.0');
  assert.equal(findPreviousTag('v1.0.0', { releases, tags }), null);
});

test('findPreviousTag falls back to release order for non-semver tags', () => {
  const releases = [{ tag_name: 'nightly-3' }, { tag_name: 'nightly-2', draft: true }, { tag_name: 'nightly-1' }];
  assert.equal(findPreviousTag('nightly-3', { releases }), 'nightly-1');
  assert.equal(findPreviousTag('nightly-4', { releases }), 'nightly-3', 'a tag without a release compares to the newest');
});

test('prNumbersFromMessage and isNoiseCommit', () => {
  assert.deepEqual(prNumbersFromMessage('Merge pull request #12 from a/b\n\nTitle'), [12]);
  assert.deepEqual(prNumbersFromMessage('Fix crash (#34)'), [34]);
  assert.deepEqual(prNumbersFromMessage('Fix crash\n\nsee (#34)'), []);
  assert.ok(isNoiseCommit("Merge branch 'main' into feature"));
  assert.ok(isNoiseCommit('Merge remote-tracking branch origin/main'));
  assert.ok(!isNoiseCommit('Merge pull request #1 from a/b'));
});

test('simplifyCommit detects bots', () => {
  const c = simplifyCommit({ sha: 'abcdef1234', author: { login: 'dependabot[bot]', type: 'Bot' }, commit: { message: 'Bump x\n\nbody', author: { name: 'dependabot' } } });
  assert.deepEqual([c.short, c.title, c.isBot], ['abcdef1', 'Bump x', true]);
});

const PRS = [
  { number: 10, title: 'Add CSV export', user: { login: 'alice' }, labels: [{ name: 'feature' }], body: '<!-- template -->Exports data' },
  { number: 11, title: 'Fix crash on empty input', user: { login: 'bob' }, labels: [], body: '' },
  { number: 12, title: 'Bump lodash', user: { login: 'dependabot[bot]' }, labels: [], body: '' },
];
const LOOSE = [{ sha: 'abc1234def', short: 'abc1234', title: 'Tweak README', login: 'carol', name: 'Carol' }];

test('buildPrompt lists PRs and loose commits', () => {
  const prompt = buildPrompt({ repo: 'o/r', tag: 'v2.0.0', previousTag: 'v1.0.0', prs: PRS, commits: LOOSE });
  assert.match(prompt, /Release: v2.0.0 \(changes since v1.0.0\)/);
  assert.match(prompt, /- #10: Add CSV export \(by alice; labels: feature\)\n {2}Exports data/);
  assert.match(prompt, /- abc1234: Tweak README \(by carol\)/);
  assert.match(buildPrompt({ repo: 'o/r', tag: 'v1', previousTag: null, prs: [], commits: [] }), /first release/);
});

test('normalizeChanges validates references and keeps forgotten PRs', () => {
  const changes = normalizeChanges(
    {
      changes: [
        { category: 'feature', description: 'Add CSV export', prs: [10, 99], commits: [] },
        { category: 'docs', description: 'Improve README', prs: [], commits: ['ABC1234', 'zzzzzzz', 'abc'] },
        { category: 'weird', description: 'Odd', prs: [], commits: [] },
        { category: 'fix', description: '   ', prs: [11], commits: [] },
      ],
    },
    { prs: PRS, commits: LOOSE },
  );
  assert.deepEqual(changes, [
    { category: 'feature', description: 'Add CSV export', prs: [10], commits: [] },
    { category: 'docs', description: 'Improve README', prs: [], commits: ['abc1234'] },
    { category: 'other', description: 'Odd', prs: [], commits: [] },
    { category: 'other', description: 'Fix crash on empty input', prs: [11], commits: [] },
    { category: 'other', description: 'Bump lodash', prs: [12], commits: [] },
  ]);
});

test('contributors excludes bots and keeps order', () => {
  assert.deepEqual(contributors({ prs: PRS, commits: [{ login: 'carol' }, { login: 'alice' }, { login: null }] }), ['alice', 'bob', 'carol']);
});

test('renderNotes produces categorized Markdown between markers', () => {
  const notes = renderNotes({
    result: { summary: 'Big @release.', highlights: ['CSV export'], upgrade_notes: ['Rename config key'] },
    changes: [
      { category: 'fix', description: 'Fix crash', prs: [11], commits: [] },
      { category: 'breaking', description: 'Drop Node 18', prs: [], commits: ['abc1234'] },
      { category: 'feature', description: 'Add CSV export', prs: [10], commits: [] },
    ],
    prs: PRS,
    people: ['alice', 'bob'],
    repoUrl: 'https://github.com/o/r',
    tag: 'v2.0.0',
    previousTag: 'v1.0.0',
    model: 'grok-4.3',
    actionUrl: 'https://github.com/x/grok-release-notes',
  });
  assert.ok(notes.startsWith(START) && notes.endsWith(END));
  assert.match(notes, /Big @​release\./);
  const order = ['### 🌟 Highlights', '### ⚠️ Breaking Changes', '### ✨ Features', '### 🐛 Bug Fixes', '### 🧭 Upgrade Notes', '### 👥 Contributors'];
  let last = -1;
  for (const heading of order) {
    const at = notes.indexOf(heading);
    assert.ok(at > last, `${heading} in order`);
    last = at;
  }
  assert.match(notes, /- Add CSV export \(#10\) by @alice/);
  assert.match(notes, /- Drop Node 18 \(abc1234\)$/m);
  assert.match(notes, /\*\*Full Changelog\*\*: https:\/\/github.com\/o\/r\/compare\/v1.0.0...v2.0.0/);
  assert.match(notes, /@alice, @bob/);
});

test('mergeReleaseBody keeps hand-written text and replaces earlier notes', () => {
  const notes = `${START}\nnew\n${END}`;
  assert.equal(mergeReleaseBody('', notes), notes);
  assert.equal(mergeReleaseBody('My intro', notes), `My intro\n\n${notes}`);
  assert.equal(mergeReleaseBody(`Intro\n${START}\nold\n${END}\nOutro`, notes), `Intro\n${notes}\nOutro`);
});
