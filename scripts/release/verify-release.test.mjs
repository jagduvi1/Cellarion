// Tests for the release check (verify-release.mjs). Node's own runner and no
// network: git, gh and the registry are stand-ins, and the tests that start
// the script as a process end before it reaches any of the three.
//
//   node --test scripts/release/verify-release.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseTag, remoteRefs, manifestDigest, signerIdentity, attestationArgs, attestedNames, imageLine, reason, verifyRelease, run,
  REPO, REPO_URL, WORKFLOW_PATH, IMAGES,
} from './verify-release.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = join(ROOT, 'scripts', 'release', 'verify-release.mjs');
const COMMIT = 'c'.repeat(40);
const MAIN = 'd'.repeat(40);
const sha256 = (text) => `sha256:${createHash('sha256').update(text).digest('hex')}`;
const read = (path) => readFileSync(join(ROOT, path), 'utf8').replace(/\r\n/g, '\n');

test('tag: only vX.Y.Z is a release tag, and the version is the tag without the v', () => {
  assert.deepEqual(parseTag('v1.2.3'), { tag: 'v1.2.3', version: '1.2.3' });
  assert.deepEqual(parseTag('v10.200.3000'), { tag: 'v10.200.3000', version: '10.200.3000' });
  for (const other of ['1.2.3', 'V1.2.3', 'v1.2', 'v1.2.3.4', 'v1.2.x', 'v1.2.3-rc1', 'v1.2.3\n', ' v1.2.3', 'v1.2.3 v1.2.4', 'latest', '', '--help', undefined, null, 123, ['v1.2.3']]) {
    assert.equal(parseTag(other), null, JSON.stringify(other));
  }
});

test('remote refs: a plain tag names its commit, an annotated tag names it on the ^{} line', () => {
  const tagObject = 'e'.repeat(40);
  assert.deepEqual(remoteRefs(`${MAIN}\trefs/heads/main\n${COMMIT}\trefs/tags/v1.2.3\n`, 'v1.2.3'), { commit: COMMIT, main: MAIN });
  assert.deepEqual(remoteRefs(`${MAIN}\trefs/heads/main\r\n${tagObject}\trefs/tags/v1.2.3\r\n${COMMIT}\trefs/tags/v1.2.3^{}\r\n`, 'v1.2.3'), { commit: COMMIT, main: MAIN });
  // Another tag's lines, a line that is no listing and a short id name nothing.
  assert.deepEqual(remoteRefs(`${COMMIT}\trefs/tags/v1.2.30\nwarning: redirecting\nabc123\trefs/tags/v1.2.3\n`, 'v1.2.3'), { commit: null, main: null });
  assert.deepEqual(remoteRefs('', 'v1.2.3'), { commit: null, main: null });
});

test('manifest digest: the digest the registry names counts only as the hash of the bytes it served', () => {
  const body = Buffer.from('{"schemaVersion":2}');
  assert.equal(manifestDigest({ status: 200, digestHeader: sha256(body), body }), sha256(body));
  assert.throws(() => manifestDigest({ status: 200, digestHeader: sha256('another manifest'), body }), /hashes to/);
  assert.throws(() => manifestDigest({ status: 200, digestHeader: null, body }), /named no sha256 digest/);
  assert.throws(() => manifestDigest({ status: 200, digestHeader: `sha512:${'a'.repeat(128)}`, body }), /named no sha256 digest/);
  assert.throws(() => manifestDigest({ status: 200, digestHeader: `${sha256(body)} and more`, body }), /named no sha256 digest/);
  for (const status of [401, 403, 404]) {
    assert.throws(() => manifestDigest({ status, digestHeader: sha256(body), body }), /no image under this tag/, String(status));
  }
  assert.throws(() => manifestDigest({ status: 500, digestHeader: sha256(body), body }), /answered 500/);
});

