(function () {
  'use strict';

  // Homepage reviews: one review at a time, sliding in from the left every few seconds.
  // Pauses on hover/focus, when the tab is hidden, or with the pause button; swipe on phones;
  // no automatic movement for people who ask their device for reduced motion.
  const INTERVAL_MS = 6000;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function starText(rating) {
    return '★'.repeat(rating) + '☆'.repeat(5 - rating);
  }

  function createSlide(item, index, total) {
    const slide = document.createElement('figure');
    slide.className = 'review-slide';
    slide.setAttribute('role', 'group');
    slide.setAttribute('aria-roledescription', 'slide');
    slide.setAttribute('aria-label', `${index + 1} of ${total}`);

    const stars = document.createElement('span');
    stars.className = 'review-stars';
    stars.setAttribute('role', 'img');
    stars.setAttribute('aria-label', `${item.rating} out of 5 stars`);
    stars.textContent = starText(item.rating);

    const quote = document.createElement('blockquote');
    quote.className = 'review-quote';
    quote.textContent = `“${item.review.trim()}”`;

    const caption = document.createElement('figcaption');
    caption.className = 'review-caption';
    const name = document.createElement('strong');
    name.textContent = item.displayName;
    const verified = document.createElement('span');
    verified.className = 'review-verified';
    verified.textContent = 'Verified ticket holder';
    const eventLink = document.createElement('a');
    eventLink.className = 'review-event';
    eventLink.href = `event/${encodeURIComponent(item.eventSlug)}/`;
    eventLink.textContent = item.eventTitle;
    caption.append(name, verified, eventLink);

    slide.append(stars, quote, caption);
    return slide;
  }

  function createStatusMessage(text) {
    const message = document.createElement('p');
    message.className = 'testimonials-empty';
    message.textContent = text;
    return message;
  }

  function isValidHighlight(item) {
    return item
      && typeof item.displayName === 'string'
      && item.displayName.trim().length > 0
      && Number.isInteger(item.rating)
      && item.rating >= 1
      && item.rating <= 5
      && typeof item.review === 'string'
      && item.review.trim().length > 0
      && typeof item.eventTitle === 'string'
      && item.eventTitle.trim().length > 0
      && typeof item.eventSlug === 'string'
      && item.eventSlug.trim().length > 0;
  }

  function buildCarousel(root, highlights) {
    const carousel = document.createElement('div');
    carousel.className = 'review-carousel';
    carousel.setAttribute('role', 'region');
    carousel.setAttribute('aria-roledescription', 'carousel');
    carousel.setAttribute('aria-label', 'Reviews from ticket holders');

    const stage = document.createElement('div');
    stage.className = 'review-stage';
    stage.setAttribute('aria-live', 'off');
    const slides = highlights.map((item, index) => createSlide(item, index, highlights.length));
    stage.append(...slides);

    const controls = document.createElement('div');
    controls.className = 'review-controls';
    const dots = document.createElement('div');
    dots.className = 'review-dots';
    const dotButtons = slides.map((_, index) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'review-dot';
      dot.setAttribute('aria-label', `Show review ${index + 1}`);
      dot.addEventListener('click', () => { show(index); restart(); });
      return dot;
    });
    dots.append(...dotButtons);
    const pause = document.createElement('button');
    pause.type = 'button';
    pause.className = 'review-pause';
    controls.append(dots);
    if (slides.length > 1 && !reducedMotion) controls.append(pause);

    carousel.append(stage);
    if (slides.length > 1) carousel.append(controls);
    root.replaceChildren(carousel);

    let current = 0;
    let timer = null;
    let userPaused = false;
    let hovering = false;

    function show(index) {
      const next = (index + slides.length) % slides.length;
      slides.forEach((slide, i) => {
        slide.classList.toggle('is-active', i === next);
        slide.classList.toggle('is-leaving', i === current && i !== next);
        slide.setAttribute('aria-hidden', i === next ? 'false' : 'true');
        slide.querySelectorAll('a').forEach((link) => { link.tabIndex = i === next ? 0 : -1; });
      });
      dotButtons.forEach((dot, i) => dot.setAttribute('aria-current', i === next ? 'true' : 'false'));
      current = next;
    }

    function running() {
      return slides.length > 1 && !reducedMotion && !userPaused && !hovering && !document.hidden;
    }
    function restart() {
      clearInterval(timer);
      timer = running() ? setInterval(() => show(current + 1), INTERVAL_MS) : null;
      pause.textContent = userPaused ? 'Play' : 'Pause';
      pause.setAttribute('aria-label', userPaused ? 'Play reviews' : 'Pause reviews');
      // Announce changes only when the visitor is driving the carousel.
      stage.setAttribute('aria-live', running() ? 'off' : 'polite');
    }

    pause.addEventListener('click', () => { userPaused = !userPaused; restart(); });
    carousel.addEventListener('mouseenter', () => { hovering = true; restart(); });
    carousel.addEventListener('mouseleave', () => { hovering = false; restart(); });
    carousel.addEventListener('focusin', () => { hovering = true; restart(); });
    carousel.addEventListener('focusout', (event) => { if (!carousel.contains(event.relatedTarget)) { hovering = false; restart(); } });
    document.addEventListener('visibilitychange', restart);

    let touchX = null;
    stage.addEventListener('touchstart', (event) => { touchX = event.touches[0].clientX; }, { passive: true });
    stage.addEventListener('touchend', (event) => {
      if (touchX === null) return;
      const dx = event.changedTouches[0].clientX - touchX;
      touchX = null;
      if (Math.abs(dx) < 40) return;
      show(dx > 0 ? current + 1 : current - 1); // swipe right = next, matching the left-to-right motion
      restart();
    });

    show(0);
    restart();
  }

  async function loadTestimonials() {
    const root = document.getElementById('testimonialsGrid');
    if (!root) return;
    try {
      const data = await window.valorEventsApi('/api/reviews/highlights');
      if (!data || !Array.isArray(data.highlights) || !data.highlights.every(isValidHighlight)) {
        throw new Error('Review highlights response is invalid.');
      }
      const highlights = data.highlights;
      if (!highlights.length) {
        root.replaceChildren(createStatusMessage('No attendee reviews have been shared yet. Ticket holders can rate and comment after an event, and their reviews will appear here.'));
        return;
      }
      buildCarousel(root, highlights);
    } catch (error) {
      console.error('Could not load testimonials:', error.message);
      root.replaceChildren(createStatusMessage('Attendee reviews are temporarily unavailable. Please try again later.'));
    }
  }

  loadTestimonials();
})();
