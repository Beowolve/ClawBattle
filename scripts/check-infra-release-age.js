// Run before installing dependencies. Only the GitHub CLI and Node built-ins are needed.
import { execFileSync } from 'node:child_process';
import { glob, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;

function verify(label, actual, expected, published) {
  if (actual !== expected) throw new Error(label + ': tag does not match pin ' + expected);
  if (!(Date.parse(published) <= cutoff)) {
    throw new Error(label + ': missing publication date or less than seven days old: ' + published);
  }
  console.log(label, published);
}

function github(path) {
  return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', timeout: 30000 }));
}

function checkAction(pin) {
  const match = /^([\w.-]+\/[\w.-]+)@([a-f0-9]{40})\s+#\s*(v\d+\.\d+\.\d+)$/.exec(pin);
  if (!match) throw new Error('Expected owner/action@SHA # vX.Y.Z: ' + pin);
  const [, repo, sha, tag] = match;
  const release = github('repos/' + repo + '/releases/tags/' + tag);
  const commit = github('repos/' + repo + '/commits/' + tag);
  verify(repo + '@' + tag, commit.sha, sha, release.published_at);
}

async function checkImage(pin) {
  const match = /^([\w-]+):([\w.-]+)@(sha256:[a-f0-9]{64})$/.exec(pin);
  if (!match) throw new Error('Expected Docker Hub image:tag@sha256:digest: ' + pin);
  const [, image, tag, digest] = match;
  const url = 'https://hub.docker.com/v2/repositories/library/' + image + '/tags/' + tag;
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(pin + ': Docker Hub returned ' + response.status);
  const data = await response.json();
  verify(image + ':' + tag, data.digest, digest, data.tag_last_pushed ?? data.last_updated);
}

const actions = new Set();
const images = new Set();
const files = ['.github/workflows/*.{yml,yaml}', '.github/actions/**/action.{yml,yaml}', 'packages/*/Dockerfile'];
for await (const path of glob(files, { cwd: root })) {
  const source = await readFile(resolve(root, path), 'utf8');
  for (const line of source.split(/\r?\n/)) {
    if (path.endsWith('Dockerfile')) {
      const image = line.match(/^\s*FROM\s+(\S+)/i)?.[1];
      if (image) images.add(image);
    } else {
      const action = line.match(/^\s*(?:-\s*)?uses:\s*(.*)$/)?.[1]?.trim();
      if (action && !action.startsWith('./')) actions.add(action);
    }
  }
}
if (!actions.size || !images.size) throw new Error('Missing Action or Docker pins');
for (const pin of actions) checkAction(pin);
for (const pin of images) await checkImage(pin);