test('attestation arguments: the image by digest, this repository, the release workflow run for the tag, the commit', () => {
  const digest = sha256('backend');
  // The signer is one whole identity: the workflow's address with the tag it ran for.
  assert.equal(signerIdentity('v1.2.3'), 'https://github.com/jagduvi1/Cellarion/.github/workflows/release-docker.yml@refs/tags/v1.2.3');
  assert.deepEqual(attestationArgs({ repo: 'jagduvi1/cellarion-backend', digest, commit: COMMIT, tag: 'v1.2.3' }), [
    'attestation', 'verify', `oci://ghcr.io/jagduvi1/cellarion-backend@${digest}`,
    '--repo', 'jagduvi1/Cellarion',
    '--cert-identity', 'https://github.com/jagduvi1/Cellarion/.github/workflows/release-docker.yml@refs/tags/v1.2.3',
    '--source-digest', COMMIT,
    '--source-ref', 'refs/tags/v1.2.3',
    '--deny-self-hosted-runners',
    '--format', 'json',
  ]);
});

// What gh prints for the attestations it verified, cut down to the part the check reads.
const subject = (name, digest) => ({ name, digest: { sha256: digest.slice('sha256:'.length) } });
const verified = (...statements) => JSON.stringify(statements.map((subjects) => ({ verificationResult: { statement: { subject: subjects } } })));

test('attested names: the names a verified statement gives the digest, and no other digest\'s', () => {
  const digest = sha256('backend');
  const other = sha256('rembg');
  assert.deepEqual(attestedNames(verified([subject('ghcr.io/jagduvi1/cellarion-backend', digest)]), digest), ['ghcr.io/jagduvi1/cellarion-backend']);
  // Another digest's name is not this digest's, and a name is listed once.
  assert.deepEqual(attestedNames(verified(
    [subject('ghcr.io/jagduvi1/cellarion-rembg', other), subject('ghcr.io/jagduvi1/cellarion-backend', digest)],
    [subject('ghcr.io/jagduvi1/cellarion-backend', digest)],
  ), digest), ['ghcr.io/jagduvi1/cellarion-backend']);
  assert.deepEqual(attestedNames(verified([subject('ghcr.io/jagduvi1/cellarion-rembg', other)]), digest), []);
  // A statement without subjects, and a subject without a name, name nothing.
  const nameless = { digest: { sha256: digest.slice('sha256:'.length) } };
  assert.deepEqual(attestedNames(JSON.stringify([{ verificationResult: { statement: {} } }, {}, null, { verificationResult: { statement: { subject: [nameless, null] } } }]), digest), []);
  assert.deepEqual(attestedNames('[]', digest), []);
  for (const output of ['', 'Verification succeeded!', '{}', 'null', '"ok"']) {
    assert.throws(() => attestedNames(output, digest), /no list of verified attestations/, JSON.stringify(output));
  }
});

test('image line: the compose variable and the image by digest, never by tag', () => {
  const digest = sha256('frontend');
  assert.equal(imageLine(IMAGES[1], digest), `CELLARION_FRONTEND_IMAGE=ghcr.io/jagduvi1/cellarion-frontend@${digest}`);
  assert.deepEqual(IMAGES.map((image) => image.variable), ['CELLARION_BACKEND_IMAGE', 'CELLARION_FRONTEND_IMAGE', 'CELLARION_REMBG_IMAGE']);
});

test('failure text: a tool is quoted on one line, and a missing attestation is said in words', () => {
  assert.equal(reason({ status: 1, stderr: '\nError: expected SourceRepositoryRef to be refs/tags/v1.2.3, got refs/heads/main\n' }),
    'Error: expected SourceRepositoryRef to be refs/tags/v1.2.3, got refs/heads/main');
  assert.equal(reason({ status: 128, stderr: 'remote: Repository not found.\r\nfatal: repository not found\r\n' }), 'remote: Repository not found.; fatal: repository not found');
  assert.equal(reason({ status: 1, stderr: 'Error: HTTP 404: Not Found (https://api.github.com/repos/jagduvi1/Cellarion/attestations/sha256:abc?per_page=30)' }),
    'GitHub holds no attestation for this digest');
  assert.equal(reason({ status: 3, stderr: '' }), 'exit 3');
});

const manifestOf = (repo) => Buffer.from(`manifest of ${repo}`);

