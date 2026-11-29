#!/usr/bin/env node
// Builds crawlable, pre-rendered pages from the live events API:
//   /event/<slug>/            one page per published event (full content + Event structured data,
//                             and the normal interactive checkout once scripts load)
//   /<city>-events/           city landing pages      (e.g. /nairobi-events/)
//   /<category>-in-kenya/     category landing pages  (e.g. /concerts-in-kenya/)
//   /events-this-weekend/, /nairobi-events-this-weekend/, /free-events-in-kenya/
// and rewrites sitemap-events.xml to list them. Search engines and link previews read these
// without running JavaScript, which the client-rendered event.html / events.html?city= pages
// cannot offer. Run by .github/workflows/update-events-sitemap.yml on a schedule.
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SITE = 'https://valorafrica.co.ke';
const API = (process.env.EVENTS_API_BASE || 'https://valor-events-api-odp2.onrender.com').replace(/\/$/, '');
const TZ = 'Africa/Nairobi';
const DEFAULT_IMAGE = `${SITE}/images/events/valor-event-default.jpg`;
const ASSET_VERSION = 'videos-1';

const CITIES = ['Nairobi', 'Mombasa', 'Kisumu', 'Nakuru', 'Eldoret', 'Naivasha', 'Nyeri', 'Kitale', 'Malindi'];
const CATEGORIES = [
  { slug: 'concerts-in-kenya', label: 'Concerts', heading: 'Concerts in Kenya', match: ['Concerts'] },
  { slug: 'festivals-in-kenya', label: 'Festivals', heading: 'Festivals in Kenya', match: ['Festivals'] },
  { slug: 'comedy-shows-in-kenya', label: 'Comedy', heading: 'Comedy shows in Kenya', match: ['Comedy'] },
  { slug: 'nightlife-events-in-kenya', label: 'Nightlife', heading: 'Nightlife and parties in Kenya', match: ['Nightlife'] },
  { slug: 'sports-events-in-kenya', label: 'Sports', heading: 'Sports events in Kenya', match: ['Sports'] },
  { slug: 'arts-and-culture-events-in-kenya', label: 'Arts & culture', heading: 'Arts and culture events in Kenya', match: ['Arts & Culture'] },
  { slug: 'food-and-drink-events-in-kenya', label: 'Food & drink', heading: 'Food and drink events in Kenya', match: ['Food & Drink'] },
  { slug: 'business-and-networking-events-in-kenya', label: 'Business & networking', heading: 'Business and networking events in Kenya', match: ['Business', 'Conferences & Networking'] },
  { slug: 'workshops-and-classes-in-kenya', label: 'Workshops & classes', heading: 'Workshops and classes in Kenya', match: ['Workshops & Classes'] },
  { slug: 'movies-in-kenya', label: 'Movies', heading: 'Movies and cinema screenings in Kenya', match: ['Movies & Cinema'] },
  { slug: 'community-events-in-kenya', label: 'Community', heading: 'Community events in Kenya', match: ['Community', 'Religious & Faith'] }
];

