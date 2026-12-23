#!/usr/bin/env node
// Base image watch. Every container image the repo names (a Dockerfile's
// FROM, an `image:` in docker-compose.yml or a workflow) is looked up in its
// registry, and two things are reported:
//
//   stale   the pinned @sha256 is not what the tag points at, and the newer
//           image is STALE_DAYS old or more. Dependabot offers a new digest
//           within a day (.github/dependabot.yml); a pin still behind after
//           that means the offer was never made, never merged, or went red.
//   frozen  nothing has been published under the tag for FROZEN_DAYS. Base
//           images are rebuilt every few weeks, so a tag that stands still
//           usually means the image moved to another repository or its
//           release line ended. Dependabot has nothing to offer for such a
//           pin, and says nothing. A pin on an exact version (v1.59.0) never
//           moves, so its repository's `latest` tag is asked instead.
//   gone    the tag or the repository no longer exists.
//
//   node scripts/check-base-images.mjs                  check, exit 1 on a finding
//   node scripts/check-base-images.mjs --report FILE    also write the findings as Markdown
//
// Exit codes (EXIT): 0 every image current; 1 a finding; 2 a registry could
// not be read and nothing else was found: no verdict either way; 3 a finding
// AND an image not read: the report names the unread ones too; 4 the check
// itself broke (Node's own code for a crash is 1, which would read as a finding).
// .github/workflows/base-image-watch.yml runs it daily and keeps one issue
// open while there is a finding; a run that could not read an image fails.
//
// Node built-ins only, so the workflow needs no npm ci.

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const STALE_DAYS = 3;
export const FROZEN_DAYS = 45;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DOCKER_HUB = 'registry-1.docker.io';
const DAY_MS = 24 * 60 * 60 * 1000;
// Dockerfile, or Dockerfile.<variant>: one suffix, so a snapshot or a test named after one is not read.
const DOCKERFILE = /^Dockerfile(\.[A-Za-z0-9_-]+)?$/;

/**
 * Splits an image reference into its parts. A name without a registry host is
 * Docker Hub's, and a one-word name there is an official image (library/).
 *
 * @param {string} ref e.g. "ghcr.io/owner/app:1.2.3@sha256:…", "mongo:7"
 * @returns {{ref: string, host: string, repo: string, tag: string|null, digest: string|null}}
 */
export function parseRef(ref) {
  const at = ref.indexOf('@');
  const digest = at >= 0 ? ref.slice(at + 1) : null;
  const name = at >= 0 ? ref.slice(0, at) : ref;
  const colon = name.lastIndexOf(':');
  const tagged = colon > name.lastIndexOf('/');
  const path = tagged ? name.slice(0, colon) : name;
  // Without a tag, a pull takes `latest`; with only a digest, no tag is named.
  const tag = tagged ? name.slice(colon + 1) : (digest ? null : 'latest');
  const [first, ...rest] = path.split('/');
  const hasHost = rest.length > 0 && (first.includes('.') || first.includes(':') || first === 'localhost');
  return {
    ref,
    host: hasHost ? first : DOCKER_HUB,
    repo: hasHost ? rest.join('/') : (rest.length ? path : `library/${path}`),
    tag,
    digest,
  };
}

/** A tag that names one release (1.31.11-alpine, v1.59.0) stays put; any other is moved by its publisher. */
export function isFloating(tag) {
  return !/^v?\d+\.\d+\.\d+/.test(tag || '');
}

/**
 * The image references a file names: a Dockerfile's FROM lines (not an
 * earlier build stage, `scratch`, or a name built from an ARG), or the
 * `image:` values of a compose file or workflow (not one built from a
 * variable).
 *
 * @returns {string[]} references, in file order, each once
 */
