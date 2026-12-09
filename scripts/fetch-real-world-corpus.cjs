const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CORPUS = path.join(ROOT, 'test', 'corpus');
const FILES = path.join(CORPUS, 'files');
const SOURCES = JSON.parse(fs.readFileSync(path.join(CORPUS, 'sources.json'), 'utf8'));
const MIN_FILES = 50;
const MAX_FILES = 200;

async function main() {
  fs.rmSync(FILES, { recursive: true, force: true });
  fs.mkdirSync(FILES, { recursive: true });
  const manifest = { generatedAt: new Date().toISOString(), sources: [], files: [] };

  for (const source of SOURCES) {
    const tree = await fetchJson(`https://api.github.com/repos/${source.repo}/git/trees/${source.revision}?recursive=1`);
    if (tree.truncated) throw new Error(`${source.repo}: GitHub returned a truncated tree`);
    const pattern = new RegExp(source.pathPattern);
    const paths = tree.tree
      .filter((entry) => entry.type === 'blob' && pattern.test(entry.path))
      .map((entry) => entry.path)
      .sort()
      .slice(0, source.maxFiles);
    if (paths.length === 0) throw new Error(`${source.repo}: the pinned path filter selected no files`);

    const slug = source.repo.replace('/', '__');
    let cursor = 0;
    const workers = Array.from({ length: Math.min(8, paths.length) }, async () => {
      while (cursor < paths.length) {
        const sourcePath = paths[cursor++];
        const response = await fetch(`https://raw.githubusercontent.com/${source.repo}/${source.revision}/${sourcePath}`, {
          headers: requestHeaders(),
        });
        if (!response.ok) throw new Error(`${source.repo}/${sourcePath}: HTTP ${response.status}`);
        const relative = path.join(slug, sourcePath);
        const destination = path.join(FILES, relative);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.writeFileSync(destination, Buffer.from(await response.arrayBuffer()), { mode: 0o600 });
        manifest.files.push({ source: source.repo, revision: source.revision, sourcePath, relative, kind: source.kind });
      }
    });
    await Promise.all(workers);
    manifest.sources.push({ ...source, count: paths.length });
  }

  manifest.files.sort((a, b) => a.relative.localeCompare(b.relative));
  if (manifest.files.length < MIN_FILES || manifest.files.length > MAX_FILES) {
    throw new Error(`Expected ${MIN_FILES}-${MAX_FILES} corpus files, got ${manifest.files.length}`);
  }
  fs.writeFileSync(path.join(CORPUS, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  console.log(`Fetched ${manifest.files.length} pinned real-world files from ${manifest.sources.length} licensed sources.`);
}

async function fetchJson(url) {
  const response = await fetch(url, { headers: requestHeaders() });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

function requestHeaders() {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'gmm-nginx-corpus-test' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  return headers;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