// ---------- helpers ----------
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const jsonLd = (data) => JSON.stringify(data, null, 2).replace(/</g, '\\u003c');
const slugifyCity = (city) => city.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const clip = (text, max) => {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : clean;
};
const fmt = (iso, options) => new Intl.DateTimeFormat('en-KE', { timeZone: TZ, ...options }).format(new Date(iso));
const longDate = (iso) => fmt(iso, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const timeOfDay = (iso) => fmt(iso, { hour: 'numeric', minute: '2-digit', hour12: true });
const dayNum = (iso) => fmt(iso, { day: 'numeric' });
const monthShort = (iso) => fmt(iso, { month: 'short' }).toUpperCase();
const posterUrl = (event) => (event.poster ? new URL(event.poster, `${API}/`).href : DEFAULT_IMAGE);
const eventPath = (event) => `event/${encodeURIComponent(event.slug)}/`;
const eventUrl = (event) => `${SITE}/${eventPath(event)}`;
const price = (amount, currency = 'KES') => (Number(amount) === 0 ? 'Free' : `${currency} ${Number(amount).toLocaleString('en-KE')}`);
const minPrice = (event) => {
  const prices = (event.tickets || []).map((t) => Number(t.price)).filter((n) => Number.isFinite(n));
  return prices.length ? Math.min(...prices) : null;
};
const priceSummary = (event) => {
  const min = minPrice(event);
  if (min === null) return '';
  const currency = (event.tickets[0] && event.tickets[0].currency) || 'KES';
  return min === 0 ? (event.tickets.length > 1 ? 'Free entry available' : 'Free entry') : `From ${price(min, currency)}`;
};
const cityOf = (event) => {
  const text = `${event.city || ''} ${event.location || ''}`.toLowerCase();
  return CITIES.find((city) => text.includes(city.toLowerCase())) || null;
};
// Matches the site's own listings (not started yet), plus short events happening right now.
// Long spans (organizers often post a weekly party as one 1–3 month "event") are left out,
// otherwise they would show up on every "this weekend" page with a stale start date.
const performersOf = (event) => (Array.isArray(event.performers) ? event.performers.filter((n) => typeof n === 'string' && n.trim()) : []);
const isUpcoming = (event, now) => {
  const start = new Date(event.startsAt).getTime();
  const end = new Date(event.endsAt || event.startsAt).getTime();
  return start > now || (end > now && end - start <= 7 * 86400e3);
};
const placeLine = (event) => [event.venueName, cityOf(event) || event.city].filter(Boolean)
  .filter((v, i, a) => a.findIndex((x) => x.toLowerCase() === v.toLowerCase()) === i).join(', ') || event.location || 'Kenya';

// Friday 00:00 → Sunday 23:59 of the current weekend, Nairobi time (UTC+3, no DST).
function weekendWindow(now) {
  const nairobi = new Date(now + 3 * 3600e3);
  const day = nairobi.getUTCDay(); // 0 Sun … 6 Sat
  const daysToFriday = day === 0 ? -2 : day === 6 ? -1 : 5 - day;
  const friday = Date.UTC(nairobi.getUTCFullYear(), nairobi.getUTCMonth(), nairobi.getUTCDate() + daysToFriday) - 3 * 3600e3;
  return { start: friday, end: friday + 3 * 86400e3 };
}
const overlaps = (event, start, end) => {
  const s = new Date(event.startsAt).getTime();
  const e = new Date(event.endsAt || event.startsAt).getTime();
  return s < end && e >= start;
};

async function getJson(url) {
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const response = await fetch(url, { headers: { Accept: 'application/json' } });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`${response.status} ${url}`);
      return await response.json();
    } catch (error) {
      if (attempt === 4) throw error;
      await new Promise((r) => setTimeout(r, attempt * 5000)); // Render free tier cold start
    }
  }
  return null;
}
async function getText(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return response.text();
}

function writeIfChanged(relative, content) {
  const file = path.join(ROOT, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) return false;
  fs.writeFileSync(file, content);
  return true;
}

// ---------- shared page chrome ----------
const HEAD_COMMON = `  <meta name="theme-color" content="#087f5b">
  <link rel="icon" href="favicon.svg?v=brand-logo-2" type="image/svg+xml">
  <link rel="icon" href="/favicon-48.png" type="image/png" sizes="48x48">
  <link rel="icon" href="/favicon-192.png" type="image/png" sizes="192x192">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="stylesheet" href="styles/events.css?v=${ASSET_VERSION}">
  <link rel="stylesheet" href="styles/privacy-consent.css?v=cookie-badge-1">`;

