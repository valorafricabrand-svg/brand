#!/usr/bin/env node
// Builds crawlable, pre-rendered pages from the live events API:
//   /event/<slug>/            one page per published event (full content + Event structured data,
//                             and the normal interactive checkout once scripts load)
//   /<city>-events/           city landing pages      (e.g. /nairobi-events/)
//   /<category>-in-kenya/     category landing pages  (e.g. /concerts-in-kenya/)
//   /events-this-weekend/, /free-events-in-kenya/, /things-to-do-in-nairobi/ and friends
//   /concerts-in-nairobi/ …     city + type pages (Nairobi, Mombasa)
//   /december-events-in-kenya/, /christmas-events-in-kenya/ …  month and holiday pages
//   /sell-tickets-online-in-kenya/  the organizer page
// and rewrites sitemap-events.xml to list them. Search engines and link previews read these
// without running JavaScript, which the client-rendered event.html / events.html?city= pages
// cannot offer. Run by .github/workflows/update-events-sitemap.yml on a schedule.
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { optimizePosters, localPosterPath } = require('./optimize-posters');
const SITE = 'https://valorafrica.co.ke';
const API = (process.env.EVENTS_API_BASE || 'https://valor-events-api-odp2.onrender.com').replace(/\/$/, '');
const TZ = 'Africa/Nairobi';
const DEFAULT_IMAGE = `${SITE}/images/events/valor-event-default.jpg`;
const ASSET_VERSION = 'tickets-live-1';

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
// Small WebP copies on GitHub Pages (tools/optimize-posters.js), filled in by main().
let POSTER_COPIES = {};
const fastPosterUrl = (event, width = 480) => localPosterPath(POSTER_COPIES, event.poster, width) || posterUrl(event);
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
  <link rel="stylesheet" href="styles/privacy-consent.css?v=mobile-1">`;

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
  </header>
  <div class="tickets-live" data-tickets-live></div>`;

// A page goes in the sitemap and gets "index" only when it lists events, or when it should rank
// before events appear (weekend/free pages, Nairobi, and holidays coming up soon).
const isListed = (page) => page.count > 0 || Boolean(page.alwaysIndex);

function discoverLinks(pages, currentSlug) {
  const groups = [
    ['Events by city', pages.filter((p) => p.kind === 'city')],
    ['Events by type', pages.filter((p) => p.kind === 'category')],
    ['Nairobi & Mombasa', pages.filter((p) => p.kind === 'citycat')],
    ['Plan ahead', pages.filter((p) => p.kind === 'special' || p.kind === 'season')]
  ];
  return `<section class="seo-discover" aria-labelledby="seoDiscoverHeading">
      <h2 id="seoDiscoverHeading">Find more events in Kenya</h2>
      ${groups.map(([title, list]) => [title, list.filter(isListed)]).filter(([, list]) => list.length).map(([title, list]) => `<div class="seo-discover-group"><h3>${esc(title)}</h3><ul>${list
        .map((p) => `<li><a href="${p.slug}/"${p.slug === currentSlug ? ' aria-current="page"' : ''}>${esc(p.linkText)}</a></li>`).join('')}</ul></div>`).join('\n      ')}
    </section>`;
}

const FOOTER = `  <footer class="site-footer">
    <div class="wrap footer-inner">
      <div class="footer-brand-block"><a href="index.html" class="brand footer-brand"><span class="brand-mark" aria-hidden="true">V</span><span class="brand-copy">Valor Africa<small>EVENTS &amp; TICKETS</small></span></a><p>Discover experiences and find your next great event across Africa.</p><a class="footer-email" href="mailto:hello@valorafrica.co.ke">hello@valorafrica.co.ke</a><p class="footer-phone"><span>Valor support</span><a href="tel:+254184924388">+254 184 924388</a></p></div>
      <div class="footer-column"><h2 class="footer-heading">Discover</h2><nav class="footer-links" aria-label="Discover"><a href="events.html">Browse events</a><a href="nairobi-events/">Events in Nairobi</a><a href="events-this-weekend/">Events this weekend</a><a href="concerts-in-kenya/">Concerts in Kenya</a><a href="free-events-in-kenya/">Free events</a><a href="watch/">Videos</a></nav></div>
      <div class="footer-column"><h2 class="footer-heading">For organizers</h2><nav class="footer-links" aria-label="For organizers"><a href="platform/">The platform</a><a href="sell-tickets-online-in-kenya/">Sell tickets online</a><a href="sponsor-events-in-kenya/">Sponsor events</a><a href="host.html">Host an event</a><a href="advertise.html">Promote an event</a><a href="partner-dashboard.html">Partner dashboard</a></nav></div>
      <div class="footer-column"><h2 class="footer-heading">Tickets &amp; support</h2><nav class="footer-links" aria-label="Tickets and support"><a href="account.html">Your account</a><a href="wallet.html">Valor Wallet</a><a href="contact.html">Contact support</a><a href="refund-policy.html">Refund policy</a><a href="privacy-policy.html">Privacy policy</a></nav></div>
    </div>
    <div class="wrap footer-bottom"><p>© 2026 Valor Africa Events</p><a href="index.html">Back to home <span aria-hidden="true">↑</span></a></div>
  </footer>`;

// The poster card used on the homepage (scripts/events.js createPosterCard), as plain HTML:
// the whole poster, then the name, venue, date and one button. The frame is a 4:5 poster shape;
// posters of another shape sit whole inside it on a blurred copy of themselves.
const CARD_ICONS = {
  pin: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M8 14.5s5-4.6 5-8.5A5 5 0 0 0 3 6c0 3.9 5 8.5 5 8.5Z" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="6" r="1.7" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>',
  calendar: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><rect x="2.2" y="3.2" width="11.6" height="10.6" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M2.2 6.6h11.6M5.3 1.8v2.6M10.7 1.8v2.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
  ticket: '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M2 5.2V3.6h12v1.6a1.7 1.7 0 0 0 0 3.4v1.6H2V8.6a1.7 1.7 0 0 0 0-3.4Z" transform="translate(0 1.4)" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>'
};
const cardDate = (iso) => {
  const day = fmt(iso, { weekday: 'short', day: 'numeric', month: 'short' });
  const time = timeOfDay(iso);
  // A midnight start is almost always an organizer who skipped the time.
  return /^12:00\s?am$/i.test(time.replace(/ /g, ' ')) ? day : `${day} · ${time}`;
};