// Stand-ins for the three tools. Each call is kept, so a test can say what was never asked.
function tools({ listing, onMain = 0, shallow = false, registry = {}, unattested = [], ghOutput } = {}) {
  const calls = { git: [], gh: [], manifest: [] };
  // What the release workflow attested: each image's digest, under that image's name.
  const attested = new Map(IMAGES.map((image) => [sha256(manifestOf(image.repo)), `ghcr.io/${image.repo}`]));
  return {
    calls,
    digest: (repo) => sha256(manifestOf(repo)),
    git(args) {
      calls.git.push(args);
      if (args[0] === 'ls-remote') return { status: 0, stdout: listing ?? `${MAIN}\trefs/heads/main\n${COMMIT}\trefs/tags/v1.2.3\n`, stderr: '' };
      if (args[0] === 'merge-base') return { status: onMain, stdout: '', stderr: '' };
      if (args[0] === 'rev-parse') return { status: 0, stdout: `${shallow}\n`, stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    },
    // Like gh, it finds an attestation by the digest alone, whatever name the digest was asked under.
    gh(args) {
      calls.gh.push(args);
      const digest = args[2].slice(args[2].indexOf('@') + 1);
      const missing = !attested.has(digest) || unattested.some((repo) => args[2].includes(`/${repo}@`));
      if (missing) return { status: 1, stdout: '', stderr: 'Error: verifying with issuer "sigstore.dev"' };
      return { status: 0, stdout: ghOutput ?? verified([subject(attested.get(digest), digest)]), stderr: '' };
    },
    async manifest(repo, reference) {
      calls.manifest.push([repo, reference]);
      const body = manifestOf(repo);
      return { status: 200, digestHeader: sha256(body), body, ...registry[repo] };
    },
  };
}

test('a release that passes every check names its three images by digest', async () => {
  const t = tools();
  const heard = [];
  const result = await verifyRelease('v1.2.3', { ...t, note: (entry) => heard.push(entry) });
  assert.equal(result.ok, true);
  assert.deepEqual(result.lines, IMAGES.map((image) => `${image.variable}=ghcr.io/${image.repo}@${t.digest(image.repo)}`));
  assert.deepEqual(result.report.map((entry) => entry.check), ['argument', 'source', 'digest', 'attestation', 'digest', 'attestation', 'digest', 'attestation']);
  assert.deepEqual(heard, result.report);
  // The repository is asked by address, the tag is fetched without a destination, and the two commits are compared.
  assert.deepEqual(t.calls.git, [
    ['ls-remote', REPO_URL, 'refs/tags/v1.2.3', 'refs/tags/v1.2.3^{}', 'refs/heads/main'],
    ['fetch', '--quiet', '--no-tags', REPO_URL, 'refs/heads/main', 'refs/tags/v1.2.3'],
    ['merge-base', '--is-ancestor', COMMIT, MAIN],
  ]);
  // The registry is asked for the version, and gh for the digest that came back.
  assert.deepEqual(t.calls.manifest, IMAGES.map((image) => [image.repo, '1.2.3']));
  assert.deepEqual(t.calls.gh, IMAGES.map((image) => attestationArgs({ repo: image.repo, digest: t.digest(image.repo), commit: COMMIT, tag: 'v1.2.3' })));
});

test('an argument that is no release tag fails before any tool is asked', async () => {
  for (const argument of ['', 'latest', '1.2.3', 'v1.2.3 v1.2.4', 'main']) {
    const t = tools();
    const result = await verifyRelease(argument, t);
    assert.deepEqual([result.ok, result.lines, result.report.map((entry) => [entry.check, entry.ok])], [false, [], [['argument', false]]], argument);
    assert.deepEqual(t.calls, { git: [], gh: [], manifest: [] }, argument);
  }
});

test('a tag whose commit is not on main fails the source check, and no image is looked up', async () => {
  const t = tools({ onMain: 1 });
  const result = await verifyRelease('v1.2.3', t);
  assert.equal(result.ok, false);
  assert.deepEqual(result.lines, []);
  assert.match(result.report.at(-1).text, /not on main/);
  assert.doesNotMatch(result.report.at(-1).text, /shallow/);
  assert.equal(result.report.at(-1).check, 'source');
  assert.deepEqual([t.calls.manifest, t.calls.gh], [[], []]);
});

test('in a shallow clone the source check says the history is cut, not that the tag is off main', async () => {
  const t = tools({ onMain: 1, shallow: true });
  const result = await verifyRelease('v1.2.3', t);
  assert.deepEqual([result.ok, result.lines, result.report.at(-1).check], [false, [], 'source']);
  assert.match(result.report.at(-1).text, /this clone is shallow/);
  assert.match(result.report.at(-1).text, /git fetch --unshallow/);
  assert.doesNotMatch(result.report.at(-1).text, /not on main/);
  assert.deepEqual(t.calls.git.at(-1), ['rev-parse', '--is-shallow-repository']);
  assert.deepEqual([t.calls.manifest, t.calls.gh], [[], []]);
});

test('a tag the repository does not have, and a git that fails, fail the source check', async () => {
  const absent = await verifyRelease('v1.2.3', tools({ listing: `${MAIN}\trefs/heads/main\n` }));
  assert.deepEqual([absent.ok, absent.lines, absent.report.at(-1).check], [false, [], 'source']);
  assert.match(absent.report.at(-1).text, /has no tag v1\.2\.3/);

  // Any exit of merge-base other than "is an ancestor" is a failure: it also exits non-zero when it cannot read a commit.
  const unreadable = tools({ onMain: 128 });
  const broken = await verifyRelease('v1.2.3', unreadable);
  assert.deepEqual([broken.ok, broken.lines, broken.report.at(-1).check, unreadable.calls.manifest], [false, [], 'source', []]);

  const offline = tools();
  offline.git = () => ({ status: -1, stdout: '', stderr: 'git could not be run: spawnSync git ENOENT' });
  const stopped = await verifyRelease('v1.2.3', offline);
  assert.deepEqual([stopped.ok, stopped.lines, stopped.report.at(-1).check], [false, [], 'source']);
  assert.match(stopped.report.at(-1).text, /could not be run/);
});

test('one image without a valid attestation fails the release: no image is named, and the other two are still reported', async () => {
  const t = tools({ unattested: ['jagduvi1/cellarion-frontend'] });
  const result = await verifyRelease('v1.2.3', t);
  assert.equal(result.ok, false);
  assert.deepEqual(result.lines, []);
  assert.deepEqual(result.report.filter((entry) => !entry.ok).map((entry) => entry.check), ['attestation']);
  assert.match(result.report.find((entry) => !entry.ok).text, /cellarion-frontend/);
  assert.equal(t.calls.gh.length, 3);
});

test('a digest attested as one image does not pass under another image\'s name', async () => {
  // The registry answers for the backend with the manifest of rembg, which the release workflow did build and attest.
  const body = manifestOf('jagduvi1/cellarion-rembg');
  const swapped = { body, digestHeader: sha256(body) };
  const t = tools({ registry: { 'jagduvi1/cellarion-backend': swapped } });
  const result = await verifyRelease('v1.2.3', t);
  assert.deepEqual([result.ok, result.lines], [false, []]);
  const failures = result.report.filter((entry) => !entry.ok);
  assert.deepEqual(failures.map((entry) => entry.check), ['attestation']);
  assert.match(failures[0].text, /^jagduvi1\/cellarion-backend@sha256:[0-9a-f]{64}: the release workflow attested this digest as ghcr\.io\/jagduvi1\/cellarion-rembg, not as ghcr\.io\/jagduvi1\/cellarion-backend$/);
  assert.equal(t.calls.gh.length, 3);

  // One manifest under all three names passes only under its own.
  const everywhere = await verifyRelease('v1.2.3', tools({ registry: Object.fromEntries(IMAGES.map((image) => [image.repo, swapped])) }));
  assert.deepEqual([everywhere.ok, everywhere.lines], [false, []]);
  assert.deepEqual(everywhere.report.filter((entry) => !entry.ok).map((entry) => entry.text.split('@')[0]), ['jagduvi1/cellarion-backend', 'jagduvi1/cellarion-frontend']);

  // An answer from gh that lists no statement is no proof of a name.
  for (const ghOutput of ['', '[]', 'Verification succeeded!']) {
    const quiet = await verifyRelease('v1.2.3', tools({ ghOutput }));
    assert.deepEqual([quiet.ok, quiet.lines], [false, []], JSON.stringify(ghOutput));
    assert.deepEqual(quiet.report.filter((entry) => !entry.ok).map((entry) => entry.check), ['attestation', 'attestation', 'attestation'], JSON.stringify(ghOutput));
  }
});

test('an image the registry cannot vouch for is never handed to the attestation check', async () => {
  for (const answer of [{ status: 404 }, { digestHeader: sha256('a manifest that was not served') }, { digestHeader: null }]) {
    const t = tools({ registry: { 'jagduvi1/cellarion-rembg': answer } });
    const result = await verifyRelease('v1.2.3', t);
    assert.deepEqual([result.ok, result.lines], [false, []], JSON.stringify(answer));
    assert.deepEqual(result.report.filter((entry) => !entry.ok).map((entry) => entry.check), ['digest']);
    assert.equal(t.calls.gh.some((args) => args[2].includes('cellarion-rembg')), false);
    assert.equal(t.calls.gh.length, 2);
  }
  // A registry that cannot be reached is a failed check, not a crash.
  const t = tools();
  t.manifest = async () => { throw new Error('fetch failed'); };
  const result = await verifyRelease('v1.2.3', t);
  assert.deepEqual([result.ok, result.lines, t.calls.gh], [false, [], []]);
  assert.deepEqual(result.report.filter((entry) => !entry.ok).map((entry) => entry.check), ['digest', 'digest', 'digest']);
});

test('a tool that cannot be started answers as one that failed', () => {
  const absent = run('cellarion-no-such-tool', ['--version']);
  assert.equal(absent.status, -1);
  assert.equal(absent.stdout, '');
  assert.match(absent.stderr, /^cellarion-no-such-tool could not be run: /);
  // A tool that runs answers with its own status and its own words.
  const ran = run(process.execPath, ['-e', 'console.log("out"); console.error("err"); process.exitCode = 3']);
  assert.deepEqual([ran.status, ran.stdout.trim(), ran.stderr.trim()], [3, 'out', 'err']);
});

// The script as a deploy starts it: what it prints on stdout and how it exits
// are all a deploy reads.
function start(args, env = process.env) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env, timeout: 60000 });
}

