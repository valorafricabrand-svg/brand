#!/usr/bin/env node
// Builds a watch page for every video in tools/videos.json (/watch/<slug>/), a gallery at
// /watch/, and sitemap-videos.xml. Google only indexes a video when it is the main content
// of its own page and the page carries VideoObject structured data with a JPG/PNG thumbnail;
// videos that only autoplay inside the homepage billboard are skipped ("not a watch page").
//
// Add a video: put the MP4 in /videos, a thumbnail JPG in /images/videos, add an entry to
// tools/videos.json, then run `node tools/build-video-pages.js` and commit the output.
'use strict';

const fs = require('fs');
const path = require('path');
const { SITE, ASSET_VERSION, HEAD_COMMON, HEADER, FOOTER, esc, jsonLd } = require('./build-seo-pages');

const ROOT = path.resolve(__dirname, '..');
const videos = JSON.parse(fs.readFileSync(path.join(__dirname, 'videos.json'), 'utf8'));

const isoDuration = (seconds) => `PT${Math.floor(seconds / 60) ? `${Math.floor(seconds / 60)}M` : ''}${Math.round(seconds % 60)}S`;
const watchPath = (video) => `watch/${video.slug}/`;
const watchUrl = (video) => `${SITE}/${watchPath(video)}`;

for (const video of videos) {
  for (const file of [video.file, video.thumbnail]) {
    if (!fs.existsSync(path.join(ROOT, file))) throw new Error(`${video.slug}: missing ${file}`);
  }
}

function videoObject(video) {
  return {
    '@type': 'VideoObject',
    '@id': `${watchUrl(video)}#video`,
    name: video.title,
    description: video.description,
    thumbnailUrl: [`${SITE}/${video.thumbnail}`],
    uploadDate: video.uploadDate,
    duration: isoDuration(video.durationSeconds),
    contentUrl: `${SITE}/${video.file}`,
    embedUrl: watchUrl(video),
    width: video.width,
    height: video.height,
    inLanguage: 'en',
    publisher: {
      '@type': 'Organization',
      name: 'Valor Africa Events & Tickets',
      logo: { '@type': 'ImageObject', url: `${SITE}/images/valor-africa-avatar.png` }
    }
  };
}

function page({ title, description, canonical, ogImage, ogType, structured, main, scripts = '' }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <base href="/">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <meta name="robots" content="index, follow, max-video-preview:-1, max-image-preview:large">
  <link rel="canonical" href="${canonical}">
  <meta property="og:type" content="${ogType}">
  <meta property="og:site_name" content="Valor Africa Events">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:url" content="${canonical}">
  <meta property="og:image" content="${ogImage}">
${scripts}  <meta name="twitter:card" content="summary_large_image">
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
  <main id="main" class="wrap seo-landing video-page">
${main}
  </main>
${FOOTER}
  <script src="scripts/social-links.js?v=1" defer></script>
</body>
</html>
`;
}

function videoCard(video) {
  return `<article class="video-card">
        <a class="video-card-thumb" href="${watchPath(video)}" aria-label="Watch ${esc(video.title)}">
          <img src="${esc(video.thumbnail)}" alt="" loading="lazy" width="640" height="${Math.round(640 * video.height / video.width)}">
          <span class="video-card-play" aria-hidden="true">▶</span>
          <span class="video-card-duration">0:${String(Math.round(video.durationSeconds)).padStart(2, '0')}</span>
        </a>
        <h3><a href="${watchPath(video)}">${esc(video.title)}</a></h3>
      </article>`;
}

function watchPage(video) {
  const others = videos.filter((v) => v.slug !== video.slug);
  const portrait = video.height > video.width;
  const structured = {
    '@context': 'https://schema.org',
    '@graph': [
      videoObject(video),
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE}/` },
          { '@type': 'ListItem', position: 2, name: 'Videos', item: `${SITE}/watch/` },
          { '@type': 'ListItem', position: 3, name: video.title, item: watchUrl(video) }
        ]
      }
    ]
  };
  return page({
    title: `${video.title} | Valor Africa Videos`,
    description: video.description,
    canonical: watchUrl(video),
    ogImage: `${SITE}/${video.thumbnail}`,
    ogType: 'video.other',
    structured,
    scripts: `  <meta property="og:video" content="${SITE}/${video.file}">
  <meta property="og:video:type" content="video/mp4">
  <meta property="og:video:width" content="${video.width}">
  <meta property="og:video:height" content="${video.height}">
`,
    main: `    <nav class="seo-breadcrumbs" aria-label="Breadcrumb"><a href="index.html">Home</a> › <a href="watch/">Videos</a> › <span>${esc(video.title)}</span></nav>
    <div class="video-watch${portrait ? ' is-portrait' : ''}">
      <video controls playsinline preload="metadata" poster="${esc(video.thumbnail)}" width="${video.width}" height="${video.height}">
        <source src="${esc(video.file)}" type="video/mp4">
        Your browser can't play this video. <a href="${esc(video.file)}">Download it</a>.
      </video>
      <div class="video-watch-copy">
        <p class="eyebrow">${esc(video.kicker)}</p>
        <h1>${esc(video.title)}</h1>
        <p class="seo-landing-intro">${esc(video.description)}</p>
        <a class="button button-primary" href="${esc(video.ctaHref)}">${esc(video.ctaText)}</a>
      </div>
    </div>
    <section class="seo-related" aria-labelledby="moreVideosHeading">
      <h2 id="moreVideosHeading">More Valor Africa videos</h2>
      <div class="video-grid">
      ${others.map(videoCard).join('\n      ')}
      </div>
    </section>`
  });
}