const HEADER = `  <a class="skip-link" href="#main">Skip to content</a>
  <header class="site-header">
    <nav class="nav wrap" aria-label="Main navigation">
      <a href="index.html" class="brand" aria-label="Valor Africa Events home"><span class="brand-mark" aria-hidden="true">V</span><span class="brand-copy">Valor Africa<small>EVENTS &amp; TICKETS</small></span></a>
      <button class="menu-toggle" id="menuToggle" type="button" aria-expanded="false" aria-controls="navLinks" aria-label="Open navigation"><span></span><span></span><span></span></button>
      <div class="nav-links" id="navLinks">
        <a href="events.html">Events</a>
        <a href="artists.html">DJ &amp; Artist</a>
        <a href="events-this-weekend/">This weekend</a>
        <a href="wallet.html">Wallet</a>
        <a href="account.html">My account</a>
        <a href="contact.html">Help</a>
        <a class="nav-host" href="host.html">Sell your events <span aria-hidden="true">↗</span></a>
      </div>
    </nav>
  </header>`;

function discoverLinks(pages, currentSlug) {
  const groups = [
    ['Events by city', pages.filter((p) => p.kind === 'city')],
    ['Events by type', pages.filter((p) => p.kind === 'category')],
    ['Plan ahead', pages.filter((p) => p.kind === 'special')]
  ];
  return `<section class="seo-discover" aria-labelledby="seoDiscoverHeading">
      <h2 id="seoDiscoverHeading">Find more events in Kenya</h2>
      ${groups.map(([title, list]) => `<div class="seo-discover-group"><h3>${esc(title)}</h3><ul>${list
        .filter((p) => p.count > 0 || p.kind === 'special' || p.slug === 'nairobi-events')
        .map((p) => `<li><a href="${p.slug}/"${p.slug === currentSlug ? ' aria-current="page"' : ''}>${esc(p.linkText)}</a></li>`).join('')}</ul></div>`).join('\n      ')}
    </section>`;
}

const FOOTER = `  <footer class="site-footer">
    <div class="wrap footer-inner">
      <div class="footer-brand-block"><a href="index.html" class="brand footer-brand"><span class="brand-mark" aria-hidden="true">V</span><span class="brand-copy">Valor Africa<small>EVENTS &amp; TICKETS</small></span></a><p>Discover experiences and find your next great event across Africa.</p><a class="footer-email" href="mailto:hello@valorafrica.co.ke">hello@valorafrica.co.ke</a></div>
      <div class="footer-column"><h2 class="footer-heading">Discover</h2><nav class="footer-links" aria-label="Discover"><a href="events.html">Browse events</a><a href="nairobi-events/">Events in Nairobi</a><a href="events-this-weekend/">Events this weekend</a><a href="concerts-in-kenya/">Concerts in Kenya</a><a href="free-events-in-kenya/">Free events</a><a href="watch/">Videos</a></nav></div>
      <div class="footer-column"><h2 class="footer-heading">For organizers</h2><nav class="footer-links" aria-label="For organizers"><a href="host.html">Host an event</a><a href="advertise.html">Promote an event</a><a href="partner-dashboard.html">Partner dashboard</a></nav></div>
      <div class="footer-column"><h2 class="footer-heading">Tickets &amp; support</h2><nav class="footer-links" aria-label="Tickets and support"><a href="account.html">Your account</a><a href="wallet.html">Valor Wallet</a><a href="contact.html">Contact support</a><a href="refund-policy.html">Refund policy</a><a href="privacy-policy.html">Privacy policy</a></nav></div>
    </div>
    <div class="wrap footer-bottom"><p>© 2026 Valor Africa Events</p><a href="index.html">Back to home <span aria-hidden="true">↑</span></a></div>
  </footer>`;

