// Builds the homepage billboard's sponsored posters and videos from the local source folder.
//   node tools/build-sponsored-media.js
// Reads   images/Sponsored posters and videos/  (full-size originals, kept out of git)
//         tools/sponsored-media.json            (order, titles, buttons and links)
// Writes  images/sponsored/*.webp  videos/sponsored/*.mp4  data/sponsored-media.json
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require(require.resolve('sharp', { paths: [path.join(__dirname, '..', 'backend-events'), __dirname] }));

const ROOT = path.join(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'images', 'Sponsored posters and videos');
const IMAGE_OUT = path.join(ROOT, 'images', 'sponsored');
const VIDEO_OUT = path.join(ROOT, 'videos', 'sponsored');
const MANIFEST = path.join(ROOT, 'data', 'sponsored-media.json');
const CONFIG = path.join(__dirname, 'sponsored-media.json');
const STRIP_HEIGHT = 480; // the billboard is at most ~200px tall, so this stays sharp on 2x screens
const LARGE_WIDTH = 1080; // the full-size view
const IMAGE_RE = /\.(png|jpe?g|webp)$/i;
const VIDEO_RE = /\.(mp4|m4v|mov)$/i;

const slugify = (name) => name
  .replace(/\.[^.]+$/, '')
  .replace(/@\dx/gi, '')
  .replace(/\(\s*\d+(\s+\d+)?\s*(feed)?\s*\)/gi, '') // "(1)", "(4 5 feed)", "(9 16)"
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '');

const titleFromFile = (name) => name
  .replace(/\.[^.]+$/, '')
  .replace(/@\dx/gi, '')
  .replace(/\([^)]*\)/g, '')
  .replace(/^(\d+|ad\d+)[\s-]+/i, '')
  .replace(/[-_]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const hashOf = (file) => crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex');

// Width and height from the MP4 track header, so no video tools are needed.
function mp4Size(file) {
  const b = fs.readFileSync(file);
  let found = null;
  (function walk(start, end) {
    for (let p = start; p + 8 <= end && !found;) {
      let size = b.readUInt32BE(p);
      const type = b.toString('latin1', p + 4, p + 8);
      if (size === 1) size = Number(b.readBigUInt64BE(p + 8));
      if (size === 0) size = end - p;
      if (size < 8) return;
      if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(type)) walk(p + 8, p + size);
      if (type === 'tkhd') {
        const offset = p + 8 + (b[p + 8] === 1 ? 88 : 76);
        const width = Math.round(b.readUInt32BE(offset) / 65536);
        const height = Math.round(b.readUInt32BE(offset + 4) / 65536);
        if (width && height) found = { width, height };
      }
      p += size;
    }
  })(0, b.length);
  return found;
}

function writeIfChanged(file, content) {
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) return false;
  fs.writeFileSync(file, content);
  return true;
}

