#!/usr/bin/env node
// Release check. Before a release is deployed, it establishes that the three
// images the registry holds under the release's version are the ones the
// release workflow built from the release's commit, and names them by digest:
//
//   node scripts/release/verify-release.mjs v1.2.3
//
// The checks, in order. The first two end the run when they fail; the last
// two are made for each image, so one run reports every image:
//
//   argument     the tag has the shape vX.Y.Z
//   source       the project's repository has the tag, and its commit is on main
//                (read from this clone's history, so the clone must be a full one)
//   digest       the registry has the image under X.Y.Z, and the digest it
//                names is the hash of the manifest it served
//   attestation  GitHub holds a build provenance attestation for that digest,
//                signed by .github/workflows/release-docker.yml on a
//                GitHub-hosted runner, for that commit and that tag
//                (`gh attestation verify`), and the statement names the
//                digest as that image
//
// With every check passed it prints three lines for the environment of a
// compose file and exits 0:
//
//   CELLARION_BACKEND_IMAGE=ghcr.io/jagduvi1/cellarion-backend@sha256:…
//   CELLARION_FRONTEND_IMAGE=ghcr.io/jagduvi1/cellarion-frontend@sha256:…
//   CELLARION_REMBG_IMAGE=ghcr.io/jagduvi1/cellarion-rembg@sha256:…
//
// Otherwise it names each check that failed, prints no image line and exits 1.
// The report goes to stderr, so stdout holds the three lines or nothing.
//
// It runs on the computer of the person who deploys, from a full clone of this
// repository, and never on the server: the server pulls by digest and has
// nothing left to decide. Needs Node 20 or newer, git and the GitHub CLI,
// signed in (`gh auth login`). Node built-ins only.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchManifest } from '../check-base-images.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export const REPO = 'jagduvi1/Cellarion';
// Asked by address, not through a remote of the clone: `origin` may be a fork.
export const REPO_URL = `https://github.com/${REPO}.git`;
export const REGISTRY = 'ghcr.io';
/** The workflow that publishes the images, as a path in the repository. */
export const WORKFLOW_PATH = '.github/workflows/release-docker.yml';
/** The published images, with the compose variable each is handed over in. */
export const IMAGES = [
  { variable: 'CELLARION_BACKEND_IMAGE', repo: 'jagduvi1/cellarion-backend' },
  { variable: 'CELLARION_FRONTEND_IMAGE', repo: 'jagduvi1/cellarion-frontend' },
  { variable: 'CELLARION_REMBG_IMAGE', repo: 'jagduvi1/cellarion-rembg' },
];

const COMMIT = /^[0-9a-f]{40}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const TOOL_TIMEOUT_MS = 120000;

/**
 * A release tag and the version its images are published under.
 * The shape is the one the release workflow accepts.
 *
 * @returns {{tag: string, version: string}|null} "v1.2.3" gives version "1.2.3"; null for any other shape
 */
export function parseTag(argument) {
  const m = /^v(\d+\.\d+\.\d+)$/.exec(typeof argument === 'string' ? argument : '');
  return m ? { tag: m[0], version: m[1] } : null;
}

/**
 * What `git ls-remote` listed: the commit the tag names and the tip of main.
 * An annotated tag is listed twice, and the line ending in ^{} holds its commit.
 *
 * @returns {{commit: string|null, main: string|null}} null for a ref that was not listed
 */
export function remoteRefs(listing, tag) {
  const refs = new Map();
  for (const line of listing.split('\n')) {
    const [sha, name, ...more] = line.trim().split(/\s+/);
    if (COMMIT.test(sha || '') && name && !more.length) refs.set(name, sha);
  }
  return {
    commit: refs.get(`refs/tags/${tag}^{}`) || refs.get(`refs/tags/${tag}`) || null,
    main: refs.get('refs/heads/main') || null,
  };
}

/**
 * The digest of the manifest a registry served for a tag. The registry names
 * it in a header; it counts only when it is the hash of the bytes served.
 *
 * @param {{status: number, digestHeader: string|null, body: Uint8Array}} answer
 * @returns {string} "sha256:…"; throws with the reason when the answer gives no digest to rely on
 */
