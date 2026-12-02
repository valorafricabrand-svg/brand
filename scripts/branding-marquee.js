(function () {
  'use strict';

  const showcase = document.querySelector('.branding-marquee');
  if (!showcase) return;

  const track = document.getElementById('brandingMarqueeTrack');
  const status = document.getElementById('brandingMarqueeStatus');
  const toggle = document.getElementById('brandingMarqueeToggle');
  if (!track || !status || !toggle) return;
  let totalImages = 0;
  let failedImages = 0;

  const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
  const updateMotionControl = () => {
    toggle.hidden = motionPreference.matches;
  };
  updateMotionControl();
  motionPreference.addEventListener('change', updateMotionControl);

  toggle.addEventListener('click', () => {
    const paused = showcase.classList.toggle('is-paused');
    toggle.setAttribute('aria-pressed', String(paused));
    toggle.textContent = paused ? 'Resume movement' : 'Pause movement';
  });

  function createImageCard(file, index) {
    const card = document.createElement('figure');
    card.className = 'branding-marquee-card';

    const basename = file.replace(/\.[^.]+$/, '');
    const picture = document.createElement('picture');
    const source = document.createElement('source');
    source.type = 'image/webp';
    const name = encodeURIComponent(basename);
    // Cards are 130–240px wide: phones get the 320px copy, large screens the 640px one.
    const sizes = '(max-width: 640px) 165px, 240px';
    source.srcset = `images/optimized/w_320/${name}.webp 320w, images/optimized/w_640/${name}.webp 640w`;
    source.sizes = sizes;
    const image = document.createElement('img');
    image.src = `images/optimized/w_320/${name}.jpg`;
    image.srcset = `images/optimized/w_320/${name}.jpg 320w, images/optimized/w_640/${name}.jpg 640w`;
    image.sizes = sizes;
    image.alt = 'Valor Africa customer wearing official merchandise';
    image.width = 200;
    image.height = 250;
    image.loading = index < 4 ? 'eager' : 'lazy';
    image.decoding = 'async';
    image.addEventListener('error', () => {
      failedImages += 1;
      status.classList.add('error');
      status.textContent = `Unable to load ${failedImages} of ${totalImages} community photos.`;
    }, { once: true });
    picture.append(source, image);

    card.append(picture);
    return card;
  }

  async function loadShowcase() {
    showcase.setAttribute('aria-busy', 'true');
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
      totalImages = files.length;

      const group = document.createElement('div');
      group.className = 'branding-marquee-group';
      group.setAttribute('role', 'list');
      group.setAttribute('aria-label', 'Valor Africa customers in our merchandise');
      files.forEach((file, index) => {
        const card = createImageCard(file, index);
        card.setAttribute('role', 'listitem');
        group.appendChild(card);
      });

      const duplicate = group.cloneNode(true);
      duplicate.setAttribute('aria-hidden', 'true');
      track.replaceChildren(group, duplicate);
      // Timed by photo count, not measured width: the section is not laid out until it is near
      // the screen (content-visibility), so its width can read as 0 here.
      track.style.setProperty('--branding-marquee-duration', `${Math.max(60, files.length * 6)}s`);
      status.textContent = `${files.length} photos from Valor Africa customers.`;
      toggle.disabled = false;
    } catch (error) {
      console.error('Unable to load the branding showcase:', error);
      status.classList.add('error');
      status.textContent = 'Branding examples could not be loaded. Please refresh to try again.';
    } finally {
      showcase.removeAttribute('aria-busy');
    }
  }

  loadShowcase();
})();
