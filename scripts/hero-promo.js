(function () {
  'use strict';

  const section = document.getElementById('heroPromo');
  const track = document.getElementById('heroPromoTrack');
  const dotsWrap = document.getElementById('heroPromoDots');
  if (!section || !track || !dotsWrap) return;

  const ACCENTS = ['accent-0', 'accent-1', 'accent-2', 'accent-3', 'accent-4'];
  // Bump when the files in videos/ are re-encoded so browsers fetch the new copies.
  const VIDEO_VERSION = 'small-1';
  // Shown in the first slide (in the page HTML too) until its video starts playing.
  const FIRST_SLIDE_POSTER = 'images/events/valor-ticket-options-poster.webp';
  const LOCAL_VIDEO_SLIDES = [
    {
      id: 'valor-featured-clip-001',
      title: 'Events & Tickets Kenya',
      category: 'Featured on Valor Africa',
      description: 'Explore events and experiences across Africa, Tickets, Concerts, Gift Cards and Sponsored Partnership',
      mediaType: 'video',
      mediaUrl: 'videos/valor-featured-clip-001.mp4?v=small-1',
      posterUrl: FIRST_SLIDE_POSTER,
      linkUrl: 'events.html',
      ctaLabel: 'Explore events'
    },
    {
      id: 'valor-ticket-buyer-promo',
      title: 'Your next great experience starts here.',
      category: 'For ticket buyers',
      description: 'Discover concerts, festivals and experiences across Africa.',
      mediaType: 'video',
      mediaUrl: 'videos/valor-ticket-buyer.mp4?v=small-1',
      posterUrl: 'images/events/valor-ticket-buyer-cover-800.webp',
      linkUrl: 'events.html',
      ctaLabel: 'Explore events'
    },
    {
      id: 'valor-organizer-promo',
      title: 'Grow your event with Valor Africa',
      category: 'For organizers',
      description: 'Create your event listing, set ticket prices, and promote with Valor Ads.',
      mediaType: 'video',
      mediaUrl: 'videos/valor-ads-organizer-intro.mp4?v=small-1',
      posterUrl: 'images/events/valor-ads-promo-poster.svg',
      linkUrl: 'host.html',
      ctaLabel: 'Host with Valor'
    },
    {
      id: 'valor-featured-clip-002',
      title: 'Discover Valor Africa',
      category: 'Featured on Valor Africa',
      description: 'Explore events and experiences across Africa.',
      mediaType: 'video',
      mediaUrl: 'videos/valor-featured-clip-002.mp4?v=small-1',
      posterUrl: 'images/events/video-ad-poster.svg',
      linkUrl: 'events.html',
      ctaLabel: 'Explore events'
    },
  ];
  let slides = [];
  let active = 0;
  let timer = null;

  function resolveAsset(value, apiBase) {
    const resolved = value && apiBase && value.startsWith('/uploads/') ? new URL(value, apiBase).href : value;
    if (!resolved) return resolved;
    const url = new URL(resolved, window.location.href);
    // Saved slides still name the 109 KB JPG cover; serve the 25 KB WebP copy instead.
    if (url.origin === window.location.origin && url.pathname.replace(/^\/+/, '') === 'images/events/valor-ticket-buyer-cover.jpg') {
      return new URL('images/events/valor-ticket-buyer-cover-800.webp', window.location.href).href;
    }
    if (url.origin === window.location.origin &&
        /^videos\/[a-z0-9-]+\.mp4$/.test(url.pathname.replace(/^\/+/, ''))) {
      url.searchParams.set('v', VIDEO_VERSION);
      return url.href;
    }
    return resolved;
  }

  // Poster images already on screen (first the one in the page HTML), keyed by path, so a
  // rebuild moves the painted <img> instead of loading and painting a new one. That keeps the
  // hero photo the page's first large paint (Largest Contentful Paint) instead of a late video.
  let reusablePosters = new Map();
  let reusedPosters = new Set();
  function collectPosters() {
    reusablePosters = new Map();
    reusedPosters = new Set();
    track.querySelectorAll('.hero-promo-visual img').forEach((img) => {
      // Keyed by both the src attribute and the srcset choice, so either address finds it.
      [img.getAttribute('src'), img.currentSrc].filter(Boolean).forEach((source) => {
        reusablePosters.set(new URL(source, window.location.href).pathname, img);
      });
    });
  }

  function posterImage(url, index) {
    const key = new URL(url, window.location.href).pathname;
    const existing = reusablePosters.get(key);
    if (existing && !reusedPosters.has(existing)) {
      reusedPosters.add(existing);
      return existing;
    }
    const img = document.createElement('img');
    img.src = url;
    img.alt = '';
    img.decoding = 'async';
    if (index === 0) img.fetchPriority = 'high';
    else img.loading = 'lazy';
    return img;
  }

  function createSlide(slideData, index) {
    const slide = document.createElement('div');
    slide.className = 'hero-promo-slide';
    slide.setAttribute('role', 'group');
    slide.setAttribute('aria-roledescription', 'slide');
    slide.setAttribute('aria-label', `${index + 1} of ${slides.length}: ${slideData.title}`);

    const visual = document.createElement('div');
    visual.className = 'hero-promo-visual';
    if (slideData.mediaType === 'video' && slideData.mediaUrl) {
      const video = document.createElement('video');
      const posterUrl = slideData.posterUrl || (index === 0 ? FIRST_SLIDE_POSTER : '');
      if (posterUrl) {
        const poster = posterImage(posterUrl, index);
        poster.classList.add('hero-promo-poster');
        visual.appendChild(poster);
        video.classList.add('hero-promo-video-layer');
      }
      video.dataset.src = slideData.mediaUrl;
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.preload = 'none';
      video.setAttribute('muted', '');
      video.setAttribute('aria-label', `Highlight video: ${slideData.title}`);
      visual.appendChild(video);
    } else {
      visual.appendChild(posterImage(slideData.mediaUrl || slideData.posterUrl || 'images/events/valor-event-default.jpg', index));
    }

    const copy = document.createElement('div');
    copy.className = `hero-promo-copy ${ACCENTS[index % ACCENTS.length]}`;
    const badge = document.createElement('span');
    badge.className = 'hero-promo-badge';
    badge.textContent = slideData.category || 'Valor Africa';
    const heading = document.createElement('h2');
    heading.textContent = slideData.title;
    const description = document.createElement('p');
    description.textContent = slideData.description || '';
    const actions = document.createElement('div');
    actions.className = 'hero-promo-actions';
    const primary = document.createElement('a');
    primary.className = 'hero-promo-cta-primary';
    primary.href = slideData.linkUrl || 'events.html';
    primary.textContent = slideData.ctaLabel || 'Explore events';
    const secondary = document.createElement('a');
    secondary.className = 'hero-promo-cta-secondary';
    secondary.href = 'events.html';
    secondary.textContent = 'Browse all events';
    actions.append(primary, secondary);
    copy.append(badge, heading, description, actions);

    slide.append(visual, copy);
    return slide;
  }

  function startActiveVideo(video) {
    if (!video.dataset.src) return;
    video.preload = 'auto';
    if (!video.src) video.src = video.dataset.src;
    video.setAttribute('autoplay', '');
    video.play().catch((error) => {
      if (error.name !== 'AbortError') {
        console.warn('Homepage highlight video could not start:', error.message);
      }
    });
  }

  function showSlide(index, playVideoImmediately = false) {
    if (!slides.length) return;
    active = (index + slides.length) % slides.length;
    [...track.children].forEach((slide, slideIndex) => {
      const isActive = slideIndex === active;
      slide.classList.toggle('is-active', isActive);
      const video = slide.querySelector('video');
      if (video) {
        if (isActive && (playVideoImmediately || !document.hidden)) {
          startActiveVideo(video);
        } else {
          video.pause();
          video.preload = 'none';
          video.removeAttribute('autoplay');
        }
      }
    });
    [...dotsWrap.children].forEach((dot, dotIndex) => dot.classList.toggle('is-active', dotIndex === active));
  }

  function scheduleVideoPlayback() {
    const enableWhenIdle = () => {
      if (!document.hidden) showSlide(active, true);
    };
    const afterLoad = () => {
      if (window.requestIdleCallback) window.requestIdleCallback(enableWhenIdle, { timeout: 2500 });
      else window.setTimeout(enableWhenIdle, 1200);
    };
    if (document.readyState === 'complete') afterLoad();
    else window.addEventListener('load', afterLoad, { once: true });
  }

  function stopRotation() {
    if (timer) window.clearInterval(timer);
    timer = null;
  }

  function startRotation() {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    stopRotation();
    timer = window.setInterval(() => showSlide(active + 1), 16000);
  }

  async function init() {
    slides = LOCAL_VIDEO_SLIDES;
    collectPosters();
    track.replaceChildren(...slides.map(createSlide));
    dotsWrap.replaceChildren(...slides.map((_, index) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'hero-promo-dot';
      dot.setAttribute('aria-label', `Go to highlight ${index + 1}`);
      dot.addEventListener('click', () => { showSlide(index, true); startRotation(); });
      return dot;
    }));
    showSlide(0);
    section.hidden = false;
    startRotation();
    section.addEventListener('mouseenter', stopRotation);
    section.addEventListener('mouseleave', startRotation);
    section.addEventListener('focusin', stopRotation);
    section.addEventListener('focusout', (event) => {
      if (!section.contains(event.relatedTarget)) startRotation();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) track.querySelectorAll('video').forEach((video) => video.pause());
      else showSlide(active, true);
    });
    scheduleVideoPlayback();

    try {
      const data = await window.valorEventsApi('/api/hero-highlights');
      const apiBase = data.apiBase;
      const remoteSlides = Array.isArray(data.slides)
        ? data.slides
          .filter((slide) => !(
            slide.id === 'valor-sponsored-video-promo' && slide.mediaType === 'video'
          ))
          .map((slide) => ({
            ...slide,
            mediaUrl: resolveAsset(slide.mediaUrl, apiBase),
            posterUrl: resolveAsset(slide.posterUrl, apiBase)
          }))
        : [];
      if (!remoteSlides.length) return;

      track.querySelectorAll('video').forEach((video) => {
        video.pause();
        video.removeAttribute('src');
        video.load();
      });
      slides = remoteSlides;
      collectPosters();
      track.replaceChildren(...slides.map(createSlide));
      dotsWrap.replaceChildren(...slides.map((_, index) => {
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'hero-promo-dot';
        dot.setAttribute('aria-label', `Go to highlight ${index + 1}`);
        dot.addEventListener('click', () => { showSlide(index, true); startRotation(); });
        return dot;
      }));
      showSlide(0);
      startRotation();
    } catch (error) {
      console.warn('Using the built-in homepage videos because the hero service is unavailable:', error.message);
    }
  }

  init();
})();