function eventCard(event) {
  const prices = (event.tickets || []).slice(0, 3).map((t) =>
    `<span class="price-row"><span>${esc(t.name)}${t.admits > 1 ? ` (admits ${t.admits})` : ''}</span><strong>${esc(price(t.price, t.currency))}</strong></span>`).join('');
  return `<article class="event-card">
          <div class="event-poster"><a class="event-poster-link" href="${eventPath(event)}" aria-label="View details for ${esc(event.title)}"><img src="${esc(posterUrl(event))}" alt="${esc(event.title)} event poster" loading="lazy"></a>
            <span class="poster-date">${dayNum(event.startsAt)}<small>${monthShort(event.startsAt)}</small></span></div>
          <div class="event-card-body">
            <h3><a href="${eventPath(event)}">${esc(event.title)}</a></h3>
            <p class="event-meta"><span>${esc(placeLine(event))}</span></p>
            <p class="event-countdown">${esc(longDate(event.startsAt))} · ${esc(timeOfDay(event.startsAt))}</p>
            <div class="event-prices">${prices}</div>
            <a class="ticket-link" href="${eventPath(event)}"><span aria-hidden="true">▣</span> Get tickets</a>
          </div>
        </article>`;
}

// ---------- event pages ----------
function attendanceMode(format) {
  const f = String(format || '').toLowerCase();
  if (f.includes('hybrid')) return 'https://schema.org/MixedEventAttendanceMode';
  if (f.includes('virtual') || f.includes('online')) return 'https://schema.org/OnlineEventAttendanceMode';
  return 'https://schema.org/OfflineEventAttendanceMode';
}

