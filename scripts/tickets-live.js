(function () {
  'use strict';

  // "TICKETS LIVE" band. Pages hold an empty <div class="tickets-live" data-tickets-live> (under the
  // menu, or under the hero on the homepage) so the band takes its space before it fills in.
  // On an event page it shows that event; everywhere else, the upcoming events people are buying.
  const band = document.querySelector('[data-tickets-live]');
  if (!band) return;

  const API = (window.valorEventsApiBase || 'https://valor-events-api-odp2.onrender.com').replace(/\/+$/, '');
  const CACHE_KEY = 'valor-tickets-live';
  const CACHE_MS = 10 * 60 * 1000;
  const SPEED_PX_PER_S = 55;
  const slug = window.valorEventSlug || (/\/event\.html$/.test(window.location.pathname)
    ? new URLSearchParams(window.location.search).get('slug') : '');

  band.setAttribute('role', 'region');
  band.setAttribute('aria-label', 'Tickets live now');
  const track = document.createElement('div');
  track.className = 'tickets-live-track';
  band.replaceChildren(track);

  const money = (amount) => (Number(amount) === 0 ? 'FREE ENTRY' : `FROM KSH ${Number(amount).toLocaleString('en-KE')}`);
  const shortDate = (value) => new Intl.DateTimeFormat('en-KE', {
    weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Africa/Nairobi'
  }).format(new Date(value)).toUpperCase();
  const eventHref = (event) => `event.html?slug=${encodeURIComponent(event.slug)}`;
  const lowestPrice = (event) => {
    const prices = (event.tickets || []).map((ticket) => Number(ticket.price)).filter(Number.isFinite);
    return prices.length ? Math.min(...prices) : null;
  };
  const earlyBirdLive = (event) => (event.tickets || []).some((ticket) =>
    /early/i.test(ticket.name || '') && ticket.saleEnds && Date.parse(ticket.saleEnds) > Date.now());

  // items: [{ text, href?, tag?, live? }]
  function render(items) {
    const group = (hidden) => {
      const row = document.createElement('div');
      row.className = 'tickets-live-group';
      if (hidden) row.setAttribute('aria-hidden', 'true');
      items.forEach((item) => {
        const part = document.createElement(item.href ? 'a' : 'span');
        part.className = `tickets-live-item${item.live ? ' is-live' : ''}`;
        if (item.href) {
          part.href = item.href;
          if (hidden) part.tabIndex = -1;
        }
        part.append(item.text);
        if (item.tag) {
          const tag = document.createElement('span');
          tag.className = 'tickets-live-tag';
          tag.textContent = item.tag;
          part.appendChild(tag);
        }
        row.appendChild(part);
      });
      return row;
    };
    const first = group(false);
    track.replaceChildren(first, group(true));
    // Long enough to fill wide screens, and a steady reading speed whatever the length.
    window.requestAnimationFrame(() => {
      const width = first.getBoundingClientRect().width || 600;
      track.style.setProperty('--tickets-live-duration', `${Math.max(18, Math.round(width / SPEED_PX_PER_S))}s`);
      band.classList.add('is-ready');
    });
  }

  function listItems(events, premiumIds) {
    const upcoming = events.filter((event) => Date.parse(event.startsAt) > Date.now());
    const sold = [...upcoming].sort((a, b) => (b.ticketsSold || 0) - (a.ticketsSold || 0));
    const sellingFast = new Set(sold.filter((event) => (event.ticketsSold || 0) > 0).slice(0, 3).map((event) => event.id));
    const ranked = [...upcoming].sort((a, b) =>
      (premiumIds.has(b.id) - premiumIds.has(a.id)) ||
      ((b.ticketsSold || 0) - (a.ticketsSold || 0)) ||
      (Date.parse(a.startsAt) - Date.parse(b.startsAt)));
    const picks = ranked.slice(0, 10);
    if (!picks.length) return null;
    const items = [{ text: 'TICKETS LIVE NOW', href: 'events.html', live: true }];
    picks.forEach((event) => {
      const price = lowestPrice(event);
      const tag = premiumIds.has(event.id) ? '★ PREMIUM'
        : sellingFast.has(event.id) ? 'SELLING FAST'
          : earlyBirdLive(event) ? 'EARLY BIRD'
            : price === 0 ? 'FREE ENTRY' : '';
      items.push({ text: event.title.toUpperCase(), href: eventHref(event), tag });
    });
    return items;
  }

  function eventItems(event, premiumIds) {
    if (!event || Date.parse(event.startsAt) <= Date.now()) return null;
    const price = lowestPrice(event);
    const items = [
      { text: 'TICKETS LIVE', href: '#eventTicketForm', live: true },
      { text: event.title.toUpperCase(), tag: premiumIds.has(event.id) ? '★ PREMIUM' : earlyBirdLive(event) ? 'EARLY BIRD' : '' },
      { text: shortDate(event.startsAt) }
    ];
    if (price !== null) items.push({ text: money(price) });
    if (event.city) items.push({ text: String(event.city).toUpperCase() });
    items.push({ text: 'GET TICKETS ↓', href: '#eventTicketForm' });
    return items;
  }

  const fallback = [
    { text: 'TICKETS LIVE NOW', href: 'events.html', live: true },
    { text: 'VALOR AFRICA' },
    { text: 'EVENTS & TICKETS IN KENYA', href: 'events.html' }
  ];
  render(fallback);

  async function loadData() {
    try {
      const cached = JSON.parse(window.sessionStorage.getItem(CACHE_KEY) || 'null');
      if (cached && Date.now() - cached.at < CACHE_MS) return cached;
    } catch (error) { /* ignore a broken cache */ }
    const get = (path) => fetch(`${API}${path}`).then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))));
    const [eventsResult, featuredResult] = await Promise.allSettled([get('/api/events'), get('/api/promotions/featured')]);
    if (eventsResult.status !== 'fulfilled') throw eventsResult.reason;
    const events = (eventsResult.value.events || []).map((event) => ({
      id: event.id, slug: event.slug, title: event.title, startsAt: event.startsAt, city: event.city,
      ticketsSold: event.ticketsSold || 0,
      tickets: (event.tickets || []).map((ticket) => ({ name: ticket.name, price: ticket.price, saleEnds: ticket.saleEnds }))
    }));
    const premiumIds = featuredResult.status === 'fulfilled'
      ? (featuredResult.value.events || []).filter((event) => event.adPlacement === 'premium').map((event) => event.id)
      : [];
    const data = { at: Date.now(), events, premiumIds };
    try { window.sessionStorage.setItem(CACHE_KEY, JSON.stringify(data)); } catch (error) { /* storage full or blocked */ }
    return data;
  }

  loadData().then((data) => {
    const premiumIds = new Set(data.premiumIds);
    const items = slug
      ? eventItems(data.events.find((event) => event.slug === slug), premiumIds)
      : listItems(data.events, premiumIds);
    if (items) render(items);
  }).catch(() => { /* keep the fallback band */ });

  // Touch screens have no hover: a tap pauses the band for a few seconds so a name can be tapped.
  let resumeTimer;
  band.addEventListener('touchstart', () => {
    band.classList.add('is-paused');
    window.clearTimeout(resumeTimer);
    resumeTimer = window.setTimeout(() => band.classList.remove('is-paused'), 5000);
  }, { passive: true });
}());
