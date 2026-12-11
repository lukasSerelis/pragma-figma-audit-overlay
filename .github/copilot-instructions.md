# Copilot instructions

## Keep the AI Design Ops entry in sync

This plugin, together with its `pragma-migrate` skill, is listed in AI Design
Ops at `Projects/pragma-migrate-figma-plugin.md` in
[canonical/ai-design-ops](https://github.com/canonical/ai-design-ops).

Whenever you commit a change to this repo that a user would notice, update that
entry in the same task. That means new or changed plugin features, swap or
scan behaviour, mapping catalogue or library changes, skill workflow changes,
and setup steps. Skip internal refactors, test-only changes and typo fixes.

1. Check for an open update PR first:
   `gh pr list --repo canonical/ai-design-ops --state open --search "Pragma Migrate"`.
   If one exists, add a commit to its branch and update its description rather
   than opening a second PR.
2. Otherwise branch from `origin/main` as `update/pragma-migrate-figma-plugin-<topic>`
   and open a PR to `main` (see the repo's CONTRIBUTING.md › Amending an
   existing project or tool).
3. Keep the file path, metadata line and `Date added` unchanged. Write the
   Description as plain prose paragraphs (the site doesn't render lists there).
4. Validate with `node .github/scripts/build-manifest.js` and
   `node --test .github/scripts/form-pipeline.test.js`, then discard the
   `Projects/manifest.json` change; it's regenerated after merge.
5. Push this repo's commits first, so the entry never describes unreleased
   behaviour. Reference the commit hashes in the PR description.