function eventStructuredData(event) {
  const url = eventUrl(event);
  const mode = attendanceMode(event.format);
  const physical = {
    '@type': 'Place',
    name: event.venueName || event.location || cityOf(event) || 'Kenya',
    address: {
      '@type': 'PostalAddress',
      streetAddress: event.venueName || event.location || undefined,
      addressLocality: cityOf(event) || event.city || undefined,
      addressCountry: 'KE'
    }
  };
  const virtual = { '@type': 'VirtualLocation', url };
  const location = mode.endsWith('OnlineEventAttendanceMode') ? virtual
    : mode.endsWith('MixedEventAttendanceMode') ? [physical, virtual] : physical;
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Event',
        '@id': `${url}#event`,
        name: event.title,
        description: clip(event.description || `${event.title} — tickets on Valor Africa Events.`, 5000),
        url,
        image: [posterUrl(event)],
        startDate: event.startsAt,
        endDate: event.endsAt || undefined,
        eventStatus: 'https://schema.org/EventScheduled',
        eventAttendanceMode: mode,
        location,
        keywords: (event.tags || []).join(', ') || undefined,
        organizer: { '@type': 'Organization', name: 'Valor Africa Events & Tickets', url: `${SITE}/` },
        // Only what the organizer entered — never guessed from the title or tags.
        performer: performersOf(event).length ? performersOf(event).map((name) => ({ '@type': 'Person', name })) : undefined,
        offers: (event.tickets || []).map((t) => ({
          '@type': 'Offer',
          name: t.name,
          price: Number(t.price),
          priceCurrency: t.currency || 'KES',
          availability: event.soldOut ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock',
          url,
          validFrom: event.createdAt ? new Date(`${event.createdAt.replace(' ', 'T')}Z`).toISOString() : undefined
        }))
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE}/` },
          ...(cityOf(event) ? [{ '@type': 'ListItem', position: 2, name: `Events in ${cityOf(event)}`, item: `${SITE}/${slugifyCity(cityOf(event))}-events/` }] : []),
          { '@type': 'ListItem', position: cityOf(event) ? 3 : 2, name: event.title, item: url }
        ]
      }
    ]
  };
}

function eventStaticBody(event, now, related, pages) {
  const ended = !isUpcoming(event, now);
  const city = cityOf(event);
  const paragraphs = String(event.description || '').split(/\r?\n\s*\r?\n/).map((p) => p.trim()).filter(Boolean)
    .map((p) => `<p>${esc(p).replace(/\r?\n/g, '<br>')}</p>`).join('\n        ');
  const tickets = (event.tickets || []).map((t) =>
    `<li><span>${esc(t.name)}${t.admits > 1 ? ` (admits ${t.admits})` : ''}</span> <strong>${esc(price(t.price, t.currency))}</strong></li>`).join('');
  return {
    details: `<div id="eventDetails" class="service-card event-detail-card">
      <nav class="seo-breadcrumbs" aria-label="Breadcrumb"><a href="index.html">Home</a> › ${city ? `<a href="${slugifyCity(city)}-events/">Events in ${esc(city)}</a> › ` : `<a href="events.html">Events</a> › `}<span>${esc(event.title)}</span></nav>
      <div class="seo-event">
        <img class="seo-event-poster" src="${esc(posterUrl(event))}" alt="${esc(event.title)} event poster" width="600" height="750">
        <div>
          <p class="eyebrow">${esc((event.category || 'EVENT').toUpperCase())}</p>
          <h1>${esc(event.title)}</h1>
          ${ended ? '<p class="seo-event-ended">This event has ended. <a href="events.html">See upcoming events</a>.</p>' : ''}
          <dl class="seo-event-facts">
            <div><dt>Date</dt><dd><time datetime="${esc(event.startsAt)}">${esc(longDate(event.startsAt))}, ${esc(timeOfDay(event.startsAt))}</time></dd></div>
            <div><dt>Venue</dt><dd>${esc(event.location || placeLine(event))}</dd></div>
            ${performersOf(event).length ? `<div><dt>Line-up</dt><dd>${esc(performersOf(event).join(', '))}</dd></div>` : ''}
            ${priceSummary(event) ? `<div><dt>Tickets</dt><dd>${esc(priceSummary(event))}</dd></div>` : ''}
          </dl>
          ${tickets ? `<ul class="seo-event-tickets">${tickets}</ul>` : ''}
          ${ended ? '' : `<a class="button button-primary" href="${eventPath(event)}#eventTicketForm">Get tickets</a>
          <p class="checkout-note">Pay with M-Pesa or your Valor Wallet. Tickets are delivered to your account.</p>`}
        </div>
      </div>
      <div class="seo-event-description">
        <h2>About this event</h2>
        ${paragraphs || `<p>${esc(event.title)} — find dates, venue details and ticket prices on Valor Africa Events.</p>`}
      </div>
    </div>`,
    after: `<section class="seo-related" aria-labelledby="seoRelatedHeading">
      <h2 id="seoRelatedHeading">${city ? `More events in ${esc(city)}` : 'More upcoming events in Kenya'}</h2>
      ${related.length ? `<div class="event-grid">
        ${related.map(eventCard).join('\n        ')}
      </div>` : '<p><a href="events.html">Browse all upcoming events</a></p>'}
    </section>
    ${discoverLinks(pages, '')}`
  };
}

function buildEventPage(template, event, now, related, pages) {
  const title = `${event.title} — ${city(event)}${shortDateForTitle(event)} | Tickets | Valor Africa`;
  const description = clip(event.description || `${event.title} in ${placeLine(event)}. Dates, venue and tickets on Valor Africa Events.`, 155);
  const url = eventUrl(event);
  const image = posterUrl(event);
  const head = `<meta charset="utf-8">
  <base href="/">
  <link rel="canonical" href="${esc(url)}">
  <meta property="og:type" content="event">
  <meta property="og:site_name" content="Valor Africa Events">
  <meta property="og:title" content="${esc(event.title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:url" content="${esc(url)}">
  <meta property="og:image" content="${esc(image)}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${esc(event.title)}">
  <meta name="twitter:description" content="${esc(description)}">
  <meta name="twitter:image" content="${esc(image)}">
  <script type="application/ld+json">
