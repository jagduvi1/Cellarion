# Contributing to Cellarion

Thanks for considering it. Cellarion is a wine-cellar manager that people run two ways: on the hosted service at [cellarion.app](https://cellarion.app), and self-hosted from this repository. Both are first-class, and a contribution is welcome for either.

This document covers code and documentation. **Translations go through Weblate, not pull requests** — see [TRANSLATING.md](TRANSLATING.md). **Security problems go through [SECURITY.md](SECURITY.md), never a public issue.**

## Before you start

- **Small fix or obvious bug:** just open the pull request.
- **New feature or a change in behaviour:** open an issue or a [Discussion](https://github.com/jagduvi1/Cellarion/discussions) first and say what you have in mind. Cellarion has a fairly clear idea of what it is — a better wine registry and a great add-a-bottle experience come before almost everything else — and a ten-minute conversation beats a week of work that does not land.
- Have a look at the open issues; some are labelled `good first issue`.

## Setting up

You need Docker and Node 20.

```bash
git clone https://github.com/<you>/Cellarion.git && cd Cellarion
cp .env.example .env            # set JWT_SECRET and MEILI_MASTER_KEY at minimum
docker network create web        # once; the compose file expects it
docker compose up --build        # full stack on http://localhost
docker exec cellarion-backend node src/seed-demo.js   # demo data + demo accounts
```

For a tighter loop outside Docker: `cd backend && npm run dev` and `cd frontend && npm start` (frontend installs need `--legacy-peer-deps`). The README has the full picture, including the optional AI and analytics services.

## The workflow

1. Fork, then branch off `main`. Prefix the branch with what it is: `feat/`, `fix/`, `refactor/`, `docs/`, `chore/`.
2. Keep the change focused. One concern per pull request merges faster and is easier to revert if it has to be.
3. Write or update tests next to the code they cover. Backend tests are Jest files beside their source; frontend tests are Vitest.
4. **Run both suites on this branch on its own** — pull requests with failing tests are not merged:
   ```bash
   cd frontend && npm test
   cd backend && npm test
   ```
5. **Smoke-test in Docker** (`docker compose up --build`) and actually use the thing you changed. If it is visual, look at it in both the light and dark theme.
6. Sign your commits (next section), push, and open the pull request against `main`. The template asks for a short description and a checklist; fill it in honestly.

On your first contribution, please open one pull request at a time; we review the next once the first has landed.

Pull requests are squash-merged, so a tidy history on your branch is nice but not required. Commit messages follow the `type(scope): what changed` shape you will see in the log, for example `fix(cellars): transfer notification now delivers`.

## Sign your commits (DCO)

Cellarion uses the [Developer Certificate of Origin](https://developercertificate.org/). It is not a contract and there is nothing to register: a `Signed-off-by` line on each commit certifies that you wrote the change, or otherwise have the right to submit it, under the project's license.

```bash
git commit -s -m "fix(racks): keep slot labels visible on narrow screens"
```

To add it to existing commits: `git commit --amend -s` for the last one, or `git rebase --signoff main` for a branch. A check on pull requests from forks verifies the line is present.

## Conventions worth knowing

The codebase is consistent about a few things, and a contribution that follows them needs far less back and forth.

- **Frontend API calls live in `frontend/src/api/`**, one module per resource, each taking `apiFetch` from `useAuth()`. Pages import from there rather than writing URL strings.
- **Shared UI comes from shared components** — `Modal` for overlays, `BottleCard` for bottles in list and card view. Look before you build.
- **The bottle page has two action surfaces** — the desktop header and the mobile action bar. A new action goes in both.
- **Backend access checks are middleware**: `requireBottleAccess(minRole)` loads bottle, cellar and role in one step; `utils/cellarAccess.js` guards cellar mutations. Do not re-implement ownership checks inline.
- **Significant mutations are audit-logged** through `services/audit.js`.
- **Dependencies:** reach for a package when the problem is genuinely complex and well served by a mature library; skip it when a few lines of native code or a browser API do the job.
- **Environment variables:** a variable set in `.env` reaches the backend only if `docker-compose.yml` lists it in the backend's `environment:` block. A new one goes there as `- NAME=${NAME:-}`, and into `.env.example`, commented out, with its default and what it does. A listed variable nobody set arrives as an empty string, so the code reads empty as "not set" (`backend/src/utils/envSwitch.js` does this for on/off switches).
- **Strings:** add English text to the `en` locale only. Every other language is maintained in Weblate, and a pull request touching non-English `translation.json` files will conflict with its sync.
- **File size:** a file over 1,500 lines does not grow. CI runs `node scripts/check-file-sizes.mjs` against `scripts/file-size-baseline.json`; a new feature in a baselined file goes into a sibling module instead (a new component, hook, service or route file next to it). The baseline only goes down: after you move code out of a file, run `node scripts/check-file-sizes.mjs --update`. A defect fix that has to add lines to a baselined file raises that entry by hand and says why in the pull request.
- **Comments:** a comment must be true today, and it explains *why*, not *what*. Keep decisions, invariants, warnings and the links between a REST route and its MCP twin. Prefer a better name or an extracted function over a comment that narrates the code. No provenance: no ticket ids, user handles, user quotes, person names, version or PR numbers, dates or "used to / before". History goes to git. A fixed bug is pinned by a named test, not by a comment. A `TODO` carries a condition someone can check. An exported service function gets one to five lines: what it does, who calls it, what it returns. When you move code, update its comments.

## Moving code out of a long file

The long files are being split one extraction at a time. A move pull request follows this recipe, and a pull request that does more than one of these steps is sent back to be split:

1. One extraction per pull request: a group of components, a hook, a service, or a set of routes.
2. The moved code keeps its markup, class names, keys, names and order. A `git diff --color-moved` should show green and red blocks that match.
3. The old file keeps the import paths working: it re-exports what moved, so no `import`, `jest.mock` or `vi.mock` path changes anywhere else.
4. Existing tests are not edited. If a test has to change, behaviour changed, and that is a different pull request.
5. The comments on the moved code are updated with it (see "Comments" above). Decision comments move with the decision they explain.
6. No restyling, no CSS splitting, no `useState` to `useReducer`, no renaming beyond what the move needs.
7. Run `node scripts/check-file-sizes.mjs --update` and commit the lowered baseline.
8. Run both test suites and smoke-test the screen or route in Docker.
9. Say in the pull request what moved from where to where, and tick the "move" box in the template.

A comment-only pull request (no code changes at all) proves it with `node scripts/check-comment-only.mjs origin/main`; add `--test-titles` when test names were reworded.

The test suites refuse a new comment that cites where a rule came from instead of stating it: an audit with its date or finding id, an issue, pull request or discussion number, or a date alone in a parenthesis (`node scripts/repoHygiene.cjs` lists what it finds). Write what holds and why; the commit message is where the audit or the issue belongs.

## Personal data

Cellarion stores people's cellars, notes and photos, and it takes GDPR seriously. If your change stores, processes or shares anything personal, it must also cover:

1. **Export** — include the data in `GET /api/users/me/export`.
2. **Deletion** — add the model to the account-deletion cascade.
3. **Consent** — a new category of processing, or a new third party, needs explicit consent before it happens.
4. **Audit log** — log the mutation.
5. **Minimisation** — store what the feature needs, not what might be useful one day.
6. **Retention** — if the data has a natural expiry, enforce it.

Never skip a feature because of this; implement it properly instead. Ask in the pull request if you are unsure which of these apply.

## AI-assisted contributions

Welcome, and please say so in the pull request. Three conditions: you must have run the change and looked at the result yourself, not only read the diff; you take responsibility for it as you would for code you typed; and you check every claim in the description, test results included, against the branch itself. A pull request whose description admits it was never run in the app will be sent back for that alone. We go by CI, and a description that doesn't match the checks is sent back too.

## What to expect

Cellarion is maintained by one person. Expect a first response within about a week, sometimes much faster, sometimes slower if life intervenes. Review may ask for changes; that is normal and not a judgement. Occasionally a change is declined because it pulls the product somewhere it is not going, and you will get the reason in plain words. Small, well-described pull requests with passing tests move fastest.

## License

Cellarion is licensed under the [GNU Affero General Public License v3.0](LICENSE). By contributing, you agree that your contribution is licensed under the same terms, and that the statement in [COPYING.iOS](COPYING.iOS) covers it: your contribution may be used in Cellarion's phone apps, and you will not object to their distribution through Apple's App Store as long as the license is followed in every other respect. Your DCO sign-off is the record of that.

A contribution made before January 2027 is covered by that statement only where its author has agreed to it.

The example code of the developer guide (the samples in `backend/src/openapi/guide.js` and `example-add-on.mjs`) is the exception: it is under [MIT-0](https://spdx.org/licenses/MIT-0.html), and so is a change to it.
