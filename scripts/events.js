(async function () {
  'use strict';

  let events = [];
  // Valor's built-in banners were retired: the billboard now carries Valor's poster and video ads
  // (sponsoredMediaPromos below), paid sponsors and promoted events. Add a banner here to bring one back.
  const featuredVideoPromos = [];
  const billboardPromos = [];
  let adEvents = [...featuredVideoPromos, ...billboardPromos];
  // Valor's own poster and video ads (data/sponsored-media.json, built by tools/build-sponsored-media.js).
  let sponsoredMediaPromos = [];

  // Spreads the poster ads evenly between the larger slides, so the billboard alternates between them.
  function weaveMediaAds(slides, media) {
    if (!media.length) return slides;
    if (!slides.length) return media;
    const woven = [];
    slides.forEach((slide, index) => {
      woven.push(slide);
      const from = Math.round((index * media.length) / slides.length);
      const to = Math.round(((index + 1) * media.length) / slides.length);
      woven.push(...media.slice(from, to));
    });
    return woven;
  }
  let checkoutEnabled = false;
  let mpesaCheckoutEnabled = false;
  let stripeCheckoutEnabled = false;
  let nowpaymentsCheckoutEnabled = false;
  let paypalCheckoutEnabled = false;
  let googlePayCheckoutEnabled = false;
  let applePayConfigured = false;
  let applePayCheckoutEnabled = false;
  let nowpaymentsKesPerUsd = null;
  let googlePayKesPerUsd = null;
  let applePayKesPerUsd = null;
  const apiBase = window.valorEventsApiBase;
  let requestEventListing = null;
  let posterCopies = {};
  let liveListing = null;
  let shownListingKey = '';
  let renderedAdKey = '';
  const eventsCacheKey = 'valor-events-cache-v1';
  let toPublicEvent = (event) => event;
  let promotionDataPromise = Promise.resolve(null);
  let promotedEvents = [];
  let homepagePromotedEvents = [];
  let billboardSponsors = [];
  let listingAvailable = null;
  let listingRequestInProgress = false;
  let listingRetryTimer = null;
  let paymentHealthAvailable = false;
  if (apiBase && !document.getElementById('hostEventForm')) {
    toPublicEvent = (event, sourceApiBase = apiBase) => {
      const availableTickets = Array.isArray(event.tickets) ? event.tickets : [];
      return {
        ...event,
        location: event.location || [event.venueName, event.city].filter(Boolean).join(', '),
        poster: event.poster ? new URL(event.poster, sourceApiBase).href : 'images/events/valor-event-default.jpg',
        earlyBirdEnds: availableTickets.find((ticket) => ticket.name === 'Early bird')?.saleEnds || '',
        tickets: availableTickets.map((ticket) => ({ ...ticket, currency: ticket.currency || 'KES' }))
      };
    };
    // Small WebP poster copies on the CDN (tools/optimize-posters.js), keyed by upload path.
    const toApiPublicEvent = toPublicEvent;
    toPublicEvent = (event, sourceApiBase = apiBase) => {
      const publicEvent = toApiPublicEvent(event, sourceApiBase);
      const copy = posterCopies[event.poster];
      if (copy) publicEvent.poster = new URL(`images/posters/w_480/${copy}.webp`, document.baseURI).href;
      return publicEvent;
    };
    requestEventListing = () => window.valorEventsApi('/api/events', {
      signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(30000) : undefined
    });
    promotionDataPromise = Promise.allSettled([
      window.valorEventsApi('/api/promotions/featured'),
      window.valorEventsApi('/api/health'),
      window.valorEventsApi('/api/promotions/featured?placement=homepage'),
      window.valorEventsApi('/api/sponsorships/featured-billboard')
    ]).then(([featuredResult, healthResult, homepageResult, billboardResult]) => ({
      featuredEvents: featuredResult.status === 'fulfilled' && Array.isArray(featuredResult.value.events)
        ? featuredResult.value.events.map((event) => toPublicEvent(event, featuredResult.value.apiBase))
        : [],
      featuredError: featuredResult.status === 'rejected' ? featuredResult.reason : null,
      homepageEvents: homepageResult.status === 'fulfilled' && Array.isArray(homepageResult.value.events)
        ? homepageResult.value.events.map((event) => toPublicEvent(event, homepageResult.value.apiBase))
        : [],
      health: healthResult.status === 'fulfilled' ? healthResult.value : null,
      healthError: healthResult.status === 'rejected' ? healthResult.reason : null,
      billboardSponsors: billboardResult.status === 'fulfilled' && Array.isArray(billboardResult.value.sponsors)
        ? billboardResult.value.sponsors.map((sponsor) => ({
          id: sponsor.id,
          isPartnershipPromo: true,
          sponsorshipId: sponsor.id,
          accent: 'blue',
          title: sponsor.brandName,
          category: 'Valor Africa Partner',
          adVideo: sponsor.videoUrl,
          adPoster: sponsor.videoPosterUrl || 'images/events/video-ad-poster.svg',
          adDescription: sponsor.tagline || 'A proud partner of Valor Africa Events.',
          adLink: apiBase ? `${apiBase}/api/sponsorships/${encodeURIComponent(sponsor.id)}/click?placement=homepage-billboard` : sponsor.websiteUrl,
          adCta: 'Learn more'
        }))
        : []
    }));
  }

  events.sort((left, right) => Date.parse(left.startsAt) - Date.parse(right.startsAt));

  const formatMoney = (amount, currency) => {
    if (Number(amount) === 0) return 'Free';
    const formatted = new Intl.NumberFormat('en-KE', {
      minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
      maximumFractionDigits: 2
    }).format(amount);
    return `${currency === 'KES' ? 'KSH' : currency} ${formatted}`;
  };

  const shortDate = (value) => new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short'
  }).format(new Date(value)).toUpperCase();

  const dateLine = (value) => new Intl.DateTimeFormat('en-KE', {
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Africa/Nairobi'
  }).format(new Date(value));

  const locationLine = (event) => `${event.location} · ${dateLine(event.startsAt)}`;

  function countdown(value, prefix) {
    const remaining = new Date(value).getTime() - Date.now();
    if (remaining <= 0) return `${prefix} has started`;
    const days = Math.floor(remaining / 86400000);
    const hours = Math.floor((remaining % 86400000) / 3600000);
    const minutes = Math.floor((remaining % 3600000) / 60000);
    return `${prefix} in ${days}d ${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m`;
  }

  function makePriceRow(ticket, event) {
    const saleActive = ticket.regularPrice && ticket.saleEnds && new Date(ticket.saleEnds).getTime() > Date.now();
    const row = document.createElement('div');
    row.className = 'price-line';

    const label = document.createElement('span');
    label.className = 'price-label';
    label.textContent = ticket.regularPrice && !saleActive
      ? 'Regular'
      : ticket.admits > 1 ? `${ticket.name} (admits ${ticket.admits})` : ticket.name;
    row.appendChild(label);

    const values = document.createElement('span');
    values.className = 'price-values';
    if (saleActive) {
      const oldPrice = document.createElement('span');
      oldPrice.className = 'price-was';
      oldPrice.textContent = formatMoney(ticket.regularPrice, ticket.currency);
      values.appendChild(oldPrice);
    }
    const price = document.createElement('span');
    price.className = saleActive ? 'price-now' : 'price-standard';
    price.textContent = formatMoney(saleActive ? ticket.price : ticket.regularPrice || ticket.price, ticket.currency);
    values.appendChild(price);
    row.appendChild(values);
    row.dataset.eventId = event.id;
    row.dataset.ticketName = ticket.name;
    return row;
  }

  function createEventFavoriteButton(poster, event) {
    if (!event.id) return;
    const token = window.valorAccountToken ? window.valorAccountToken() : '';
    let button;
    if (!token) {
      button = document.createElement('a');
      button.href = 'account.html?returnTo=' + encodeURIComponent(window.location.pathname + window.location.search);
      button.setAttribute('aria-label', `Sign in to favorite ${event.title}`);
    } else {
      button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('aria-label', `Favorite ${event.title}`);
    }
    button.className = 'event-favorite-button';
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78a5.5 5.5 0 0 0 1.06-8.84Z"/></svg>';

    const setFavorite = (loved) => {
      button.classList.toggle('is-favorite', loved);
      button.setAttribute('aria-pressed', String(loved));
      button.setAttribute('title', loved ? 'Remove from favorites' : 'Add to favorites');
    };

    if (token && window.valorEventsApi) {
      window.valorEventsApi(`/api/account/events/${encodeURIComponent(event.id)}/feedback`, {
        headers: { Authorization: `Bearer ${token}` }
      }).then((saved) => setFavorite(saved.loved)).catch(() => setFavorite(false));

      button.addEventListener('click', async (clickEvent) => {
        clickEvent.preventDefault();
        clickEvent.stopPropagation();
        const loved = button.getAttribute('aria-pressed') !== 'true';
        button.disabled = true;
        try {
          const saved = await window.valorEventsApi(`/api/account/events/${encodeURIComponent(event.id)}/feedback`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${window.valorAccountToken()}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ loved, rating: null, review: '' })
          });
          setFavorite(saved.loved);
          window.valorTrack?.('favorite', {
            eventId: event.id, value: saved.loved ? 'loved' : 'unloved', category: event.category, city: event.city
          });
        } catch (error) {
          button.setAttribute('title', error.message);
        } finally {
          button.disabled = false;
        }
      });
    }
    poster.appendChild(button);
  }

  function createEventCard(event, index = Infinity) {
    const article = document.createElement('article');
    article.className = 'event-card';
    article.dataset.eventId = event.id;
    article.dataset.category = event.category;

    const poster = document.createElement('div');
    poster.className = 'event-poster';
    const posterLink = document.createElement('a');
    posterLink.className = 'event-poster-link';
    posterLink.setAttribute('aria-label', `View details for ${event.title}`);
    setEventDetailsLink(posterLink, event);
    if (event.poster) {
      const image = document.createElement('img');
      image.alt = `${event.title} event poster`;
      image.decoding = 'async';
      // Start the first two straight away, but at normal priority so they never compete with
      // the hero photo (the page's Largest Contentful Paint).
      image.loading = index < 2 ? 'eager' : 'lazy';
      image.src = event.poster;
      posterLink.appendChild(image);
    } else {
      const artwork = document.createElement('div');
      artwork.className = 'poster-art';
      artwork.dataset.theme = ({
        'Arts & Culture': 'culture',
        'Food & Drink': 'food',
        Business: 'business',
        Community: 'community',
        Concerts: 'music',
        Festivals: 'festival',
        Sports: 'sport',
        Comedy: 'festival',
        Nightlife: 'music',
        'Workshops & Classes': 'business',
        'Conferences & Networking': 'business',
        'Religious & Faith': 'culture'
      })[event.category] || 'community';
      artwork.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'poster-art-label';
      label.textContent = 'VALOR AFRICA PRESENTS';
      const title = document.createElement('strong');
      title.className = 'poster-art-title';
      title.textContent = event.title;
      const category = document.createElement('span');
      category.className = 'poster-art-category';
      category.textContent = event.category;
      artwork.append(label, title, category);
      posterLink.appendChild(artwork);
    }
    poster.appendChild(posterLink);
    createEventFavoriteButton(poster, event);

    const badgeDate = document.createElement('span');
    badgeDate.className = 'poster-date';
    badgeDate.append(document.createTextNode(shortDate(event.startsAt).split(' ')[0]));
    const month = document.createElement('small');
    month.textContent = shortDate(event.startsAt).split(' ')[1];
    badgeDate.appendChild(month);
    poster.appendChild(badgeDate);

    if (event.earlyBirdEnds && new Date(event.earlyBirdEnds).getTime() > Date.now()) {
      const earlyBird = document.createElement('span');
      earlyBird.className = 'poster-badge';
      earlyBird.textContent = '⚡ Early bird';
      poster.appendChild(earlyBird);
    }

    const promotion = promotedEvents.find((promoted) => promoted.id === event.id);
    if (promotion) {
      const sponsored = document.createElement('span');
      sponsored.className = `poster-sponsored-badge poster-sponsored-badge-${promotion.adPlacement || 'listing'}`;
      sponsored.textContent = promotion.adPlacement === 'premium' ? '★ PREMIUM' : 'SPONSORED';
      poster.appendChild(sponsored);
    }

    const body = document.createElement('div');
    body.className = 'event-card-body';
    const heading = document.createElement('h3');
    const eventLink = document.createElement('a');
    setEventDetailsLink(eventLink, event);
    eventLink.textContent = event.title;
    heading.appendChild(eventLink);
    heading.title = event.title;
    body.appendChild(heading);

    const meta = document.createElement('p');
    meta.className = 'event-meta';
    const locationIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    locationIcon.setAttribute('viewBox', '0 0 16 16');
    locationIcon.setAttribute('width', '14');
    locationIcon.setAttribute('height', '14');
    locationIcon.setAttribute('aria-hidden', 'true');
    locationIcon.innerHTML = '<path d="M8 14s5-4.6 5-8A5 5 0 0 0 3 6c0 3.4 5 8 5 8Z" fill="currentColor"/><circle cx="8" cy="6" r="1.6" fill="#fff"/>';
    meta.appendChild(locationIcon);
    const metaText = document.createElement('span');
    metaText.textContent = locationLine(event);
    meta.appendChild(metaText);
    body.appendChild(meta);

    const time = document.createElement('p');
    time.className = 'event-countdown';
    time.textContent = countdown(event.startsAt, '◷ Starts');
    time.dataset.countdownTo = event.startsAt;
    body.appendChild(time);

    const prices = document.createElement('div');
    prices.className = 'event-prices';
    // Cards show only the cheapest ticket ("From KSH 50"); every option is on the event page.
    const tickets = Array.isArray(event.tickets) ? event.tickets : [];
    const currentPrice = (ticket) => {
      const saleActive = ticket.regularPrice && ticket.saleEnds && new Date(ticket.saleEnds).getTime() > Date.now();
      return Number(saleActive ? ticket.price : ticket.regularPrice || ticket.price) || 0;
    };
    const cheapest = tickets.reduce((low, ticket) => (!low || currentPrice(ticket) < currentPrice(low) ? ticket : low), null);
    if (cheapest) {
      const row = makePriceRow(cheapest, event);
      if (tickets.length > 1) {
        row.querySelector('.price-label').textContent = 'From';
        row.classList.add('price-line-from');
      }
      prices.appendChild(row);
    }
    body.appendChild(prices);

    if (event.earlyBirdEnds && new Date(event.earlyBirdEnds).getTime() > Date.now()) {
      const bird = document.createElement('p');
      bird.className = 'bird-countdown';
      bird.textContent = `⚡ Early bird ends ${countdown(event.earlyBirdEnds, '').trim()}`;
      bird.dataset.countdownTo = event.earlyBirdEnds;
      body.appendChild(bird);
    }

    const buy = document.createElement('a');
    setEventDetailsLink(buy, event);
    buy.className = 'ticket-link';
    buy.innerHTML = '<span aria-hidden="true">▣</span> Get tickets';
    body.appendChild(buy);
    body.appendChild(createEventShareActions(event));
    article.append(poster, body);
    return article;
  }

  // Homepage "Upcoming events": the organizer's poster shown whole, then the name, venue, date
  // and one button. The frame takes the poster's own shape (between a tall 2:3 and a wide 4:3),
  // so nothing is cropped or stretched; any space left in a taller row is filled by a soft,
  // blurred copy of the same poster.
  const POSTER_FALLBACK = 'images/events/valor-event-default.jpg';
  const clampRatio = (ratio) => Math.min(4 / 3, Math.max(2 / 3, ratio));
  const posterDate = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Africa/Nairobi' });
  const posterTime = new Intl.DateTimeFormat('en-KE', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Africa/Nairobi' });
  const svgIcon = (paths) => `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">${paths}</svg>`;
  const PIN_ICON = svgIcon('<path d="M8 14.5s5-4.6 5-8.5A5 5 0 0 0 3 6c0 3.9 5 8.5 5 8.5Z" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="6" r="1.7" fill="none" stroke="currentColor" stroke-width="1.4"/>');
  const CALENDAR_ICON = svgIcon('<rect x="2.2" y="3.2" width="11.6" height="10.6" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M2.2 6.6h11.6M5.3 1.8v2.6M10.7 1.8v2.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M5 9.2h1.4M7.3 9.2h1.4M9.6 9.2H11M5 11.4h1.4M7.3 11.4h1.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>');
  const TICKET_ICON = svgIcon('<path d="M2 5.2V3.6h12v1.6a1.7 1.7 0 0 0 0 3.4v1.6H2V8.6a1.7 1.7 0 0 0 0-3.4Z" transform="translate(0 1.4)" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>');

  function lowestPriceLabel(event) {
    const prices = (Array.isArray(event.tickets) ? event.tickets : [])
      .map((ticket) => ({ price: Number(ticket.price), currency: ticket.currency || 'KES' }))
      .filter((ticket) => Number.isFinite(ticket.price) && ticket.price >= 0)
      .sort((left, right) => left.price - right.price);
    if (!prices.length) return '';
    if (prices[0].price === 0) return prices.length > 1 ? 'Free entry available' : 'Free entry';
    return `${prices.length > 1 ? 'From ' : ''}${formatMoney(prices[0].price, prices[0].currency)}`;
  }

  function createPosterCard(event, index = Infinity) {
    const article = document.createElement('article');
    article.className = 'event-card poster-card';
    article.dataset.eventId = event.id;
    article.dataset.category = event.category;

    const media = document.createElement('div');
    media.className = 'event-poster poster-card-media';
    const posterLink = document.createElement('a');
    posterLink.className = 'event-poster-link';
    posterLink.setAttribute('aria-label', `View details for ${event.title}`);
    setEventDetailsLink(posterLink, event);

    const image = document.createElement('img');
    image.alt = `${event.title} event poster`;
    image.decoding = 'async';
    image.loading = index < 4 ? 'eager' : 'lazy';
    if (index < 2) image.fetchPriority = 'high';
    const fit = () => {
      if (!image.naturalWidth || !image.naturalHeight) return;
      media.style.setProperty('--poster-ratio', String(clampRatio(image.naturalWidth / image.naturalHeight)));
      media.classList.add('is-loaded');
    };
    image.addEventListener('load', fit);
    // A broken or missing poster falls back to the Valor artwork once, never a blank box.
    image.addEventListener('error', () => {
      if (image.dataset.fallback) return;
      image.dataset.fallback = 'true';
      image.src = POSTER_FALLBACK;
      media.style.setProperty('--poster-backdrop', `url("${POSTER_FALLBACK}")`);
    });
    const source = safeUrl(event.poster, POSTER_FALLBACK);
    media.style.setProperty('--poster-backdrop', `url(${JSON.stringify(source)})`);
    image.src = source;
    if (image.complete) fit();
    posterLink.appendChild(image);
    media.appendChild(posterLink);
    createEventFavoriteButton(media, event);

    if (event.earlyBirdEnds && new Date(event.earlyBirdEnds).getTime() > Date.now()) {
      const earlyBird = document.createElement('span');
      earlyBird.className = 'poster-badge';
      earlyBird.textContent = '⚡ Early bird';
      media.appendChild(earlyBird);
    }
    const promotion = promotedEvents.find((promoted) => promoted.id === event.id);
    if (promotion) {
      const sponsored = document.createElement('span');
      sponsored.className = `poster-sponsored-badge poster-sponsored-badge-${promotion.adPlacement || 'listing'}`;
      sponsored.textContent = promotion.adPlacement === 'premium' ? '★ PREMIUM' : 'SPONSORED';
      media.appendChild(sponsored);
    }

    const body = document.createElement('div');
    body.className = 'poster-card-body';
    const heading = document.createElement('h3');
    heading.className = 'poster-card-title';
    heading.title = event.title;
    const titleLink = document.createElement('a');
    setEventDetailsLink(titleLink, event);
    titleLink.textContent = event.title;
    heading.appendChild(titleLink);

    const line = (className, icon, text) => {
      const row = document.createElement('p');
      row.className = `poster-card-line ${className}`;
      row.innerHTML = icon;
      const label = document.createElement('span');
      label.textContent = text;
      row.appendChild(label);
      return row;
    };
    const venue = [event.venueName, event.location, event.city].map((part) => String(part || '').trim()).find(Boolean) || 'Venue to be announced';
    const starts = new Date(event.startsAt);
    const when = Number.isNaN(starts.getTime()) ? 'Date to be announced' : `${posterDate.format(starts)} · ${posterTime.format(starts)}`;
    body.append(heading, line('is-venue', PIN_ICON, venue), line('is-date', CALENDAR_ICON, when));
    const price = lowestPriceLabel(event);
    if (price) body.appendChild(line('is-price', TICKET_ICON, price));

    const buy = document.createElement('a');
    setEventDetailsLink(buy, event);
    buy.className = 'poster-card-button';
    buy.textContent = 'Get tickets';
    buy.setAttribute('aria-label', `Get tickets for ${event.title}`);
    body.appendChild(buy);

    article.append(media, body);
    return article;
  }

  function setEventDetailsLink(link, event) {
    link.href = event.adBookingId && apiBase
      ? `${apiBase}/api/promotions/bookings/${encodeURIComponent(event.adBookingId)}/click`
      : event.slug
        ? `event/${encodeURIComponent(event.slug)}/`
        : `event.html?preview=${encodeURIComponent(event.id)}`;
    if (!event.slug) {
      link.addEventListener('click', () => {
        window.sessionStorage.setItem(`valor-preview-event-${event.id}`, JSON.stringify(event));
      });
    }
  }

  // Organizer-supplied text (titles, places, labels) must never be read as HTML.
  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[character]));
  }

  // Only same-site paths and http(s) images may be used as a poster source.
  function safeUrl(value, fallback = 'images/events/valor-event-default.jpg') {
    const text = String(value || '').trim();
    if (!text) return fallback;
    try {
      const url = new URL(text, window.location.href);
      return ['http:', 'https:'].includes(url.protocol) ? text : fallback;
    } catch (error) {
      return fallback;
    }
  }

  function optimizedShopImage(valorShopUrl, alt) {
    const basename = decodeURIComponent(valorShopUrl.split('/').pop()).replace(/\.[^.]+$/, '');
    const widths = [320, 640, 1024, 1600];
    const webpSrcset = widths.map((w) => `images/optimized/w_${w}/${basename}.webp ${w}w`).join(', ');
    const jpgSrcset = widths.map((w) => `images/optimized/w_${w}/${basename}.jpg ${w}w`).join(', ');
    return `<picture><source type="image/webp" srcset="${webpSrcset}" sizes="164px"><img src="images/optimized/w_320/${basename}.jpg" srcset="${jpgSrcset}" sizes="164px" alt="${escapeHtml(alt)}" loading="lazy"></picture>`;
  }

  function eventShareUrl(event) {
    if (event.slug) {
      return new URL(`event/${encodeURIComponent(event.slug)}/`, window.location.origin + '/').href;
    }
    const url = new URL('event.html', window.location.href);
    const shareableEvent = {
      id: event.id,
      title: event.title,
      description: event.description || '',
      category: event.category || '',
      tags: Array.isArray(event.tags) ? event.tags : [],
      startsAt: event.startsAt,
      endsAt: event.endsAt || '',
      timezone: event.timezone || 'Africa/Nairobi',
      location: locationLine(event),
      poster: event.poster || '',
      tickets: Array.isArray(event.tickets) ? event.tickets : []
    };
    url.searchParams.set('share', JSON.stringify(shareableEvent));
    return url.href;
  }

  function createEventShareActions(event) {
    const actions = document.createElement('div');
    actions.className = 'event-card-actions';
    const shareUrl = eventShareUrl(event);
    const shareText = `Check out ${event.title} on Valor Africa`;
    const shareButton = document.createElement('button');
    shareButton.className = 'event-share-button';
    shareButton.type = 'button';
    shareButton.textContent = 'Share';
    shareButton.setAttribute('aria-label', `Share ${event.title}`);
    shareButton.addEventListener('click', async () => {
      try {
        if (navigator.share) {
          await navigator.share({ title: event.title, text: shareText, url: shareUrl });
        } else {
          await copyEventLink(shareUrl);
          actions.querySelector('.event-share-feedback').textContent = 'Event link copied. Paste it into Instagram or any app.';
        }
      } catch (error) {
        if (error.name !== 'AbortError') {
          actions.querySelector('.event-share-feedback').textContent = `Could not share this event: ${error.message}`;
        }
      }
    });

    const whatsappLink = document.createElement('a');
    whatsappLink.className = 'event-share-button';
    whatsappLink.href = `https://wa.me/?text=${encodeURIComponent(`${shareText}: ${shareUrl}`)}`;
    whatsappLink.target = '_blank';
    whatsappLink.rel = 'noopener noreferrer';
    whatsappLink.textContent = 'WhatsApp';
    whatsappLink.setAttribute('aria-label', `Share ${event.title} on WhatsApp`);

    const copyButton = document.createElement('button');
    copyButton.className = 'event-share-button';
    copyButton.type = 'button';
    copyButton.textContent = 'Copy link';
    copyButton.setAttribute('aria-label', `Copy link to ${event.title}`);
    copyButton.addEventListener('click', async () => {
      const feedback = actions.querySelector('.event-share-feedback');
      try {
        await copyEventLink(shareUrl);
        feedback.textContent = 'Event link copied. Paste it into Instagram or any app.';
      } catch (error) {
        feedback.textContent = `Could not copy the event link: ${error.message}`;
      }
    });

    const feedback = document.createElement('span');
    feedback.className = 'event-share-feedback';
    feedback.setAttribute('role', 'status');
    feedback.setAttribute('aria-live', 'polite');
    [[shareButton, 'native'], [whatsappLink, 'whatsapp'], [copyButton, 'copy']].forEach(([control, channel]) => {
      control.addEventListener('click', () => window.valorTrack?.('share', { eventId: event.id, value: channel }));
    });
    actions.append(shareButton, whatsappLink, copyButton, feedback);
    return actions;
  }

  async function copyEventLink(url) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(url);
      return;
    }
    const input = document.createElement('textarea');
    input.value = url;
    input.setAttribute('readonly', '');
    input.style.position = 'fixed';
    input.style.opacity = '0';
    document.body.appendChild(input);
    input.select();
    const copied = document.execCommand('copy');
    input.remove();
    if (!copied) throw new Error('Clipboard access is unavailable in this browser.');
  }

  function shuffleItems(items) {
    const shuffled = [...items];
    for (let index = shuffled.length - 1; index > 0; index -= 1) {
      const swapIndex = Math.floor(Math.random() * (index + 1));
      [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
    }
    return shuffled;
  }

  function randomizePremiumPlacements(items) {
    const isPremiumTicket = (item) => item.adPlacement === 'premium'
      && Array.isArray(item.tickets)
      && item.tickets.length > 0;
    const premiumTickets = shuffleItems(items.filter(isPremiumTicket));
    const arranged = items.filter((item) => !isPremiumTicket(item));
    premiumTickets.forEach((item) => {
      arranged.splice(Math.floor(Math.random() * (arranged.length + 1)), 0, item);
    });
    return arranged;
  }

  function startRandomTicketCarousel(rail, track) {
    track.replaceChildren(...shuffleItems([...track.children]));
    track.classList.toggle('is-single', track.children.length === 1);
    if (track.children.length < 2) return;

    let timer = null;
    let moving = false;
    let movingBackwards = false;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    function scheduleNext() {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!rail.isConnected || track.children.length < 2) return;
        if (reducedMotion.matches || document.hidden || rail.matches(':hover') || rail.contains(document.activeElement)) {
          scheduleNext();
          return;
        }

        moving = true;
        const backwards = Math.random() < 0.35;
        movingBackwards = backwards;
        const duration = Math.round(600 + Math.random() * 450);
        const distance = Math.ceil(track.firstElementChild.getBoundingClientRect().width + 10);
        track.style.transitionDuration = `${duration}ms`;

        if (backwards) {
          track.prepend(track.lastElementChild);
          track.style.transition = 'none';
          track.style.transform = `translateX(-${distance}px)`;
          void track.offsetWidth;
          window.requestAnimationFrame(() => {
            track.style.transition = '';
            track.style.transform = 'translateX(0)';
          });
        } else {
          track.style.transform = `translateX(-${distance}px)`;
        }
      }, Math.round(3500 + Math.random() * 2800));
    }

    track.addEventListener('transitionend', (event) => {
      if (!moving || event.target !== track || event.propertyName !== 'transform') return;
      if (!movingBackwards) track.append(track.firstElementChild);
      track.style.transition = 'none';
      track.style.transform = 'translateX(0)';
      void track.offsetWidth;
      track.style.transition = '';
      moving = false;
      scheduleNext();
    });

    rail.addEventListener('mouseenter', () => window.clearTimeout(timer));
    rail.addEventListener('focusin', () => window.clearTimeout(timer));
    rail.addEventListener('mouseleave', scheduleNext);
    rail.addEventListener('focusout', scheduleNext);
    scheduleNext();
  }

  function createSponsoredAdRail() {
    const rail = document.createElement('aside');
    rail.className = 'sponsored-ticket-rail';
    rail.setAttribute('aria-label', 'Featured tickets, products and event branding');

    const header = document.createElement('div');
    header.className = 'sponsored-ticket-heading';
    header.innerHTML = '<div><span>★</span><strong>Featured tickets, products &amp; branding</strong></div><a href="advertise.html">Advertise &amp; sell <span aria-hidden="true">→</span></a>';

    const windowEl = document.createElement('div');
    windowEl.className = 'sponsored-ticket-window';
    const track = document.createElement('div');
    track.className = 'sponsored-ticket-track';

    const ticketEvents = events.filter((event) => Array.isArray(event.tickets) && event.tickets.length).slice(0, 2);
    const products = [
      { name: 'Valor Africa Tote Bag', image: 'images/Valor%20Shop/52D62502-C0A7-4EDD-AEE3-370A48668A0E.jpg' },
      { name: 'Valor Africa Sweatshirt and Joggers', image: 'images/Valor%20Shop/IMG_0729.jpg' }
    ];

    ticketEvents.forEach((event) => {
      const ticket = event.tickets[0];
      const card = document.createElement('a');
      card.className = 'sponsored-ticket-card sponsored-event-card';
      setEventDetailsLink(card, event);
      card.innerHTML = `<span class="sponsored-ticket-label">TOP TICKET</span><img src="${escapeHtml(safeUrl(event.poster))}" alt="" loading="lazy"><div><small>${escapeHtml(event.category)}</small><strong>${escapeHtml(event.title)}</strong><p>${escapeHtml(formatMoney(ticket.price, ticket.currency || 'KES'))} · ${escapeHtml(shortDate(event.startsAt))}</p><span class="sponsored-ticket-button">Get tickets <b aria-hidden="true">→</b></span></div>`;
      track.appendChild(card);
    });

    const brandingCard = document.createElement('a');
    brandingCard.className = 'sponsored-ticket-card sponsored-merch-card';
    brandingCard.href = 'branding.html';
    brandingCard.setAttribute('aria-label', 'Explore event branding and merchandise ideas');
    brandingCard.innerHTML = '<span class="sponsored-ticket-label">EVENT BRANDING</span><picture><source type="image/webp" srcset="images/branding/valor-brand-shop-400.webp"><img src="images/branding/valor-brand-shop-400.jpg" alt="Valor Africa branded canopy, banners and merchandise" loading="lazy"></picture><div><small>For events, vendors &amp; sponsors</small><strong>Make your brand part of the event</strong><p>Explore branded displays and merchandise</p><span class="sponsored-ticket-button">See branding ideas <b aria-hidden="true">→</b></span></div>';
    track.appendChild(brandingCard);

    products.forEach((product) => {
      const card = document.createElement('a');
      card.className = 'sponsored-ticket-card sponsored-merch-card';
      card.href = 'shop.html';
      card.innerHTML = `<span class="sponsored-ticket-label">VALOR COLLECTION</span>${optimizedShopImage(product.image, product.name)}<div><small>Official merchandise</small><strong>${escapeHtml(product.name)}</strong><p>Explore the Valor Africa collection</p><span class="sponsored-ticket-button">View collection <b aria-hidden="true">→</b></span></div>`;
      track.appendChild(card);
    });

    windowEl.appendChild(track);
    rail.append(header, windowEl);
    startRandomTicketCarousel(rail, track);
    return rail;
  }

  function createSponsoredEventsRail() {
    const rail = document.createElement('aside');
    rail.className = 'sponsored-ticket-rail sponsored-events-rail';
    rail.setAttribute('aria-label', 'Sponsored events');

    const header = document.createElement('div');
    header.className = 'sponsored-ticket-heading';
    header.innerHTML = '<div><span>✦</span><strong>Sponsored events</strong></div><a href="advertise.html">Promote an event <span aria-hidden="true">→</span></a>';

    const windowEl = document.createElement('div');
    windowEl.className = 'sponsored-ticket-window';
    const track = document.createElement('div');
    track.className = 'sponsored-ticket-track';
    const sponsoredEvents = promotedEvents.filter((event) => Array.isArray(event.tickets) && event.tickets.length);
    if (!sponsoredEvents.length) { rail.hidden = true; }

    sponsoredEvents.slice(0, 5).forEach((event) => {
      const ticket = event.tickets[0];
      const card = document.createElement('a');
      card.className = 'sponsored-ticket-card sponsored-event-card';
      setEventDetailsLink(card, event);
      card.innerHTML = `<span class="sponsored-ticket-label">SPONSORED</span><img src="${escapeHtml(safeUrl(event.poster))}" alt="${escapeHtml(event.title)}" loading="lazy"><div><small>${escapeHtml(event.category)} · ${escapeHtml(shortDate(event.startsAt))}</small><strong>${escapeHtml(event.title)}</strong><p>${escapeHtml(formatMoney(ticket.price, ticket.currency || 'KES'))} · ${escapeHtml(event.location)}</p><span class="sponsored-ticket-button">Get tickets <b aria-hidden="true">→</b></span></div>`;
      track.appendChild(card);
    });

    windowEl.appendChild(track);
    rail.append(header, windowEl);
    startRandomTicketCarousel(rail, track);
    return rail;
  }

  function createSkeletonCard() {
    const card = document.createElement('div');
    card.className = 'event-card is-skeleton';
    card.setAttribute('aria-hidden', 'true');
    card.innerHTML = '<div class="event-poster skeleton-block"></div><div class="event-card-body"><div class="skeleton-line skeleton-line-title"></div><div class="skeleton-line skeleton-line-meta"></div><div class="skeleton-block skeleton-prices"></div><div class="skeleton-line skeleton-line-button"></div></div>';
    return card;
  }

  function renderSkeletonCards(container, count) {
    if (!container) return;
    container.replaceChildren(...Array.from({ length: count }, createSkeletonCard));
  }

  function renderEvents(container, list) {
    if (!container) return;
    const homepage = container.id === 'featuredEvents';
    const cards = list.map((event, index) => (homepage ? createPosterCard(event, index) : createEventCard(event)));
    if (homepage) {
      // After the first full row of four (two rows on phones), so it never leaves a gap.
      cards.splice(Math.min(4, cards.length), 0, createSponsoredAdRail());
    } else if (container.id === 'allEvents' && list.length >= 8) {
      cards.splice(Math.min(8, cards.length), 0, createSponsoredEventsRail());
    }
    container.replaceChildren(...cards);
  }

  function renderTopSellingEvents() {
    if (!topSellingEventsSection || !topSellingEventsGrid) return;
    const topEvents = events
      .filter((event) => Number(event.ticketsSold) > 0 && Array.isArray(event.tickets) && event.tickets.length)
      .sort((left, right) => Number(right.ticketsSold) - Number(left.ticketsSold) ||
        Date.parse(left.startsAt) - Date.parse(right.startsAt))
      .slice(0, 3);
    topSellingEventsGrid.replaceChildren(...topEvents.map((event) => {
      const card = createEventCard(event);
      card.classList.add('top-selling-event-card');
      const body = card.querySelector('.event-card-body');
      if (body) {
        const sales = document.createElement('p');
        sales.className = 'top-selling-event-sales';
        const count = Number(event.ticketsSold).toLocaleString('en-KE');
        sales.textContent = `${count} confirmed ${Number(event.ticketsSold) === 1 ? 'ticket' : 'tickets'} sold`;
        body.insertBefore(sales, body.querySelector('.event-countdown'));
      }
      return card;
    }));
    topSellingEventsSection.hidden = topEvents.length === 0;
  }

  // Homepage browse chips: duplicate the set (hidden from screen readers and keyboard) so the
  // right-to-left drift loops without a gap. Speed stays readable whatever the row length.
  (function startBrowseMarquee() {
    const track = document.getElementById('browseTrack');
    if (!track || track.dataset.looped || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const copy = [...track.children].map((node) => {
      const clone = node.cloneNode(true);
      clone.setAttribute('aria-hidden', 'true');
      if (clone.tagName === 'A') clone.tabIndex = -1;
      return clone;
    });
    const gap = document.createElement('span');
    gap.className = 'browse-sep';
    gap.setAttribute('aria-hidden', 'true');
    track.append(gap, ...copy);
    track.dataset.looped = 'true';
    // Trailing separator so the copy joins the original with the same spacing.
    const tail = gap.cloneNode();
    track.append(tail);
    // Measured on the next frame, once the page has laid out anyway, instead of forcing a layout now.
    window.requestAnimationFrame(() => {
      track.style.setProperty('--browse-duration', `${Math.max(30, Math.round(track.scrollWidth / 2 / 40))}s`);
    });
    track.parentElement.classList.add('is-moving');
  })();

  // Small one-line tile for the personal rows, so they never push the main listings down.
  function createCompactEventLink(event) {
    const link = document.createElement('a');
    link.className = 'compact-event';
    setEventDetailsLink(link, event);
    const image = document.createElement('img');
    image.src = event.poster || 'images/events/valor-event-default.jpg';
    image.alt = '';
    image.loading = 'lazy';
    const text = document.createElement('span');
    const title = document.createElement('strong');
    title.textContent = event.title;
    const meta = document.createElement('small');
    meta.textContent = [shortDate(event.startsAt), event.city].filter(Boolean).join(' · ');
    text.append(title, meta);
    link.append(image, text);
    return link;
  }

  // "Recently viewed" and "Recommended for you" only use data this browser stored after the
  // visitor accepted optional cookies (scripts/activity-tracker.js).
  function renderPersonalisedSections() {
    const consented = Boolean(window.valorConsent?.granted?.());
    const personalisation = consented ? window.valorPersonalisation : null;
    const upcoming = events.filter((event) => event.id && Date.parse(event.startsAt) > Date.now());
    const recentIds = personalisation ? personalisation.recentEventIds() : [];
    if (recentlyViewedSection && recentlyViewedGrid) {
      const recent = recentIds
        .map((id) => upcoming.find((event) => event.id === id))
        .filter(Boolean)
        .slice(0, 4);
      recentlyViewedGrid.replaceChildren(...recent.map(createCompactEventLink));
      recentlyViewedSection.hidden = recent.length === 0;
    }
    if (recommendedSection && recommendedGrid) {
      const interests = personalisation ? personalisation.interests() : { categories: {}, cities: {} };
      const viewed = new Set(recentIds);
      const score = (event) => (interests.categories?.[event.category] || 0) + (interests.cities?.[event.city] || 0);
      const recommended = upcoming
        .filter((event) => !viewed.has(event.id) && score(event) > 0)
        .sort((left, right) => score(right) - score(left) || Date.parse(left.startsAt) - Date.parse(right.startsAt))
        .slice(0, 4);
      recommendedGrid.replaceChildren(...recommended.map(createCompactEventLink));
      if (personalisedPrompt) personalisedPrompt.hidden = consented || upcoming.length === 0;
      recommendedSection.hidden = consented ? recommended.length === 0 : upcoming.length === 0;
    }
  }

  function renderFeaturedOffers() {
    if (featuredOffers) featuredOffers.replaceChildren(createSponsoredAdRail());
  }

  const featured = document.getElementById('featuredEvents');
  renderSkeletonCards(featured, 4);
  const allEvents = document.getElementById('allEvents');
  renderSkeletonCards(allEvents, 6);
  const topSellingEventsSection = document.getElementById('topSellingEventsSection');
  const topSellingEventsGrid = document.getElementById('topSellingEventsGrid');
  const featuredOffers = document.getElementById('featuredOffers');
  const recentlyViewedSection = document.getElementById('recentlyViewedSection');
  const recentlyViewedGrid = document.getElementById('recentlyViewedGrid');
  const recommendedSection = document.getElementById('recommendedSection');
  const recommendedGrid = document.getElementById('recommendedGrid');
  const personalisedPrompt = document.getElementById('personalisedPrompt');
  document.getElementById('personalisedPromptButton')?.addEventListener('click', () => window.valorConsent?.open());
  document.addEventListener('valor:consent-change', renderPersonalisedSections);

  const adSlides = document.getElementById('adSlides');
  const adStage = document.getElementById('adStage');
  const adSoundToggle = document.getElementById('adSoundToggle');
  const adPlayToggle = document.getElementById('adPlayToggle');
  let adObserver = null;
  let adSoundEnabled = false;
  let billboardVideoPlaybackEnabled = false;
  let billboardVideoAutoplayUsed = false;
  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let adPaused = reducedMotionQuery.matches;
  // Width / height of a banner's picture. Organizers' posters are usually portrait and partner
  // videos landscape; both are corrected from the real file once it loads (see fitAdVisual).
  function adRatio(event) {
    if (event.isMediaAd) return event.width / event.height;
    if (event.mediaRatio) return event.mediaRatio;
    if (event.isPartnershipPromo) return event.adVideo ? 16 / 9 : 1200 / 630;
    return 4 / 5;
  }

  // Mirrors the CSS banner widths, so the continuous strip moves at a steady speed.
  function adSlideWidth(event) {
    const mobile = window.innerWidth <= 640;
    const clamp = (min, value, max) => Math.min(max, Math.max(min, value));
    const stageHeight = mobile ? clamp(135, window.innerWidth * 0.4, 175) : clamp(155, window.innerWidth * 0.16, 210);
    const visualCap = mobile ? window.innerWidth * 0.46 : clamp(200, window.innerWidth * 0.36, 480);
    const contentWidth = mobile ? 168 : clamp(210, window.innerWidth * 0.21, 300);
    return Math.min((stageHeight - 18) * adRatio(event), visualCap) + contentWidth + 2 + 10;
  }

  // The blurred copy of the picture that fills any space around it.
  function setAdBackdrop(element, url) {
    if (url) element.style.setProperty('--ad-backdrop', `url(${JSON.stringify(String(url))})`);
  }

  function createAdSlide(event, index) {
    const slide = document.createElement('article');
    slide.className = 'ad-slide';
    if (event.isPlatformPromo) {
      slide.classList.add(event.isTicketBuyerPromo ? 'is-ticket-buyer-promo' : 'is-organizer-promo');
    }
    if (event.isSponsoredVideoPromo) slide.classList.add('is-sponsored-video-promo');
    if (event.isPartnershipPromo) slide.classList.add('is-partnership-promo', `is-${event.accent || 'green'}-promo`);
    if (!event.isPlatformPromo && !event.isSponsoredVideoPromo && !event.isPartnershipPromo) {
      slide.classList.add('is-paid-event-promo');
    }
    slide.dataset.adIndex = String(index);
    slide.dataset.eventId = event.id;
    if (event.sponsorshipId) slide.dataset.sponsorshipId = event.sponsorshipId;
    slide.setAttribute('role', 'group');
    slide.setAttribute('aria-roledescription', 'slide');
    slide.setAttribute('aria-label', `${index + 1} of ${adEvents.length}: ${event.title}`);

    // Picture columns follow their source shape; posters remain whole while videos fill the frame.
    // Unknown shapes start from a typical ratio and are corrected once the file loads.
    slide.style.setProperty('--ratio', String(adRatio(event)));
    if (!event.isMediaAd && !event.mediaRatio) slide.dataset.ratioGuess = 'true';

    // Valor's poster and video ads: the same banner layout, with the picture opening full size.
    if (event.isMediaAd) {
      slide.classList.add('is-media-ad', `is-media-${event.type}`, `is-${event.accent || 'green'}-promo`);
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'ad-visual ad-media-open';
      open.dataset.mediaAdId = event.id;
      open.setAttribute('aria-label', `${event.type === 'video' ? 'Play video' : 'View full ad'}: ${event.title}`);
      if (event.image) {
        setAdBackdrop(open, event.image);
        const image = document.createElement('img');
        image.className = 'ad-poster';
        image.src = event.image;
        image.alt = '';
        image.width = event.width;
        image.height = event.height;
        image.loading = 'lazy';
        image.decoding = 'async';
        open.appendChild(image);
      }
      if (event.type === 'video') {
        const play = document.createElement('span');
        play.className = 'ad-media-play';
        play.setAttribute('aria-hidden', 'true');
        play.innerHTML = '<svg viewBox="0 0 20 20"><path d="m7 4.5 9 5.5-9 5.5z"/></svg>';
        open.appendChild(play);
      }
      const hint = document.createElement('span');
      hint.className = 'ad-media-hint';
      hint.setAttribute('aria-hidden', 'true');
      hint.textContent = event.type === 'video' ? 'Watch' : 'View';
      open.appendChild(hint);
      const content = document.createElement('div');
      content.className = 'ad-content';
      const category = document.createElement('p');
      category.className = 'ad-category';
      category.textContent = event.category;
      const title = document.createElement('h2');
      title.textContent = event.title;
      const details = document.createElement('p');
      details.className = 'ad-description';
      details.textContent = event.description;
      const cta = document.createElement('a');
      cta.className = 'ad-ticket-cta';
      cta.href = safeUrl(event.link, 'events.html');
      cta.innerHTML = `<span>${escapeHtml(event.cta)}</span><span aria-hidden="true">→</span>`;
      content.append(category, title, details, cta);
      slide.append(open, content);
      return slide;
    }

    const isTicketPromotion = !event.isPlatformPromo
      && !event.isSponsoredVideoPromo
      && !event.isPartnershipPromo
      && Array.isArray(event.tickets)
      && event.tickets.length > 0;
    const visual = document.createElement(isTicketPromotion ? 'button' : 'div');
    visual.className = 'ad-visual';
    if (isTicketPromotion) {
      visual.type = 'button';
      visual.classList.add('ad-event-ticket-open');
      visual.dataset.getTickets = '';
      visual.dataset.eventId = event.id;
      visual.setAttribute('aria-label', `Get tickets for ${event.title}`);
    }
    const adPoster = event.adPoster || event.poster || 'images/events/valor-event-default.jpg';
    setAdBackdrop(visual, adPoster);

    if (event.isPartnershipPromo) {
      if (event.adVideo) {
        const video = document.createElement('video');
        video.className = 'ad-video';
        video.dataset.src = event.adVideo;
        video.poster = adPoster;
        video.muted = true;
        video.loop = true;
        video.playsInline = true;
        video.preload = 'none';
        video.setAttribute('aria-label', `Promotional video for ${event.title}`);
        visual.appendChild(video);
      } else {
        const image = document.createElement('img');
        image.className = 'ad-poster';
        image.src = adPoster;
        image.alt = '';
        image.loading = 'lazy';
        visual.appendChild(image);
      }
      const content = document.createElement('div');
      content.className = 'ad-content';
      const category = document.createElement('p');
      category.className = 'ad-category';
      category.textContent = event.category;
      const title = document.createElement('h2');
      title.textContent = event.title;
      const details = document.createElement('p');
      details.className = 'ad-description';
      details.textContent = event.adDescription;
      const cta = document.createElement('a');
      cta.className = 'ad-ticket-cta';
      cta.href = safeUrl(event.adLink, 'events.html');
      cta.innerHTML = `<span>${escapeHtml(event.adCta)}</span><span aria-hidden="true">→</span>`;
      content.append(category, title, details, cta);
      slide.append(visual, content);
      return slide;
    }

    if (event.isPlatformPromo || event.isSponsoredVideoPromo || event.adVideo) {
      const video = document.createElement('video');
      video.className = 'ad-video';
      video.dataset.src = event.adVideo;
      video.poster = adPoster;
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.preload = 'none';
      video.setAttribute('aria-label', `Promotional video for ${event.title}`);
      visual.appendChild(video);

    } else {
      const image = document.createElement('img');
      image.className = 'ad-poster';
      image.src = adPoster;
      image.alt = '';
      image.loading = index === 0 ? 'eager' : 'lazy';
      visual.appendChild(image);
      const motion = document.createElement('span');
      motion.className = 'ad-motion';
      motion.setAttribute('aria-hidden', 'true');
      visual.appendChild(motion);
    }

    const content = document.createElement('div');
    content.className = 'ad-content';
    const category = document.createElement('p');
    category.className = 'ad-category';
    category.textContent = event.isPlatformPromo || event.isSponsoredVideoPromo
      ? event.category
      : `${event.adPlacement === 'premium' ? '★ PREMIUM PROMOTION' : 'PAID EVENT PROMOTION'} · ${event.category}`;
    const title = document.createElement('h2');
    title.textContent = event.title;
    const details = document.createElement('p');
    details.className = 'ad-description';
    details.textContent = event.isPlatformPromo
      ? 'Discover concerts, festivals and experiences across Africa.'
      : event.isSponsoredVideoPromo
        ? event.adDescription
        : `${event.location} · ${dateLine(event.startsAt)}`;
    const cta = document.createElement('a');
    cta.href = event.isPlatformPromo
      ? event.isTicketBuyerPromo ? 'events.html' : 'host.html'
      : event.isSponsoredVideoPromo ? event.adLink : '#';
    if (!event.isPlatformPromo && !event.isSponsoredVideoPromo) setEventDetailsLink(cta, event);
    cta.className = 'ad-ticket-cta';
    cta.innerHTML = `<span>${event.isPlatformPromo
      ? event.isTicketBuyerPromo ? 'Browse events' : 'Host an event'
      : event.isSponsoredVideoPromo ? escapeHtml(event.adCta)
        : 'Get tickets'}</span><span aria-hidden="true">→</span>`;
    content.append(category, title, details, cta);
    if (!event.isPlatformPromo && !event.isSponsoredVideoPromo) {
      const ticket = event.tickets?.[0];
      if (ticket) {
        const saleActive = ticket.regularPrice && ticket.saleEnds && new Date(ticket.saleEnds).getTime() > Date.now();
        const price = document.createElement('p');
        price.className = 'ad-price';
        price.textContent = `Tickets from ${formatMoney(saleActive ? ticket.price : ticket.regularPrice || ticket.price, ticket.currency)}`;
        content.insertBefore(price, cta);
      }
    }
    slide.append(visual, content);
    slide.style.setProperty('--ad-index', String(index));
    return slide;
  }

  // The most visible video plays. Visibility comes from the IntersectionObserver, so choosing
  // never measures the page (measuring forced full layouts while the page was busy).
  function getCurrentBillboardVideo() {
    const visibleVideos = [...adSlides.querySelectorAll('.ad-slide video')]
      .filter((video) => video.dataset.inBillboard === 'true' && video.dataset.src);
    const candidates = billboardVideoAutoplayUsed
      ? visibleVideos.filter((video) => video.src)
      : visibleVideos;
    return candidates
      .sort((left, right) => Number(right.dataset.visibleRatio || 0) - Number(left.dataset.visibleRatio || 0))[0] || null;
  }

  // Batches playback checks into the next frame: they measure slide positions, and measuring
  // in the middle of other DOM work forces an extra layout of the whole page.
  let billboardPlaybackFrame = 0;
  function scheduleBillboardPlayback() {
    if (billboardPlaybackFrame) return;
    billboardPlaybackFrame = window.requestAnimationFrame(() => {
      billboardPlaybackFrame = 0;
      updateBillboardPlayback();
    });
  }

  function updateBillboardPlayback() {
    const currentVideo = getCurrentBillboardVideo();
    adSlides.querySelectorAll('.ad-slide video').forEach((video) => {
      const shouldPlay = video === currentVideo
        && billboardVideoPlaybackEnabled
        && !adPaused
        && !document.hidden;
      if (!shouldPlay) {
        video.pause();
        return;
      }
      if (!video.src) {
        if (billboardVideoAutoplayUsed) return;
        billboardVideoAutoplayUsed = true;
        video.src = video.dataset.src;
      }
      video.play().catch(() => {});
    });
    updateBillboardAudio();
  }

  function updateBillboardAudio() {
    const currentVideo = getCurrentBillboardVideo();
    const targetVideo = adSoundEnabled ? currentVideo : null;
    adSlides.querySelectorAll('video').forEach((video) => {
      video.muted = video !== targetVideo;
    });
    if (adSoundToggle) {
      adSoundToggle.hidden = !currentVideo;
      adSoundToggle.setAttribute('aria-pressed', String(adSoundEnabled));
      adSoundToggle.setAttribute('aria-label', adSoundEnabled ? 'Turn sound off' : 'Turn sound on');
    }
  }

  function setBillboardMotion(paused) {
    adPaused = paused;
    adStage.classList.toggle('is-paused', adPaused);
    adPlayToggle?.setAttribute('aria-pressed', String(adPaused));
    adPlayToggle?.setAttribute('aria-label', adPaused ? 'Resume billboard movement' : 'Pause billboard movement');
    adPlayToggle?.classList.toggle('is-paused', adPaused);
    if (adPlayToggle) adPlayToggle.title = adPaused ? 'Resume billboard movement' : 'Pause billboard movement';
    updateBillboardPlayback();
  }

  function observeBillboardSponsorImpression(element, sponsorshipId) {
    if (!('IntersectionObserver' in window) || !window.crypto?.randomUUID) return;
    let timer = null;
    let recorded = false;
    let isViewable = false;
    let observer;

    function stopTimer() {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    }

    function startTimer() {
      if (recorded || timer !== null || !isViewable || document.visibilityState !== 'visible') return;
      timer = window.setTimeout(async () => {
        timer = null;
        if (recorded || !isViewable || document.visibilityState !== 'visible') return;
        recorded = true;
        observer.disconnect();
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        try {
          await window.valorEventsApi(`/api/sponsorships/${encodeURIComponent(sponsorshipId)}/viewable-impressions`, {
            method: 'POST',
            keepalive: true,
            body: JSON.stringify({ impressionId: window.crypto.randomUUID(), placement: 'homepage-billboard' })
          });
        } catch (error) {
          console.error('Could not record the billboard viewable impression:', error.message);
        }
      }, 1000);
    }

    observer = new IntersectionObserver(([entry]) => {
      isViewable = entry.isIntersecting && entry.intersectionRatio >= 0.5;
      if (isViewable) startTimer();
      else stopTimer();
    }, { threshold: [0, 0.5] });

    function handleVisibilityChange() {
      if (document.visibilityState === 'visible') startTimer();
      else stopTimer();
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);
    observer.observe(element);
  }

  function renderAdSlides() {
    if (!adSlides || !adStage) return;
    if (adObserver) adObserver.disconnect();
    adSlides.replaceChildren();
    const billboardWidth = adEvents.reduce((total, event) => total + adSlideWidth(event), 0);
    const group = document.createElement('div');
    group.className = 'ad-billboard-group';
    group.setAttribute('role', 'list');
    group.setAttribute('aria-label', 'Valor Africa promotions, partners and promoted events');
    randomizePremiumPlacements(adEvents).forEach((event, index) => {
      const slide = createAdSlide(event, index);
      slide.setAttribute('role', 'listitem');
      group.appendChild(slide);
    });
    group.querySelectorAll('[data-sponsorship-id]').forEach((slide) => {
      observeBillboardSponsorImpression(slide, slide.dataset.sponsorshipId);
    });
    const duplicate = group.cloneNode(true);
    duplicate.setAttribute('aria-hidden', 'true');
    duplicate.removeAttribute('aria-label');
    duplicate.querySelectorAll('a,button').forEach((control) => control.setAttribute('tabindex', '-1'));
    duplicate.querySelectorAll('video').forEach((video) => {
      video.pause();
      video.removeAttribute('src');
      video.removeAttribute('data-src');
      video.removeAttribute('aria-label');
      video.preload = 'none';
    });
    adSlides.replaceChildren(group, duplicate);
    adSlides.style.setProperty('--ad-billboard-duration', `${Math.max(30, billboardWidth / 44)}s`);
    if ('IntersectionObserver' in window) {
      adObserver = new IntersectionObserver((entries) => {
        entries.forEach(({ target: video, isIntersecting, intersectionRatio }) => {
          video.dataset.inBillboard = String(isIntersecting);
          video.dataset.visibleRatio = String(isIntersecting ? intersectionRatio : 0);
        });
        scheduleBillboardPlayback();
      }, { threshold: [0, 0.25, 0.5, 0.75, 1] });
      adSlides.querySelectorAll('video[data-src]').forEach((video) => adObserver.observe(video));
    } else {
      adSlides.querySelectorAll('video[data-src]').forEach((video) => {
        video.dataset.inBillboard = 'true';
      });
      updateBillboardPlayback();
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) setBillboardMotion(true);
    else setBillboardMotion(adPaused);
    updateBillboardPlayback();
  }

  if (adSlides && adStage) {
    renderedAdKey = JSON.stringify(adEvents);
    renderAdSlides();
    const enableVideosWhenIdle = () => {
      const enable = () => {
        billboardVideoPlaybackEnabled = true;
        updateBillboardPlayback();
      };
      if (window.requestIdleCallback) window.requestIdleCallback(enable, { timeout: 2500 });
      else window.setTimeout(enable, 1200);
    };
    if (document.readyState === 'complete') enableVideosWhenIdle();
    else window.addEventListener('load', enableVideosWhenIdle, { once: true });
    if (adPlayToggle) {
      adPlayToggle.addEventListener('click', () => setBillboardMotion(!adPaused));
    }
    adSoundToggle?.addEventListener('click', () => {
      adSoundEnabled = !adSoundEnabled;
      updateBillboardAudio();
    });
    document.addEventListener('visibilitychange', () => {
      updateBillboardPlayback();
    });
    reducedMotionQuery.addEventListener('change', (event) => setBillboardMotion(event.matches));

    // Fit a banner whose picture shape was a guess to the real file once it loads. Load events do
    // not bubble, so this listens in the capture phase; it covers the looping duplicates too.
    const fitAdVisual = (event) => {
      const media = event.target;
      const slide = media.closest?.('.ad-slide[data-ratio-guess]');
      if (!slide || !media.closest('.ad-visual')) return;
      const width = media.naturalWidth || media.videoWidth;
      const height = media.naturalHeight || media.videoHeight;
      if (width > 0 && height > 0) slide.style.setProperty('--ratio', String(width / height));
    };
    adSlides.addEventListener('load', fitAdVisual, true);
    adSlides.addEventListener('loadedmetadata', fitAdVisual, true);

    // Full-size viewer for the poster and video ads. Clicks are delegated, so cloned slides open it too.
    let mediaDialog = null;
    let mediaDialogIndex = 0;
    let pausedBeforeDialog = false;
    const mediaAdList = () => adEvents.filter((event) => event.isMediaAd);

    function stopDialogVideo() {
      mediaDialog?.querySelectorAll('video').forEach((video) => {
        video.pause();
        video.removeAttribute('src');
        video.load();
      });
    }

    function showMediaAd(index) {
      const list = mediaAdList();
      if (!list.length || !mediaDialog) return;
      mediaDialogIndex = (index + list.length) % list.length;
      const ad = list[mediaDialogIndex];
      stopDialogVideo();
      const holder = mediaDialog.querySelector('.ad-lightbox-media');
      let media;
      if (ad.type === 'video') {
        media = document.createElement('video');
        media.controls = true;
        media.autoplay = true;
        media.playsInline = true;
        media.preload = 'auto';
        if (ad.large) media.poster = ad.large;
        media.src = ad.video;
        media.setAttribute('aria-label', ad.title);
      } else {
        media = document.createElement('img');
        media.src = ad.large || ad.image;
        media.alt = ad.title;
        media.decoding = 'async';
      }
      media.width = ad.width;
      media.height = ad.height;
      holder.style.setProperty('--ratio', String(ad.width / ad.height));
      holder.replaceChildren(media);
      mediaDialog.querySelector('.ad-lightbox-title').textContent = ad.title;
      mediaDialog.querySelector('.ad-lightbox-count').textContent = `${mediaDialogIndex + 1} / ${list.length}`;
      const cta = mediaDialog.querySelector('.ad-lightbox-cta');
      cta.href = safeUrl(ad.link, 'events.html');
      cta.firstElementChild.textContent = ad.cta;
      mediaDialog.querySelectorAll('.ad-lightbox-nav').forEach((button) => { button.hidden = list.length < 2; });
      // Warm the next poster so browsing feels instant.
      const next = list[(mediaDialogIndex + 1) % list.length];
      if (next?.large && next.type === 'image') new Image().src = next.large;
    }

    function buildMediaDialog() {
      mediaDialog = document.createElement('dialog');
      mediaDialog.className = 'ad-lightbox';
      mediaDialog.setAttribute('aria-labelledby', 'adLightboxTitle');
      mediaDialog.innerHTML = `
        <div class="ad-lightbox-frame">
          <button type="button" class="ad-lightbox-close" aria-label="Close"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15"/></svg></button>
          <div class="ad-lightbox-stage">
            <button type="button" class="ad-lightbox-nav is-prev" aria-label="Previous ad"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m12 4-6 6 6 6"/></svg></button>
            <div class="ad-lightbox-media"></div>
            <button type="button" class="ad-lightbox-nav is-next" aria-label="Next ad"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m8 4 6 6-6 6"/></svg></button>
          </div>
          <div class="ad-lightbox-bar">
            <div class="ad-lightbox-text">
              <p class="ad-lightbox-count"></p>
              <h2 class="ad-lightbox-title" id="adLightboxTitle"></h2>
            </div>
            <a class="ad-lightbox-cta" href="events.html"><span></span><span aria-hidden="true">→</span></a>
          </div>
        </div>`;
      mediaDialog.querySelector('.ad-lightbox-close').addEventListener('click', () => mediaDialog.close());
      mediaDialog.querySelector('.is-prev').addEventListener('click', () => showMediaAd(mediaDialogIndex - 1));
      mediaDialog.querySelector('.is-next').addEventListener('click', () => showMediaAd(mediaDialogIndex + 1));
      // A click on the dimmed backdrop (the dialog itself, outside the frame) closes it.
      mediaDialog.addEventListener('click', (event) => { if (event.target === mediaDialog) mediaDialog.close(); });
      mediaDialog.addEventListener('keydown', (event) => {
        if (event.target.closest?.('video')) return;
        if (event.key === 'ArrowLeft') showMediaAd(mediaDialogIndex - 1);
        if (event.key === 'ArrowRight') showMediaAd(mediaDialogIndex + 1);
      });
      let touchStartX = null;
      mediaDialog.addEventListener('touchstart', (event) => { touchStartX = event.touches[0].clientX; }, { passive: true });
      mediaDialog.addEventListener('touchend', (event) => {
        if (touchStartX === null) return;
        const distance = event.changedTouches[0].clientX - touchStartX;
        touchStartX = null;
        if (Math.abs(distance) > 50) showMediaAd(mediaDialogIndex + (distance < 0 ? 1 : -1));
      });
      mediaDialog.addEventListener('close', () => {
        stopDialogVideo();
        document.documentElement.classList.remove('ad-lightbox-open');
        setBillboardMotion(pausedBeforeDialog);
      });
      document.body.appendChild(mediaDialog);
    }

    adSlides.addEventListener('click', (event) => {
      const opener = event.target.closest('.ad-media-open');
      if (!opener) return;
      const list = mediaAdList();
      const index = list.findIndex((ad) => ad.id === opener.dataset.mediaAdId);
      if (index < 0) return;
      if (typeof HTMLDialogElement !== 'function') {
        window.location.href = safeUrl(list[index].link, 'events.html');
        return;
      }
      if (!mediaDialog) buildMediaDialog();
      pausedBeforeDialog = adPaused;
      setBillboardMotion(true);
      showMediaAd(index);
      document.documentElement.classList.add('ad-lightbox-open');
      mediaDialog.showModal();
    });

    fetch(new URL('data/sponsored-media.json', document.baseURI), { cache: 'no-cache' })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        const items = Array.isArray(data?.items) ? data.items : [];
        sponsoredMediaPromos = items
          .filter((item) => item && item.id && item.title && item.width > 0 && item.height > 0 && (item.image || item.video))
          .map((item) => ({ ...item, isMediaAd: true }));
        if (sponsoredMediaPromos.length) refreshPromotionalCarousel();
        // The billboard clips its pictures, so lazy loading would only fetch each one as it slides
        // in. Once the page is idle, fetch the small billboard copies (~20KB each) in advance.
        const warm = () => sponsoredMediaPromos.forEach((ad) => { if (ad.image) new Image().src = ad.image; });
        if (window.requestIdleCallback) window.requestIdleCallback(warm, { timeout: 4000 });
        else window.setTimeout(warm, 2500);
      })
      .catch(() => {});
  }

  const nextCountdown = document.getElementById('nextEventCountdown');
  function updateNextCountdown() {
    if (!nextCountdown) return;
    const next = events
      .filter((event) => new Date(event.startsAt).getTime() > Date.now())
      .sort((left, right) => new Date(left.startsAt) - new Date(right.startsAt))[0];
    nextCountdown.textContent = next ? `◷ ${countdown(next.startsAt, 'Next event')}` : '◷ New events coming soon';
    nextCountdown.dataset.countdownTo = next ? next.startsAt : '';
  }
  updateNextCountdown();

  let homeCategory = 'All';

  function parseNaturalQuery(query) {
    const text = String(query || '').toLowerCase();
    const categoryMap = [
      ['movies', 'Movies & Cinema'], ['movie', 'Movies & Cinema'], ['cinema', 'Movies & Cinema'],
      ['concerts', 'Concerts'], ['concert', 'Concerts'], ['festivals', 'Festivals'], ['festival', 'Festivals'],
      ['comedy', 'Comedy'], ['sports', 'Sports'], ['business', 'Business'],
      ['food', 'Food & Drink'], ['drinks', 'Food & Drink'], ['community', 'Community'],
      ['workshops', 'Workshops & Classes'], ['classes', 'Workshops & Classes'],
      ['nightlife', 'Nightlife'], ['arts', 'Arts & Culture'], ['culture', 'Arts & Culture']
    ];
    const category = categoryMap.find(([keyword]) => text.includes(keyword))?.[1] || '';
    const city = ['Nairobi', 'Mombasa', 'Nakuru', 'Naivasha', 'Kisumu', 'Eldoret']
      .find((name) => text.toLowerCase().includes(name.toLowerCase())) || '';
    const budget = text.match(/(?:under|below|less than)\s*(?:kes\s*)?(\d[\d,]*)/i)?.[1];
    return {
      category, city,
      free: /\bfree\b/.test(text),
      weekend: /\bweekend\b/.test(text),
      budget: budget ? Number(budget.replace(/,/g, '')) : null,
      text
    };
  }

  function matchesNaturalQuery(event, parsed) {
    const cheapest = (event.tickets || []).reduce((low, ticket) => Math.min(low, Number(ticket.price) || 0), Infinity);
    const category = !parsed.category || event.category === parsed.category;
    const city = !parsed.city || (event.location || '').toLowerCase().includes(parsed.city.toLowerCase());
    const free = !parsed.free || cheapest === 0;
    const budget = parsed.budget === null || cheapest <= parsed.budget;
    const weekend = !parsed.weekend || (() => {
      const date = new Date(event.startsAt);
      const day = date.getUTCDay();
      return day === 5 || day === 6 || day === 0;
    })();
    const hasStructuredIntent = parsed.category || parsed.city || parsed.free || parsed.weekend || parsed.budget !== null;
    const text = hasStructuredIntent || !parsed.text || `${event.title} ${event.location} ${event.category}`.toLowerCase().includes(parsed.text);
    return category && city && free && budget && weekend && text;
  }

  function applyHomeFilters() {
    if (!featured) return;
    const nameQuery = document.getElementById('homeEventSearch')?.value.trim().toLowerCase() || '';
    const cityQuery = document.getElementById('homeCitySearch')?.value.trim().toLowerCase() || '';
    let visible = 0;
    featured.querySelectorAll('.event-card').forEach((card) => {
      const event = events.find((item) => item.id === card.dataset.eventId);
      const matchesCategory = homeCategory === 'All' || card.dataset.category === homeCategory;
      const matchesName = !nameQuery || `${event.title} ${event.category}`.toLowerCase().includes(nameQuery);
      const matchesCity = !cityQuery || event.location.toLowerCase().includes(cityQuery);
      const show = matchesCategory && matchesName && matchesCity;
      card.hidden = !show;
      if (show) visible += 1;
    });
    const empty = document.getElementById('homeEmpty');
    if (empty) {
      empty.hidden = visible > 0 || listingAvailable !== true;
      if (!events.length) {
        empty.textContent = 'No approved upcoming events are listed right now. Browse all events or check back soon.';
      } else {
        empty.innerHTML = 'No events match your search yet. <a href="events.html">Browse all events</a>.';
      }
    }
  }

  // Search boxes filter on every keystroke; record what someone settled on, not each letter.
  function trackInputAfterPause(input, type, details = {}) {
    if (!input) return;
    let timer = null;
    input.addEventListener('input', () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const value = input.value.trim();
        if (value.length >= 2) window.valorTrack?.(type, { ...details, value });
      }, 1500);
    });
  }

  function trackFilterChoice(kind, value) {
    if (value && value !== 'All') window.valorTrack?.('filter', { kind, value });
  }

  const exploreNav = document.querySelector('.explore-nav');
  if (exploreNav) {
    exploreNav.addEventListener('click', (event) => {
      const link = event.target.closest('a[data-home-category]');
      if (!link) return;
      event.preventDefault();
      homeCategory = link.dataset.homeCategory;
      trackFilterChoice('category', homeCategory);
      exploreNav.querySelectorAll('a[data-home-category]').forEach((item) => {
        const isActive = item === link;
        item.classList.toggle('is-active', isActive);
        item.setAttribute('aria-current', isActive ? 'true' : 'false');
      });
      applyHomeFilters();
      document.getElementById('events')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  const homeSearchForm = document.getElementById('homeSearchForm');
  if (homeSearchForm) {
    homeSearchForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const query = document.getElementById('homeEventSearch')?.value.trim() || '';
      const parsed = parseNaturalQuery(query);
      if (parsed.category || parsed.city || parsed.free || parsed.weekend || parsed.budget !== null) {
        window.location.href = `events.html?q=${encodeURIComponent(query)}`;
        return;
      }
      applyHomeFilters();
      document.getElementById('events')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    homeSearchForm.querySelectorAll('input').forEach((input) => {
      input.addEventListener('input', applyHomeFilters);
    });
    trackInputAfterPause(document.getElementById('homeEventSearch'), 'search');
    trackInputAfterPause(document.getElementById('homeCitySearch'), 'filter', { kind: 'city' });
  }

  const allCategories = document.getElementById('allCategories');
  const allCities = document.getElementById('allCities');
  const allSearch = document.getElementById('eventSearch');
  const requestedQuery = new URLSearchParams(window.location.search).get('q');
  if (allSearch && requestedQuery) allSearch.value = requestedQuery;
  if (allCategories) {
    const requestedCategory = new URLSearchParams(window.location.search).get('category');
    const requestedCategoryChip = Array.from(allCategories.querySelectorAll('button[data-category]'))
      .find((button) => button.dataset.category === requestedCategory);
    if (requestedCategoryChip) {
      allCategories.querySelectorAll('button[data-category]').forEach((chip) => {
        const isActive = chip === requestedCategoryChip;
        chip.classList.toggle('is-active', isActive);
        chip.setAttribute('aria-pressed', String(isActive));
      });
    }
  }
  if (allCities) {
    const requestedCity = new URLSearchParams(window.location.search).get('city');
    const requestedCityChip = requestedCity
      ? Array.from(allCities.querySelectorAll('button[data-city]'))
        .find((button) => button.dataset.city.toLowerCase() === requestedCity.toLowerCase())
      : null;
    if (requestedCityChip) {
      allCities.querySelectorAll('button[data-city]').forEach((chip) => {
        const isActive = chip === requestedCityChip;
        chip.classList.toggle('is-active', isActive);
        chip.setAttribute('aria-pressed', String(isActive));
      });
      const cityName = requestedCityChip.dataset.city;
      const cityDescription = `Browse upcoming events in ${cityName}, Kenya with Valor Africa Events & Tickets. Find concerts, festivals, sports, arts, and community gatherings, then check available ticket options.`;
      const canonicalHref = `https://valorafrica.co.ke/events.html?city=${encodeURIComponent(cityName)}`;
      document.title = `Events & Tickets in ${cityName}, Kenya | Valor Africa`;
      const setMetaContent = (selector, content) => {
        const element = document.head.querySelector(selector);
        if (element) element.setAttribute('content', content);
      };
      setMetaContent('meta[name="description"]', cityDescription);
      setMetaContent('meta[property="og:title"]', document.title);
      setMetaContent('meta[property="og:description"]', cityDescription);
      setMetaContent('meta[property="og:url"]', canonicalHref);
      const canonicalLink = document.head.querySelector('link[rel="canonical"]');
      if (canonicalLink) canonicalLink.href = canonicalHref;
      const heading = document.querySelector('.page-intro h1');
      if (heading) heading.textContent = `Upcoming events & tickets in ${cityName}, Kenya`;
    }
  }
  let refreshAllEvents = () => {};
  if (allCategories && allEvents) {
    const filterAllEvents = () => {
      const active = allCategories.querySelector('.is-active');
      const category = active ? active.dataset.category : 'All';
      const activeCity = allCities ? allCities.querySelector('.is-active') : null;
      const city = activeCity ? activeCity.dataset.city : 'All';
      const query = allSearch ? allSearch.value.trim().toLowerCase() : '';
      const natural = parseNaturalQuery(query);
      let visible = 0;
      allEvents.querySelectorAll('.event-card').forEach((card) => {
        const event = events.find((item) => item.id === card.dataset.eventId);
        const matchesCategory = category === 'All' || event.category === category;
        const matchesCity = city === 'All' || (event.city || '').toLowerCase().includes(city.toLowerCase());
        const matchesQuery = !query || (natural.category || natural.city || natural.free || natural.weekend || natural.budget !== null
          ? matchesNaturalQuery(event, natural)
          : `${event.title} ${event.location} ${event.category}`.toLowerCase().includes(query));
        const show = matchesCategory && matchesCity && matchesQuery;
        card.hidden = !show;
        if (show) visible += 1;
      });
      const noResults = document.getElementById('noResults');
      if (noResults) {
        noResults.hidden = listingAvailable !== true || visible > 0;
        noResults.textContent = events.length
          ? 'No events match that search. Try another name, category, or city.'
          : 'No approved upcoming events are listed right now. Check back soon.';
      }
      allEvents.querySelectorAll('.sponsored-ticket-rail').forEach((rail) => {
        rail.hidden = visible === 0 && rail.classList.contains('sponsored-events-rail');
      });
    };
    refreshAllEvents = filterAllEvents;
    allCategories.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-category]');
      if (!button) return;
      allCategories.querySelectorAll('button').forEach((chip) => {
        const isActive = chip === button;
        chip.classList.toggle('is-active', isActive);
        chip.setAttribute('aria-pressed', String(isActive));
      });
      filterAllEvents();
      trackFilterChoice('category', button.dataset.category);
    });
    if (allCities) {
      allCities.addEventListener('click', (event) => {
        const button = event.target.closest('button[data-city]');
        if (!button) return;
        allCities.querySelectorAll('button').forEach((chip) => {
          const isActive = chip === button;
          chip.classList.toggle('is-active', isActive);
          chip.setAttribute('aria-pressed', String(isActive));
        });
        filterAllEvents();
        trackFilterChoice('city', button.dataset.city);
      });
    }
    if (allSearch) allSearch.addEventListener('input', filterAllEvents);
    trackInputAfterPause(allSearch, 'search');
  }

  function updateListingStatus() {
    const status = document.querySelector('.listing-disclaimer, .hub-bottom p');
    const retryButton = document.getElementById('retryEventListings');
    if (retryButton) {
      retryButton.hidden = listingAvailable !== false;
      retryButton.disabled = listingRequestInProgress;
    }
    if (!status) return;
    status.firstChild.textContent = listingAvailable === null
      ? 'Loading live event listings… '
      : !listingAvailable
        ? 'Could not connect to live event listings. We’ll retry automatically. '
      : !events.length
        ? 'No approved upcoming events are listed right now. Check back soon or submit an event for review.'
        : !paymentHealthAvailable
          ? 'Event listings are available. Ticket payment options may be temporarily unavailable.'
          : checkoutEnabled
            ? `Paid tickets are available through ${[
              mpesaCheckoutEnabled && 'M-Pesa',
              stripeCheckoutEnabled && 'Stripe Checkout',
              nowpaymentsCheckoutEnabled && 'NOWPayments',
              paypalCheckoutEnabled && 'PayPal',
              googlePayCheckoutEnabled && 'Google Pay',
              applePayCheckoutEnabled && 'Apple Pay'
            ].filter(Boolean).join(' and ')}. Tickets are issued only after payment is confirmed.`
            : 'Paid ticket checkout is temporarily unavailable. Free-event registrations remain open.';
  }

  function refreshPromotionalCarousel() {
    const half = Math.ceil(sponsoredMediaPromos.length / 2);
    adEvents = [
      ...weaveMediaAds(featuredVideoPromos, sponsoredMediaPromos.slice(0, half)),
      ...billboardSponsors,
      ...weaveMediaAds(billboardPromos, sponsoredMediaPromos.slice(half)),
      ...homepagePromotedEvents
    ];
    // The billboard only depends on promotions: rebuilding identical slides costs a full layout.
    const adKey = JSON.stringify(adEvents);
    if (adKey !== renderedAdKey) {
      renderedAdKey = adKey;
      renderAdSlides();
    }
    const adNote = document.querySelector('.ad-note');
    if (adNote) adNote.textContent = 'Featured on Valor Africa · sponsored events';
    const sponsoredBadge = document.querySelector('.sponsored-badge');
    if (sponsoredBadge) sponsoredBadge.hidden = !adEvents.length;
  }

  // Ended events are dropped so an older copy never shows a past event as upcoming.
  function applyListing(listing) {
    const now = Date.now();
    events = listing.events
      .filter((event) => {
        const endsAt = Date.parse(event.endsAt || event.startsAt);
        return !Number.isFinite(endsAt) || endsAt > now;
      })
      .map((event) => toPublicEvent(event, listing.apiBase));
    events.sort((left, right) => Date.parse(left.startsAt) - Date.parse(right.startsAt));
  }

  function renderListingViews() {
    if (featured) renderEvents(featured, events);
    if (allEvents) renderEvents(allEvents, events);
    renderTopSellingEvents();
    renderPersonalisedSections();
    renderFeaturedOffers();
    applyHomeFilters();
    refreshAllEvents();
    updateNextCountdown();
    refreshPromotionalCarousel();
    updateListingStatus();
  }

  // Paints events before the live API answers (it can take a while to wake up):
  // first this browser's last live list, then the CDN snapshot from the hourly build.
  function showEarlyListing(listing) {
    if (liveListing || !listing || !Array.isArray(listing.events)) return;
    applyListing(listing);
    if (events.length) {
      shownListingKey = listingKey(listing);
      renderListingViews();
    }
  }

  // Identifies what is on screen, so an identical live list does not rebuild every card.
  function listingKey(listing) {
    return JSON.stringify([Object.keys(posterCopies).length, listing.events]);
  }

  function loadEarlyListings() {
    if (!requestEventListing) return;
    try {
      const cached = JSON.parse(window.localStorage.getItem(eventsCacheKey) || 'null');
      if (cached && Date.now() - cached.savedAt < 7 * 24 * 60 * 60 * 1000) {
        posterCopies = cached.posters || {};
        // After the rest of this script has run, but before the first paint.
        Promise.resolve().then(() => showEarlyListing(cached));
      }
    } catch (error) { /* no usable cache */ }
    fetch(new URL('data/events.json', document.baseURI), { cache: 'no-cache' })
      .then((response) => (response.ok ? response.json() : null))
      .then((snapshot) => {
        if (!snapshot) return;
        const hadPosters = Object.keys(posterCopies).length;
        posterCopies = snapshot.posters || {};
        if (!liveListing) {
          showEarlyListing({ ...snapshot, apiBase: apiBase });
        } else if (!hadPosters && Object.keys(posterCopies).length) {
          applyListing(liveListing);
          renderListingViews();
        }
      })
      .catch(() => { /* the live listing still loads */ });
  }

  async function refreshLiveEvents() {
    if (!requestEventListing || listingRequestInProgress) return;
    listingRequestInProgress = true;
    updateListingStatus();
    if (listingRetryTimer) window.clearTimeout(listingRetryTimer);
    listingRetryTimer = null;
    let unchangedListing = false;
    try {
      let listing;
      try {
        listing = await requestEventListing();
      } catch (error) {
        console.warn('The first live event listing request failed; retrying once:', error);
        listing = await requestEventListing();
      }
      if (!listing || !Array.isArray(listing.events)) {
        throw new Error('The event service returned an invalid event list.');
      }
      liveListing = listing;
      listingAvailable = true;
      unchangedListing = listingKey(listing) === shownListingKey;
      if (!unchangedListing) applyListing(listing);
      try {
        window.localStorage.setItem(eventsCacheKey, JSON.stringify({
          savedAt: Date.now(), apiBase: listing.apiBase, posters: posterCopies, events: listing.events
        }));
      } catch (error) { /* storage full or blocked: the next visit loads normally */ }
    } catch (error) {
      listingAvailable = false;
      console.error('Live event listings could not be loaded:', error);
    } finally {
      listingRequestInProgress = false;
    }

    if (unchangedListing) {
      updateListingStatus();
    } else {
      if (listingAvailable && liveListing) shownListingKey = listingKey(liveListing);
      renderListingViews();
    }
    if (!listingAvailable) {
      listingRetryTimer = window.setTimeout(refreshLiveEvents, 15000);
    }
  }

  loadEarlyListings();
  document.getElementById('retryEventListings')?.addEventListener('click', refreshLiveEvents);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && listingAvailable === false) refreshLiveEvents();
  });
  refreshLiveEvents();

  promotionDataPromise.then((data) => {
    if (!data) return;
    promotedEvents = data.featuredEvents;
    homepagePromotedEvents = data.homepageEvents;
    billboardSponsors = data.billboardSponsors;
    if (data.featuredError) console.warn('Sponsored event listings could not be loaded:', data.featuredError);
    // Event cards only change when there are promoted events to slot in; with none (the usual
    // case) rebuilding every card again would cost a full page layout for nothing.
    if (promotedEvents.length || homepagePromotedEvents.length) {
      if (featured) renderEvents(featured, events);
      if (allEvents) renderEvents(allEvents, events);
      renderTopSellingEvents();
      renderPersonalisedSections();
      renderFeaturedOffers();
      applyHomeFilters();
      refreshAllEvents();
    }
    refreshPromotionalCarousel();
    if (data.health) {
      paymentHealthAvailable = true;
      mpesaCheckoutEnabled = Boolean(data.health.paymentsConfigured);
      stripeCheckoutEnabled = Boolean(data.health.stripePaymentsConfigured);
      nowpaymentsCheckoutEnabled = Boolean(data.health.nowpaymentsConfigured);
      paypalCheckoutEnabled = Boolean(data.health.paypalConfigured);
      googlePayCheckoutEnabled = Boolean(data.health.googlePayConfigured);
      applePayConfigured = Boolean(data.health.applePayConfigured);
      applePayCheckoutEnabled = applePayConfigured &&
        Boolean(window.valorApplePay && window.valorApplePay.isSupported());
      nowpaymentsKesPerUsd = Number(data.health.nowpaymentsKesPerUsd) || null;
      googlePayKesPerUsd = Number(data.health.googlePayKesPerUsd) || null;
      applePayKesPerUsd = Number(data.health.applePayKesPerUsd) || null;
      checkoutEnabled = mpesaCheckoutEnabled || stripeCheckoutEnabled || nowpaymentsCheckoutEnabled || paypalCheckoutEnabled || googlePayCheckoutEnabled || applePayCheckoutEnabled;
      if (paymentMethodSelect && buyerPhoneInput && ticketPaymentNote && ticketForm) {
        updateTicketPaymentMethod();
      }
    } else {
      console.warn('Payment availability could not be confirmed:', data.healthError);
    }
    refreshPromotionalCarousel();
    updateListingStatus();
  }).catch((error) => {
    console.error('Could not update sponsored event and payment information:', error);
  });

  const ticketDialog = document.getElementById('ticketDialog');
  const ticketSelect = document.getElementById('ticketType');
  const paymentMethodSelect = document.getElementById('ticketPaymentMethod');
  const buyerPhoneInput = document.getElementById('buyerPhone');
  const ticketPaymentNote = document.getElementById('ticketPaymentNote');
  const cryptoPriceEstimate = document.getElementById('cryptoPriceEstimate');
  const googlePayPriceEstimate = document.getElementById('googlePayPriceEstimate');
  const googlePayStatus = document.getElementById('googlePayStatus');
  const googlePayButtonContainer = document.getElementById('googlePayButtonContainer');
  const applePayPriceEstimate = document.getElementById('applePayPriceEstimate');
  const applePayStatus = document.getElementById('applePayStatus');
  const applePayButtonContainer = document.getElementById('applePayButtonContainer');
  const ticketForm = document.getElementById('ticketRequestForm');
  let googlePayReady = false;
  let googlePayPreparation = null;
  let googlePaySubmitting = false;
  let applePayReady = false;
  let applePayPreparation = null;
  let applePaySubmitting = false;
  const ticketDraftKey = 'valor-pending-ticket';
  const ticketReturnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const accountLink = ticketDialog && ticketDialog.querySelector('a[href="account.html"]');
  if (accountLink) {
    accountLink.href = `account.html?returnTo=${encodeURIComponent(ticketReturnTo)}`;
    accountLink.addEventListener('click', () => {
      if (!window.valorAccountToken()) saveTicketDraft();
    });
  }

  function saveTicketDraft() {
    if (!activeEvent || !ticketForm) return;
    const values = Object.fromEntries(new FormData(ticketForm));
    window.sessionStorage.setItem(ticketDraftKey, JSON.stringify({
      eventId: activeEvent.id,
      ticketType: values.ticketType,
      quantity: values.quantity,
      name: values.name,
      paymentMethod: values.paymentMethod,
      phone: values.phone
    }));
  }

  function showAccountSignIn(feedback) {
    saveTicketDraft();
    feedback.replaceChildren(document.createTextNode('Sign in to your account before getting tickets. '));
    const link = document.createElement('a');
    link.href = `account.html?returnTo=${encodeURIComponent(ticketReturnTo)}`;
    link.textContent = 'Sign in to continue';
    feedback.appendChild(link);
    feedback.classList.add('error');
  }

  // Payment methods are only listed when they actually work: unconfigured methods are removed
  // from the dropdown (not greyed out as "coming soon") and added back in a fixed order once
  // /api/health reports them as configured.
  const PAYMENT_METHOD_ORDER = ['mpesa', 'wallet', 'paypal', 'googlepay', 'applepay', 'stripe', 'nowpayments'];
  function syncPaymentOption(select, value, available, label) {
    if (!select) return;
    let option = select.querySelector(`option[value="${value}"]`);
    if (!available) {
      if (option) option.remove();
      return;
    }
    if (!option) {
      option = document.createElement('option');
      option.value = value;
      const later = PAYMENT_METHOD_ORDER.slice(PAYMENT_METHOD_ORDER.indexOf(value) + 1)
        .map((next) => select.querySelector(`option[value="${next}"]`))
        .find(Boolean);
      select.insertBefore(option, later || null);
    }
    option.disabled = false;
    option.textContent = label;
  }

  function updateTicketPaymentMethod() {
    if (paymentHealthAvailable) syncPaymentOption(paymentMethodSelect, 'mpesa', mpesaCheckoutEnabled, 'M-Pesa');
    syncPaymentOption(paymentMethodSelect, 'stripe', stripeCheckoutEnabled, 'Card (Visa / Mastercard)');
    syncPaymentOption(paymentMethodSelect, 'nowpayments', nowpaymentsCheckoutEnabled, 'Cryptocurrency');
    syncPaymentOption(paymentMethodSelect, 'paypal', paypalCheckoutEnabled, 'PayPal');
    syncPaymentOption(paymentMethodSelect, 'googlepay', googlePayCheckoutEnabled, 'Google Pay');
    syncPaymentOption(paymentMethodSelect, 'applepay', applePayCheckoutEnabled, 'Apple Pay');
    // A method chosen before its option was added (or after it was removed) leaves no selection.
    if (!paymentMethodSelect.value && paymentMethodSelect.options.length) paymentMethodSelect.selectedIndex = 0;
    const selectedTicket = activeEvent && activeEvent.tickets.find((item) => item.name === ticketSelect.value);
    const isFreeTicket = Number(selectedTicket && selectedTicket.price) === 0;
    if (!isFreeTicket) {
      const selectedOption = Array.from(paymentMethodSelect.options).find((option) => option.value === paymentMethodSelect.value);
      if (selectedOption && selectedOption.disabled) {
        const fallback = ['mpesa','paypal','googlepay','applepay','nowpayments','stripe','wallet'].find((method) =>
          Array.from(paymentMethodSelect.options).some((option) => option.value === method && !option.disabled)
        );
        if (fallback) paymentMethodSelect.value = fallback;
      }
    }
    const usesWallet = !isFreeTicket && paymentMethodSelect.value === 'wallet';
    const usesStripe = !isFreeTicket && paymentMethodSelect.value === 'stripe';
    const usesNowpayments = !isFreeTicket && paymentMethodSelect.value === 'nowpayments';
    const usesPaypal = !isFreeTicket && paymentMethodSelect.value === 'paypal';
    const usesGooglePay = !isFreeTicket && paymentMethodSelect.value === 'googlepay';
    const usesApplePay = !isFreeTicket && paymentMethodSelect.value === 'applepay';
    const paymentMethodLabel = document.getElementById('ticketPaymentMethodLabel');
    if (paymentMethodLabel) paymentMethodLabel.hidden = isFreeTicket;
    paymentMethodSelect.hidden = isFreeTicket;
    paymentMethodSelect.disabled = isFreeTicket;
    buyerPhoneInput.required = isFreeTicket || (!usesWallet && !usesNowpayments && !usesPaypal && !usesGooglePay && !usesApplePay);
    buyerPhoneInput.disabled = !isFreeTicket && (usesWallet || usesNowpayments || usesPaypal || usesGooglePay || usesApplePay);
    const buyerPhoneLabel = document.querySelector('label[for="buyerPhone"]');
    if (buyerPhoneLabel) buyerPhoneLabel.hidden = usesPaypal || usesGooglePay || usesApplePay;
    if (buyerPhoneLabel) buyerPhoneLabel.firstChild.textContent = usesWallet
      ? 'M-Pesa number (not needed for wallet)'
      : isFreeTicket ? 'WhatsApp number'
        : usesPaypal ? 'Phone number' : usesStripe ? 'Contact phone number' : usesNowpayments ? 'WhatsApp number (not needed for crypto)' : 'WhatsApp number';
    ticketPaymentNote.textContent = isFreeTicket
      ? 'No payment is required. Your confirmed ticket will be emailed to your account; use the WhatsApp button after registration to send a copy.'
      : usesWallet
      ? 'Your verified wallet balance will be charged immediately. Tickets are issued as soon as payment succeeds.'
      : usesStripe
        ? 'Continue to Stripe Checkout to pay by card. Your ticket is issued after Stripe confirms payment.'
        : usesNowpayments
          ? 'Continue to NOWPayments to choose a supported cryptocurrency. Your ticket is issued only after payment is confirmed.'
          : usesPaypal
            ? 'Continue to PayPal to pay securely. Your ticket is issued after PayPal confirms payment.'
            : usesGooglePay
              ? 'Authorize payment securely with Google Pay. Your ticket is issued after Braintree confirms the charge.'
            : usesApplePay
              ? 'Authorize payment securely with Apple Pay. Your ticket is issued after Braintree confirms the charge.'
          : 'You will receive an M-Pesa payment prompt. Your ticket is issued only after payment is confirmed.';
    const paymentLabel = usesWallet ? 'Valor Wallet' : usesStripe ? 'Stripe Checkout' : usesNowpayments ? 'NOWPayments' : usesPaypal ? 'PayPal' : usesGooglePay ? 'Google Pay' : usesApplePay ? 'Apple Pay' : 'M-Pesa';
    if (cryptoPriceEstimate) {
      const ticket = activeEvent?.tickets.find((item) => item.name === ticketSelect.value);
      const quantity = Number(ticketForm.elements.quantity.value) || 1;
      const kesTotal = Number(ticket?.price) * quantity;
      cryptoPriceEstimate.hidden = !usesNowpayments;
      cryptoPriceEstimate.textContent = usesNowpayments && nowpaymentsKesPerUsd && Number.isFinite(kesTotal)
        ? `Estimated total: $${(kesTotal / nowpaymentsKesPerUsd).toFixed(2)} USD. The final crypto amount is set by NOWPayments.`
        : 'The final USD estimate will be shown at checkout.';
    }
    if (googlePayPriceEstimate) {
      const ticket = activeEvent?.tickets.find((item) => item.name === ticketSelect.value);
      const quantity = Number(ticketForm.elements.quantity.value) || 1;
      const kesTotal = Number(ticket?.price) * quantity;
      const amountUsd = Math.round((kesTotal / googlePayKesPerUsd) * 100) / 100;
      googlePayPriceEstimate.hidden = !usesGooglePay || !Number.isFinite(amountUsd) ||
        !Number.isFinite(googlePayKesPerUsd) || googlePayKesPerUsd <= 0 || amountUsd <= 0;
      googlePayPriceEstimate.textContent = googlePayPriceEstimate.hidden
        ? ''
        : `Google Pay total: USD ${amountUsd.toFixed(2)} (KES ${kesTotal.toLocaleString('en-KE')} at 1 USD = KES ${googlePayKesPerUsd.toLocaleString('en-KE')}).`;
    }
    if (applePayPriceEstimate) {
      const ticket = activeEvent?.tickets.find((item) => item.name === ticketSelect.value);
      const quantity = Number(ticketForm.elements.quantity.value) || 1;
      const kesTotal = Number(ticket?.price) * quantity;
      const amountUsd = Math.round((kesTotal / applePayKesPerUsd) * 100) / 100;
      applePayPriceEstimate.hidden = !usesApplePay || !Number.isFinite(amountUsd) ||
        !Number.isFinite(applePayKesPerUsd) || applePayKesPerUsd <= 0 || amountUsd <= 0;
      applePayPriceEstimate.textContent = applePayPriceEstimate.hidden
        ? ''
        : `Apple Pay total: USD ${amountUsd.toFixed(2)} (KES ${kesTotal.toLocaleString('en-KE')} at 1 USD = KES ${applePayKesPerUsd.toLocaleString('en-KE')}).`;
    }
    const submitButton = ticketForm.querySelector('[type=submit]');
    if (isFreeTicket) submitButton.textContent = 'Get free ticket';
    else submitButton.innerHTML = usesPaypal
      ? 'Continue to PayPal <span aria-hidden="true">→</span>'
      : `Pay with ${paymentLabel} <span aria-hidden="true">→</span>`;
    if (googlePayButtonContainer) {
      googlePayButtonContainer.hidden = !usesGooglePay || !googlePayReady;
    }
    if (applePayButtonContainer) {
      applePayButtonContainer.hidden = !usesApplePay || !applePayReady;
    }
    if (googlePayStatus && !usesGooglePay) googlePayStatus.hidden = true;
    if (applePayStatus && !usesApplePay) applePayStatus.hidden = true;
    if (usesGooglePay) {
      const accountToken = window.valorAccountToken();
      if (!accountToken) {
        submitButton.hidden = false;
        if (googlePayStatus && googlePayCheckoutEnabled) {
          googlePayStatus.textContent = 'Sign in to prepare Google Pay checkout.';
          googlePayStatus.hidden = false;
        }
      } else if (googlePayReady) {
        submitButton.hidden = true;
        if (googlePayStatus) googlePayStatus.hidden = true;
      } else {
        submitButton.hidden = true;
        prepareGooglePay();
      }
    } else {
      submitButton.hidden = false;
    }
    if (usesApplePay) {
      const accountToken = window.valorAccountToken();
      if (!accountToken) {
        submitButton.hidden = false;
        if (applePayStatus && applePayCheckoutEnabled) {
          applePayStatus.textContent = 'Sign in to prepare Apple Pay checkout.';
          applePayStatus.hidden = false;
        }
      } else if (applePayReady) {
        submitButton.hidden = true;
        if (applePayStatus) applePayStatus.hidden = true;
      } else {
        submitButton.hidden = true;
        prepareApplePay();
      }
    }
  }
  const prepareGooglePay = () => {
    const accountToken = window.valorAccountToken();
    if (!googlePayCheckoutEnabled || !accountToken || googlePayReady || googlePayPreparation) return;
    googlePayStatus.textContent = 'Preparing Google Pay…';
    googlePayStatus.hidden = false;
    googlePayPreparation = window.valorGooglePay.prepare({
      api: window.valorEventsApi,
      accountToken
    }).then(() => {
      googlePayReady = true;
      if (paymentMethodSelect.value === 'googlepay') {
        window.valorGooglePay.mountButton(googlePayButtonContainer, submitGooglePayTicket);
        googlePayButtonContainer.hidden = false;
        googlePayStatus.hidden = true;
        ticketForm.querySelector('[type=submit]').hidden = true;
      }
    }).catch((error) => {
      paymentMethodSelect.querySelector('option[value="googlepay"]')?.remove();
      const fallback = ['mpesa','paypal','applepay','nowpayments','stripe','wallet'].find((method) =>
        Array.from(paymentMethodSelect.options).some((entry) => entry.value === method && !entry.disabled)
      );
      if (fallback) paymentMethodSelect.value = fallback;
      updateTicketPaymentMethod();
      googlePayStatus.textContent = error.message;
      googlePayStatus.hidden = false;
    }).finally(() => { googlePayPreparation = null; });
  };
  const prepareApplePay = () => {
    const accountToken = window.valorAccountToken();
    if (!applePayCheckoutEnabled || !accountToken || applePayReady || applePayPreparation) return;
    applePayStatus.textContent = 'Preparing Apple Pay…';
    applePayStatus.hidden = false;
    applePayPreparation = window.valorApplePay.prepare({
      api: window.valorEventsApi,
      accountToken
    }).then(() => {
      applePayReady = true;
      if (paymentMethodSelect.value === 'applepay') {
        window.valorApplePay.mountButton(applePayButtonContainer, submitApplePayTicket);
        applePayButtonContainer.hidden = false;
        applePayStatus.hidden = true;
        ticketForm.querySelector('[type=submit]').hidden = true;
      }
    }).catch((error) => {
      paymentMethodSelect.querySelector('option[value="applepay"]')?.remove();
      const fallback = ['mpesa','paypal','googlepay','nowpayments','stripe','wallet'].find((method) =>
        Array.from(paymentMethodSelect.options).some((entry) => entry.value === method && !entry.disabled)
      );
      if (fallback) paymentMethodSelect.value = fallback;
      updateTicketPaymentMethod();
      applePayStatus.textContent = error.message;
      applePayStatus.hidden = false;
    }).finally(() => { applePayPreparation = null; });
  };
  const submitGooglePayTicket = async () => {
    if (googlePaySubmitting || !ticketForm.reportValidity()) return;
    if (!activeEvent) return;
    const accountToken = window.valorAccountToken();
    if (!accountToken) {
      showAccountSignIn(document.getElementById('ticketFeedback'));
      return;
    }
    const data = new FormData(ticketForm);
    const ticket = activeEvent.tickets.find((item) => item.name === data.get('ticketType'));
    const quantity = Number(data.get('quantity'));
    if (!ticket || Number(ticket.price) <= 0 ||
        !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10) {
      showError(document.getElementById('ticketFeedback'), 'Choose a valid paid ticket and quantity.');
      return;
    }
    const totalKes = Number(ticket.price) * quantity;
    const amountUsd = Math.round((totalKes / googlePayKesPerUsd) * 100) / 100;
    if (!Number.isFinite(amountUsd) || amountUsd < 0.01) {
      showError(document.getElementById('ticketFeedback'), 'This ticket total is below the minimum Google Pay amount.');
      return;
    }
    googlePaySubmitting = true;
    googlePayStatus.textContent = 'Opening Google Pay…';
    googlePayStatus.hidden = false;
    let order = null;
    try {
      const payment = await window.valorGooglePay.requestPayment({
        amountUsd,
        merchantName: 'Valor Africa Events'
      });
      await window.valorAffiliateReferralReady;
      order = await window.valorEventsApi('/api/orders/tickets', {
        method: 'POST',
        headers: { Authorization: `Bearer ${accountToken}` },
        body: JSON.stringify({
          eventId: activeEvent.id,
          ticketType: ticket.name,
          quantity,
          buyerName: data.get('name'),
          phone: '',
          paymentMethod: 'googlepay',
          googlePayQuotedAmountUsd: amountUsd,
          affiliateReferralToken: window.valorAffiliateReferralToken()
        })
      });
      window.sessionStorage.setItem(`valor-order-${order.orderId}`, order.accessToken);
      await window.valorEventsApi(`/api/orders/${encodeURIComponent(order.orderId)}/googlepay-capture`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accountToken}`,
          'X-Order-Access': order.accessToken
        },
        body: JSON.stringify(payment)
      });
      window.location.assign(`order.html?orderId=${encodeURIComponent(order.orderId)}`);
    } catch (error) {
      if (order) {
        window.sessionStorage.setItem(`valor-order-${order.orderId}`, order.accessToken);
        window.location.assign(`order.html?orderId=${encodeURIComponent(order.orderId)}`);
        return;
      }
      if (/session has expired|sign in to your valor africa account/i.test(error.message)) {
        window.valorClearAccountToken();
        showAccountSignIn(document.getElementById('ticketFeedback'));
      } else {
        showError(document.getElementById('ticketFeedback'), error.message);
      }
      googlePayStatus.hidden = true;
    } finally {
      googlePaySubmitting = false;
    }
  };
  const submitApplePayTicket = async () => {
    if (applePaySubmitting || !ticketForm.reportValidity()) return;
    if (!activeEvent) return;
    const accountToken = window.valorAccountToken();
    if (!accountToken) {
      showAccountSignIn(document.getElementById('ticketFeedback'));
      return;
    }
    const data = new FormData(ticketForm);
    const ticket = activeEvent.tickets.find((item) => item.name === data.get('ticketType'));
    const quantity = Number(data.get('quantity'));
    if (!ticket || Number(ticket.price) <= 0 ||
        !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10) {
      showError(document.getElementById('ticketFeedback'), 'Choose a valid paid ticket and quantity.');
      return;
    }
    const totalKes = Number(ticket.price) * quantity;
    const amountUsd = Math.round((totalKes / applePayKesPerUsd) * 100) / 100;
    if (!Number.isFinite(amountUsd) || amountUsd < 0.01) {
      showError(document.getElementById('ticketFeedback'), 'This ticket total is below the minimum Apple Pay amount.');
      return;
    }
    applePaySubmitting = true;
    applePayStatus.textContent = 'Opening Apple Pay…';
    applePayStatus.hidden = false;
    let order = null;
    try {
      await window.valorApplePay.authorizePayment({
        amountUsd,
        merchantName: 'Valor Africa Events',
        onAuthorized: async (payment) => {
          await window.valorAffiliateReferralReady;
          order = await window.valorEventsApi('/api/orders/tickets', {
            method: 'POST',
            headers: { Authorization: `Bearer ${accountToken}` },
            body: JSON.stringify({
              eventId: activeEvent.id,
              ticketType: ticket.name,
              quantity,
              buyerName: data.get('name'),
              phone: '',
              paymentMethod: 'applepay',
              applePayQuotedAmountUsd: amountUsd,
              affiliateReferralToken: window.valorAffiliateReferralToken()
            })
          });
          window.sessionStorage.setItem(`valor-order-${order.orderId}`, order.accessToken);
          return window.valorEventsApi(`/api/orders/${encodeURIComponent(order.orderId)}/applepay-capture`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accountToken}`,
              'X-Order-Access': order.accessToken
            },
            body: JSON.stringify(payment)
          });
        }
      });
      if (!order) throw new Error('Apple Pay did not create a ticket order.');
      window.location.assign(`order.html?orderId=${encodeURIComponent(order.orderId)}`);
    } catch (error) {
      if (order) {
        window.sessionStorage.setItem(`valor-order-${order.orderId}`, order.accessToken);
        window.location.assign(`order.html?orderId=${encodeURIComponent(order.orderId)}`);
        return;
      }
      if (/session has expired|sign in to your valor africa account/i.test(error.message)) {
        window.valorClearAccountToken();
        showAccountSignIn(document.getElementById('ticketFeedback'));
      } else {
        showError(document.getElementById('ticketFeedback'), error.message);
      }
      applePayStatus.hidden = true;
    } finally {
      applePaySubmitting = false;
    }
  };
  if (paymentMethodSelect && buyerPhoneInput && ticketPaymentNote && ticketForm) {
    paymentMethodSelect.addEventListener('change', updateTicketPaymentMethod);
    ticketSelect.addEventListener('change', updateTicketPaymentMethod);
    ticketForm.elements.quantity.addEventListener('input', updateTicketPaymentMethod);
  }
  let activeEvent = null;
  function openTicketDialog(eventId, draft = null, fallbackEvent = null) {
    if (!ticketDialog || !ticketSelect || !ticketForm) {
      console.error('Ticket dialog is not available on this page.');
      return;
    }
    activeEvent = events.find((item) => item.id === eventId)
      || (fallbackEvent?.id === eventId ? fallbackEvent : null);
    if (!activeEvent) return;
    window.valorTrack?.('checkout_start', { eventId: activeEvent.id });
    document.getElementById('ticketEventName').textContent = `${activeEvent.title} · ${locationLine(activeEvent)}`;
    const availableTickets = activeEvent.tickets.filter((ticket) =>
      !ticket.regularPrice || !ticket.saleEnds || new Date(ticket.saleEnds).getTime() > Date.now()
    );
    ticketSelect.replaceChildren(...availableTickets.map((ticket) => {
      const option = document.createElement('option');
      option.value = ticket.name;
      option.textContent = `${ticket.name} — ${formatMoney(ticket.price, ticket.currency)}${ticket.admits > 1 ? ` (admits ${ticket.admits})` : ''}`;
      return option;
    }));
    const ticketSubmit = ticketForm.querySelector('[type=submit]');
    const ticketFeedback = document.getElementById('ticketFeedback');
    ticketSubmit.disabled = availableTickets.length === 0;
    ticketFeedback.textContent = availableTickets.length ? '' : 'Ticket sales are not available right now.';
    ticketFeedback.classList.toggle('error', availableTickets.length === 0);
    updateTicketPaymentMethod(); // make sure every configured method is in the list first
    paymentMethodSelect.value = mpesaCheckoutEnabled
      ? 'mpesa'
      : paypalCheckoutEnabled ? 'paypal'
        : googlePayCheckoutEnabled ? 'googlepay'
          : applePayCheckoutEnabled ? 'applepay'
            : nowpaymentsCheckoutEnabled ? 'nowpayments'
            : stripeCheckoutEnabled ? 'stripe' : 'wallet';
    if (draft) {
      if (availableTickets.some((ticket) => ticket.name === draft.ticketType)) ticketSelect.value = draft.ticketType;
      ticketForm.elements.quantity.value = String(Math.min(10, Math.max(1, Number(draft.quantity) || 1)));
      ticketForm.elements.name.value = typeof draft.name === 'string' ? draft.name : '';
      const paymentOption = Array.from(paymentMethodSelect.options).find((option) =>
        option.value === draft.paymentMethod && !option.disabled
      );
      if (paymentOption) paymentMethodSelect.value = paymentOption.value;
      ticketForm.elements.phone.value = typeof draft.phone === 'string' ? draft.phone : '';
    }
    updateTicketPaymentMethod();
    if (draft) {
      ticketFeedback.textContent = 'You’re signed in. Review your ticket details and continue to payment.';
      ticketFeedback.classList.remove('error');
    }
    if (!ticketDialog.open) ticketDialog.showModal();
  }

  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest('[data-buy-event], [data-get-tickets], .get-tickets-btn');
    if (!button) return;
    event.preventDefault();
    const eventId = button.dataset.eventId || button.dataset.buyEvent;
    const billboardEvent = adEvents.find((item) => item.id === eventId && Array.isArray(item.tickets));
    openTicketDialog(eventId, null, billboardEvent);
  });

  if (ticketForm) {
    ticketForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!activeEvent) return;
      const data = new FormData(ticketForm);
      const ticket = activeEvent.tickets.find((item) => item.name === data.get('ticketType'));
      if (!ticket) return;
      const ticketFeedback = document.getElementById('ticketFeedback');
      const submitButton = ticketForm.querySelector('[type=submit]');
      const isFreeTicket = Number(ticket.price) === 0;
      const paymentMethod = isFreeTicket ? 'mpesa' : data.get('paymentMethod');
      const accountToken = window.valorAccountToken();
      if (!accountToken) {
        showAccountSignIn(ticketFeedback);
        return;
      }
      if (!isFreeTicket && paymentMethod === 'googlepay') {
        ticketFeedback.textContent = 'Use the Google Pay button to authorize this payment.';
        ticketFeedback.classList.add('error');
        return;
      }
      if (!isFreeTicket && paymentMethod === 'applepay') {
        ticketFeedback.textContent = 'Use the Apple Pay button to authorize this payment.';
        ticketFeedback.classList.add('error');
        return;
      }
      if (!isFreeTicket && paymentMethod === 'mpesa' && !mpesaCheckoutEnabled) {
        ticketFeedback.textContent = apiBase
          ? 'M-Pesa checkout is not available right now. Choose another available payment method or try again later.'
          : 'Secure ticket checkout is not connected on this preview website yet.';
        ticketFeedback.classList.add('error');
        return;
      }
      if (!isFreeTicket && paymentMethod === 'stripe' && !stripeCheckoutEnabled) {
        ticketFeedback.textContent = 'Stripe Checkout is not configured yet. Choose another available payment method instead.';
        ticketFeedback.classList.add('error');
        return;
      }
      if (!isFreeTicket && paymentMethod === 'nowpayments' && !nowpaymentsCheckoutEnabled) {
        ticketFeedback.textContent = 'NOWPayments is not configured yet. Choose another available payment method instead.';
        ticketFeedback.classList.add('error');
        return;
      }
      if (!isFreeTicket && paymentMethod === 'paypal' && !paypalCheckoutEnabled) {
        ticketFeedback.textContent = 'PayPal is not configured yet. Choose another available payment method instead.';
        ticketFeedback.classList.add('error');
        return;
      }
      window.valorTrack?.('checkout_submit', { eventId: activeEvent.id, value: isFreeTicket ? 'free' : paymentMethod });
      submitButton.disabled = true;
      ticketFeedback.classList.remove('error');
      ticketFeedback.textContent = Number(ticket.price) === 0
        ? 'Confirming your free registration…'
        : paymentMethod === 'wallet'
          ? 'Paying with your Valor Wallet…'
          : paymentMethod === 'stripe'
            ? 'Starting Stripe Checkout…'
            : paymentMethod === 'nowpayments' ? 'Starting NOWPayments checkout…'
              : paymentMethod === 'paypal' ? 'Redirecting to PayPal…'
                : paymentMethod === 'googlepay' ? 'Preparing Google Pay…'
                  : paymentMethod === 'applepay' ? 'Preparing Apple Pay…' : 'Sending an M-Pesa payment prompt…';
      try {
        await window.valorAffiliateReferralReady;
        const order = await window.valorEventsApi('/api/orders/tickets', {
          method: 'POST',
          headers: { Authorization: `Bearer ${accountToken}` },
          body: JSON.stringify({
            eventId: activeEvent.id,
            ticketType: ticket.name,
            quantity: Number(data.get('quantity')),
            buyerName: data.get('name'),
            phone: data.get('phone'),
            paymentMethod,
            affiliateReferralToken: window.valorAffiliateReferralToken()
          })
        });
        if (order.checkoutUrl) {
          window.sessionStorage.setItem(`valor-order-${order.orderId}`, order.accessToken);
          window.location.assign(order.checkoutUrl);
          return;
        }
        window.sessionStorage.setItem(`valor-order-${order.orderId}`, order.accessToken);
        window.location.assign(`order.html?orderId=${encodeURIComponent(order.orderId)}`);
      } catch (error) {
        if (/session has expired|sign in to your valor africa account/i.test(error.message)) {
          window.valorClearAccountToken();
          showAccountSignIn(ticketFeedback);
          return;
        }
        ticketFeedback.textContent = error.message;
        ticketFeedback.classList.add('error');
        submitButton.disabled = false;
      }
    });
  }

  const savedTicketDraft = window.sessionStorage.getItem(ticketDraftKey);
  if (savedTicketDraft) {
    window.sessionStorage.removeItem(ticketDraftKey);
    try {
      const draft = JSON.parse(savedTicketDraft);
      if (draft && typeof draft.eventId === 'string') openTicketDialog(draft.eventId, draft);
    } catch (error) {
      console.error('Could not restore the saved ticket form.', error);
    }
  }

  document.querySelectorAll('[data-countdown-to]').forEach((element) => {
    const updateCountdown = () => {
      const target = element.dataset.countdownTo;
      if (!target) return;
      const isBird = element.classList.contains('bird-countdown');
      element.textContent = isBird
        ? `⚡ Early bird ends ${countdown(target, '').trim()}`
        : countdown(target, '◷ Starts');
    };
    updateCountdown();
    window.setInterval(updateCountdown, 60000);
  });

  const hostForm = document.getElementById('hostEventForm');
  if (hostForm) {
    const storageKey = 'valor-event-drafts-v1';
    // "More ticket types" (Adult, Kids, Group of 5…). Rows are mirrored into the hidden
    // #ticketTypesJson input so local drafts save and restore them like any other field.
    const extraTicketList = document.getElementById('extraTicketTypes');
    const extraTicketJson = document.getElementById('ticketTypesJson');
    const readExtraTicketTypes = () => Array.from(extraTicketList ? extraTicketList.querySelectorAll('.extra-ticket-row') : [])
      .map((row) => ({
        name: row.querySelector('[data-field="name"]').value.trim(),
        price: row.querySelector('[data-field="price"]').value.trim(),
        admits: row.querySelector('[data-field="admits"]').value.trim() || '1'
      }))
      .filter((type) => type.name || type.price)
      // Price stays as typed: a blank price is rejected by the server instead of becoming free.
      .map((type) => ({ name: type.name, price: type.price === '' ? '' : Number(type.price), admits: Number(type.admits) }));
    const syncExtraTicketTypes = () => {
      if (extraTicketJson) extraTicketJson.value = JSON.stringify(readExtraTicketTypes());
    };
    const addExtraTicketRow = (type = {}) => {
      if (!extraTicketList || extraTicketList.children.length >= 10) return null;
      const row = document.createElement('div');
      row.className = 'extra-ticket-row';
      const field = (label, key, attributes) => {
        const wrapper = document.createElement('label');
        wrapper.className = 'extra-ticket-field';
        const caption = document.createElement('span');
        caption.textContent = label;
        const input = document.createElement('input');
        input.dataset.field = key;
        Object.entries(attributes).forEach(([name, value]) => input.setAttribute(name, value));
        input.addEventListener('input', syncExtraTicketTypes);
        wrapper.append(caption, input);
        return wrapper;
      };
      const name = field('Ticket name', 'name', { type: 'text', maxlength: '40', placeholder: 'e.g. Kids' });
      const price = field('Price (KES)', 'price', { type: 'number', min: '0', step: '1', placeholder: '0 for free' });
      const admits = field('People admitted', 'admits', { type: 'number', min: '1', max: '20', step: '1' });
      name.querySelector('input').value = type.name || '';
      price.querySelector('input').value = type.price === undefined || type.price === '' ? '' : String(type.price);
      admits.querySelector('input').value = String(type.admits || 1);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'extra-ticket-remove';
      remove.setAttribute('aria-label', 'Remove this ticket type');
      remove.textContent = '×';
      remove.addEventListener('click', () => { row.remove(); syncExtraTicketTypes(); });
      row.append(name, price, admits, remove);
      extraTicketList.appendChild(row);
      syncExtraTicketTypes();
      return row;
    };
    const setExtraTicketTypes = (types) => {
      if (!extraTicketList) return;
      extraTicketList.replaceChildren();
      (Array.isArray(types) ? types : []).forEach((type) => addExtraTicketRow(type));
      syncExtraTicketTypes();
    };
    const restoreExtraTicketTypesFromField = () => {
      try {
        setExtraTicketTypes(JSON.parse(extraTicketJson ? extraTicketJson.value || '[]' : '[]'));
      } catch (error) {
        setExtraTicketTypes([]);
      }
    };
    document.getElementById('addTicketType')?.addEventListener('click', () => {
      addExtraTicketRow()?.querySelector('input')?.focus();
    });
    document.querySelectorAll('[data-ticket-preset]').forEach((button) => {
      button.addEventListener('click', () => {
        const [presetName, presetAdmits] = button.dataset.ticketPreset.split('|');
        const row = addExtraTicketRow({ name: presetName, admits: Number(presetAdmits) });
        row?.querySelector('[data-field="price"]')?.focus();
      });
    });
    const feedback = document.getElementById('draftFeedback');
    const draftList = document.getElementById('draftList');
    const imageInput = document.getElementById('eventImages');
    const imageNames = document.getElementById('imageNames');
    const serviceNotice = document.getElementById('hostServiceNotice');
    const titleInput = document.getElementById('eventTitle');
    const slugInput = document.getElementById('eventSlug');
    const startsInput = document.getElementById('eventStarts');
    const endsInput = document.getElementById('eventEnds');
    const categoryInput = document.getElementById('eventCategory');
    const eventTimezoneInput = document.getElementById('eventTimezone');
    const movieListingFields = document.getElementById('movieListingFields');
    const movieShowtimesList = document.getElementById('movieShowtimesList');
    const addMovieShowtimeButton = document.getElementById('addMovieShowtime');
    const movieShowtimesTimezone = document.getElementById('movieShowtimesTimezone');
    const movieShowtimesStatus = document.getElementById('movieShowtimesStatus');
    const movieRuntimeInput = document.getElementById('movieRuntime');
    const eventStartField = startsInput.closest('.form-field');
    const eventEndField = endsInput.closest('.form-field');
    const earlyBirdPriceInput = document.getElementById('earlyBirdPrice');
    const earlyBirdEndsInput = document.getElementById('earlyBirdEnds');
    const regularTicketPriceInput = document.getElementById('ticketPrice');
    const freeRegularTicketToggle = document.getElementById('freeRegularTicket');
    const regularTicketPriceField = document.getElementById('regularTicketPriceField');
    const freeTicketPriceDisplay = document.getElementById('freeTicketPriceDisplay');
    const ticketPriceHint = document.getElementById('ticketPriceHint');
    let lastPaidTicketPrice = '';
    const publishWithoutEarlyBirdButton = document.getElementById('publishWithoutEarlyBirdButton');
    let editingId = null;
    let editingEventId = new URLSearchParams(window.location.search).get('editEvent');
    let slugWasEdited = false;
    const saveDraftButton = hostForm.querySelector('button[type="submit"]');
    const resetDraftButton = hostForm.querySelector('button[type="reset"]');
    const existingPoster = document.getElementById('existingEventPoster');
    const publishButton = document.getElementById('publishEventButton');
    const editCurrentPosterButton = document.getElementById('editCurrentPosterButton');
    const posterEditor = document.getElementById('posterEditor');
    const posterCanvas = document.getElementById('posterPreviewCanvas');
    const posterContext = posterCanvas.getContext('2d');
    const posterAspectRatio = document.getElementById('posterAspectRatio');
    const posterFilter = document.getElementById('posterFilter');
    const posterZoom = document.getElementById('posterZoom');
    const posterZoomValue = document.getElementById('posterZoomValue');
    const posterEditorStatus = document.getElementById('posterEditorStatus');
    const resetPosterAdjustments = document.getElementById('resetPosterAdjustments');
    const downloadPosterButton = document.getElementById('downloadPoster');
    const posterFilters = {
      original: 'none',
      vibrant: 'saturate(1.2) contrast(1.08)',
      warm: 'sepia(.16) saturate(1.12)',
      monochrome: 'grayscale(1) contrast(1.06)',
      moody: 'brightness(.9) contrast(1.13) saturate(1.08)'
    };
    let posterImage = null;
    let posterObjectUrl = '';
    let posterFilename = 'event-poster.jpg';
    let posterLoadSequence = 0;
    let posterLoadPromise = Promise.resolve();
    let posterNeedsUpload = false;
    let posterIsCurrentEvent = false;
    let currentPosterUrl = '';
    let posterPositionX = 0.5;
    let posterPositionY = 0.5;
    let posterDragStart = null;

    function setPosterEditorStatus(message, isError = false) {
      posterEditorStatus.textContent = message;
      posterEditorStatus.classList.toggle('error', isError);
    }

    function markPosterEdited() {
      if (posterIsCurrentEvent) posterNeedsUpload = true;
    }

    function resetPosterControlValues() {
      posterAspectRatio.value = '4:5';
      posterFilter.value = 'original';
      posterZoom.value = '1';
      posterZoomValue.value = '100%';
      posterZoomValue.textContent = '100%';
      posterPositionX = 0.5;
      posterPositionY = 0.5;
    }

    function posterCropGeometry() {
      const [ratioWidth, ratioHeight] = posterAspectRatio.value.split(':').map(Number);
      const ratio = ratioWidth / ratioHeight;
      const imageWidth = posterImage.naturalWidth;
      const imageHeight = posterImage.naturalHeight;
      let width;
      let height;
      if (imageWidth / imageHeight > ratio) {
        height = imageHeight;
        width = height * ratio;
      } else {
        width = imageWidth;
        height = width / ratio;
      }
      const zoom = Math.max(1, Number(posterZoom.value) || 1);
      width /= zoom;
      height /= zoom;
      return {
        width,
        height,
        maxX: Math.max(0, imageWidth - width),
        maxY: Math.max(0, imageHeight - height)
      };
    }

    function renderPosterPreview() {
      if (!posterImage || !posterContext) return;
      const [ratioWidth, ratioHeight] = posterAspectRatio.value.split(':').map(Number);
      const width = 1200;
      const height = Math.round(width * ratioHeight / ratioWidth);
      const crop = posterCropGeometry();
      posterCanvas.width = width;
      posterCanvas.height = height;
      posterContext.clearRect(0, 0, width, height);
      posterContext.fillStyle = '#fff';
      posterContext.fillRect(0, 0, width, height);
      posterContext.filter = posterFilters[posterFilter.value] || 'none';
      posterContext.drawImage(
        posterImage,
        crop.maxX * posterPositionX,
        crop.maxY * posterPositionY,
        crop.width,
        crop.height,
        0,
        0,
        width,
        height
      );
      posterContext.filter = 'none';
    }

    function releasePosterObjectUrl() {
      if (!posterObjectUrl) return;
      URL.revokeObjectURL(posterObjectUrl);
      posterObjectUrl = '';
    }

    function loadPosterImage(source, filename, crossOrigin = false) {
      const loadSequence = ++posterLoadSequence;
      const image = new Image();
      if (crossOrigin) image.crossOrigin = 'anonymous';
      posterImage = null;
      posterEditor.hidden = true;
      setPosterEditorStatus('Loading poster preview…');
      posterLoadPromise = new Promise((resolve, reject) => {
        image.onload = () => {
          if (loadSequence !== posterLoadSequence) {
            resolve();
            return;
          }
          posterImage = image;
          posterFilename = filename;
          resetPosterControlValues();
          posterEditor.hidden = false;
          renderPosterPreview();
          setPosterEditorStatus(posterIsCurrentEvent
            ? 'Adjustments replace the current poster when you save. If you leave it unchanged, the current poster stays.'
            : 'Drag to position the crop. Your edits are used when you publish or update this event.');
          resolve();
        };
        image.onerror = () => {
          if (loadSequence !== posterLoadSequence) {
            resolve();
            return;
          }
          const error = new Error('Could not load this poster. Choose a JPEG, PNG, GIF, or WebP image and try again.');
          setPosterEditorStatus(error.message, true);
          reject(error);
        };
        image.src = source;
      }).catch((error) => {
        if (loadSequence === posterLoadSequence) setPosterEditorStatus(error.message, true);
      });
      return posterLoadPromise;
    }

    function handlePosterFileSelection() {
      const file = imageInput.files && imageInput.files[0];
      if (!file) return;
      const supportedTypes = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
      const extensionIsSupported = /\.(jpe?g|png|gif|webp)$/i.test(file.name);
      if (file.size > 10 * 1024 * 1024) {
        imageInput.value = '';
        imageNames.textContent = 'Choose an image smaller than 10 MB.';
        setPosterEditorStatus('This image is larger than 10 MB. Choose a smaller poster.', true);
        imageInput.focus();
        return;
      }
      if ((file.type && !supportedTypes.has(file.type.toLowerCase())) || (!file.type && !extensionIsSupported)) {
        imageInput.value = '';
        imageNames.textContent = 'Choose a JPEG, PNG, GIF, or WebP image.';
        setPosterEditorStatus('This image format is not supported. Choose a JPEG, PNG, GIF, or WebP poster.', true);
        imageInput.focus();
        return;
      }
      releasePosterObjectUrl();
      posterObjectUrl = URL.createObjectURL(file);
      posterIsCurrentEvent = false;
      posterNeedsUpload = true;
      imageNames.textContent = file.name;
      loadPosterImage(posterObjectUrl, file.name);
    }

    function resetPosterEditor() {
      posterLoadSequence += 1;
      releasePosterObjectUrl();
      posterImage = null;
      posterNeedsUpload = false;
      posterIsCurrentEvent = false;
      currentPosterUrl = '';
      posterEditor.hidden = true;
      posterCanvas.width = 0;
      posterCanvas.height = 0;
      posterDragStart = null;
      resetPosterControlValues();
      setPosterEditorStatus('');
      imageNames.textContent = 'No image selected.';
      existingPoster.hidden = true;
      editCurrentPosterButton.hidden = true;
    }

    async function createEditedPosterFile() {
      await posterLoadPromise;
      if (!posterImage) {
        throw new Error('The poster preview is not ready. Choose or load a valid image before saving.');
      }
      renderPosterPreview();
      const blob = await new Promise((resolve, reject) => {
        posterCanvas.toBlob((result) => {
          if (result) resolve(result);
          else reject(new Error('Could not prepare this poster. Try another image or reset the crop.'));
        }, 'image/jpeg', 0.9);
      });
      const baseName = posterFilename.replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 'event-poster';
      return new File([blob], `${baseName}-poster.jpg`, { type: 'image/jpeg', lastModified: Date.now() });
    }

    [posterAspectRatio, posterFilter].forEach((control) => {
      control.addEventListener('change', () => {
        markPosterEdited();
        renderPosterPreview();
      });
    });
    posterZoom.addEventListener('input', () => {
      markPosterEdited();
      posterZoomValue.value = `${Math.round(Number(posterZoom.value) * 100)}%`;
      posterZoomValue.textContent = posterZoomValue.value;
      renderPosterPreview();
    });
    resetPosterAdjustments.addEventListener('click', () => {
      markPosterEdited();
      resetPosterControlValues();
      renderPosterPreview();
      setPosterEditorStatus('Crop and filter reset. Drag the image or choose a new filter.');
    });
    downloadPosterButton.addEventListener('click', async () => {
      downloadPosterButton.disabled = true;
      try {
        const file = await createEditedPosterFile();
        const downloadUrl = URL.createObjectURL(file);
        const link = document.createElement('a');
        link.href = downloadUrl;
        link.download = file.name;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
        setPosterEditorStatus(posterNeedsUpload
          ? 'Poster download started. This version will also be used when you publish or update the event.'
          : 'Poster download started. Adjust the current poster before saving if you want to replace it.');
      } catch (error) {
        setPosterEditorStatus(error.message, true);
      } finally {
        downloadPosterButton.disabled = false;
      }
    });
    posterCanvas.addEventListener('keydown', (event) => {
      const directions = {
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
        ArrowUp: [0, -1],
        ArrowDown: [0, 1]
      };
      const direction = directions[event.key];
      if (!posterImage || !direction) return;
      event.preventDefault();
      markPosterEdited();
      const step = event.shiftKey ? 0.1 : 0.025;
      posterPositionX = Math.max(0, Math.min(1, posterPositionX + direction[0] * step));
      posterPositionY = Math.max(0, Math.min(1, posterPositionY + direction[1] * step));
      renderPosterPreview();
      setPosterEditorStatus('Crop updated. Download the poster or publish or update the event to use this version.');
    });
    posterCanvas.addEventListener('pointerdown', (event) => {
      if (!posterImage || event.button !== 0) return;
      posterDragStart = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        positionX: posterPositionX,
        positionY: posterPositionY,
        crop: posterCropGeometry()
      };
      posterCanvas.setPointerCapture(event.pointerId);
    });
    posterCanvas.addEventListener('pointermove', (event) => {
      if (!posterDragStart || event.pointerId !== posterDragStart.pointerId) return;
      const bounds = posterCanvas.getBoundingClientRect();
      if (posterDragStart.crop.maxX > 0) {
        posterPositionX = Math.max(0, Math.min(1, posterDragStart.positionX
          - ((event.clientX - posterDragStart.x) / bounds.width) * (posterDragStart.crop.width / posterDragStart.crop.maxX)));
      }
      if (posterDragStart.crop.maxY > 0) {
        posterPositionY = Math.max(0, Math.min(1, posterDragStart.positionY
          - ((event.clientY - posterDragStart.y) / bounds.height) * (posterDragStart.crop.height / posterDragStart.crop.maxY)));
      }
      markPosterEdited();
      renderPosterPreview();
    });
    posterCanvas.addEventListener('pointerup', (event) => {
      if (!posterDragStart || event.pointerId !== posterDragStart.pointerId) return;
      posterDragStart = null;
      setPosterEditorStatus('Crop updated. Download the poster or publish or update the event to use this version.');
    });
    posterCanvas.addEventListener('pointercancel', () => { posterDragStart = null; });

    function dateTimePartsInTimezone(date, timezone) {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
      }).formatToParts(date);
      return Object.fromEntries(parts
        .filter((part) => ['year', 'month', 'day', 'hour', 'minute'].includes(part.type))
        .map((part) => [part.type, Number(part.value)]));
    }

    function localDateTime(value, timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC') {
      const parts = dateTimePartsInTimezone(new Date(value), timezone);
      const pad = (part) => String(part).padStart(2, '0');
      return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}`;
    }

    function dateTimeInTimezone(value, timezone) {
      const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
      if (!match) return new Date(NaN);
      const [year, month, day, hour, minute] = match.slice(1).map(Number);
      const wallTime = Date.UTC(year, month - 1, day, hour, minute);
      const normalized = new Date(wallTime);
      if (normalized.getUTCFullYear() !== year || normalized.getUTCMonth() !== month - 1
        || normalized.getUTCDate() !== day || normalized.getUTCHours() !== hour
        || normalized.getUTCMinutes() !== minute) return new Date(NaN);

      let timestamp = wallTime;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const parts = dateTimePartsInTimezone(new Date(timestamp), timezone);
        const representedWallTime = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
        const adjustment = wallTime - representedWallTime;
        if (adjustment === 0) return new Date(timestamp);
        timestamp += adjustment;
      }
      return new Date(NaN);
    }

    function isMovieListing() {
      return /movie|cinema|film/i.test(categoryInput.value);
    }

    function updateRegularTicketPriceMode() {
      const isFree = freeRegularTicketToggle.checked;
      regularTicketPriceField.hidden = isFree;
      freeTicketPriceDisplay.hidden = !isFree;
      regularTicketPriceInput.required = !isFree;
      regularTicketPriceInput.min = isFree ? '0' : '1';
      ticketPriceHint.textContent = isFree
        ? 'Regular tickets cost nothing. Paid VIP tickets can still be added below.'
        : 'Enter a whole-number KES price for each Regular ticket.';
    }

    updateRegularTicketPriceMode();
    freeRegularTicketToggle.addEventListener('change', () => {
      if (freeRegularTicketToggle.checked) {
        if (Number(regularTicketPriceInput.value) > 0) lastPaidTicketPrice = regularTicketPriceInput.value;
        regularTicketPriceInput.value = '0';
      } else {
        regularTicketPriceInput.value = lastPaidTicketPrice;
      }
      updateRegularTicketPriceMode();
    });
    regularTicketPriceInput.addEventListener('input', () => {
      if (!freeRegularTicketToggle.checked) lastPaidTicketPrice = regularTicketPriceInput.value;
    });

    let movieShowtimeInputId = 0;

    function movieShowtimeInputs() {
      return Array.from(movieShowtimesList.querySelectorAll('input[type="datetime-local"]'));
    }

    function updateMovieShowtimeControls() {
      const rows = Array.from(movieShowtimesList.children);
      rows.forEach((row, index) => {
        const input = row.querySelector('input');
        const label = row.querySelector('label');
        const remove = row.querySelector('button');
        label.textContent = `Screening ${index + 1}`;
        remove.disabled = rows.length === 1;
        remove.setAttribute('aria-label', `Remove screening ${index + 1}`);
      });
      addMovieShowtimeButton.disabled = rows.length >= 8;
    }

    function addMovieShowtimeRow(value = '') {
      const row = document.createElement('div');
      row.className = 'movie-showtime-row';
      const field = document.createElement('div');
      field.className = 'form-field';
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'datetime-local';
      input.id = `movieShowtime-${++movieShowtimeInputId}`;
      input.className = 'movie-showtime-time';
      input.required = true;
      input.value = value;
      input.setAttribute('aria-describedby', 'movieShowtimesHint');
      label.htmlFor = input.id;
      input.addEventListener('input', updateMovieListingFields);
      input.addEventListener('change', updateMovieListingFields);
      field.append(label, input);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'button secondary movie-showtime-remove';
      remove.textContent = 'Remove';
      remove.addEventListener('click', () => {
        if (movieShowtimeInputs().length <= 1) return;
        row.remove();
        updateMovieShowtimeControls();
        updateMovieListingFields();
      });
      row.append(field, remove);
      movieShowtimesList.appendChild(row);
      updateMovieShowtimeControls();
    }

    function setMovieShowtimeRows(values) {
      movieShowtimesList.replaceChildren();
      const showtimes = Array.isArray(values) && values.length ? values : [''];
      showtimes.forEach((value) => addMovieShowtimeRow(typeof value === 'string' ? value : ''));
      updateMovieShowtimeControls();
    }

    function parsedMovieShowtimes() {
      return movieShowtimeInputs().map((input) => ({
        input,
        value: input.value.trim(),
        date: dateTimeInTimezone(input.value, eventTimezoneInput.value)
      }));
    }

    function updateMovieListingFields() {
      const isMovie = isMovieListing();
      movieShowtimesTimezone.textContent = eventTimezoneInput.selectedOptions[0]?.textContent || eventTimezoneInput.value;
      movieListingFields.hidden = !isMovie;
      eventStartField.hidden = isMovie;
      eventEndField.hidden = isMovie;
      startsInput.required = !isMovie;
      endsInput.required = !isMovie;
      movieShowtimeInputs().forEach((input) => { input.required = isMovie; });
      if (!isMovie) return;

      if (!movieShowtimeInputs().length) addMovieShowtimeRow(startsInput.value);
      const entries = parsedMovieShowtimes();
      movieShowtimesStatus.textContent = '';
      if (entries.some(({ value, date }) => !value || !Number.isFinite(date.getTime()))) return;
      const showtimes = entries
        .sort((left, right) => left.date - right.date);
      if (!showtimes.length) return;

      const runtime = Number(movieRuntimeInput.value);
      if (!Number.isSafeInteger(runtime) || runtime < 15 || runtime > 600) return;
      startsInput.value = localDateTime(showtimes[0].date, eventTimezoneInput.value);
      endsInput.value = localDateTime(new Date(showtimes[showtimes.length - 1].date.getTime() + runtime * 60000), eventTimezoneInput.value);
    }

    addMovieShowtimeButton.addEventListener('click', () => {
      if (movieShowtimeInputs().length >= 8) return;
      addMovieShowtimeRow();
      updateMovieListingFields();
      const inputs = movieShowtimeInputs();
      inputs[inputs.length - 1]?.focus();
    });
    categoryInput.addEventListener('change', () => {
      const showtimes = movieShowtimeInputs();
      if (isMovieListing() && showtimes.length === 1 && !showtimes[0].value && startsInput.value) {
        showtimes[0].value = startsInput.value;
      }
      updateMovieListingFields();
    });
    eventTimezoneInput.addEventListener('change', updateMovieListingFields);
    movieRuntimeInput.addEventListener('input', updateMovieListingFields);
    updateMovieListingFields();

    async function loadEventForEditing() {
      if (!editingEventId) return;
      saveDraftButton.hidden = true;
      resetDraftButton.hidden = true;
      publishButton.disabled = true;
      publishButton.textContent = 'Save event changes';
      publishWithoutEarlyBirdButton.textContent = 'Save without early-bird offer';
      try {
        const accountToken = window.valorAccountToken();
        if (!accountToken) throw new Error('Sign in to your organizer account to edit this event.');
        const result = await window.valorEventsApi('/api/events/mine', {
          headers: { Authorization: `Bearer ${accountToken}` }
        });
        const event = result.events.find((entry) => entry.id === editingEventId && !entry.archived);
        if (!event) throw new Error('This event is unavailable or was removed from your account.');
        const eventTags = Array.isArray(event.tags) ? event.tags : [];
        const eventShowtimes = eventTags
          .map((tag) => typeof tag === 'string' ? tag.match(/^Showtime:\s*(.+)$/i)?.[1] : '')
          .filter((value) => value && !Number.isNaN(Date.parse(value)));
        const movieShowtimes = eventShowtimes.length
          ? eventShowtimes.map((value) => localDateTime(value, event.timezone))
          : (/movie|cinema|film/i.test(event.category) ? [localDateTime(event.startsAt, event.timezone)] : []);
        const lastShowtime = eventShowtimes.length
          ? Math.max(...eventShowtimes.map((value) => Date.parse(value)))
          : null;
        const savedRuntime = lastShowtime === null
          ? 120
          : Math.round((Date.parse(event.endsAt) - lastShowtime) / 60000);
        const values = {
          eventTitle: event.title,
          eventDescription: event.description,
          eventCategory: event.category,
          eventFormat: event.format,
          eventTimezone: event.timezone,
          eventStarts: localDateTime(event.startsAt, event.timezone),
          eventEnds: localDateTime(event.endsAt, event.timezone),
          venueName: event.venueName,
          meetingUrl: event.meetingUrl,
          eventCity: event.city,
          eventCapacity: event.capacity == null ? '' : String(event.capacity),
          ticketPrice: String(event.regularPrice),
          earlyBirdPrice: event.earlyBirdPrice == null ? '' : String(event.earlyBirdPrice),
          earlyBirdEnds: event.earlyBirdEnds ? localDateTime(event.earlyBirdEnds, event.timezone) : '',
          vipPrice: event.vipPrice == null ? '' : String(event.vipPrice),
          eventSlug: event.slug,
          campaignTags: eventTags
            .filter((tag) => !/^Showtime:\s*/i.test(tag))
            .join(', '),
          movieRuntime: String(Number.isSafeInteger(savedRuntime) && savedRuntime >= 15 && savedRuntime <= 600 ? savedRuntime : 120),
          eventPerformers: (event.performers || []).join(', '),
          organizerName: event.organizerName,
          organizerEmail: event.organizerEmail,
          organizerPhone: event.organizerPhone
        };
        Object.entries(values).forEach(([id, value]) => {
          const input = document.getElementById(id);
          if (input) input.value = value || '';
        });
        setMovieShowtimeRows(movieShowtimes);
        updateMovieListingFields();
        setExtraTicketTypes(event.ticketTypes || []);
        freeRegularTicketToggle.checked = Number(event.regularPrice) === 0;
        lastPaidTicketPrice = freeRegularTicketToggle.checked ? '' : String(event.regularPrice);
        updateRegularTicketPriceMode();
        updateMovieListingFields();
        slugWasEdited = true;
        if (event.poster) {
          imageInput.required = false;
          existingPoster.hidden = false;
          existingPoster.textContent = 'Current poster will be kept unless you choose a replacement. ';
          const link = document.createElement('a');
          link.href = new URL(event.poster, window.valorEventsApiBase).href;
          link.target = '_blank';
          link.rel = 'noopener';
          link.textContent = 'View current poster';
          existingPoster.appendChild(link);
          currentPosterUrl = link.href;
          editCurrentPosterButton.hidden = false;
        }
        feedback.textContent = 'Update the event details below, then save your changes.';
        publishButton.disabled = false;
        hostForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch (error) {
        publishButton.disabled = true;
        feedback.textContent = error.message;
        feedback.classList.add('error');
      }
    }

    loadEventForEditing();

    slugInput.addEventListener('input', () => { slugWasEdited = true; });
    titleInput.addEventListener('input', () => {
      if (slugWasEdited) return;
      slugInput.value = titleInput.value
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
    });
    startsInput.addEventListener('change', () => {
      endsInput.min = startsInput.value;
      earlyBirdEndsInput.max = startsInput.value;
    });
    const hideEarlyBirdFallback = () => {
      publishWithoutEarlyBirdButton.hidden = true;
    };
    [earlyBirdPriceInput, earlyBirdEndsInput].forEach((input) => {
      input.addEventListener('input', hideEarlyBirdFallback);
      input.addEventListener('change', hideEarlyBirdFallback);
    });
    publishWithoutEarlyBirdButton.addEventListener('click', () => {
      earlyBirdPriceInput.value = '';
      earlyBirdEndsInput.value = '';
      hideEarlyBirdFallback();
      document.getElementById('publishEventButton').click();
    });
    const updateImageNames = () => {
      const files = Array.from(imageInput.files || []);
      imageNames.textContent = files.length
        ? `${files.length} selected: ${files.map((file) => file.name).join(', ')}`
        : 'No images selected.';
    };
    imageInput.addEventListener('input', updateImageNames);
    imageInput.addEventListener('change', updateImageNames);
    imageInput.addEventListener('change', handlePosterFileSelection);
    editCurrentPosterButton.addEventListener('click', () => {
      if (!currentPosterUrl) {
        setPosterEditorStatus('The current poster is unavailable. Choose a replacement image instead.', true);
        return;
      }
      imageInput.value = '';
      releasePosterObjectUrl();
      posterIsCurrentEvent = true;
      posterNeedsUpload = false;
      imageNames.textContent = 'Current poster loaded for editing';
      loadPosterImage(currentPosterUrl, 'current-event-poster.jpg', true);
    });
    updateImageNames();

    if (serviceNotice) {
      if (!apiBase) {
        serviceNotice.textContent = 'The online event service is not connected. You can save a draft on this device or email your event to Valor Africa for manual review.';
      } else {
        window.valorEventsApi('/api/health').then((health) => {
          if (!health.ok) throw new Error('The event service did not confirm it is ready.');
          serviceNotice.textContent = 'Online event service connected. Publishing makes your event visible immediately; paid checkout depends on payment setup.';
        }).catch((error) => {
          serviceNotice.textContent = `Could not reach the online event service: ${error.message} You can save a draft on this device and try again later.`;
        });
      }
    }

    function readDrafts() {
      const raw = window.localStorage.getItem(storageKey);
      if (!raw) return [];
      const drafts = JSON.parse(raw);
      if (!Array.isArray(drafts)) throw new Error('Saved event drafts are in an unexpected format.');
      return drafts;
    }

    function renderDrafts() {
      try {
        const drafts = readDrafts();
        if (!drafts.length) {
          const empty = document.createElement('p');
          empty.className = 'draft-empty';
          empty.textContent = 'Your saved event drafts will appear here.';
          draftList.replaceChildren(empty);
          return;
        }
        draftList.replaceChildren(...drafts.map((draft) => {
          const item = document.createElement('article');
          item.className = 'draft-item';
          const title = document.createElement('strong');
          title.textContent = draft.eventTitle || 'Untitled event';
          const date = document.createElement('time');
          date.textContent = draft.eventStarts
            ? new Date(draft.eventStarts).toLocaleString()
            : 'Date not set';
          const actions = document.createElement('div');
          actions.className = 'draft-actions';
          const edit = document.createElement('button');
          edit.type = 'button';
          edit.dataset.editDraft = draft.id;
          edit.textContent = 'Edit draft';
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.dataset.deleteDraft = draft.id;
          remove.textContent = 'Delete';
          actions.append(edit, remove);
          item.append(title, date, actions);
          return item;
        }));
      } catch (error) {
        draftList.textContent = 'Could not read saved drafts. Your browser storage may be unavailable or corrupted.';
        feedback.textContent = error.message;
        feedback.classList.add('error');
      }
    }

    hostForm.addEventListener('submit', (event) => {
      event.preventDefault();
      if (editingEventId) return;
      feedback.classList.remove('error');
      const data = new FormData(hostForm);
      const draft = Object.fromEntries(data.entries());
      draft.id = editingId || (window.crypto && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
      draft.imageNames = Array.from(imageInput.files || []).map((file) => file.name);
      draft.movieShowtimes = movieShowtimeInputs().map((input) => input.value).filter(Boolean);
      draft.freeRegularTicket = freeRegularTicketToggle.checked;
      try {
        const drafts = readDrafts();
        const currentIndex = drafts.findIndex((item) => item.id === draft.id);
        if (currentIndex === -1) drafts.unshift(draft);
        else drafts[currentIndex] = draft;
        window.localStorage.setItem(storageKey, JSON.stringify(drafts));
        editingId = draft.id;
        feedback.textContent = posterNeedsUpload
          ? 'Event draft saved on this device. Local drafts do not store poster files; download this edit or choose the image again before publishing.'
          : 'Event draft saved on this device. Publish it when you are ready.';
        feedback.classList.remove('error');
        renderDrafts();
      } catch (error) {
        feedback.textContent = `Could not save this draft: ${error.message}`;
        feedback.classList.add('error');
      }
    });

    document.getElementById('publishEventButton').addEventListener('click', async (event) => {
      feedback.classList.remove('error');
      if (!hostForm.reportValidity()) return;
      const button = event.currentTarget;
      const data = new FormData(hostForm);
      const startsAt = dateTimeInTimezone(String(data.get('eventStarts') || ''), eventTimezoneInput.value);
      const endsAt = dateTimeInTimezone(String(data.get('eventEnds') || ''), eventTimezoneInput.value);
      let movieShowtimes = [];
      if (isMovieListing()) {
        movieShowtimes = parsedMovieShowtimes();
        const invalidMovieShowtime = movieShowtimes.find(({ value, date }) => !value || !Number.isFinite(date.getTime()));
        if (!movieShowtimes.length || movieShowtimes.length > 8 || invalidMovieShowtime) {
          const tooManyShowtimes = movieShowtimes.length > 8;
          movieShowtimesStatus.textContent = tooManyShowtimes
            ? 'A movie listing can have no more than 8 screenings.'
            : 'Choose a valid date and time for each screening in the selected event timezone.';
          feedback.textContent = tooManyShowtimes
            ? 'Remove screenings until no more than 8 remain.'
            : 'Choose a valid date and time for each screening.';
          feedback.classList.add('error');
          (invalidMovieShowtime || movieShowtimes[8] || movieShowtimes[0])?.input.focus();
          return;
        }
        movieShowtimes.sort((left, right) => left.date - right.date);
        const seenMovieShowtimes = new Set();
        const duplicateMovieShowtime = movieShowtimes.find(({ date }) => {
          const timestamp = date.getTime();
          if (seenMovieShowtimes.has(timestamp)) return true;
          seenMovieShowtimes.add(timestamp);
          return false;
        });
        if (duplicateMovieShowtime) {
          movieShowtimesStatus.textContent = 'Each screening needs a different date and time.';
          feedback.textContent = 'Each movie screening needs a different date and time.';
          feedback.classList.add('error');
          duplicateMovieShowtime.input.focus();
          return;
        }
        movieShowtimesStatus.textContent = '';
        const runtime = Number(data.get('movieRuntime'));
        if (!Number.isSafeInteger(runtime) || runtime < 15 || runtime > 600) {
          feedback.textContent = 'Enter a movie runtime between 15 and 600 minutes.';
          feedback.classList.add('error');
          movieRuntimeInput.focus();
          return;
        }
        const capacity = Number(data.get('eventCapacity'));
        if (capacity && (!Number.isSafeInteger(capacity) || capacity > 64)) {
          feedback.textContent = 'Movie screenings support up to 64 selectable seats per showtime.';
          feedback.classList.add('error');
          document.getElementById('eventCapacity').focus();
          return;
        }
        startsAt.setTime(movieShowtimes[0].date.getTime());
        endsAt.setTime(movieShowtimes[movieShowtimes.length - 1].date.getTime() + runtime * 60000);
        startsInput.value = localDateTime(startsAt, eventTimezoneInput.value);
        endsInput.value = localDateTime(endsAt, eventTimezoneInput.value);
      }
      const earlyBirdEnds = data.get('earlyBirdEnds')
        ? dateTimeInTimezone(String(data.get('earlyBirdEnds')), eventTimezoneInput.value)
        : null;
      if (!Number.isFinite(startsAt.getTime()) || !Number.isFinite(endsAt.getTime()) || endsAt <= startsAt) {
        feedback.textContent = 'Choose a valid end time after the event start.';
        feedback.classList.add('error');
        endsInput.focus();
        return;
      }
      const earlyBirdPrice = data.get('earlyBirdPrice');
      if (earlyBirdPrice) {
        const earlyBirdAmount = Number(earlyBirdPrice);
        const regularPrice = Number(data.get('ticketPrice'));
        if (!Number.isSafeInteger(earlyBirdAmount) || earlyBirdAmount < 0 || earlyBirdAmount >= regularPrice) {
          feedback.textContent = 'Early-bird price must be a whole KES amount below the regular ticket price.';
          feedback.classList.add('error');
          publishWithoutEarlyBirdButton.hidden = false;
          earlyBirdPriceInput.focus();
          return;
        }
        if (!earlyBirdEnds || !Number.isFinite(earlyBirdEnds.getTime()) || earlyBirdEnds <= new Date() || earlyBirdEnds >= startsAt) {
          feedback.textContent = 'Choose an early-bird end time in the future and before the event starts.';
          feedback.classList.add('error');
          publishWithoutEarlyBirdButton.hidden = false;
          earlyBirdEndsInput.focus();
          return;
        }
      } else {
        hideEarlyBirdFallback();
      }
      const submission = new FormData();
      const fields = {
        title: data.get('eventTitle'),
        description: data.get('eventDescription'),
        category: data.get('eventCategory'),
        format: data.get('eventFormat'),
        timezone: data.get('eventTimezone'),
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        venueName: data.get('venueName'),
        meetingUrl: data.get('meetingUrl'),
        city: data.get('eventCity'),
        capacity: data.get('eventCapacity'),
        regularPrice: data.get('ticketPrice'),
        earlyBirdPrice: data.get('earlyBirdPrice'),
        earlyBirdEnds: earlyBirdEnds ? earlyBirdEnds.toISOString() : '',
        vipPrice: data.get('vipPrice'),
        slug: data.get('eventSlug'),
        tags: [
          ...movieShowtimes.map(({ date }) => `Showtime: ${date.toISOString()}`),
          ...String(data.get('campaignTags') || '').split(',').map((tag) => tag.trim()).filter(Boolean)
        ].join(', '),
        performers: String(data.get('eventPerformers') || '').trim(),
        ticketTypes: JSON.stringify(readExtraTicketTypes()),
        organizerName: data.get('organizerName'),
        organizerEmail: data.get('organizerEmail'),
        organizerPhone: data.get('organizerPhone')
      };
      if (!apiBase && editingEventId) {
        feedback.textContent = 'The online event service is not connected. Event changes cannot be saved right now.';
        feedback.classList.add('error');
        return;
      }
      if (!apiBase) {
        const subject = `Event submission: ${fields.title}`;
        const body = [
          'Please review this event for listing on Valor Africa.',
          '',
          `Event: ${fields.title}`,
          `Category: ${fields.category}`,
          `Format: ${fields.format}`,
          `Starts: ${startsAt.toLocaleString()}`,
          `Ends: ${endsAt.toLocaleString()}`,
          `Timezone: ${fields.timezone}`,
          `Venue: ${fields.venueName || 'Not provided'}`,
          `City: ${fields.city}`,
          `Capacity: ${fields.capacity || 'Not specified'}`,
          `Regular ticket price: ${Number(fields.regularPrice) === 0 ? 'Free' : `KES ${fields.regularPrice}`}`,
          `Early-bird ticket price: ${fields.earlyBirdPrice || 'Not offered'}`,
          `VIP ticket price: ${fields.vipPrice || 'Not offered'}`,
          `Performers / speakers: ${fields.performers || 'Not provided'}`,
          `Organizer: ${fields.organizerName}`,
          `Organizer email: ${fields.organizerEmail}`,
          `Organizer phone: ${fields.organizerPhone}`,
          '',
          'Description:',
          String(fields.description || '').slice(0, 1500),
          '',
          'Please attach the event poster to this email before sending.'
        ].join('\n');
        const mailto = `mailto:hello@valorafrica.co.ke?${new URLSearchParams({ subject, body })}`;
        const emailLink = document.createElement('a');
        emailLink.href = mailto;
        emailLink.textContent = 'Open email if your mail app did not open';
        emailLink.style.display = 'inline-block';
        emailLink.style.marginTop = '8px';
        feedback.replaceChildren(
          document.createTextNode('Your email app should open with the event details. Attach the event poster and send the email; Valor Africa will review it manually. '),
          emailLink
        );
        feedback.classList.remove('error');
        window.location.href = mailto;
        return;
      }
      Object.entries(fields).forEach(([key, value]) => submission.append(key, value == null ? '' : String(value)));
      button.disabled = true;
      feedback.textContent = editingEventId ? 'Saving your event changes…' : 'Submitting your event…';
      try {
        if (posterNeedsUpload) submission.append('eventImage', await createEditedPosterFile());
        const headers = {};
        const accountToken = window.valorAccountToken();
        if (accountToken) headers.Authorization = `Bearer ${accountToken}`;
        const result = await window.valorEventsApi(
          editingEventId ? `/api/events/mine/${encodeURIComponent(editingEventId)}` : '/api/events/submissions',
          { method: editingEventId ? 'PATCH' : 'POST', headers, body: submission }
        );
        feedback.textContent = editingEventId
          ? `${result.message} View it at event.html?slug=${result.slug}`
          : `${result.message} View it at /event.html?slug=${result.slug}`;
        feedback.classList.remove('error');
      } catch (error) {
        feedback.textContent = error.message;
        feedback.classList.add('error');
        if (/early-bird price must be below the regular price/i.test(error.message)) {
          publishWithoutEarlyBirdButton.hidden = false;
        }
      } finally {
        button.disabled = false;
      }
    });

    draftList.addEventListener('click', (event) => {
      const editButton = event.target.closest('[data-edit-draft]');
      const deleteButton = event.target.closest('[data-delete-draft]');
      try {
        const drafts = readDrafts();
        if (editButton) {
          const draft = drafts.find((item) => item.id === editButton.dataset.editDraft);
          if (!draft) return;
          Object.entries(draft).forEach(([name, value]) => {
            if (name === 'movieShowtimes' || name === 'freeRegularTicket') return;
            const field = hostForm.elements.namedItem(name);
            if (field && typeof value === 'string') field.value = value;
          });
          const draftShowtimes = Array.isArray(draft.movieShowtimes)
            ? draft.movieShowtimes
            : typeof draft.movieShowtimes === 'string' ? draft.movieShowtimes.split(/\r?\n/) : [];
          setMovieShowtimeRows(draftShowtimes);
          restoreExtraTicketTypesFromField();
          freeRegularTicketToggle.checked = typeof draft.freeRegularTicket === 'boolean'
            ? draft.freeRegularTicket
            : Number(regularTicketPriceInput.value) === 0;
          lastPaidTicketPrice = freeRegularTicketToggle.checked ? '' : regularTicketPriceInput.value;
          updateRegularTicketPriceMode();
          updateMovieListingFields();
          editingId = draft.id;
          slugWasEdited = true;
          feedback.textContent = 'Draft loaded. Save changes when you are ready.';
          hostForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else if (deleteButton) {
          const remaining = drafts.filter((item) => item.id !== deleteButton.dataset.deleteDraft);
          window.localStorage.setItem(storageKey, JSON.stringify(remaining));
          if (editingId === deleteButton.dataset.deleteDraft) {
            editingId = null;
            hostForm.reset();
          }
          feedback.textContent = 'Draft deleted from this device.';
          renderDrafts();
        }
      } catch (error) {
        feedback.textContent = `Could not update saved drafts: ${error.message}`;
        feedback.classList.add('error');
      }
    });

    hostForm.addEventListener('reset', () => {
      window.setTimeout(() => setExtraTicketTypes([]), 0);
      editingId = null;
      slugWasEdited = false;
      window.setTimeout(() => {
        resetPosterEditor();
        lastPaidTicketPrice = '';
        setMovieShowtimeRows([]);
        updateRegularTicketPriceMode();
        updateMovieListingFields();
      }, 0);
    });
    renderDrafts();
  }
})();
