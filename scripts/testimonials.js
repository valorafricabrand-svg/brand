(function () {
  'use strict';

  // Homepage reviews as a 3D card deck: the current review sits at the front, the next two peek
  // out behind it, and the front card drops away to the back of the deck when it moves on.
  // The front card tilts toward the pointer and can be dragged or swiped. Autoplay pauses on
  // hover/focus, when the tab is hidden, or with the pause button; people who ask their device
  // for reduced motion get no tilt, no autoplay and no animation.
  const INTERVAL_MS = 6500;
  const VISIBLE_BEHIND = 2;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;

  function starText(rating) {
    return '★'.repeat(rating) + '☆'.repeat(5 - rating);
  }

  function initials(name) {
    const parts = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
    return ((parts[0] || '?')[0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
  }

  function createSlide(item, index, total) {
    const slide = document.createElement('figure');
    slide.className = 'review-slide';
    slide.setAttribute('role', 'group');
    slide.setAttribute('aria-roledescription', 'slide');
    slide.setAttribute('aria-label', `${index + 1} of ${total}`);

    const shine = document.createElement('span');
    shine.className = 'review-shine';
    shine.setAttribute('aria-hidden', 'true');

    const mark = document.createElement('span');
    mark.className = 'review-mark';
    mark.setAttribute('aria-hidden', 'true');
    mark.textContent = '“';

    const stars = document.createElement('span');
    stars.className = 'review-stars';
    stars.setAttribute('role', 'img');
    stars.setAttribute('aria-label', `${item.rating} out of 5 stars`);
    stars.textContent = starText(item.rating);

    const quote = document.createElement('blockquote');
    quote.className = 'review-quote';
    quote.textContent = item.review.trim();

    const caption = document.createElement('figcaption');
    caption.className = 'review-caption';
    const avatar = document.createElement('span');
    avatar.className = 'review-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = initials(item.displayName);
    const who = document.createElement('span');
    who.className = 'review-who';
    const name = document.createElement('strong');
    name.textContent = item.displayName;
    const verified = document.createElement('span');
    verified.className = 'review-verified';
    verified.textContent = 'Verified ticket holder';
    who.append(name, verified);
    const eventLink = document.createElement('a');
    eventLink.className = 'review-event';
    eventLink.href = `event/${encodeURIComponent(item.eventSlug)}/`;
    eventLink.textContent = item.eventTitle;
    const person = document.createElement('span');
    person.className = 'review-person';
    person.append(avatar, who);
    caption.append(person, eventLink);

    slide.append(shine, mark, stars, quote, caption);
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

  function arrowButton(direction) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `review-arrow is-${direction}`;
    button.setAttribute('aria-label', direction === 'prev' ? 'Previous review' : 'Next review');
    button.innerHTML = direction === 'prev'
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>';
    return button;
  }

  function buildCarousel(root, highlights) {
    const carousel = document.createElement('div');
    carousel.className = 'review-carousel';
    carousel.setAttribute('role', 'region');
    carousel.setAttribute('aria-roledescription', 'carousel');
    carousel.setAttribute('aria-label', 'Reviews from ticket holders');
    if (reducedMotion) carousel.classList.add('is-still');

    const stage = document.createElement('div');
    stage.className = 'review-stage';
    stage.setAttribute('aria-live', 'off');
    const slides = highlights.map((item, index) => createSlide(item, index, highlights.length));
    stage.append(...slides);

    const controls = document.createElement('div');
    controls.className = 'review-controls';
    const prev = arrowButton('prev');
    const next = arrowButton('next');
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
    const counter = document.createElement('span');
    counter.className = 'review-counter';
    counter.setAttribute('aria-hidden', 'true');
    const pause = document.createElement('button');
    pause.type = 'button';
    pause.className = 'review-pause';
    controls.append(prev, dots, next, counter);
    if (slides.length > 1 && !reducedMotion) controls.append(pause);

    carousel.append(stage);
    if (slides.length > 1) carousel.append(controls);
    else carousel.classList.add('is-single');
    root.replaceChildren(carousel);

    let current = 0;
    let timer = null;
    let userPaused = false;
    let hovering = false;

    // Position of each card relative to the front one: 0 front, 1..n behind, -1 just left.
    function offsetOf(i) {
      const n = slides.length;
      let o = (i - current + n) % n;
      if (n > 2 && o === n - 1) o = -1;
      return o;
    }

    function layout() {
      slides.forEach((slide, i) => {
        const o = offsetOf(i);
        slide.style.setProperty('--o', String(Math.max(o, 0)));
        slide.dataset.pos = o === 0 ? 'front' : o < 0 ? 'gone' : o <= VISIBLE_BEHIND ? 'behind' : 'hidden';
        slide.style.zIndex = String(o < 0 ? 0 : 50 - o);
        const isFront = o === 0;
        slide.setAttribute('aria-hidden', isFront ? 'false' : 'true');
        slide.querySelectorAll('a').forEach((link) => { link.tabIndex = isFront ? 0 : -1; });
      });
      dotButtons.forEach((dot, i) => dot.setAttribute('aria-current', i === current ? 'true' : 'false'));
      counter.textContent = `${String(current + 1).padStart(2, '0')} / ${String(slides.length).padStart(2, '0')}`;
    }

    function show(index) {
      current = (index + slides.length) % slides.length;
      layout();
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

    prev.addEventListener('click', () => { show(current - 1); restart(); });
    next.addEventListener('click', () => { show(current + 1); restart(); });
    pause.addEventListener('click', () => { userPaused = !userPaused; restart(); });
    carousel.addEventListener('mouseenter', () => { hovering = true; restart(); });
    carousel.addEventListener('mouseleave', () => { hovering = false; restart(); });
    carousel.addEventListener('focusin', () => { hovering = true; restart(); });
    carousel.addEventListener('focusout', (event) => { if (!carousel.contains(event.relatedTarget)) { hovering = false; restart(); } });
    carousel.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowLeft') { show(current - 1); restart(); }
      if (event.key === 'ArrowRight') { show(current + 1); restart(); }
    });
    document.addEventListener('visibilitychange', restart);

    // Tilt the front card toward the pointer, with a soft highlight that follows it.
    function frontCard() { return slides[current]; }
    if (finePointer && !reducedMotion) {
      stage.addEventListener('pointermove', (event) => {
        if (dragging) return;
        const card = frontCard();
        const rect = card.getBoundingClientRect();
        const x = (event.clientX - rect.left) / rect.width;
        const y = (event.clientY - rect.top) / rect.height;
        if (x < 0 || x > 1 || y < 0 || y > 1) return;
        card.style.setProperty('--ry', `${((x - 0.5) * 10).toFixed(2)}deg`);
        card.style.setProperty('--rx', `${((0.5 - y) * 8).toFixed(2)}deg`);
        card.style.setProperty('--mx', `${(x * 100).toFixed(1)}%`);
        card.style.setProperty('--my', `${(y * 100).toFixed(1)}%`);
        card.classList.add('is-tilting');
      });
      stage.addEventListener('pointerleave', () => {
        slides.forEach((card) => {
          card.classList.remove('is-tilting');
          card.style.removeProperty('--rx');
          card.style.removeProperty('--ry');
        });
      });
    }

    // Drag or swipe the front card; let go past the threshold to move on.
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let dx = 0;
    let pointerId = null;
    stage.addEventListener('pointerdown', (event) => {
      if (slides.length < 2 || event.button > 0 || event.target.closest('a')) return;
      if (!frontCard().contains(event.target)) return;
      dragging = true;
      pointerId = event.pointerId;
      startX = event.clientX;
      startY = event.clientY;
      dx = 0;
    });
    stage.addEventListener('pointermove', (event) => {
      if (!dragging || event.pointerId !== pointerId) return;
      dx = event.clientX - startX;
      const dy = event.clientY - startY;
      if (!stage.classList.contains('is-dragging')) {
        if (Math.abs(dx) < 8 || Math.abs(dy) > Math.abs(dx)) return;
        stage.classList.add('is-dragging');
        try { stage.setPointerCapture(pointerId); } catch (error) { /* pointer already released */ }
      }
      const card = frontCard();
      card.style.setProperty('--dx', `${dx}px`);
      card.style.setProperty('--drot', `${(dx / 28).toFixed(2)}deg`);
    });
    function endDrag() {
      if (!dragging) return;
      dragging = false;
      const card = frontCard();
      const wasDragging = stage.classList.contains('is-dragging');
      stage.classList.remove('is-dragging');
      card.style.removeProperty('--dx');
      card.style.removeProperty('--drot');
      if (wasDragging && Math.abs(dx) > 70) {
        show(dx < 0 ? current + 1 : current - 1);
        restart();
      }
    }
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);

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