function galleryPage() {
  const structured = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        '@id': `${SITE}/watch/#page`,
        name: 'Valor Africa videos',
        url: `${SITE}/watch/`,
        description: 'Videos from Valor Africa Events & Tickets: festival moments, how to get tickets, and hosting events in Kenya.'
      },
      {
        '@type': 'ItemList',
        itemListElement: videos.map((video, index) => ({ '@type': 'ListItem', position: index + 1, url: watchUrl(video), name: video.title }))
      }
    ]
  };
  return page({
    title: 'Videos — Festival Moments & Event Highlights in Kenya | Valor Africa',
    description: 'Watch Valor Africa videos: live festival moments from Kenya, how to find events and buy tickets with M-Pesa, and how organizers host with Valor.',
    canonical: `${SITE}/watch/`,
    ogImage: `${SITE}/${videos[0].thumbnail}`,
    ogType: 'website',
    structured,
    main: `    <nav class="seo-breadcrumbs" aria-label="Breadcrumb"><a href="index.html">Home</a> › <span>Videos</span></nav>
    <p class="eyebrow">VALOR AFRICA EVENTS &amp; TICKETS</p>
    <h1>Valor Africa videos</h1>
    <p class="seo-landing-intro">Live moments from Kenyan festivals, a look at how to find events and get tickets on Valor Africa, and how organizers grow their events with us.</p>
    <div class="video-grid">
      ${videos.map(videoCard).join('\n      ')}
    </div>`
  });
}

function write(relative, content) {
  const file = path.join(ROOT, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

for (const video of videos) write(path.join('watch', video.slug, 'index.html'), watchPage(video));
write(path.join('watch', 'index.html'), galleryPage());

const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">
  <url>
    <loc>${SITE}/watch/</loc>
  </url>
${videos.map((video) => `  <url>
    <loc>${watchUrl(video)}</loc>
    <video:video>
      <video:thumbnail_loc>${SITE}/${video.thumbnail}</video:thumbnail_loc>
      <video:title>${esc(video.title)}</video:title>
      <video:description>${esc(video.description)}</video:description>
      <video:content_loc>${SITE}/${video.file}</video:content_loc>
      <video:duration>${Math.round(video.durationSeconds)}</video:duration>
      <video:publication_date>${video.uploadDate}</video:publication_date>
      <video:family_friendly>yes</video:family_friendly>
    </video:video>
  </url>`).join('\n')}
</urlset>
`;
write('sitemap-videos.xml', sitemap);
console.log(`${videos.length} watch pages, gallery, and sitemap-videos.xml written (styles v=${ASSET_VERSION}).`);