function eventCard(event) {
  const poster = fastPosterUrl(event);
  const summary = priceSummary(event);
  return `<article class="event-card poster-card" data-event-id="${esc(event.id || '')}" data-category="${esc(event.category || '')}">
          <div class="event-poster poster-card-media" style="--poster-backdrop:url(&quot;${esc(poster)}&quot;)"><a class="event-poster-link" href="${eventPath(event)}" aria-label="View details for ${esc(event.title)}"><img src="${esc(poster)}" alt="${esc(event.title)} event poster" loading="lazy" decoding="async"></a></div>
          <div class="poster-card-body">
            <h3 class="poster-card-title"><a href="${eventPath(event)}">${esc(event.title)}</a></h3>
            <p class="poster-card-line is-venue">${CARD_ICONS.pin}<span>${esc(placeLine(event))}</span></p>
            <p class="poster-card-line is-date">${CARD_ICONS.calendar}<span><time datetime="${esc(event.startsAt)}">${esc(cardDate(event.startsAt))}</time></span></p>
            ${summary ? `<p class="poster-card-line is-price">${CARD_ICONS.ticket}<span>${esc(summary)}</span></p>` : ''}
            <a class="poster-card-button" href="${eventPath(event)}" aria-label="Get tickets for ${esc(event.title)}">Get tickets</a>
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
        <img class="seo-event-poster" src="${esc(fastPosterUrl(event, 960))}" alt="${esc(event.title)} event poster" width="600" height="750" fetchpriority="high">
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
      ${related.length ? `<div class="event-grid poster-grid">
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
function landingAnswer(page) {
  const events = page.events.slice(0, 3);
  if (!events.length) return '';
  const answer = events.map((event, index) => {
    const price = priceSummary(event);
    const ticketText = price === 'Free entry'
      ? 'Free entry is available.'
      : price === 'Free entry available'
        ? 'Free entry is one of the ticket options.'
        : price ? `Tickets start at ${esc(price.replace(/^From /, ''))}.` : '';
    return `<li>${index === 0 ? 'Next: ' : ''}<a href="${eventPath(event)}">${esc(event.title)}</a> on <time datetime="${esc(event.startsAt)}">${esc(longDate(event.startsAt))}</time> at ${esc(placeLine(event))}.${ticketText ? ` ${ticketText}` : ''}</li>`;
  }).join('');
  return `<section class="seo-landing-answer" aria-label="Events at a glance"><p>Upcoming events at a glance:</p><ul>${answer}</ul></section>`;
}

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
  const indexable = isListed(page);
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
  <script src="scripts/privacy-consent.js?v=mobile-1" defer></script>
  <script src="scripts/tickets-live.js?v=1" defer></script>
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
    ${landingAnswer(page)}
    ${list.length ? `<div class="event-grid poster-grid">
        ${list.map(eventCard).join('\n        ')}
    </div>` : fallback.length ? `<h2>Coming up next in Kenya</h2>
    <div class="event-grid poster-grid">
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
      alwaysIndex: cityName === 'Nairobi',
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
  // Family and kids events: matched from the event text and ticket names (e.g. a "Kids" ticket type).
  const familyPattern = /\b(kids?|children|child|family|families|toddlers?|teens?)\b/i;
  const family = upcoming.filter((e) => familyPattern.test(`${e.title} ${e.description || ''} ${(e.tickets || []).map((t) => t.name).join(' ')}`));
  pages.push({
    kind: 'category', slug: 'family-and-kids-events-in-kenya', events: family, count: family.length,
    linkText: 'Family & kids',
    heading: 'Family and kids events in Kenya',
    title: 'Kids & Family Events in Nairobi and Kenya — Tickets | Valor Africa',
    description: 'Family-friendly and kids events in Nairobi and across Kenya: fun days, festivals, shows and holiday activities, with kids ticket prices and M-Pesa checkout on Valor Africa.',
    intro: 'Things to do with kids in Nairobi and around Kenya — family fun days, festivals, shows and holiday activities. Many events offer separate kids or family tickets, and every person gets their own QR ticket.',
    emptyText: 'No family or kids events are listed right now. Check back soon or browse what’s coming up.',
    aboutHeading: 'Booking tickets for the whole family',
    about: { '@type': 'Thing', name: 'Family and kids events in Kenya' }
  });
  // City + type pages ("concerts in Nairobi"): indexed only while they list events.
  for (const cityName of ['Nairobi', 'Mombasa']) {
    for (const category of CATEGORIES) {
      const events = upcoming.filter((e) => category.match.includes(e.category) && cityOf(e) === cityName);
      const heading = category.heading.replace(/in Kenya$/, `in ${cityName}`);
      pages.push({
        kind: 'citycat', slug: category.slug.replace(/-in-kenya$/, `-in-${slugifyCity(cityName)}`), events, count: events.length,
        linkText: `${category.label} in ${cityName}`,
        heading,
        title: `${heading} — Upcoming Dates & Tickets | Valor Africa`,
        description: `${heading}: upcoming dates, venues and ticket prices, with M-Pesa checkout and QR tickets on Valor Africa.`,
        intro: `Upcoming ${heading.charAt(0).toLowerCase()}${heading.slice(1)} listed on Valor Africa, sorted by date. Pick a ticket, pay with M-Pesa and your QR ticket is saved to your account.`,
        emptyText: `No ${category.label.toLowerCase()} events in ${cityName} are listed right now. Here is what’s coming up elsewhere in Kenya.`,
        aboutHeading: `Getting tickets in ${cityName}`,
        about: { '@type': 'City', name: cityName, containedInPlace: { '@type': 'Country', name: 'Kenya' } }
      });
    }
  }
  // Month and holiday pages. Slugs are evergreen ("december-events-in-kenya") and always point at
  // the next occurrence, so links and rankings carry over from year to year.
  const eat = (y, m, d) => Date.UTC(y, m, d) - 3 * 3600e3; // midnight in Nairobi
  const nairobiNow = new Date(now + 3 * 3600e3);
  const thisYear = nairobiNow.getUTCFullYear();
  const thisMonth = nairobiNow.getUTCMonth();
  const nextWindow = (make) => [thisYear - 1, thisYear, thisYear + 1].map(make).find((w) => w.end > now);
  // Year-long "events" (e.g. a placeholder running Jan–Dec) would fill every month and holiday page.
  const dated = upcoming.filter((e) => new Date(e.endsAt || e.startsAt) - new Date(e.startsAt) <= 31 * 86400e3);
  const monthName = (m) => new Intl.DateTimeFormat('en', { month: 'long', timeZone: 'UTC' }).format(Date.UTC(2000, m, 1));
  for (let i = 0; i < 12; i += 1) {
    const month = (thisMonth + i) % 12;
    const year = thisYear + Math.floor((thisMonth + i) / 12);
    const name = monthName(month);
    const events = dated.filter((e) => overlaps(e, eat(year, month, 1), eat(year, month + 1, 1)));
    pages.push({
      kind: 'season', alwaysIndex: i <= 1, slug: `${name.toLowerCase()}-events-in-kenya`, events, count: events.length,
      linkText: `${name} ${year}`,
      heading: `Events in Kenya in ${name} ${year}`,
      title: `${name} ${year} Events in Kenya — Concerts, Festivals & Tickets | Valor Africa`,
      description: `What’s on in Nairobi, Mombasa and across Kenya in ${name} ${year}: concerts, festivals, parties, shows and family events, with ticket prices and M-Pesa checkout on Valor Africa.`,
      intro: `Plan your ${name}: every event in Kenya listed on Valor Africa for ${name} ${year}, sorted by date. This page updates automatically as organizers publish new events.`,
      emptyText: `Nothing is listed for ${name} ${year} yet. Organizers add new events every day.`,
      aboutHeading: `Planning ahead for ${name}`,
      about: { '@type': 'Country', name: 'Kenya' }
    });
  }
  const easter = (y) => { // Gregorian computus → { month (0-based), day }
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
    const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    return { month: Math.floor((h + l - 7 * m + 114) / 31) - 1, day: ((h + l - 7 * m + 114) % 31) + 1 };
  };
  const holidays = [
    { slug: 'christmas-events-in-kenya', name: 'Christmas', window: (y) => ({ year: y, start: eat(y, 11, 20), end: eat(y, 11, 27) }),
      blurb: 'Christmas concerts, carols, family fun days, festive brunches and Boxing Day parties' },
    { slug: 'new-years-eve-events-in-kenya', name: 'New Year’s Eve', window: (y) => ({ year: y, start: eat(y, 11, 31), end: eat(y + 1, 0, 2) }),
      blurb: 'New Year’s Eve parties, countdown concerts, festivals and New Year’s Day brunches' },
    { slug: 'valentines-day-events-in-kenya', name: 'Valentine’s Day', window: (y) => ({ year: y, start: eat(y, 1, 13), end: eat(y, 1, 16) }),
      blurb: 'Valentine’s dinners, couples’ experiences, concerts and date-night events' },
    { slug: 'easter-events-in-kenya', name: 'Easter', window: (y) => { const { month, day } = easter(y); return { year: y, start: eat(y, month, day - 2), end: eat(y, month, day + 2) }; },
      blurb: 'Easter weekend festivals, getaways, concerts, family events and faith gatherings' }
  ];
  for (const holiday of holidays) {
    const w = nextWindow(holiday.window);
    const events = dated.filter((e) => overlaps(e, w.start, w.end));
    const heading = `${holiday.name} events in Kenya ${w.year}`;
    pages.push({
      kind: 'season', alwaysIndex: now >= w.start - 60 * 86400e3, slug: holiday.slug, events, count: events.length,
      linkText: `${holiday.name} ${w.year}`,
      heading,
      title: `${holiday.name} Events in Kenya ${w.year} — Parties, Concerts & Tickets | Valor Africa`,
      description: `${holiday.blurb} in Nairobi, Mombasa and across Kenya for ${holiday.name} ${w.year}. See dates and ticket prices, and pay with M-Pesa on Valor Africa.`,
      intro: `${holiday.blurb} — everything listed on Valor Africa for ${holiday.name} ${w.year} in Nairobi, Mombasa and around Kenya, sorted by date.`,
      emptyText: `No ${holiday.name} ${w.year} events are listed yet. Organizers are adding holiday events now — check back soon.`,
      aboutHeading: `Booking ${holiday.name} tickets`,
      about: { '@type': 'Thing', name: `${holiday.name} ${w.year} in Kenya` }
    });
  }
  const weekend = weekendWindow(now);
  const weekendEvents = upcoming.filter((e) => overlaps(e, weekend.start, weekend.end));
  const nairobiWeekend = weekendEvents.filter((e) => cityOf(e) === 'Nairobi');
  const free = upcoming.filter((e) => minPrice(e) === 0);
  pages.push(
    {
      kind: 'special', alwaysIndex: true, slug: 'events-this-weekend', events: weekendEvents, count: weekendEvents.length,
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
      kind: 'special', alwaysIndex: true, slug: 'nairobi-events-this-weekend', events: nairobiWeekend, count: nairobiWeekend.length,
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
      kind: 'special', alwaysIndex: true, slug: 'free-events-in-kenya', events: free, count: free.length,
      linkText: 'Free events',
      heading: 'Free events in Kenya',
      title: 'Free Events in Nairobi & Kenya — Free Entry Tickets | Valor Africa',
      description: 'Free events in Nairobi and across Kenya with free entry tickets: parties, community events, workshops and more on Valor Africa.',
      intro: 'Upcoming events in Kenya with free entry or a free ticket option. Reserve your free ticket on Valor Africa so the organizer knows you are coming.',
      emptyText: 'No free events are listed right now.',
      aboutHeading: 'Reserving free tickets',
      about: { '@type': 'Country', name: 'Kenya' }
    },
    (() => {
      const soon = upcoming.filter((e) => cityOf(e) === 'Nairobi' && overlaps(e, now, now + 30 * 86400e3));
      return {
        kind: 'special', alwaysIndex: true, slug: 'things-to-do-in-nairobi', events: soon, count: soon.length,
        linkText: 'Things to do in Nairobi',
        heading: 'Things to do in Nairobi',
        title: 'Things to Do in Nairobi — Events, Parties & Experiences | Valor Africa',
        description: 'Things to do in Nairobi over the next 30 days: concerts, parties, brunches, festivals, comedy, workshops and family days. See prices and book with M-Pesa on Valor Africa.',
        intro: 'Looking for something to do in Nairobi? Here is everything happening in the city over the next 30 days — from Westlands nights out and Karen brunches to CBD concerts, comedy and weekend festivals.',
        emptyText: 'Nothing in Nairobi is listed for the next 30 days yet.',
        aboutHeading: 'Going out in Nairobi',
        about: { '@type': 'City', name: 'Nairobi', containedInPlace: { '@type': 'Country', name: 'Kenya' } }
      };
    })()
  );
  return pages;
}

// ---------- platform pages (one per audience) ----------
// Each page answers what a specific group searches for ("sell tickets online Kenya", "book a DJ in
// Nairobi", "sponsor events in Kenya"…) with Valor Africa's real features and prices, plus a hub at
// /platform/ that ties them together. Listed in sitemap-platform.xml. Keep claims factual: prices and
// terms here must match host.html, partners.html, advertise.html and artists.html.
const PLATFORM_HUB = 'platform';
const AUDIENCE_PAGES = [
  {
    slug: 'sell-tickets-online-in-kenya', audience: 'Event organizers', short: 'Sell tickets online',
    title: 'Sell Event Tickets Online in Kenya with M-Pesa | Valor Africa',
    description: 'Sell tickets for concerts, festivals, parties, conferences and workshops in Kenya. Free to list, M-Pesa checkout, QR code tickets, VIP, kids and group ticket types. 5% only on paid tickets.',
    eyebrow: 'FOR EVENT ORGANIZERS', heading: 'Sell event tickets online in Kenya',
    intro: 'Valor Africa is a Kenyan ticketing platform for concerts, festivals, parties, comedy shows, conferences, workshops and community events. List your event for free, sell tickets with M-Pesa, and let every guest in with a QR code.',
    cta: ['List your event free', 'host.html'],
    featuresHeading: 'Why organizers use Valor Africa',
    features: [
      ['M-Pesa checkout', 'Buyers pay with an M-Pesa STK push on their phone or from their Valor Wallet. No card needed.'],
      ['QR code tickets', 'Every attendee gets a unique QR ticket by email and in their account, ready to scan at the gate.'],
      ['Any ticket type', 'Regular, early bird and VIP, plus your own types: Adult, Kids, Student, Couple, Group of 5 and more.'],
      ['Found on Google', 'Your event gets its own page with Google event data, and appears on city, category and weekend pages.'],
      ['Free to list', 'No setup or monthly fees. We keep 5% of each paid ticket; free events are free.'],
      ['Promotion built in', 'Boost your event with Valor Ads and reach new fans through creator referral links.']
    ],
    steps: [
      ['Create your event.', 'Add the date, venue, poster, line-up and ticket prices on the Host an event page.'],
      ['Get approved and share.', 'Your event goes live with its own link and appears on Valor Africa’s city, category and weekend pages.'],
      ['Sell and check in.', 'Fans pay with M-Pesa and get QR tickets instantly. Track sales in your organizer dashboard.']
    ],
    faq: [
      ['How much does it cost to sell tickets on Valor Africa?', 'Listing an event is free. Valor Africa keeps a 5% commission on each paid ticket sold through the platform. Free events cost nothing to list or to book.'],
      ['Can people pay for tickets with M-Pesa?', 'Yes. Buyers enter their Safaricom number and confirm the payment with their M-Pesa PIN on their phone (STK push). They can also pay from their Valor Wallet.'],
      ['How do attendees receive their tickets?', 'As soon as payment is confirmed, each attendee gets a ticket with a unique QR code by email and in their Valor Africa account. Nothing needs to be printed; the QR code is scanned at the entrance.'],
      ['Can I sell VIP, early bird, kids or group tickets?', 'Yes. Add regular, early bird and VIP prices, plus your own ticket types such as Adult, Kids, Student, Couple or Group of 5. A group ticket issues one QR code per person it admits.'],
      ['Will my event show up on Google?', 'Every approved event gets its own page with structured event data that Google can show in event search results, and it is listed on the matching city, category and weekend pages on Valor Africa.'],
      ['How quickly is my event published?', 'Submit your event from the Host an event page. Our team reviews it and it goes live with its own shareable link.'],
      ['Can I promote my event?', 'Yes. Valor Ads puts your event in front of more people on Valor Africa, and creators in our partner programme can promote it with tracked referral links.']
    ],
    service: 'Online event ticketing'
  },
  {
    slug: 'buy-event-tickets-in-kenya', audience: 'Ticket buyers', short: 'Buy tickets',
    title: 'Buy Event Tickets in Kenya with M-Pesa — QR Tickets | Valor Africa',
    description: 'Buy tickets for concerts, festivals, parties and shows in Kenya. Pay with M-Pesa or your Valor Wallet and get a QR ticket instantly by email and in your account.',
    eyebrow: 'FOR TICKET BUYERS', heading: 'Buy event tickets in Kenya',
    intro: 'Find concerts, festivals, parties, comedy, brunches and family days across Kenya, pay with M-Pesa in seconds, and walk in with the QR ticket on your phone.',
    cta: ['Browse events', 'events.html'],
    featuresHeading: 'Why buy on Valor Africa',
    features: [
      ['Pay with M-Pesa', 'Enter your Safaricom number, approve the prompt on your phone, done. Or pay from your Valor Wallet.'],
      ['Instant QR tickets', 'Your ticket arrives by email and is saved in your account. Show the QR code at the gate; no printing.'],
      ['One QR per person', 'Buying for a group? Every person gets their own QR code, so friends can arrive separately.'],
      ['Reminders', 'Get a reminder before the events you are going to, so you never miss a night out.'],
      ['Gift cards', 'Send Valor credit to a friend for tickets or merchandise.'],
      ['Reviews you can trust', 'Ratings and comments come from people who held a ticket to that event.']
    ],
    steps: [
      ['Find an event.', 'Browse by city, date or type, such as this weekend in Nairobi, concerts, or free events.'],
      ['Choose your tickets.', 'Pick regular, early bird, VIP, kids or group tickets and how many you need.'],
      ['Pay and go.', 'Approve the M-Pesa prompt and your QR tickets appear straight away.']
    ],
    faq: [
      ['How do I pay for tickets with M-Pesa?', 'Choose M-Pesa at checkout, enter your Safaricom number and approve the payment prompt that appears on your phone with your M-Pesa PIN.'],
      ['Where do I find my ticket after paying?', 'Your QR ticket is sent to your email and saved under My account on Valor Africa. Show it on your phone at the entrance.'],
      ['Do I need to print my ticket?', 'No. The QR code on your phone is scanned at the gate.'],
      ['Can I buy tickets for friends?', 'Yes. Choose the quantity you need; each person receives their own QR code.'],
      ['What if an event is cancelled?', 'See the Valor Africa refund policy for how cancellations and refunds are handled.']
    ],
    service: 'Event ticket sales'
  },
  {
    slug: 'event-planning-tools-kenya', audience: 'Event planners & hosts', short: 'Plan an event',
    title: 'Event Planning Tools in Kenya — Tickets, Talent, Branding | Valor Africa',
    description: 'Plan and run events in Kenya from one place: ticketing with M-Pesa, DJ and artist booking, event branding and merchandise, sponsors and promotion on Valor Africa.',
    eyebrow: 'FOR EVENT PLANNERS & HOSTS', heading: 'Everything you need to plan an event in Kenya',
    intro: 'From the first ticket to the last song: Valor Africa brings ticketing, talent booking, branding, sponsors and promotion together, so planners and hosts can run the whole event in one place.',
    cta: ['Start planning', 'host.html'],
    featuresHeading: 'Your event toolkit',
    features: [
      ['Ticketing', 'Free listing, M-Pesa checkout and QR tickets, with regular, early bird, VIP and custom ticket types.'],
      ['Book DJs and artists', 'Find performers, compare services and prices, and send a booking request online.'],
      ['Branding and merchandise', 'Branded materials and merchandise for your event, from KES 15,000.'],
      ['Sponsors', 'Brands can sponsor events on Valor Africa and appear in front of ticket buyers.'],
      ['Promotion', 'Valor Ads from KES 100 per day, plus creators who promote events with referral links.'],
      ['Dashboard', 'Track ticket sales, bookings and sponsorships from your organizer dashboard.']
    ],
    steps: [
      ['List the event.', 'Create your listing with dates, venue and ticket prices.'],
      ['Line up talent and branding.', 'Book a DJ or artist and order branded materials for the day.'],
      ['Sell and promote.', 'Share your event link, boost it with Valor Ads and watch sales in your dashboard.']
    ],
    faq: [
      ['Can I book a DJ and sell tickets on the same platform?', 'Yes. List your event and sell tickets, then browse artists and DJs and send booking requests from the same Valor Africa account.'],
      ['How much does event branding cost?', 'Branding packages start from KES 15,000 (Starter), KES 45,000 (Event pack) and KES 120,000 (Full branding). The final price is confirmed with you before you pay.'],
      ['How do I promote my event?', 'Valor Ads tiers run from KES 100 per day (Listing Spotlight) to KES 1,500 per day (Premium Placement). Creators can also promote your event with tracked referral links.']
    ],
    service: 'Event planning and management tools'
  },
  {
    slug: 'book-djs-and-artists-in-kenya', audience: 'Booking talent', short: 'Book DJs & artists',
    title: 'Book DJs, Artists & MCs in Kenya for Your Event | Valor Africa',
    description: 'Find and book DJs, artists, MCs and performers in Nairobi and across Kenya. Compare services and prices and send a booking request online on Valor Africa.',
    eyebrow: 'BOOK TALENT', heading: 'Book DJs, artists and MCs in Kenya',
    intro: 'Find the right DJ, live act or MC for your party, wedding, launch or festival. Compare services and prices, send a request, and pay a secure deposit once the artist accepts.',
    cta: ['Find artists and DJs', 'artists.html'],
    featuresHeading: 'How booking works on Valor Africa',
    features: [
      ['Browse profiles', 'Search by name, service, genre or city, and see each performer’s services and prices.'],
      ['Request online', 'Send your date, venue and details. The artist accepts or declines your request.'],
      ['Secure deposit', 'Once accepted, pay a 40% deposit by M-Pesa through Valor Africa; the balance goes to the artist directly.'],
      ['Track everything', 'Follow every request and booking status from My artist bookings.']
    ],
    steps: [
      ['Find a performer.', 'Browse DJs, artists and MCs by genre or city.'],
      ['Send a request.', 'Share your event date, venue and what you need.'],
      ['Confirm with a deposit.', 'When the artist accepts, pay the 40% deposit to lock in the date.']
    ],
    faq: [
      ['How much is the deposit to book an artist?', 'When booking checkout is available, you pay a 40% deposit by M-Pesa through Valor Africa after the artist accepts. The remaining 60% is paid directly to the artist.'],
      ['Is my booking confirmed when I send a request?', 'No. The artist or DJ must accept the request first. Only then is the deposit requested.']
    ],
    service: 'DJ and artist booking'
  },
  {
    slug: 'get-booked-as-a-dj-or-artist', audience: 'DJs & artists', short: 'Get booked',
    title: 'Get Booked as a DJ or Artist in Kenya — Free Profile | Valor Africa',
    description: 'DJs, artists, MCs and performers in Kenya: create a free Valor Africa profile, list your services and prices, and receive booking requests with M-Pesa deposits.',
    eyebrow: 'FOR DJS, ARTISTS & PERFORMERS', heading: 'Get booked as a DJ or artist',
    intro: 'Put your services in front of the organizers who are already selling tickets on Valor Africa. Your profile is free, you choose what you accept, and confirmed bookings come with a deposit.',
    cta: ['Create your free profile', 'artists.html'],
    featuresHeading: 'Why performers join',
    features: [
      ['Free profile', 'List your services, genres, city and prices at no cost.'],
      ['Requests from organizers', 'Organizers send booking requests with the date, venue and details; you accept or decline.'],
      ['Deposits by M-Pesa', 'Accepted bookings can be secured with a 40% deposit paid through Valor Africa.'],
      ['Clear fees', 'An 8% Valor fee is taken from the deposit only; the remaining 60% is paid to you directly.']
    ],
    steps: [
      ['Create your profile.', 'Add your services, genres and prices.'],
      ['Receive requests.', 'Organizers find you and send booking requests.'],
      ['Accept and get paid.', 'Accept the gigs you want; the organizer pays the deposit to confirm.']
    ],
    faq: [
      ['Does it cost anything to list my DJ or artist services?', 'No. Creating an artist or DJ profile is free.'],
      ['How do I get paid?', 'After you accept, the organizer can pay a 40% deposit by M-Pesa through Valor Africa. The 8% Valor fee comes out of the deposit, and the remaining 60% of your price is paid to you directly by the organizer.']
    ],
    service: 'Artist and DJ marketplace'
  },
  {
    slug: 'sponsor-events-in-kenya', audience: 'Brands & sponsors', short: 'Sponsor events',
    title: 'Sponsor Events in Kenya — Brand Visibility from KES 25,000 | Valor Africa',
    description: 'Put your brand in front of people buying event tickets in Kenya. Sponsorship packages from KES 25,000, Valor Ads from KES 100 per day, and event branding from KES 15,000.',
    eyebrow: 'FOR BRANDS & SPONSORS', heading: 'Sponsor events and reach ticket buyers in Kenya',
    intro: 'Reach people at the moment they are choosing what to do this weekend. Pick a sponsorship package, pay online, and your brand goes live on Valor Africa as soon as payment is confirmed.',
    cta: ['See sponsorship packages', 'partners.html#sponsors'],
    featuresHeading: 'Ways to get your brand seen',
    features: [
      ['Sponsorship packages', 'Community KES 25,000 for 14 days, City KES 75,000 for 30 days, Premium KES 200,000 for 60 days.'],
      ['Live the same day', 'Your logo, name and link appear in the sponsor strip automatically once payment is confirmed.'],
      ['Valor Ads', 'Promote a specific event from KES 100 per day, up to Premium Placement at KES 1,500 per day.'],
      ['Event branding', 'Branded materials and merchandise for events, from KES 15,000.'],
      ['Pay your way', 'M-Pesa, Valor Wallet, crypto or PayPal.'],
      ['Custom campaigns', 'Propose a custom sponsorship campaign online; it is reviewed individually.']
    ],
    steps: [
      ['Choose a package.', 'Community, City or Premium, or propose a custom campaign.'],
      ['Pay and upload your logo.', 'Pay online and add your logo, name and link.'],
      ['Go live.', 'Your brand appears for the full package period; extend or upgrade any time.']
    ],
    faq: [
      ['How much does it cost to sponsor events on Valor Africa?', 'Sponsorship packages are Community (KES 25,000, 14 days), City (KES 75,000, 30 days) and Premium (KES 200,000, 60 days). Custom campaigns are quoted individually.'],
      ['How fast does my brand go live?', 'Your logo, name and link go live automatically in the sponsor strip as soon as payment is confirmed.'],
      ['Is sponsorship an investment in Valor Africa?', 'No. Sponsorship pays for visibility on the platform; it is not an investment in the company.']
    ],
    service: 'Event sponsorship and brand visibility'
  },
  {
    slug: 'earn-promoting-events-in-kenya', audience: 'Creators & promoters', short: 'Earn as a promoter',
    title: 'Earn Promoting Events in Kenya — 5% Referral Commission | Valor Africa',
    description: 'Creators and promoters in Kenya: join Valor Africa’s free creator programme, share tracked event links and earn 5% on eligible paid ticket sales.',
    eyebrow: 'FOR CREATORS & PROMOTERS', heading: 'Earn by promoting events',
    intro: 'Share the events your audience will love and earn a commission on the tickets they buy. Joining is free, and your dashboard shows every referral visit and eligible sale.',
    cta: ['Join the creator programme', 'partners.html'],
    featuresHeading: 'How the creator programme works',
    features: [
      ['Free to join', 'Joining the creator programme costs nothing.'],
      ['5% commission', 'Earn 5% of eligible paid ticket subtotals attributed to your link.'],
      ['30-day attribution', 'The last valid referral click counts for up to 30 days.'],
      ['Live dashboard', 'Follow referral visits, eligible sales and commission records.']
    ],
    steps: [
      ['Join free.', 'Apply to the creator programme from the partners page.'],
      ['Share your link.', 'Post your tracked links to events on your socials.'],
      ['Earn commission.', 'Eligible paid ticket sales from your link earn you 5%.']
    ],
    faq: [
      ['How much can I earn promoting events?', 'The standard commission is 5% of eligible paid ticket subtotals attributed to your link, excluding separately itemized payment fees. Earnings are not guaranteed.'],
      ['How are commissions paid?', 'Creator commissions are paid manually; your dashboard shows referral activity and commission records.']
    ],
    service: 'Creator and affiliate programme'
  }
];

function platformChrome({ url, title, description, structured, body }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <base href="/">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <meta name="robots" content="index, follow">
  <link rel="canonical" href="${url}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Valor Africa Events">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:url" content="${url}">
  <meta property="og:image" content="${SITE}/images/og-image.png">
  <meta name="twitter:card" content="summary_large_image">
${HEAD_COMMON}
  <script type="application/ld+json">
${jsonLd(structured)}
  </script>
  <script src="scripts/nav-toggle.js?v=1" defer></script>
  <script src="scripts/privacy-consent.js?v=mobile-1" defer></script>
  <script src="scripts/tickets-live.js?v=1" defer></script>
  <script src="scripts/activity-tracker.js?v=activity-tracking-1" defer></script>
</head>
<body>
${HEADER}
  <main id="main" class="wrap seo-landing">
${body}
  </main>
${FOOTER}
  <script src="scripts/social-links.js?v=1" defer></script>
</body>
</html>
`;
}

function platformLinks(currentSlug) {
  return `<section class="seo-discover" aria-labelledby="platformLinksHeading">
      <h2 id="platformLinksHeading">Valor Africa for everyone in events</h2>
      <div class="seo-discover-group"><ul>${AUDIENCE_PAGES.map((p) => `<li><a href="${p.slug}/"${p.slug === currentSlug ? ' aria-current="page"' : ''}>${esc(p.audience)}</a></li>`).join('')}<li><a href="${PLATFORM_HUB}/"${currentSlug === PLATFORM_HUB ? ' aria-current="page"' : ''}>The whole platform</a></li></ul></div>
    </section>`;
}

function audiencePage(def) {
  const url = `${SITE}/${def.slug}/`;
  const structured = {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'WebPage', '@id': `${url}#page`, name: def.heading, url, description: def.description, isPartOf: { '@id': `${SITE}/#website` }, about: { '@id': `${SITE}/#organization` }, audience: { '@type': 'Audience', audienceType: def.audience } },
      { '@type': 'Service', name: `Valor Africa ${def.service.toLowerCase()}`, serviceType: def.service, url, provider: { '@id': `${SITE}/#organization` }, areaServed: { '@type': 'Country', name: 'Kenya' }, audience: { '@type': 'Audience', audienceType: def.audience }, description: def.description },
      { '@type': 'FAQPage', mainEntity: def.faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
      { '@type': 'BreadcrumbList', itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE}/` },
        { '@type': 'ListItem', position: 2, name: 'Platform', item: `${SITE}/${PLATFORM_HUB}/` },
        { '@type': 'ListItem', position: 3, name: def.audience, item: url }
      ] }
    ]
  };
  const body = `    <nav class="seo-breadcrumbs" aria-label="Breadcrumb"><a href="index.html">Home</a> › <a href="${PLATFORM_HUB}/">Platform</a> › <span>${esc(def.audience)}</span></nav>
    <p class="eyebrow">${esc(def.eyebrow)}</p>
    <h1>${esc(def.heading)}</h1>
    <p class="seo-landing-intro">${esc(def.intro)}</p>
    <p><a class="button button-primary seo-cta" href="${def.cta[1]}">${esc(def.cta[0])}</a></p>
    <section class="seo-landing-about">
      <h2>${esc(def.featuresHeading)}</h2>
      <div class="seo-feature-grid">
        ${def.features.map(([h, p]) => `<div class="seo-feature"><h3>${esc(h)}</h3><p>${esc(p)}</p></div>`).join('\n        ')}
      </div>
    </section>
    <section class="seo-landing-about">
      <h2>How it works</h2>
      <ol class="seo-steps">
        ${def.steps.map(([h, p]) => `<li><strong>${esc(h)}</strong> ${esc(p)}</li>`).join('\n        ')}
      </ol>
    </section>
    <section class="seo-landing-about">
      <h2>Common questions</h2>
      ${def.faq.map(([q, a]) => `<details class="seo-faq"><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('\n      ')}
    </section>
    <p><a class="button button-primary seo-cta" href="${def.cta[1]}">${esc(def.cta[0])}</a> <a class="button secondary" href="${PLATFORM_HUB}/">See the whole platform</a></p>
    ${platformLinks(def.slug)}`;
  return platformChrome({ url, title: def.title, description: def.description, structured, body });
}

function platformHub(stats) {
  const url = `${SITE}/${PLATFORM_HUB}/`;
  const title = 'Valor Africa Platform — Ticketing, Talent, Sponsors & Promotion in Kenya';
  const description = 'One events platform for Kenya: ticketing with M-Pesa and QR tickets for organizers and buyers, DJ and artist booking, sponsorship and brand visibility, event branding, and creator promotion.';
  const structured = {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'WebPage', '@id': `${url}#page`, name: 'The Valor Africa platform', url, description, isPartOf: { '@id': `${SITE}/#website` }, about: { '@id': `${SITE}/#organization` } },
      {
        '@type': 'WebApplication', name: 'Valor Africa Events & Tickets', url: `${SITE}/`, applicationCategory: 'BusinessApplication', operatingSystem: 'Web browser',
        description, publisher: { '@id': `${SITE}/#organization` },
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'KES', description: 'Free to list events; 5% commission on paid tickets.' },
        featureList: ['M-Pesa ticket checkout', 'QR code tickets, one per attendee', 'Custom ticket types (VIP, early bird, kids, groups)', 'Google-ready event pages', 'DJ and artist booking with deposits', 'Event sponsorship packages', 'Valor Ads event promotion', 'Event branding and merchandise', 'Creator referral programme', 'Gift cards and Valor Wallet']
      },
      { '@type': 'ItemList', name: 'Valor Africa for each audience', itemListElement: AUDIENCE_PAGES.map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE}/${p.slug}/`, name: p.audience })) },
      { '@type': 'BreadcrumbList', itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE}/` },
        { '@type': 'ListItem', position: 2, name: 'Platform', item: url }
      ] }
    ]
  };
  const body = `    <nav class="seo-breadcrumbs" aria-label="Breadcrumb"><a href="index.html">Home</a> › <span>Platform</span></nav>
    <p class="eyebrow">THE VALOR AFRICA PLATFORM</p>
    <h1>One platform for everyone in events</h1>
    <p class="seo-landing-intro">Valor Africa connects the people who make events happen in Kenya: organizers selling tickets, fans buying them, planners and hosts, DJs and artists, creators who promote, and the brands that sponsor. Tickets are paid with M-Pesa and every guest gets their own QR code.</p>
    <p class="seo-landing-count">${stats.upcoming} upcoming events listed right now · tickets paid with M-Pesa</p>
    <section class="seo-landing-about seo-landing-wide">
      <h2>Choose what you’re here to do</h2>
      <div class="seo-feature-grid">
        ${AUDIENCE_PAGES.map((p) => `<a class="seo-feature seo-feature-link" href="${p.slug}/"><h3>${esc(p.audience)}</h3><p>${esc(p.intro)}</p><span>${esc(p.short)} →</span></a>`).join('\n        ')}
      </div>
    </section>
    <section class="seo-landing-about">
      <h2>Built for how Kenya does events</h2>
      <ol class="seo-steps">
        <li><strong>Mobile money first.</strong> M-Pesa STK push checkout and a Valor Wallet, no card needed.</li>
        <li><strong>Tickets that scan.</strong> A unique QR code for every attendee, by email and in their account.</li>
        <li><strong>Found on Google.</strong> Every event gets its own page with event data, plus city, category, weekend and holiday pages.</li>
        <li><strong>One account, every role.</strong> Organize, book talent, sponsor, promote or just buy tickets from the same account.</li>
      </ol>
    </section>
    <p><a class="button button-primary seo-cta" href="events.html">Browse events</a> <a class="button secondary" href="host.html">List your event free</a></p>`;
  return platformChrome({ url, title, description, structured, body });
}