export function imageRefs(path, text) {
  const refs = [];
  if (DOCKERFILE.test(basename(path))) {
    const stages = new Set();
    for (const line of text.split('\n')) {
      const m = /^\s*FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
      if (!m) continue;
      const [, ref, stage] = m;
      if (ref !== 'scratch' && !ref.includes('$') && !stages.has(ref.toLowerCase())) refs.push(ref);
      if (stage) stages.add(stage.toLowerCase());
    }
  } else {
    for (const line of text.split('\n')) {
      const m = /^\s*(?:-\s*)?image:\s*['"]?([^'"\s#]+)/.exec(line);
      if (m && !m[1].includes('$')) refs.push(m[1]);
    }
  }
  return [...new Set(refs)];
}

/** Whether a tracked file is one imageRefs() reads. */
export function namesImages(path) {
  const name = basename(path);
  return DOCKERFILE.test(name)
    || /^docker-compose.*\.ya?ml$/.test(name)
    || /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path);
}

/**
 * What to report for one image, from what its registry answered.
 *
 * @param {{digest: string|null, tag: string|null}} image parseRef() of the pin
 * @param {{digest: string, created: string}|null} current the tag as it is now; null when it does not exist
 * @param {{created: string}|null} moving the repository's moving tag: `current` for a floating pin, its `latest` for an exact one, null when there is none
 * @param {Date} now
 * @returns {Array<{kind: 'stale'|'frozen'|'gone', days?: number}>}
 */
export function judge(image, current, moving, now = new Date()) {
  if (!current) return [{ kind: 'gone' }];
  const age = (created) => Math.floor((now - new Date(created)) / DAY_MS);
  const findings = [];
  if (image.digest && image.digest !== current.digest && age(current.created) >= STALE_DAYS) {
    findings.push({ kind: 'stale', days: age(current.created) });
  }
  if (moving && age(moving.created) >= FROZEN_DAYS) {
    findings.push({ kind: 'frozen', days: age(moving.created) });
  }
  return findings;
}

const ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');

const tokens = new Map(); // "host/repo" -> anonymous pull token

// One registry request, with the anonymous token the registry asks for on a
// 401 (the Docker Registry token flow). A transient failure is tried again.
async function registryGet(host, repo, path, headers = {}) {
  const url = `https://${host}/v2/${repo}/${path}`;
  const key = `${host}/${repo}`;
  const send = () => fetch(url, {
    headers: { ...headers, ...(tokens.has(key) ? { Authorization: `Bearer ${tokens.get(key)}` } : {}) },
    signal: AbortSignal.timeout(30000),
  });
  for (let attempt = 1; ; attempt++) {
    try {
      let res = await send();
      if (res.status === 401 && !tokens.has(key)) {
        const challenge = res.headers.get('www-authenticate') || '';
        const realm = /realm="([^"]+)"/.exec(challenge)?.[1];
        const service = /service="([^"]+)"/.exec(challenge)?.[1];
        if (realm) {
          const query = new URLSearchParams({ ...(service ? { service } : {}), scope: `repository:${repo}:pull` });
          const answer = await (await fetch(`${realm}?${query}`, { signal: AbortSignal.timeout(30000) })).json();
          tokens.set(key, answer.token || answer.access_token);
          res = await send();
        }
      }
      if (res.status >= 500 || res.status === 429) throw new Error(`${url} answered ${res.status}`);
      return res;
    } catch (err) {
      if (attempt === 3) throw err;
      await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
    }
  }
}

/**
 * The registry's answer for the manifest under a tag or a digest, read
 * anonymously: the status, the `docker-content-digest` header and the body
 * are the caller's to judge. lookUp() below and the release check
 * (scripts/release/verify-release.mjs) read through it.
 *
 * @returns {Promise<Response>}
 */
export function fetchManifest(host, repo, reference) {
  return registryGet(host, repo, `manifests/${reference}`, { Accept: ACCEPT });
}

/**
 * A tag as its registry has it now: the digest a pin would carry, and the day
 * the image was built (the linux/amd64 one of a multi-platform image).
 *
 * @returns {Promise<{digest: string, created: string}|null>} null when the tag or repository does not exist
 */
