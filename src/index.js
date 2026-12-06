import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as core from './lib/core.js';
import { GitHub, getContext } from './lib/github.js';
import { GrokClient } from './lib/grok.js';
import {
  RELEASE_SCHEMA,
  buildInstructions,
  buildPrompt,
  contributors,
  findPreviousTag,
  isNoiseCommit,
  mergeReleaseBody,
  normalizeChanges,
  prNumbersFromMessage,
  renderNotes,
  simplifyCommit,
} from './notes.js';

const ACTION_URL = 'https://github.com/naver323-dev/grok-release-notes';

function readOptions() {
  return {
    apiKey: core.getInput('xai-api-key'),
    githubToken: core.getInput('github-token', { required: true }),
    model: core.getInput('model') || 'grok-4.3',
    apiBaseUrl: core.getInput('api-base-url') || 'https://api.x.ai/v1',
    language: core.getInput('language') || 'English',
    instructions: core.getInput('instructions', { trim: false }),
    tag: core.getInput('tag'),
    previousTag: core.getInput('previous-tag'),
    includePrereleases: core.getBooleanInput('include-prereleases', false),
    updateRelease: core.getBooleanInput('update-release', true),
    createRelease: core.getChoiceInput('create-release', ['false', 'draft', 'true'], 'false'),
    includeContributors: core.getBooleanInput('include-contributors', true),
    maxCommits: core.getIntInput('max-commits', 250, { min: 1, max: 2000 }),
    maxPrs: core.getIntInput('max-prs', 100, { min: 0, max: 500 }),
    maxOutputTokens: core.getIntInput('max-output-tokens', 8_000, { min: 256, max: 128_000 }),
    reasoningEffort: core.getInput('reasoning-effort'),
    dryRun: core.getBooleanInput('dry-run', false),
  };
}

function resolveTag(opts, ctx) {
  if (opts.tag) return opts.tag;
  if (ctx.payload.release?.tag_name) return ctx.payload.release.tag_name;
  if (ctx.ref.startsWith('refs/tags/')) return ctx.ref.slice('refs/tags/'.length);
  return '';
}

async function collectCommits(gh, owner, repo, previousTag, tag, max) {
  if (previousTag) {
    const commits = [];
    for (let page = 1; commits.length < max; page++) {
      const data = await gh.request(
        'GET',
        `/repos/${owner}/${repo}/compare/${encodeURIComponent(previousTag)}...${encodeURIComponent(tag)}`,
        { query: { per_page: 100, page } },
      );
      const batch = data.commits || [];
      commits.push(...batch);
      if (batch.length < 100 || commits.length >= (data.total_commits ?? Infinity)) break;
    }
    return commits.slice(0, max);
  }
  // First release: walk history back from the tag (newest first), then oldest first.
  const commits = await gh.paginate(`/repos/${owner}/${repo}/commits`, { query: { sha: tag }, max });
  return commits.reverse();
}

async function fetchPullRequests(gh, owner, repo, numbers) {
  const prs = [];
  for (let i = 0; i < numbers.length; i += 5) {
    const batch = await Promise.all(
      numbers.slice(i, i + 5).map((n) =>
        gh.request('GET', `/repos/${owner}/${repo}/pulls/${n}`).catch((err) => {
          if (err.status === 404) return null;
          throw err;
        }),
      ),
    );
    prs.push(...batch.filter(Boolean));
  }
  return prs;
}