test('started without one release tag, the script exits 1 and its stdout is empty', () => {
  for (const args of [[], ['latest'], ['v1.2.3', 'v1.2.4'], ['--help']]) {
    const ended = start(args);
    assert.equal(ended.status, 1, JSON.stringify(args));
    assert.equal(ended.stdout, '', JSON.stringify(args));
    assert.match(ended.stderr, /^FAIL\s+argument\s/m, JSON.stringify(args));
    assert.match(ended.stderr, /Not verified: 1 check\(s\) failed\. No image is named\./, JSON.stringify(args));
  }
});

test('started where git cannot be run, the script exits 1 and its stdout is empty', () => {
  const noTools = mkdtempSync(join(tmpdir(), 'verify-release-'));
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH'));
    const ended = start(['v1.2.3'], { ...env, PATH: noTools });
    assert.equal(ended.status, 1);
    assert.equal(ended.stdout, '');
    assert.match(ended.stderr, /^FAIL\s+source\s+git ls-remote: git could not be run/m);
  } finally {
    rmSync(noTools, { recursive: true, force: true });
  }
});

test('the release workflow attests each image the check asks about, under the name and the tag shape it expects', () => {
  assert.equal(WORKFLOW_PATH, '.github/workflows/release-docker.yml');
  const workflow = read(WORKFLOW_PATH);
  // It runs for a published release, so the ref in its signing certificate is the release's tag.
  assert.match(workflow, /^on:\n  release:\n    types: \[published\]\n\n/m);
  // The tag shape the workflow builds for is the one parseTag() accepts.
  assert.ok(workflow.includes('=~ ^v[0-9]+\\.[0-9]+\\.[0-9]+$ ]]'));
  for (const permission of ['id-token: write', 'attestations: write', 'packages: write', 'contents: read']) {
    assert.match(workflow, new RegExp(`^      ${permission}$`, 'm'), permission);
  }
  const owner = '${{ steps.vars.outputs.owner }}';
  for (const image of IMAGES) {
    const [imageOwner, name] = image.repo.split('/');
    assert.equal(imageOwner, REPO.split('/')[0].toLowerCase());
    const step = name.replace('cellarion-', '');
    // The build step pushes under the version, and its digest is the one attested under that image's name.
    assert.ok(workflow.includes(`        id: ${step}\n        uses: docker/build-push-action@`), `${name}: build step id`);
    assert.ok(workflow.includes(`            ghcr.io/${owner}/${name}:\${{ steps.vars.outputs.tag }}\n`), `${name}: version tag`);
    assert.ok(workflow.includes([
      `          subject-name: ghcr.io/${owner}/${name}`,
      `          subject-digest: \${{ steps.${step}.outputs.digest }}`,
      '          push-to-registry: true',
      '',
    ].join('\n')), `${name}: attestation`);
  }
  // One attestation step per image, each pinned to a commit with its version beside it.
  assert.equal((workflow.match(/^        uses: actions\/attest@[0-9a-f]{40} # v\d+\.\d+\.\d+$/gm) || []).length, IMAGES.length);
  assert.equal((workflow.match(/uses: actions\/attest/g) || []).length, IMAGES.length);
});

test('an update of the action that signs is filed in a Dependabot group that is never merged without a person', () => {
  const signing = [...new Set([...read(WORKFLOW_PATH).matchAll(/^        uses: (actions\/attest[^@\s]*)@/gm)].map((m) => m[1]))];
  assert.deepEqual(signing, ['actions/attest']);

  // The groups of the github-actions entry, in file order.
  const dependabot = read('.github/dependabot.yml');
  const from = dependabot.indexOf('  - package-ecosystem: github-actions\n');
  assert.notEqual(from, -1);
  const next = dependabot.indexOf('\n  - package-ecosystem:', from);
  const entry = dependabot.slice(from, next === -1 ? undefined : next + 1);
  const list = (body, key) => JSON.parse(new RegExp(`^ {8}${key}: (\\[.*\\])$`, 'm').exec(body)?.[1] ?? '[]');
  const groups = [...entry.matchAll(/^ {6}([\w-]+):\n((?: {8}\S.*\n)+)/gm)]
    .map(([, name, body]) => ({ name, patterns: list(body, 'patterns'), excluded: list(body, 'exclude-patterns') }));
  // Dependabot files a dependency in the first group whose patterns take it and whose exclude-patterns do not.
  const takes = (pattern, name) => new RegExp(`^${pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(name);
  const groupOf = (name) => groups.find((group) => group.patterns.some((p) => takes(p, name)) && !group.excluded.some((p) => takes(p, name)))?.name;

  const automerge = read('.github/workflows/dependabot-automerge.yml');
  const merged = JSON.parse(/contains\(fromJSON\('(\[[^']*\])'\), steps\.meta\.outputs\.dependency-group\)/.exec(automerge)[1]);
  assert.ok(merged.length > 0);
  for (const action of signing) {
    const group = groupOf(action);
    assert.ok(group, `${action}: filed in a group`);
    assert.equal(merged.includes(group), false, `${action}: group ${group}`);
  }
});

test('the compose file for published images requires each image variable and builds nothing', () => {
  const stock = read('docker-compose.yml');
  const images = read('docker-compose.images.yml');
  for (const image of IMAGES) {
    const service = image.repo.replace('jagduvi1/cellarion-', '');
    assert.match(stock, new RegExp(`^  ${service}:$`, 'm'), `${service}: a service of docker-compose.yml`);
    // ":?" stops Compose when the variable is missing or empty; the stock file's build is taken out.
    assert.match(images, new RegExp(`^  ${service}:\\n    image: "\\$\\{${image.variable}:\\?[^}"]+\\}"\\n    build: !reset null\\n`, 'm'), service);
  }
  assert.equal((images.match(/^ +image:/gm) || []).length, IMAGES.length);
  // No variable has a default, here or in the README: a missing line never turns into a moving tag.
  assert.doesNotMatch(images.replace(/^\s*#.*$/gm, ''), /:-/);
  assert.doesNotMatch(read('README.md'), /\$\{CELLARION_\w+_IMAGE:?-/);
});
