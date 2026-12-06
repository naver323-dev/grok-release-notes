# 📝 Grok Release Notes

**Categorized, human-friendly release notes from your merged pull requests, powered by [xAI Grok](https://x.ai/api).**

[![CI](https://github.com/naver323-dev/grok-release-notes/actions/workflows/ci.yml/badge.svg)](https://github.com/naver323-dev/grok-release-notes/actions/workflows/ci.yml)
![Dependencies: 0](https://img.shields.io/badge/dependencies-0-brightgreen)
![Node 24](https://img.shields.io/badge/runtime-node24-blue)
[![License: MIT](https://img.shields.io/badge/license-MIT-black)](LICENSE)

> Bring your own key: the action calls the Grok API with your `XAI_API_KEY`. Without a key it skips cleanly instead of failing.

## What it does

When you publish a release, the action:

1. Finds the **previous version** automatically, using semver order and respecting prefixes like `pkg@1.2.0` or `api-v2.0.0`.
2. Collects the commits in between and the **pull requests** behind them, from merge commits and squash `(#123)` suffixes.
3. Asks Grok to turn them into notes for **users**: a summary, highlights, and changes grouped into ⚠️ Breaking, 🔒 Security, ✨ Features, 🐛 Fixes, ⚡ Performance, ♻️ Refactoring, 📚 Docs, 📦 Dependencies and 👷 CI, plus upgrade notes and contributors.
4. Writes the notes into the release **without overwriting what you wrote**. The notes go between hidden markers, so re-runs replace only their own part.

Every PR is accounted for. If Grok skips one, it is added under "Other changes", and PR numbers or SHAs that don't exist are dropped.

## Quick start

1. Create an API key in the [xAI console](https://console.x.ai) and save it as the repository secret `XAI_API_KEY`.
2. Add `.github/workflows/release-notes.yml`:

```yaml
name: Release Notes

on:
  release:
    types: [published]

permissions:
  contents: write

jobs:
  notes:
    runs-on: ubuntu-latest
    steps:
      - uses: naver323-dev/grok-release-notes@v1
        with:
          xai-api-key: ${{ secrets.XAI_API_KEY }}
```

Publish a release, and a few seconds later its description is filled in.

## Example

This example is illustrative.

> This release adds CSV export and fixes a crash on empty input.
>
> ### 🌟 Highlights
> - Export any report as CSV
>
> ### ✨ Features
> - Add CSV export for reports (#10) by @alice
>
> ### 🐛 Bug Fixes
> - Fix a crash when the input file is empty (#11) by @bob
>
> ### 📦 Dependencies
> - Update lodash to 4.17.21 (#12)
>
> ### 👥 Contributors
> @alice, @bob
>
> **Full Changelog**: https://github.com/you/project/compare/v1.2.0...v1.3.0

## Recipes

<details>
<summary><b>Create the release from a tag push</b></summary>

```yaml
on:
  push:
    tags: ['v*']

permissions:
  contents: write

jobs:
  notes:
    runs-on: ubuntu-latest
    steps:
      - uses: naver323-dev/grok-release-notes@v1
        with:
          xai-api-key: ${{ secrets.XAI_API_KEY }}
          create-release: draft   # or "true" to publish right away
```
</details>

<details>
<summary><b>Use the notes elsewhere (CHANGELOG, Slack, another release action)</b></summary>

```yaml
      - id: notes
        uses: naver323-dev/grok-release-notes@v1
        with:
          xai-api-key: ${{ secrets.XAI_API_KEY }}
          update-release: false
      - run: cat "${{ steps.notes.outputs.notes-file }}" >> CHANGELOG.md
```
</details>

<details>
<summary><b>Notes in Korean (or any language)</b></summary>

```yaml
          language: Korean
```
</details>

<details>
<summary><b>Monorepo tags</b></summary>

Tags with a prefix are compared only with tags that have the same prefix: `web@2.1.0` is compared with `web@2.0.3`, not with `api@5.0.0`. You can always set `previous-tag` explicitly.
</details>

## Inputs

<!-- INPUTS:START -->
| Input | Default | Description |
| --- | --- | --- |
| `xai-api-key` | — | Your xAI API key (store it as a secret, e.g. secrets.XAI_API_KEY). When empty, the step is skipped without failing. |
| `github-token` | `${{ github.token }}` | Token used to read history and update the release. Needs contents: write (contents: read with update-release: false). |
| `model` | `grok-4.3` | Grok model to use. |
| `language` | `English` | Language for the notes, e.g. English or Korean. |
| `tag` | — | Tag to write notes for. Defaults to the release or pushed tag from the event. |
| `previous-tag` | — | Tag to compare against. Defaults to the previous version (semver order) or previous release. |
| `include-prereleases` | `false` | Allow a prerelease to be picked as the previous tag for a stable release. |
| `update-release` | `true` | Write the notes into the GitHub release for the tag. Text you wrote yourself is kept; the notes go between markers. |
| `create-release` | `false` | If no release exists for the tag: false (do nothing), draft, or true (publish one). |
| `include-contributors` | `true` | Add a contributors section. |
| `instructions` | — | Extra instructions, e.g. "Mention the affected package for each change." |
| `max-commits` | `250` | Maximum number of commits to read. |
| `max-prs` | `100` | Maximum number of pull requests to read. |
| `max-output-tokens` | `8000` | Maximum tokens Grok may generate. |
| `reasoning-effort` | — | Optional reasoning effort passed to the model (supported values depend on the model). |
| `api-base-url` | `https://api.x.ai/v1` | Base URL of the xAI API. |
| `dry-run` | `false` | Only print the notes and set outputs; do not touch the release. |
<!-- INPUTS:END -->

## Outputs

<!-- OUTPUTS:START -->
| Output | Description |
| --- | --- |
| `skipped` | "true" when no notes were generated. |
| `notes` | The generated release notes (Markdown). |
| `notes-file` | Path to a file containing the notes. |
| `previous-tag` | The tag the release was compared against. |
| `release-id` | ID of the release that was updated or created. |
| `release-url` | URL of the release that was updated or created. |
<!-- OUTPUTS:END -->

## Safety

- Commit messages and PR descriptions are treated as **untrusted input**. Only PR numbers and SHAs that really belong to the release are kept, and model-written text can't `@mention` people.
- Hand-written release text is never overwritten.
- The API key is masked in logs. Requests are sent with `store: false`.

## Development

```bash
npm test
```

## Related

- [grok-pr-review](https://github.com/naver323-dev/grok-pr-review): AI code review with inline comments.
- [grok-issue-triage](https://github.com/naver323-dev/grok-issue-triage): label new issues, find duplicates and ask for missing details.

## License

[MIT](LICENSE)

*Not affiliated with xAI. "Grok" is a trademark of its owner.*
