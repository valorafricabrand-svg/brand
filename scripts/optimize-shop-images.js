// Builds the Valor Shop product images: reads originals from images/Valor Shop/ and writes
// images/optimized/w_{640,1024,1600}/<slug>.{jpg,webp} (never upscaled), as scripts/shop.js expects.
// Run from the repo root after changing scripts/shop-products.json:
//   node scripts/optimize-shop-images.js
const fs = require('fs').promises;
const path = require('path');
const sharp = require(require.resolve('sharp', { paths: [path.join(__dirname, '..', 'backend-events')] }));

const ROOT = path.join(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'images', 'Valor Shop');
const WIDTHS = [320, 640, 1024, 1600];

async function run() {
  const products = JSON.parse(await fs.readFile(path.join(__dirname, 'shop-products.json'), 'utf8'));
  for (const product of products) {
    const input = path.join(SRC_DIR, product.source);
    for (const width of WIDTHS) {
      const outDir = path.join(ROOT, 'images', 'optimized', `w_${width}`);
      await fs.mkdir(outDir, { recursive: true });
      const pipeline = () => sharp(input).rotate().resize({ width, withoutEnlargement: true });
      await pipeline().jpeg({ quality: 82, mozjpeg: true }).toFile(path.join(outDir, `${product.image}.jpg`));
      await pipeline().webp({ quality: 74 }).toFile(path.join(outDir, `${product.image}.webp`));
    }
    console.log(`${product.source} -> ${product.image}`);
  }
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
