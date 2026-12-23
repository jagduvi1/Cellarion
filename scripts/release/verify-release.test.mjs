// Tests for the release check (verify-release.mjs). Node's own runner and no
// network: git, gh and the registry are stand-ins.
//
//   node --test scripts/release/verify-release.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseTag, remoteRefs, manifestDigest, attestationArgs, imageLine, reason, verifyRelease,
  REPO, REPO_URL, SIGNER_WORKFLOW, IMAGES,
} from './verify-release.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const COMMIT = 'c'.repeat(40);
const MAIN = 'd'.repeat(40);
const sha256 = (text) => `sha256:${createHash('sha256').update(text).digest('hex')}`;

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

test('attestation arguments: the image by digest, this repository, the release workflow, the commit and the tag', () => {
  const digest = sha256('backend');
  assert.deepEqual(attestationArgs({ repo: 'jagduvi1/cellarion-backend', digest, commit: COMMIT, tag: 'v1.2.3' }), [
    'attestation', 'verify', `oci://ghcr.io/jagduvi1/cellarion-backend@${digest}`,
    '--repo', 'jagduvi1/Cellarion',
    '--signer-workflow', 'jagduvi1/Cellarion/.github/workflows/release-docker.yml',
    '--source-digest', COMMIT,
    '--source-ref', 'refs/tags/v1.2.3',
    '--deny-self-hosted-runners',
  ]);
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

// Stand-ins for the three tools. Each call is kept, so a test can say what was never asked.
function tools({ listing, onMain = 0, registry = {}, unattested = [] } = {}) {
  const calls = { git: [], gh: [], manifest: [] };
  const manifests = Object.fromEntries(IMAGES.map((image) => [image.repo, Buffer.from(`manifest of ${image.repo}`)]));
  return {
    calls,
    digest: (repo) => sha256(manifests[repo]),
    git(args) {
      calls.git.push(args);
      if (args[0] === 'ls-remote') return { status: 0, stdout: listing ?? `${MAIN}\trefs/heads/main\n${COMMIT}\trefs/tags/v1.2.3\n`, stderr: '' };
      if (args[0] === 'merge-base') return { status: onMain, stdout: '', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    },
    gh(args) {
      calls.gh.push(args);
      const missing = unattested.some((repo) => args[2].includes(`/${repo}@`));
      return missing ? { status: 1, stdout: '', stderr: 'Error: verifying with issuer "sigstore.dev"' } : { status: 0, stdout: '', stderr: '' };
    },
    async manifest(repo, reference) {
      calls.manifest.push([repo, reference]);
      const body = manifests[repo];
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
  assert.equal(result.report.at(-1).check, 'source');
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

test('the release workflow attests each image the check asks about, under the name and the tag shape it expects', () => {
  const path = SIGNER_WORKFLOW.slice(`${REPO}/`.length);
  assert.equal(path, '.github/workflows/release-docker.yml');
  const workflow = readFileSync(join(ROOT, path), 'utf8').replace(/\r\n/g, '\n');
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
  assert.equal((workflow.match(/^        uses: actions\/attest-build-provenance@[0-9a-f]{40} # v\d+\.\d+\.\d+$/gm) || []).length, IMAGES.length);
  assert.equal((workflow.match(/attest-build-provenance@/g) || []).length, IMAGES.length);
});