async function run() {
  if (!fs.existsSync(SRC_DIR)) throw new Error(`Source folder not found: ${SRC_DIR}`);
  const config = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
  const configured = new Map(config.items.map((item) => [item.file, item]));
  const present = fs.readdirSync(SRC_DIR).filter((f) => IMAGE_RE.test(f) || VIDEO_RE.test(f));

  for (const item of config.items) {
    if (!item.skip && !present.includes(item.file)) console.warn(`! Listed but missing from the folder: ${item.file}`);
  }
  // Covers and compressed copies belong to the ad that names them, not ads of their own.
  const referenced = new Set(config.items.flatMap((item) => [item.poster, item.webFile]).filter(Boolean));
  const extras = present
    .filter((f) => !configured.has(f) && !referenced.has(f))
    .sort()
    .map((file) => ({ file, title: titleFromFile(file), cta: 'Explore events', link: 'events.html' }));
  extras.forEach((item) => console.log(`+ Not in tools/sponsored-media.json, added with default text: ${item.file}`));

  fs.mkdirSync(IMAGE_OUT, { recursive: true });
  fs.mkdirSync(VIDEO_OUT, { recursive: true });

  const seenHashes = new Map();
  const usedSlugs = new Set();
  const outputs = new Set();
  const items = [];
  for (const item of [...config.items, ...extras]) {
    if (item.skip || !present.includes(item.file)) continue;
    const source = path.join(SRC_DIR, item.file);
    const hash = hashOf(source);
    if (seenHashes.has(hash)) {
      console.log(`= Skipped exact duplicate of ${seenHashes.get(hash)}: ${item.file}`);
      continue;
    }
    seenHashes.set(hash, item.file);

    let slug = slugify(item.file) || 'sponsored';
    for (let n = 2; usedSlugs.has(slug); n += 1) slug = `${slugify(item.file)}-${n}`;
    usedSlugs.add(slug);
    const version = hash.slice(0, 8);
    const entry = {
      id: `sponsored-${slug}`,
      type: VIDEO_RE.test(item.file) ? 'video' : 'image',
      category: item.category || 'Featured on Valor Africa',
      title: item.title || titleFromFile(item.file),
      description: item.description || 'Explore events and experiences across Africa.',
      cta: item.cta || 'Explore events',
      link: item.link || 'events.html',
      accent: ['green', 'gold', 'blue', 'red'].includes(item.accent) ? item.accent : 'green'
    };

    if (entry.type === 'image') {
      const meta = await sharp(source).metadata();
      const stripName = `${slug}-strip.webp`;
      const largeName = `${slug}-large.webp`;
      await sharp(source).rotate().resize({ height: STRIP_HEIGHT, withoutEnlargement: true }).webp({ quality: 80 }).toFile(path.join(IMAGE_OUT, stripName));
      await sharp(source).rotate().resize({ width: LARGE_WIDTH, withoutEnlargement: true }).webp({ quality: 82 }).toFile(path.join(IMAGE_OUT, largeName));
      outputs.add(stripName).add(largeName);
      Object.assign(entry, {
        width: meta.width,
        height: meta.height,
        image: `images/sponsored/${stripName}?v=${version}`,
        large: `images/sponsored/${largeName}?v=${version}`
      });
    } else {
      // A compressed copy (webFile) is published when there is one; the original keeps the ad's name.
      const webSource = item.webFile && fs.existsSync(path.join(SRC_DIR, item.webFile)) ? path.join(SRC_DIR, item.webFile) : source;
      if (item.webFile && webSource === source) console.warn(`! webFile not found, publishing the original: ${item.webFile}`);
      const size = mp4Size(source) || mp4Size(webSource) || { width: 1080, height: 1920 };
      const videoName = `${slug}${path.extname(webSource).toLowerCase() === '.mov' ? '.mov' : '.mp4'}`;
      fs.copyFileSync(webSource, path.join(VIDEO_OUT, videoName));
      const webVersion = webSource === source ? version : hashOf(webSource).slice(0, 8);
      Object.assign(entry, { width: size.width, height: size.height, video: `videos/sponsored/${videoName}?v=${webVersion}` });
      const mb = fs.statSync(webSource).size / 1024 / 1024;
      if (mb > 8) console.warn(`! ${path.basename(webSource)} is ${mb.toFixed(1)}MB. It only loads when opened, but a compressed copy (~3-4MB, set "webFile") will start much faster.`);
      if (item.poster && fs.existsSync(path.join(SRC_DIR, item.poster))) {
        const posterSource = path.join(SRC_DIR, item.poster);
        const stripName = `${slug}-cover-strip.webp`;
        const largeName = `${slug}-cover-large.webp`;
        const posterVersion = hashOf(posterSource).slice(0, 8);
        await sharp(posterSource).rotate().resize({ height: STRIP_HEIGHT, withoutEnlargement: true }).webp({ quality: 80 }).toFile(path.join(IMAGE_OUT, stripName));
        await sharp(posterSource).rotate().resize({ width: LARGE_WIDTH, withoutEnlargement: true }).webp({ quality: 82 }).toFile(path.join(IMAGE_OUT, largeName));
        outputs.add(stripName).add(largeName);
        entry.image = `images/sponsored/${stripName}?v=${posterVersion}`;
        entry.large = `images/sponsored/${largeName}?v=${posterVersion}`;
      }
    }
    items.push(entry);
    console.log(`✓ ${entry.type.padEnd(5)} ${entry.width}x${entry.height}  ${item.file}`);
  }

  // Remove outputs whose source is gone, so the folder stays the single source of truth.
  for (const [dir, keep] of [[IMAGE_OUT, outputs], [VIDEO_OUT, new Set(items.filter((i) => i.video).map((i) => i.video.split('/').pop().split('?')[0]))]]) {
    for (const file of fs.readdirSync(dir)) {
      if (!keep.has(file)) {
        fs.unlinkSync(path.join(dir, file));
        console.log(`- Removed stale ${path.relative(ROOT, path.join(dir, file))}`);
      }
    }
  }

  const changed = writeIfChanged(MANIFEST, `${JSON.stringify({ items }, null, 2)}\n`);
  console.log(`\n${items.length} ads in ${path.relative(ROOT, MANIFEST)}${changed ? '' : ' (unchanged)'}`);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