export function manifestDigest({ status, digestHeader, body }) {
  // A registry answers 401 or 403, not 404, for a repository it does not have.
  if ([401, 403, 404].includes(status)) throw new Error('the registry has no image under this tag');
  if (status !== 200) throw new Error(`the registry answered ${status}`);
  if (!DIGEST.test(digestHeader || '')) throw new Error('the registry named no sha256 digest for the manifest');
  const hashed = `sha256:${createHash('sha256').update(body).digest('hex')}`;
  if (hashed !== digestHeader) throw new Error(`the registry named ${digestHeader}, and the manifest it served hashes to ${hashed}`);
  return hashed;
}

/**
 * The identity in the signing certificate of a release's attestations: the
 * release workflow, run for that release's tag. It is compared whole, so a
 * workflow at any other path, or a run for any other ref, is refused.
 */
export function signerIdentity(tag) {
  return `https://github.com/${REPO}/${WORKFLOW_PATH}@refs/tags/${tag}`;
}

/**
 * The arguments of `gh` that check one image's attestation: the image by
 * digest, attested in this repository, signed by the release workflow on a
 * GitHub-hosted runner, built from the release's commit for the release's tag.
 * The verified statements are printed as JSON for attestedNames().
 *
 * @returns {string[]}
 */
export function attestationArgs({ repo, digest, commit, tag }) {
  return [
    'attestation', 'verify', `oci://${REGISTRY}/${repo}@${digest}`,
    '--repo', REPO,
    '--cert-identity', signerIdentity(tag),
    '--source-digest', commit,
    '--source-ref', `refs/tags/${tag}`,
    '--deny-self-hosted-runners',
    '--format', 'json',
  ];
}

/**
 * The image names under which the statements `gh attestation verify` verified
 * list a digest. gh finds a statement by the digest alone, and the three
 * images of a release share one workflow, one commit and one tag, so the
 * caller compares the name: verifyRelease() below.
 *
 * @param {string} output what gh printed with --format json
 * @returns {string[]} each name once; throws when the output is not the list gh prints
 */
export function attestedNames(output, digest) {
  let entries = null;
  try { entries = JSON.parse(output); } catch { /* not JSON: refused below */ }
  if (!Array.isArray(entries)) throw new Error('gh printed no list of verified attestations');
  const hex = digest.slice('sha256:'.length);
  const names = new Set();
  for (const entry of entries) {
    const subjects = entry?.verificationResult?.statement?.subject;
    for (const subject of Array.isArray(subjects) ? subjects : []) {
      if (subject?.digest?.sha256 === hex && typeof subject.name === 'string') names.add(subject.name);
    }
  }
  return [...names];
}

/** One line for a compose file's environment: the variable and the image by digest. */
export function imageLine(image, digest) {
  return `${image.variable}=${REGISTRY}/${image.repo}@${digest}`;
}

/**
 * What a tool said when it failed, on one line. `gh` answers with a bare 404
 * where no attestation is stored for a digest, so that case is put in words.
 */
export function reason({ status, stderr }) {
  const said = stderr.split('\n').map((line) => line.trim()).filter(Boolean).join('; ').slice(0, 400) || `exit ${status}`;
  return /\bHTTP 404\b.*\/attestations\//.test(said) ? 'GitHub holds no attestation for this digest' : said;
}

/**
 * Runs every check for one release. The tools are passed in, so the order of
 * the checks and what each failure leaves behind are tested without a network:
 * `git(args)` and `gh(args)` answer { status, stdout, stderr }, `manifest(repo,
 * reference)` answers what manifestDigest() reads, `note(entry)` hears each
 * result as it is made. Called by main() below.
 *
 * @returns {Promise<{ok: boolean, lines: string[], report: Array<{check: string, ok: boolean, text: string}>}>}
 *   `lines` holds the three image lines when every check passed, and nothing otherwise
 */