async function run() {
  const opts = readOptions();
  const ctx = getContext();
  if (!opts.apiKey) {
    core.warning('xai-api-key is empty, so release notes were not generated. Add an XAI_API_KEY repository secret.');
    core.setOutput('skipped', 'true');
    return;
  }
  core.setSecret(opts.apiKey);

  const tag = resolveTag(opts, ctx);
  if (!tag) {
    throw new Error('Could not determine the release tag. Trigger on "release" or tag pushes, or set the "tag" input.');
  }
  const { owner, repo } = ctx;
  const gh = new GitHub(opts.githubToken, { userAgent: 'grok-release-notes' });

  const releases = await gh.paginate(`/repos/${owner}/${repo}/releases`, { max: 300 });
  let release =
    ctx.payload.release?.tag_name === tag ? ctx.payload.release : releases.find((r) => r.tag_name === tag) || null;

  let previousTag = opts.previousTag;
  if (!previousTag) {
    const tags = await gh.paginate(`/repos/${owner}/${repo}/tags`, { max: 300 });
    previousTag = findPreviousTag(tag, { releases, tags, includePrereleases: opts.includePrereleases });
  }
  core.info(previousTag ? `Writing notes for ${tag} (changes since ${previousTag}).` : `Writing notes for ${tag} (first release).`);

  const rawCommits = await collectCommits(gh, owner, repo, previousTag, tag, opts.maxCommits);
  const commits = rawCommits.map(simplifyCommit);
  const prNumbers = [...new Set(commits.flatMap((c) => prNumbersFromMessage(c.message)))].slice(0, opts.maxPrs);
  const prs = await fetchPullRequests(gh, owner, repo, prNumbers);
  const covered = new Set(prs.map((p) => p.number));
  const looseCommits = commits.filter(
    (c) => !isNoiseCommit(c.message) && !prNumbersFromMessage(c.message).some((n) => covered.has(n)),
  );
  core.info(`Found ${commits.length} commit(s), ${prs.length} pull request(s), ${looseCommits.length} commit(s) without a PR.`);

  if (prs.length === 0 && looseCommits.length === 0) {
    core.info('Nothing to summarise.');
    core.setOutput('skipped', 'true');
    return;
  }

  const grok = new GrokClient({ apiKey: opts.apiKey, model: opts.model, baseUrl: opts.apiBaseUrl, userAgent: 'grok-release-notes' });
  const response = await grok.json({
    instructions: buildInstructions({ language: opts.language, extraInstructions: opts.instructions }),
    input: buildPrompt({ repo: `${owner}/${repo}`, tag, previousTag, prs, commits: looseCommits }),
    schema: RELEASE_SCHEMA,
    schemaName: 'release_notes',
    maxOutputTokens: opts.maxOutputTokens,
    reasoningEffort: opts.reasoningEffort || undefined,
  });

  const changes = normalizeChanges(response.data, { prs, commits: looseCommits });
  const notes = renderNotes({
    result: response.data,
    changes,
    prs,
    people: contributors({ prs, commits }),
    repoUrl: `${ctx.serverUrl}/${owner}/${repo}`,
    tag,
    previousTag,
    model: response.model,
    actionUrl: ACTION_URL,
    includeContributors: opts.includeContributors,
  });

  const notesFile = join(process.env.RUNNER_TEMP || tmpdir(), 'grok-release-notes.md');
  writeFileSync(notesFile, notes);

  if (opts.dryRun) {
    core.startGroup('Dry run: release notes');
    core.info(notes);
    core.endGroup();
  } else if (release && opts.updateRelease) {
    release = await gh.request('PATCH', `/repos/${owner}/${repo}/releases/${release.id}`, {
      body: { body: mergeReleaseBody(release.body, notes) },
    });
    core.info(`Updated release: ${release.html_url}`);
  } else if (!release && opts.createRelease !== 'false') {
    release = await gh.request('POST', `/repos/${owner}/${repo}/releases`, {
      body: { tag_name: tag, name: tag, body: notes, draft: opts.createRelease === 'draft' },
    });
    core.info(`Created ${opts.createRelease === 'draft' ? 'draft ' : ''}release: ${release.html_url}`);
  } else if (!release) {
    core.info(`No release exists for ${tag}; notes are available in the "notes" output and ${notesFile}.`);
  }

  core.appendSummary(notes.replace(/<!--[\s\S]*?-->\n?/g, ''));
  core.setOutput('skipped', 'false');
  core.setOutput('notes', notes);
  core.setOutput('notes-file', notesFile);
  core.setOutput('previous-tag', previousTag ?? '');
  core.setOutput('release-id', release ? String(release.id) : '');
  core.setOutput('release-url', release?.html_url ?? '');
}

run().catch((err) => core.setFailed(err?.message || String(err)));