// ---------- image sitemap ----------
// Gets event posters and branding photos into Google Images (people search for posters by
// event name). Each <url> is the page the image appears on; posters may live on the API host.
function imageSitemap(events) {
  const entry = (pageUrl, images) => `  <url>\n    <loc>${esc(pageUrl)}</loc>\n${images.map((src) => `    <image:image>\n      <image:loc>${esc(src)}</image:loc>\n    </image:image>`).join('\n')}\n  </url>`;
  const entries = [
    entry(`${SITE}/`, [`${SITE}/images/og-image.png`, `${SITE}/images/events/valor-ticket-buyer-cover.jpg`]),
    ...events.filter((e) => e.poster).map((e) => entry(eventUrl(e), [posterUrl(e)]))
  ];
  // Branding gallery: the largest optimised copy of each photo (a page may list up to 1,000 images).
  try {
    const files = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'branding-images.json'), 'utf8'));
    const images = files.map((file) => {
      const base = file.replace(/\.[^.]+$/, '');
      const size = ['w_1600', 'w_1024', 'w_640'].find((dir) => fs.existsSync(path.join(ROOT, 'images', 'optimized', dir, `${base}.jpg`)));
      return size ? `${SITE}/images/optimized/${size}/${encodeURIComponent(base)}.jpg` : null;
    }).filter(Boolean).slice(0, 1000);
    if (images.length) entries.push(entry(`${SITE}/branding.html`, images));
  } catch (error) {
    console.warn('Branding images left out of the image sitemap:', error.message);
  }
  // Valor Shop products (scripts/shop-products.json), largest optimised copy of each.
  try {
    const products = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'shop-products.json'), 'utf8'));
    const images = products.map((product) => {
      const size = ['w_1600', 'w_1024', 'w_640'].find((dir) => fs.existsSync(path.join(ROOT, 'images', 'optimized', dir, `${product.image}.jpg`)));
      return size ? `${SITE}/images/optimized/${size}/${encodeURIComponent(product.image)}.jpg` : null;
    }).filter(Boolean);
    if (images.length) entries.push(entry(`${SITE}/shop.html`, images));
  } catch (error) {
    console.warn('Shop images left out of the image sitemap:', error.message);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${entries.join('\n')}\n</urlset>\n`;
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

  // The homepage paints from data/events.json (served by the CDN) before the live API answers,
  // and every poster gets a small WebP copy next to it.
  const listing = await getJson(`${API}/api/events`);
  const listed = listing && Array.isArray(listing.events) ? listing.events : [];
  let changed = 0;
  const { posters, posterTags } = await optimizePosters([...listed, ...events], API);
  POSTER_COPIES = posters;
  let snapshotChanged = 0;
  if (listed.length) {
    snapshotChanged = writeIfChanged(path.join('data', 'events.json'),
      `${JSON.stringify({ apiBase: API, posters, posterTags, events: listed })}
`);
  }
  if (listed.length) {
    const indexPath = path.join(ROOT, 'index.html');
    const indexHtml = fs.readFileSync(indexPath, 'utf8');
    const cards = listed.slice(0, 8).map(eventCard).join('\n');
    const updatedIndex = indexHtml.replace(
      /(<div class="event-grid featured-grid poster-grid" id="featuredEvents" aria-live="polite">)[\s\S]*?(<\/div>\s*<p class="empty-state" id="homeEmpty")/,
      `$1${cards}$2`
    );
    if (updatedIndex !== indexHtml) changed += writeIfChanged('index.html', updatedIndex);
  }
  const upcoming = events.filter((e) => isUpcoming(e, now));
  const pages = definePages(upcoming, now);

  const template = fs.readFileSync(path.join(ROOT, 'event.html'), 'utf8');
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
  for (const def of AUDIENCE_PAGES) changed += writeIfChanged(path.join(def.slug, 'index.html'), audiencePage(def));
  const stats = { upcoming: upcoming.length };
  changed += writeIfChanged(path.join(PLATFORM_HUB, 'index.html'), platformHub(stats));
  const platformUrls = [PLATFORM_HUB, ...AUDIENCE_PAGES.map((p) => p.slug)]
    .map((slug) => `  <url>\n    <loc>${SITE}/${slug}/</loc>\n    <priority>0.9</priority>\n  </url>`);
  changed += writeIfChanged('sitemap-platform.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${platformUrls.join('\n')}\n</urlset>\n`);
  // The workflow commits exactly these folders (see update-events-sitemap.yml).
  changed += writeIfChanged(path.join('tools', 'seo-pages.txt'), `${[...pages.map((p) => p.slug), PLATFORM_HUB, ...AUDIENCE_PAGES.map((p) => p.slug)].join('\n')}\n`);

  const lastmodOf = (event) => (event.reviewedAt || event.updatedAt || event.createdAt || '').slice(0, 10);
  const urls = [
    ...pages.filter(isListed)
      .map((p) => `  <url>\n    <loc>${SITE}/${p.slug}/</loc>\n    <changefreq>daily</changefreq>\n    <priority>0.8</priority>\n  </url>`),
    ...upcoming.map((e) => `  <url>\n    <loc>${esc(eventUrl(e))}</loc>${lastmodOf(e) ? `\n    <lastmod>${lastmodOf(e)}</lastmod>` : ''}\n    <priority>0.9</priority>\n  </url>`)
  ];
  changed += writeIfChanged('sitemap-events.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`);
  changed += writeIfChanged('sitemap-images.xml', imageSitemap(events));
  changed += snapshotChanged;
  console.log(`${events.length} events (${upcoming.length} upcoming), ${pages.length} landing pages, ${changed} files changed.`);
}

// Shared page chrome for tools/build-video-pages.js.
module.exports = { SITE, ASSET_VERSION, HEAD_COMMON, HEADER, FOOTER, esc, jsonLd, landingAnswer };

if (require.main === module) {
  main().catch((error) => { console.error(error); process.exit(1); });
}
