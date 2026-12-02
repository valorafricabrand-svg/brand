// Copies event posters from the API (slow, full-size uploads on Render) to GitHub Pages as
// small WebP files, so event cards show their images straight from the CDN:
//   images/posters/w_480/<name>.webp   cards and lists
//   images/posters/w_960/<name>.webp   the event page poster
// A poster is fetched again only when its ETag changes (organizers may replace a poster
// under the same file name). Without sharp (e.g. no npm install), existing copies are kept
// and new posters simply fall back to the API URL.
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const POSTER_DIR = path.join(ROOT, 'images', 'posters');
const WIDTHS = [480, 960];
const UPLOAD_PATH = /^\/uploads\/events\/([A-Za-z0-9-]{8,80})\.(?:jpe?g|png|webp|gif)$/;

function loadSharp() {
  for (const paths of [[path.join(ROOT, 'backend-events')], [ROOT, __dirname]]) {
    try {
      return require(require.resolve('sharp', { paths }));
    } catch (error) { /* try the next location */ }
  }
  try {
    return require('sharp'); // NODE_PATH, as set by the GitHub workflow
  } catch (error) {
    return null;
  }
}

function readPreviousManifest() {
  try {
    const snapshot = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'events.json'), 'utf8'));
    return snapshot.posterTags && typeof snapshot.posterTags === 'object' ? snapshot.posterTags : {};
  } catch (error) {
    return {};
  }
}

const outputFile = (name, width) => path.join(POSTER_DIR, `w_${width}`, `${name}.webp`);
const haveCopies = (name) => WIDTHS.every((width) => fs.existsSync(outputFile(name, width)));

async function fetchWithRetry(url, options = {}, attempts = 3) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, { ...options, signal: AbortSignal.timeout(60000) });
      if (response.ok) return response;
      if (response.status === 404) return null;
      throw new Error(`${response.status} ${url}`);
    } catch (error) {
      if (attempt === attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 4000));
    }
  }
  return null;
}

// Returns { posters: { '/uploads/events/x.jpg': 'x' }, posterTags: { x: '<etag>' } }.
async function optimizePosters(events, apiBase) {
  const sharp = loadSharp();
  if (!sharp) console.warn('sharp is not installed: keeping existing poster copies only.');
  const previousTags = readPreviousManifest();
  const posters = {};
  const posterTags = {};
  const sources = new Map();
  for (const event of events) {
    const match = typeof event.poster === 'string' && event.poster.match(UPLOAD_PATH);
    if (match) sources.set(event.poster, match[1]);
  }

  let made = 0;
  for (const [posterPath, name] of sources) {
    const url = `${apiBase}${posterPath}`;
    try {
      const head = await fetchWithRetry(url, { method: 'HEAD' });
      if (!head) continue;
      const tag = head.headers.get('etag') || head.headers.get('last-modified') || '';
      const upToDate = haveCopies(name) && tag && previousTags[name] === tag;
      if (!upToDate) {
        if (!sharp) {
          if (haveCopies(name)) { posters[posterPath] = name; posterTags[name] = previousTags[name] || ''; }
          continue;
        }
        const response = await fetchWithRetry(url);
        if (!response) continue;
        const input = Buffer.from(await response.arrayBuffer());
        for (const width of WIDTHS) {
          fs.mkdirSync(path.dirname(outputFile(name, width)), { recursive: true });
          await sharp(input, { limitInputPixels: false }).rotate()
            .resize({ width, withoutEnlargement: true })
            .webp({ quality: width === 480 ? 70 : 74, effort: 5 })
            .toFile(outputFile(name, width));
        }
        made += 1;
      }
      posters[posterPath] = name;
      posterTags[name] = tag;
    } catch (error) {
      console.warn(`Poster ${posterPath} not copied: ${error.message}`);
      if (haveCopies(name)) { posters[posterPath] = name; posterTags[name] = previousTags[name] || ''; }
    }
  }

  // Remove copies of posters no event uses any more.
  const keep = new Set(Object.values(posters));
  for (const width of WIDTHS) {
    const dir = path.join(POSTER_DIR, `w_${width}`);
    for (const file of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (!keep.has(file.replace(/\.webp$/, ''))) fs.rmSync(path.join(dir, file), { force: true });
    }
  }
  console.log(`Posters: ${Object.keys(posters).length} on the CDN (${made} new or updated).`);
  return { posters, posterTags };
}

const localPosterPath = (posters, posterPath, width = 480) => (
  posters && posters[posterPath] ? `images/posters/w_${width}/${posters[posterPath]}.webp` : null
);

module.exports = { optimizePosters, localPosterPath, WIDTHS };
