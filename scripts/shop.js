(function () {
  'use strict';

  // Product names, descriptions and image names live in scripts/shop-products.json
  // (images are built by scripts/optimize-shop-images.js).
  const OPTIMIZED_WIDTHS = [640, 1024, 1600];

  function buildProductPicture(product) {
    const basename = product.image.replace(/\.[^.]+$/, '');
    const picture = document.createElement('picture');
    const source = document.createElement('source');
    source.type = 'image/webp';
    source.srcset = OPTIMIZED_WIDTHS
      .map((w) => `images/optimized/w_${w}/${basename}.webp ${w}w`)
      .join(', ');
    source.sizes = '(max-width: 640px) 50vw, 33vw';

    const image = document.createElement('img');
    image.className = 'shop-product-image';
    image.src = `images/optimized/w_1024/${basename}.jpg`;
    image.srcset = OPTIMIZED_WIDTHS
      .map((w) => `images/optimized/w_${w}/${basename}.jpg ${w}w`)
      .join(', ');
    image.sizes = source.sizes;
    image.alt = product.name;
    image.loading = 'lazy';
    image.addEventListener('error', () => {
      image.alt = `${product.name} image could not be loaded`;
    }, { once: true });

    picture.append(source, image);
    return picture;
  }

  const productGrid = document.getElementById('shopProducts');
  if (!productGrid) return;

  function renderProduct(product) {
    const card = document.createElement('article');
    card.className = 'shop-product-card';

    const image = buildProductPicture(product);

    const details = document.createElement('div');
    details.className = 'shop-product-details';

    const brand = document.createElement('span');
    brand.className = 'shop-product-brand';
    brand.textContent = 'VALOR AFRICA';

    const name = document.createElement('h3');
    name.textContent = product.name;

    const description = document.createElement('p');
    description.textContent = product.description;

    // Optional "priceKes" in shop-products.json shows a price on the card.
    const price = document.createElement('p');
    if (Number(product.priceKes) > 0) {
      price.className = 'shop-product-price';
      price.textContent = `KSh ${Number(product.priceKes).toLocaleString('en-KE')}`;
    }

    const inquiry = document.createElement('a');
    inquiry.className = 'shop-product-inquiry';
    inquiry.href = `mailto:hello@valorafrica.co.ke?subject=${encodeURIComponent(`Merchandise enquiry: ${product.name}`)}`;
    inquiry.textContent = 'Ask about this item';

    details.append(brand, name, description);
    if (price.textContent) details.appendChild(price);
    details.appendChild(inquiry);
    card.append(image, details);
    productGrid.appendChild(card);
  }

  fetch('scripts/shop-products.json?v=sweatshirt-price-1')
    .then((response) => {
      if (!response.ok) throw new Error(`The product list returned ${response.status}.`);
      return response.json();
    })
    .then((products) => products.forEach(renderProduct))
    .catch((error) => {
      console.error('Could not load shop products:', error.message);
      const message = document.createElement('p');
      message.className = 'shop-products-error';
      message.textContent = 'Products could not be loaded. Please refresh to try again.';
      productGrid.appendChild(message);
    });
})();