${jsonLd(eventStructuredData(event))}
  </script>
  <script>window.valorEventSlug = ${JSON.stringify(event.slug).replace(/</g, '\\u003c')};</script>`;
  const body = eventStaticBody(event, now, related, pages);
  let html = template
    .replace('<meta charset="utf-8">', head)
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(title)}</title>`)
    .replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${esc(description)}">`)
    .replace('<div id="eventDetails" class="service-card"><p>Loading event details…</p></div>', body.details)
    .replace(/(\n\s*)<\/main>/, `$1  ${body.after}$1</main>`)
    .replace(/styles\/events\.css\?v=[^"]+/, `styles/events.css?v=${ASSET_VERSION}`);
  if (!html.includes('id="eventDetails" class="service-card event-detail-card"') || !html.includes('<base href="/">')) {
    throw new Error('event.html template changed; update tools/build-seo-pages.js');
  }
  return html;
}
function city(event) { return cityOf(event) ? `${cityOf(event)}, ` : ''; }
function shortDateForTitle(event) { return fmt(event.startsAt, { day: 'numeric', month: 'short', year: 'numeric' }); }

// ---------- landing pages ----------
function landingPage(page, pages, upcoming) {
  const url = `${SITE}/${page.slug}/`;
  const list = page.events;
  const fallback = list.length ? [] : upcoming.slice(0, 8);
  const structured = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        '@id': `${url}#page`,
        name: page.heading,
        url,
        description: page.description,
        isPartOf: { '@id': `${SITE}/#website` },
        about: page.about
      },
      {
        '@type': 'ItemList',
        name: page.heading,
        numberOfItems: list.length,
        itemListElement: list.slice(0, 50).map((event, index) => ({ '@type': 'ListItem', position: index + 1, url: eventUrl(event), name: event.title }))
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE}/` },
          { '@type': 'ListItem', position: 2, name: page.heading, item: url }
        ]
      }
    ]
  };
  const indexable = list.length > 0 || page.kind === 'special' || page.slug === 'nairobi-events';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <base href="/">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${esc(page.title)}</title>
  <meta name="description" content="${esc(page.description)}">
  <meta name="robots" content="${indexable ? 'index, follow' : 'noindex, follow'}">
  <link rel="canonical" href="${url}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Valor Africa Events">
  <meta property="og:title" content="${esc(page.title)}">
  <meta property="og:description" content="${esc(page.description)}">
  <meta property="og:url" content="${url}">
  <meta property="og:image" content="${SITE}/images/og-image.png">
  <meta name="twitter:card" content="summary_large_image">
${HEAD_COMMON}
  <script type="application/ld+json">
${jsonLd(structured)}
  </script>
  <script src="scripts/nav-toggle.js?v=1" defer></script>
  <script src="scripts/privacy-consent.js?v=activity-tracking-1" defer></script>
  <script src="scripts/activity-tracker.js?v=activity-tracking-1" defer></script>
</head>
<body>
${HEADER}
  <main id="main" class="wrap seo-landing">
    <nav class="seo-breadcrumbs" aria-label="Breadcrumb"><a href="index.html">Home</a> › <span>${esc(page.heading)}</span></nav>
    <p class="eyebrow">VALOR AFRICA EVENTS &amp; TICKETS</p>
    <h1>${esc(page.heading)}</h1>
    <p class="seo-landing-intro">${esc(page.intro)}</p>
    <p class="seo-landing-count">${list.length ? `${list.length} upcoming ${list.length === 1 ? 'event' : 'events'} listed` : esc(page.emptyText)}</p>
    ${list.length ? `<div class="event-grid">
        ${list.map(eventCard).join('\n        ')}
    </div>` : fallback.length ? `<h2>Coming up next in Kenya</h2>
    <div class="event-grid">
        ${fallback.map(eventCard).join('\n        ')}
    </div>` : '<p><a href="events.html">Browse all events</a></p>'}
    <section class="seo-landing-about">
      <h2>${esc(page.aboutHeading)}</h2>
      <p>Every listing on Valor Africa shows the date, venue and ticket prices in Kenyan shillings. Choose your ticket, pay with M-Pesa or your Valor Wallet, and your ticket is saved to your account — no printing needed. Organizers can <a href="host.html">list an event</a> for free and promote it with Valor Ads.</p>
    </section>
    ${discoverLinks(pages, page.slug)}
  </main>
${FOOTER}
  <script src="scripts/social-links.js?v=1" defer></script>
</body>
</html>
`;
}

