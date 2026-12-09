(function () {
  'use strict';

  // Shop hero: the slides are in shop.html; this adds dots, arrows, thumbnails and autoplay.
  const hero = document.getElementById('shopHero');
  const slider = document.getElementById('shopHeroSlider');
  if (!hero || !slider) return;

  const slides = Array.from(slider.querySelectorAll('.shop-hero-slide'));
  if (slides.length < 2) return;

  const dotsWrap = hero.querySelector('[data-hero-dots]');
  const counterNow = hero.querySelector('[data-hero-now]');
  const thumbs = Array.from(document.querySelectorAll('.shop-hero-thumb'));
  const AUTOPLAY_MS = 5600;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let current = 0;
  let timer = null;
  let frame = null;
  let paused = false;
  let visible = true;

  const dots = slides.map((slide, index) => {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = 'shop-hero-dot';
    dot.setAttribute('aria-label', `Go to slide ${index + 1}`);
    dot.setAttribute('aria-controls', slide.id);
    dot.append(document.createElement('span'));
    dot.addEventListener('click', () => goTo(index, true));
    dotsWrap.append(dot);
    return dot;
  });

  function setActive(index) {
    current = index;
    counterNow.textContent = String(index + 1);
    dots.forEach((dot, i) => dot.setAttribute('aria-current', i === index ? 'true' : 'false'));
    thumbs.forEach((thumb, i) => thumb.setAttribute('aria-current', i === index ? 'true' : 'false'));
    const thumb = thumbs[index];
    if (thumb) {
      const strip = thumb.parentElement;
      const left = thumb.offsetLeft - (strip.clientWidth - thumb.clientWidth) / 2;
      strip.scrollTo({ left, behavior: reduceMotion ? 'auto' : 'smooth' });
    }
  }

  function goTo(index, byUser) {
    const next = (index + slides.length) % slides.length;
    slider.scrollTo({ left: slides[next].offsetLeft, behavior: reduceMotion ? 'auto' : 'smooth' });
    setActive(next);
    if (byUser) restart();
  }

  function progress() {
    cancelAnimationFrame(frame);
    dots.forEach((dot) => { dot.firstChild.style.width = '0%'; });
    const fill = dots[current].firstChild;
    const start = performance.now();
    const step = (now) => {
      const pct = Math.min(100, ((now - start) / AUTOPLAY_MS) * 100);
      fill.style.width = `${pct}%`;
      if (pct < 100) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  }

  function stop() {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
  }

  function restart() {
    stop();
    if (reduceMotion || paused || !visible || document.hidden) return;
    progress();
    timer = setTimeout(() => {
      goTo(current + 1, false);
      restart();
    }, AUTOPLAY_MS);
  }

  function pause(value) {
    paused = value;
    hero.classList.toggle('is-paused', value);
    if (value) stop();
    else restart();
  }

  hero.querySelector('[data-hero-prev]').addEventListener('click', () => goTo(current - 1, true));
  hero.querySelector('[data-hero-next]').addEventListener('click', () => goTo(current + 1, true));
  thumbs.forEach((thumb) => thumb.addEventListener('click', () => goTo(Number(thumb.dataset.slide), true)));

  slider.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight') { event.preventDefault(); goTo(current + 1, true); }
    if (event.key === 'ArrowLeft') { event.preventDefault(); goTo(current - 1, true); }
  });

  // Keep everything in step when people swipe or scroll the slider themselves.
  let scrollTimer = null;
  slider.addEventListener('scroll', () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      const index = Math.round(slider.scrollLeft / slider.clientWidth);
      if (index !== current && index >= 0 && index < slides.length) {
        setActive(index);
        restart();
      }
    }, 90);
  }, { passive: true });

  hero.addEventListener('mouseenter', () => pause(true));
  hero.addEventListener('mouseleave', () => pause(false));
  hero.addEventListener('focusin', () => pause(true));
  hero.addEventListener('focusout', (event) => {
    if (!hero.contains(event.relatedTarget)) pause(false);
  });
  document.addEventListener('visibilitychange', restart);

  if ('IntersectionObserver' in window) {
    new IntersectionObserver((entries) => {
      visible = entries[0].isIntersecting;
      restart();
    }, { threshold: 0.35 }).observe(hero);
  }

  if (reduceMotion) hero.classList.add('is-static');
  setActive(0);
  restart();
})();
