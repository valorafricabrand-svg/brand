(function () {
  'use strict';

  const gallery = document.getElementById('brandingGallery');
  const status = document.getElementById('brandingGalleryStatus');
  if (!gallery || !status) return;

  async function loadBrandingImages() {
    gallery.setAttribute('aria-busy', 'true');
    let failedImages = 0;
    try {
      const response = await fetch('scripts/branding-images.json');
      if (!response.ok) throw new Error(`The branding image list returned ${response.status}.`);
      const files = await response.json();
      if (!Array.isArray(files) || !files.length || files.some((file) => (
        typeof file !== 'string'
        || !/^[^/\\]+\.(?:jpe?g|png|gif|webp)$/i.test(file)
      ))) {
        throw new Error('The branding image list is invalid.');
      }

      const cards = files.map((file, index) => {
        const card = document.createElement('figure');
        card.className = 'branding-gallery-card';
        const basename = file.replace(/\.[^.]+$/, '');
        const picture = document.createElement('picture');
        const source = document.createElement('source');
        source.type = 'image/webp';
        source.srcset = `images/optimized/w_640/${encodeURIComponent(basename)}.webp`;
        const image = document.createElement('img');
        image.src = `images/optimized/w_640/${encodeURIComponent(basename)}.jpg`;
        image.alt = 'Valor Africa customer wearing official merchandise';
        image.loading = 'lazy';
        image.decoding = 'async';
        image.addEventListener('error', () => {
          failedImages += 1;
          status.textContent = `${files.length - failedImages} of ${files.length} community photos loaded.`;
          status.classList.add('error');
        }, { once: true });
        picture.append(source, image);

        card.append(picture);
        return card;
      });

      gallery.replaceChildren(...cards);
      status.textContent = `${files.length} photos from Valor Africa customers.`;
    } catch (error) {
      console.error('Unable to load the branding image gallery:', error);
      status.textContent = 'Community photos could not be loaded. Please refresh to try again.';
      status.classList.add('error');
    } finally {
      gallery.removeAttribute('aria-busy');
    }
  }

  loadBrandingImages();
})();
