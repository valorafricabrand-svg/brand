const fs = require('fs').promises;
const path = require('path');
const sharp = require(require.resolve('sharp', { paths: [path.join(__dirname, '..', 'backend-events')] }));

const SRC_DIR = path.join(__dirname, '..', 'images', 'Branding images');
const OUT_ROOT = path.join(__dirname, '..', 'images', 'optimized');
const WIDTHS = [320, 640, 1024]; // 320 for the homepage marquee, 640 for the gallery and marquee, 1024 for the image sitemap
const JPEG_QUALITY = 82;
const WEBP_QUALITY = 74;

async function run() {
  const files = JSON.parse(await fs.readFile(path.join(__dirname, 'branding-images.json'), 'utf8'));
  let totalBefore = 0;
  let totalAfter = 0;
  for (const file of files) {
    const inputPath = path.join(SRC_DIR, file);
    const basename = file.replace(/\.[^.]+$/, '');
    const isGif = /\.gif$/i.test(file);
    const before = (await fs.stat(inputPath)).size;
    totalBefore += before;

    let after = 0;
    for (const width of WIDTHS) {
      const outDir = path.join(OUT_ROOT, `w_${width}`);
      await fs.mkdir(outDir, { recursive: true });
      // rotate() applies the phone's orientation tag so portrait photos are not shown sideways.
      const pipeline = () => sharp(inputPath, { limitInputPixels: false, ...(isGif ? { animated: false } : {}) })
        .rotate()
        .resize({ width, withoutEnlargement: true });
      const jpegOut = path.join(outDir, `${basename}.jpg`);
      await pipeline().jpeg({ quality: JPEG_QUALITY, mozjpeg: true }).toFile(jpegOut);
      await pipeline().webp({ quality: WEBP_QUALITY }).toFile(path.join(outDir, `${basename}.webp`));
      if (width === WIDTHS[0]) after = (await fs.stat(jpegOut)).size;
    }
    totalAfter += after;
    console.log(`${file} -> ${basename}.jpg (${(before / 1024).toFixed(0)}KB -> ${(after / 1024).toFixed(0)}KB)`);
  }
  console.log(`\nTotal: ${(totalBefore / 1024 / 1024).toFixed(1)}MB -> ${(totalAfter / 1024 / 1024).toFixed(1)}MB (jpg only; webp adds a smaller amount more)`);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