function definePages(upcoming, now) {
  const pages = [];
  for (const cityName of CITIES) {
    const events = upcoming.filter((e) => cityOf(e) === cityName);
    pages.push({
      kind: 'city', slug: `${slugifyCity(cityName)}-events`, events, count: events.length,
      linkText: `Events in ${cityName}`,
      heading: `Events in ${cityName}`,
      title: `Events in ${cityName} — Concerts, Parties & Tickets | Valor Africa`,
      description: `Upcoming events in ${cityName}, Kenya: concerts, parties, festivals, comedy and more. See dates, venues and ticket prices, and pay with M-Pesa on Valor Africa.`,
      intro: `Looking for things to do in ${cityName}? Here are the upcoming concerts, parties, festivals, shows and community events in ${cityName} listed on Valor Africa, sorted by date.`,
      emptyText: `No upcoming events in ${cityName} are listed right now. New events are added every day.`,
      aboutHeading: `Buying tickets for events in ${cityName}`,
      about: { '@type': 'City', name: cityName, containedInPlace: { '@type': 'Country', name: 'Kenya' } }
    });
  }
  for (const category of CATEGORIES) {
    const events = upcoming.filter((e) => category.match.includes(e.category));
    pages.push({
      kind: 'category', slug: category.slug, events, count: events.length,
      linkText: category.label,
      heading: category.heading,
      title: `${category.heading} — Upcoming Dates & Tickets | Valor Africa`,
      description: `Find upcoming ${category.heading.toLowerCase().replace(' in kenya', '')} in Nairobi, Mombasa and across Kenya. Dates, venues and ticket prices, with M-Pesa checkout on Valor Africa.`,
      intro: `All upcoming ${category.heading.charAt(0).toLowerCase()}${category.heading.slice(1)} listed on Valor Africa, from Nairobi to Mombasa and beyond, sorted by date.`,
      emptyText: `No ${category.label.toLowerCase()} events are listed right now. Check back soon or browse what's coming up.`,
      aboutHeading: `Getting tickets`,
      about: { '@type': 'Thing', name: category.heading }
    });
  }
  const weekend = weekendWindow(now);
  const weekendEvents = upcoming.filter((e) => overlaps(e, weekend.start, weekend.end));
  const nairobiWeekend = weekendEvents.filter((e) => cityOf(e) === 'Nairobi');
  const free = upcoming.filter((e) => minPrice(e) === 0);
  pages.push(
    {
      kind: 'special', slug: 'events-this-weekend', events: weekendEvents, count: weekendEvents.length,
      linkText: 'Events this weekend in Kenya',
      heading: 'Events in Kenya this weekend',
      title: 'Events This Weekend in Kenya — Things to Do & Tickets | Valor Africa',
      description: 'What’s on in Kenya this weekend: concerts, parties, festivals and family events from Friday to Sunday, with ticket prices and M-Pesa checkout on Valor Africa.',
      intro: 'Things to do in Kenya this weekend, Friday to Sunday — concerts, parties, festivals, brunches and community events listed on Valor Africa. This page updates automatically as new events are published.',
      emptyText: 'Nothing is listed for this weekend yet.',
      aboutHeading: 'Weekend plans, sorted',
      about: { '@type': 'Country', name: 'Kenya' }
    },
    {
      kind: 'special', slug: 'nairobi-events-this-weekend', events: nairobiWeekend, count: nairobiWeekend.length,
      linkText: 'Nairobi this weekend',
      heading: 'Events in Nairobi this weekend',
      title: 'Events in Nairobi This Weekend — What’s On & Tickets | Valor Africa',
      description: 'What’s happening in Nairobi this weekend: concerts, parties, brunches, festivals and shows from Friday to Sunday. See venues and ticket prices on Valor Africa.',
      intro: 'Things to do in Nairobi this weekend, Friday to Sunday — from Westlands and Kilimani to the CBD and beyond. This page updates automatically as new events are published.',
      emptyText: 'Nothing in Nairobi is listed for this weekend yet.',
      aboutHeading: 'Weekend plans in Nairobi',
      about: { '@type': 'City', name: 'Nairobi' }
    },
    {
      kind: 'special', slug: 'free-events-in-kenya', events: free, count: free.length,
      linkText: 'Free events',
      heading: 'Free events in Kenya',
      title: 'Free Events in Nairobi & Kenya — Free Entry Tickets | Valor Africa',
      description: 'Free events in Nairobi and across Kenya with free entry tickets: parties, community events, workshops and more on Valor Africa.',
      intro: 'Upcoming events in Kenya with free entry or a free ticket option. Reserve your free ticket on Valor Africa so the organizer knows you are coming.',
      emptyText: 'No free events are listed right now.',
      aboutHeading: 'Reserving free tickets',
      about: { '@type': 'Country', name: 'Kenya' }
    }
  );
  return pages;
}