export async function lookUp({ host, repo }, tag) {
  const res = await fetchManifest(host, repo, tag);
  // A registry answers 401 or 403, not 404, for a repository it does not have.
  if ([401, 403, 404].includes(res.status)) return null;
  if (!res.ok) throw new Error(`${host}/${repo}:${tag} answered ${res.status}`);
  const digest = res.headers.get('docker-content-digest');
  let manifest = await res.json();
  if (manifest.manifests) {
    const one = manifest.manifests.find((m) => m.platform?.os === 'linux' && m.platform?.architecture === 'amd64')
      || manifest.manifests[0];
    manifest = await (await fetchManifest(host, repo, one.digest)).json();
  }
  const config = await (await registryGet(host, repo, `blobs/${manifest.config.digest}`)).json();
  return { digest, created: config.created };
}

function trackedFiles() {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return out.split('\0').filter(Boolean);
}

const WHAT = {
  stale: (f) => `the pinned digest is behind: the tag has pointed at a newer image for ${f.days} days`,
  frozen: (f) => `nothing new has been published there for ${f.days} days: check that the image still lives in this repository and that its release line has not ended`,
  gone: () => 'the tag or the repository no longer exists',
};

export const EXIT = { OK: 0, FINDING: 1, UNREAD: 2, FINDING_AND_UNREAD: 3, BROKEN: 4 };

/** How a run ends, from how many findings it made and how many images it could not read. */
export function exitCode(findings, unread) {
  if (findings) return unread ? EXIT.FINDING_AND_UNREAD : EXIT.FINDING;
  return unread ? EXIT.UNREAD : EXIT.OK;
}

/**
 * The Markdown report: one line per finding, then, when there is a finding to
 * report, the images this run could not read, so the list never looks
 * complete while it is not. Empty when there is nothing to report.
 */
export function reportText(findingLines, unreadLines) {
  if (!findingLines.length) return '';
  const unread = unreadLines.length
    ? ['', 'Not read this run, so not judged (the next run tries again):', ...unreadLines]
    : [];
  return `${[...findingLines, ...unread].join('\n')}\n`;
}

const shortRef = (ref) => ref.replace(/@sha256:([0-9a-f]{12})[0-9a-f]+/, '@sha256:$1…');

async function main(argv) {
  const reportAt = argv.indexOf('--report');
  const reportFile = reportAt >= 0 ? argv[reportAt + 1] : null;

  const where = new Map(); // reference -> the files that name it
  for (const path of trackedFiles().filter(namesImages)) {
    for (const ref of imageRefs(path, readFileSync(join(ROOT, path), 'utf8'))) {
      where.set(ref, [...(where.get(ref) || []), path]);
    }
  }

  const lines = [];
  const unreadLines = [];
  for (const [ref, files] of where) {
    const image = parseRef(ref);
    if (!image.tag) { console.log(`skipped  ${ref} (a digest without a tag has nothing to compare with)`); continue; }
    try {
      const current = await lookUp(image, image.tag);
      const moving = isFloating(image.tag) ? current : await lookUp(image, 'latest');
      const findings = judge(image, current, moving);
      console.log(`${findings.length ? 'FINDING' : 'ok     '}  ${ref}`);
      for (const f of findings) {
        console.log(`           ${WHAT[f.kind](f)}`);
        lines.push(`- \`${shortRef(ref)}\` (${files.join(', ')}): ${WHAT[f.kind](f)}.`);
      }
    } catch (err) {
      console.log(`unread   ${ref}: ${err.message}`);
      unreadLines.push(`- \`${shortRef(ref)}\` (${files.join(', ')}): ${err.message}.`);
    }
  }

  if (reportFile) writeFileSync(reportFile, reportText(lines, unreadLines));
  console.log(`${where.size} image(s), ${lines.length} finding(s), ${unreadLines.length} unread.`);
  return exitCode(lines.length, unreadLines.length);
}

const isMain = process.argv[1] && realpathSync(process.argv[1]).toLowerCase() === realpathSync(fileURLToPath(import.meta.url)).toLowerCase();
if (isMain) {
  process.exit(await main(process.argv.slice(2)).catch((err) => {
    console.error(err);
    return EXIT.BROKEN;
  }));
}