export async function verifyRelease(argument, { git, gh, manifest, note = () => {} }) {
  const report = [];
  const record = (check, ok, text) => { const entry = { check, ok, text }; report.push(entry); note(entry); };
  const failed = () => ({ ok: false, lines: [], report });

  const release = parseTag(argument);
  if (!release) {
    record('argument', false, `expected one release tag of the shape v1.2.3, got ${JSON.stringify(argument ?? '')}`);
    return failed();
  }
  const { tag, version } = release;
  record('argument', true, tag);

  const listed = git(['ls-remote', REPO_URL, `refs/tags/${tag}`, `refs/tags/${tag}^{}`, 'refs/heads/main']);
  if (listed.status !== 0) { record('source', false, `git ls-remote: ${reason(listed)}`); return failed(); }
  const { commit, main } = remoteRefs(listed.stdout, tag);
  if (!commit) { record('source', false, `${REPO} has no tag ${tag}`); return failed(); }
  if (!main) { record('source', false, `${REPO} listed no main branch`); return failed(); }
  // No destination: the commits arrive, and no ref of the clone is written.
  const fetched = git(['fetch', '--quiet', '--no-tags', REPO_URL, 'refs/heads/main', `refs/tags/${tag}`]);
  if (fetched.status !== 0) { record('source', false, `git fetch: ${reason(fetched)}`); return failed(); }
  const onMain = git(['merge-base', '--is-ancestor', commit, main]);
  if (onMain.status === 1) {
    // A shallow clone's history is cut, so the same answer comes back for a commit that is on main.
    const shallow = git(['rev-parse', '--is-shallow-repository']).stdout.trim() === 'true';
    record('source', false, shallow
      ? `this clone is shallow, so its history cannot say whether ${tag} (commit ${commit}) is on main: run git fetch --unshallow, then check again`
      : `${tag} is commit ${commit}, which is not on main`);
    return failed();
  }
  if (onMain.status !== 0) { record('source', false, `git merge-base: ${reason(onMain)}`); return failed(); }
  record('source', true, `${tag} is commit ${commit}, on main`);

  const lines = [];
  for (const image of IMAGES) {
    const named = `${REGISTRY}/${image.repo}:${version}`;
    let digest;
    try {
      digest = manifestDigest(await manifest(image.repo, version));
    } catch (err) {
      record('digest', false, `${named}: ${err.message}`);
      continue;
    }
    record('digest', true, `${named} is ${digest}`);
    const verified = gh(attestationArgs({ repo: image.repo, digest, commit, tag }));
    if (verified.status !== 0) { record('attestation', false, `${image.repo}@${digest}: ${reason(verified)}`); continue; }
    const name = `${REGISTRY}/${image.repo}`;
    let names;
    try {
      names = attestedNames(verified.stdout, digest);
    } catch (err) {
      record('attestation', false, `${image.repo}@${digest}: ${err.message}`);
      continue;
    }
    if (!names.includes(name)) {
      record('attestation', false, `${image.repo}@${digest}: the release workflow attested this digest as ${names.join(', ') || 'no named image'}, not as ${name}`);
      continue;
    }
    record('attestation', true, `${image.repo}@${digest} was built by the release workflow from that commit, as ${name}`);
    lines.push(imageLine(image, digest));
  }
  const ok = report.every((entry) => entry.ok);
  return { ok, lines: ok ? lines : [], report };
}

/**
 * Runs git or gh for main() below. A tool that could not be started, or was
 * stopped for taking too long, answers like one that failed: status -1, with
 * the reason where the tool's own words would be.
 *
 * @returns {{status: number, stdout: string, stderr: string}}
 */
export function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: TOOL_TIMEOUT_MS,
    // git asks nothing on the terminal: the repository is public, so a question means a wrong address.
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (result.error) return { status: -1, stdout: '', stderr: `${command} could not be run: ${result.error.message}` };
  return { status: result.status ?? -1, stdout: result.stdout || '', stderr: result.stderr || '' };
}

async function registryManifest(repo, reference) {
  const res = await fetchManifest(REGISTRY, repo, reference);
  return { status: res.status, digestHeader: res.headers.get('docker-content-digest'), body: Buffer.from(await res.arrayBuffer()) };
}

async function main(argv) {
  // Joined, so that no argument and more than one both fail the shape check.
  const { ok, lines, report } = await verifyRelease(argv.join(' '), {
    git: (args) => run('git', args),
    gh: (args) => run('gh', args),
    manifest: registryManifest,
    note: (entry) => console.error(`${entry.ok ? 'ok  ' : 'FAIL'}  ${entry.check.padEnd(11)}  ${entry.text}`),
  });
  if (!ok) {
    const failures = report.filter((entry) => !entry.ok).length;
    console.error(`\nNot verified: ${failures} check(s) failed. No image is named.`);
    return 1;
  }
  console.log(lines.join('\n'));
  return 0;
}

const isMain = process.argv[1] && realpathSync(process.argv[1]).toLowerCase() === realpathSync(fileURLToPath(import.meta.url)).toLowerCase();
if (isMain) {
  // exitCode, not exit(): the lines on stdout are written out before the process ends.
  process.exitCode = await main(process.argv.slice(2)).catch((err) => {
    console.error(err);
    return 1;
  });
}