// ---------- main ----------
async function main() {
  const now = Date.now();
  const sitemapXml = await getText(`${API}/sitemap-events.xml`);
  const slugs = [...sitemapXml.matchAll(/event\.html\?slug=([^<&\s]+)/g)].map((m) => decodeURIComponent(m[1]));
  if (!slugs.length) throw new Error('The API sitemap listed no events; refusing to wipe pages.');

  const events = [];
  for (let i = 0; i < slugs.length; i += 6) {
    const batch = await Promise.all(slugs.slice(i, i + 6).map((slug) => getJson(`${API}/api/events/by-slug/${encodeURIComponent(slug)}`)));
    batch.forEach((result) => { if (result && result.event && result.event.slug) events.push(result.event); });
  }
  if (!events.length) throw new Error('No event details could be loaded; refusing to wipe pages.');
  events.sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt));
  const upcoming = events.filter((e) => isUpcoming(e, now));
  const pages = definePages(upcoming, now);

  const template = fs.readFileSync(path.join(ROOT, 'event.html'), 'utf8');
  let changed = 0;
  const keep = new Set();
  for (const event of events) {
    const sameCity = upcoming.filter((e) => e.slug !== event.slug && cityOf(e) && cityOf(e) === cityOf(event));
    const others = upcoming.filter((e) => e.slug !== event.slug && !sameCity.includes(e));
    const related = [...sameCity, ...others].slice(0, 4);
    keep.add(event.slug);
    changed += writeIfChanged(path.join('event', event.slug, 'index.html'), buildEventPage(template, event, now, related, pages));
  }
  // Remove pages for events that were deleted or unpublished.
  const eventDir = path.join(ROOT, 'event');
  for (const dir of fs.existsSync(eventDir) ? fs.readdirSync(eventDir) : []) {
    if (!keep.has(dir)) { fs.rmSync(path.join(eventDir, dir), { recursive: true, force: true }); changed += 1; }
  }
  for (const page of pages) changed += writeIfChanged(path.join(page.slug, 'index.html'), landingPage(page, pages, upcoming));

  const lastmodOf = (event) => (event.reviewedAt || event.updatedAt || event.createdAt || '').slice(0, 10);
  const urls = [
    ...pages.filter((p) => p.count > 0 || p.kind === 'special' || p.slug === 'nairobi-events')
      .map((p) => `  <url>\n    <loc>${SITE}/${p.slug}/</loc>\n    <changefreq>daily</changefreq>\n    <priority>0.8</priority>\n  </url>`),
    ...events.map((e) => `  <url>\n    <loc>${esc(eventUrl(e))}</loc>${lastmodOf(e) ? `\n    <lastmod>${lastmodOf(e)}</lastmod>` : ''}\n    <priority>${isUpcoming(e, now) ? '0.9' : '0.4'}</priority>\n  </url>`)
  ];
  changed += writeIfChanged('sitemap-events.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`);
  console.log(`${events.length} events (${upcoming.length} upcoming), ${pages.length} landing pages, ${changed} files changed.`);
}

// Shared page chrome for tools/build-video-pages.js.
module.exports = { SITE, ASSET_VERSION, HEAD_COMMON, HEADER, FOOTER, esc, jsonLd };

if (require.main === module) {
  main().catch((error) => { console.error(error); process.exit(1); });
}
