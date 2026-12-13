(function () {
  'use strict';
  const api = window.valorEventsApi;
  const escapeDate = (value) => new Date(value).toLocaleString('en-KE', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Africa/Nairobi' });
  const saveAccess = (order) => window.sessionStorage.setItem(`valor-order-${order.orderId}`, order.accessToken);
  const formatTicketPrice = (amount, currency) => Number(amount) === 0
    ? 'Free'
    : new Intl.NumberFormat('en-KE', {
      style: 'currency',
      currency: currency || 'KES',
      maximumFractionDigits: 0
    }).format(Number(amount));

  function showError(element, message) {
    element.textContent = message;
    element.classList.add('error');
  }

  // ---------- "page could not load" scene ----------
  // An original illustration: the Valor bull straining against a giant event ticket. Pure SVG + CSS
  // animation (styles/events.css, .load-problem), so it works even when nothing else loads.
  const BULL_SCENE = `<svg class="bull-scene" viewBox="0 0 340 210" role="img" aria-label="A bull pushing hard against a giant event ticket that will not budge">
    <ellipse class="bull-ground-shadow" cx="170" cy="188" rx="150" ry="9"/>
    <g class="bull-dust">
      <circle cx="58" cy="182" r="7"/><circle cx="44" cy="178" r="5"/><circle cx="70" cy="184" r="4"/>
    </g>
    <g class="bull-ticket">
      <rect x="222" y="54" width="100" height="128" rx="12"/>
      <circle class="bull-ticket-notch" cx="222" cy="118" r="10"/><circle class="bull-ticket-notch" cx="322" cy="118" r="10"/>
      <line class="bull-ticket-perf" x1="236" y1="118" x2="308" y2="118"/>
      <text x="272" y="88" text-anchor="middle" class="bull-ticket-small">ADMIT ONE</text>
      <text x="272" y="108" text-anchor="middle" class="bull-ticket-big">VALOR</text>
      <text x="272" y="146" text-anchor="middle" class="bull-ticket-small">YOUR EVENT</text>
      <rect class="bull-ticket-code" x="252" y="154" width="40" height="14" rx="2"/>
    </g>
    <g class="bull">
      <path class="bull-tail" d="M62 112c-16 4-22 18-20 34" />
      <ellipse class="bull-tail-tuft" cx="42" cy="150" rx="6" ry="9"/>
      <g class="bull-leg bull-leg-back-far"><rect x="78" y="140" width="15" height="40" rx="7"/><rect class="bull-hoof" x="77" y="174" width="17" height="8" rx="3"/></g>
      <g class="bull-leg bull-leg-front-far"><rect x="160" y="140" width="15" height="40" rx="7"/><rect class="bull-hoof" x="159" y="174" width="17" height="8" rx="3"/></g>
      <path class="bull-body" d="M60 120c0-26 26-42 62-42 22 0 36-8 58-6 26 2 34 20 32 40-2 22-18 34-44 36H96c-22 0-36-10-36-28z"/>
      <path class="bull-belly" d="M92 140c18 8 58 8 82 0" />
      <g class="bull-leg bull-leg-back"><rect x="92" y="142" width="16" height="40" rx="7"/><rect class="bull-hoof" x="91" y="176" width="18" height="8" rx="3"/></g>
      <g class="bull-leg bull-leg-front"><rect x="176" y="142" width="16" height="40" rx="7"/><rect class="bull-hoof" x="175" y="176" width="18" height="8" rx="3"/></g>
      <g class="bull-head">
        <path class="bull-horn" d="M196 92c-4-14 2-26 14-30-6 10-6 18-2 26z"/>
        <path class="bull-horn" d="M214 96c4-12 14-18 26-16-10 4-16 10-18 20z"/>
        <path class="bull-face" d="M190 98c12-8 34-6 38 10 3 12 2 26-4 34-6 7-20 8-30 2-10-6-14-20-12-32 1-6 3-11 8-14z"/>
        <ellipse class="bull-muzzle" cx="214" cy="140" rx="14" ry="10"/>
        <circle class="bull-nostril" cx="209" cy="140" r="2"/><circle class="bull-nostril" cx="219" cy="140" r="2"/>
        <path class="bull-ring" d="M208 148a6 6 0 0 0 12 0"/>
        <ellipse class="bull-ear" cx="190" cy="104" rx="9" ry="5" transform="rotate(-25 190 104)"/>
        <circle class="bull-eye" cx="206" cy="114" r="3.2"/>
        <path class="bull-brow" d="M200 107l11 3"/>
        <path class="bull-sweat" d="M232 104c3 5 4 8 2 10s-5 1-5-2 1-5 3-8z"/>
      </g>
    </g>
    <g class="bull-steam"><circle cx="236" cy="150" r="3"/><circle cx="242" cy="146" r="2"/></g>
  </svg>`;

  // Builds the problem card. compact: a slim notice placed above content that is already on the page.
  function loadProblem({ title, message, compact = false }) {
    const card = document.createElement('section');
    card.className = `load-problem${compact ? ' is-compact' : ''}`;
    card.setAttribute('role', 'alert');
    const art = document.createElement('div');
    art.className = 'load-problem-art';
    art.innerHTML = BULL_SCENE;
    const text = document.createElement('div');
    text.className = 'load-problem-text';
    const heading = document.createElement(compact ? 'p' : 'h1');
    heading.className = 'load-problem-title';
    heading.textContent = title;
    const body = document.createElement('p');
    body.className = 'load-problem-message';
    body.textContent = message;
    const actions = document.createElement('div');
    actions.className = 'load-problem-actions';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'button button-primary';
    retry.innerHTML = '<span aria-hidden="true">↻</span> Try again';
    retry.addEventListener('click', () => window.location.reload());
    const browse = document.createElement('a');
    browse.className = 'button secondary';
    browse.href = 'events.html';
    browse.textContent = 'Browse events';
    actions.append(retry, browse);
    text.append(heading, body, actions);
    card.append(art, text);
    return card;
  }

  // ---------- countdown ----------
  // Live days/hours/minutes/seconds to the start; "Happening now" while it runs; "ended" after.
  function createCountdown(startsAt, endsAt) {
    const start = Date.parse(startsAt);
    if (!Number.isFinite(start)) return null;
    const parsedEnd = Date.parse(endsAt);
    const end = Number.isFinite(parsedEnd) && parsedEnd > start ? parsedEnd : start + 3 * 60 * 60 * 1000;
    const wrap = document.createElement('div');
    wrap.className = 'event-countdown-timer';
    const units = [['days', 86400], ['hours', 3600], ['minutes', 60], ['seconds', 1]].map(([label, size]) => {
      const box = document.createElement('div');
      box.className = 'event-countdown-unit';
      const value = document.createElement('strong');
      const caption = document.createElement('span');
      caption.textContent = label;
      box.append(value, caption);
      return { box, value, size, label };
    });
    const status = document.createElement('p');
    status.className = 'event-countdown-status';
    let lastSpoken = '';
    let timer = 0;
    const render = () => {
      if (!wrap.isConnected && timer) { window.clearInterval(timer); return; }
      const now = Date.now();
      if (now >= end) {
        wrap.className = 'event-countdown-timer is-ended';
        status.textContent = 'This event has ended';
        wrap.replaceChildren(status);
        window.clearInterval(timer);
        return;
      }
      if (now >= start) {
        wrap.className = 'event-countdown-timer is-live';
        status.innerHTML = '<span class="event-countdown-live-dot" aria-hidden="true"></span> Happening now';
        wrap.replaceChildren(status);
        return;
      }
      let left = Math.floor((start - now) / 1000);
      units.forEach((unit) => {
        const amount = Math.floor(left / unit.size);
        left -= amount * unit.size;
        unit.value.textContent = String(amount).padStart(2, '0');
        unit.amount = amount;
      });
      if (!units[0].box.isConnected) wrap.replaceChildren(...units.map((unit) => unit.box));
      // Screen readers hear the time left once a minute, not every second.
      const spoken = `Starts in ${units[0].amount} days, ${units[1].amount} hours and ${units[2].amount} minutes`;
      if (spoken !== lastSpoken) { lastSpoken = spoken; wrap.setAttribute('aria-label', spoken); }
    };
    wrap.setAttribute('role', 'timer');
    render();
    timer = window.setInterval(render, 1000);
    return wrap;
  }

  // ---------- add to calendar ----------
  const calendarStamp = (time) => new Date(time).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const icsText = (value) => String(value || '')
    .replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  // iCalendar lines are folded at 75 bytes; a continuation line starts with a space.
  const foldIcsLine = (line) => {
    const out = [];
    let current = '';
    let bytes = 0;
    for (const char of line) {
      const size = new TextEncoder().encode(char).length;
      if (bytes + size > (out.length ? 74 : 75)) { out.push(current); current = ''; bytes = 0; }
      current += char;
      bytes += size;
    }
    out.push(current);
    return out.join('\r\n ');
  };

  function createCalendarMenu(event, pageUrl) {
    const start = Date.parse(event.startsAt);
    if (!Number.isFinite(start)) return null;
    const parsedEnd = Date.parse(event.endsAt);
    const end = Number.isFinite(parsedEnd) && parsedEnd > start ? parsedEnd : start + 3 * 60 * 60 * 1000;
    const format = String(event.format || '').toLowerCase();
    // The location text often already contains the venue and city; add each only when it is missing.
    const place = [event.location, event.venueName, event.city].reduce((text, part) => {
      const value = String(part || '').trim();
      return !value || text.toLowerCase().includes(value.toLowerCase()) ? text : (text ? `${text}, ${value}` : value);
    }, '');
    const location = format === 'virtual' ? pageUrl : place;
    const summary = String(event.description || '').trim();
    const details = `${summary.length > 400 ? `${summary.slice(0, 397)}…` : summary}${summary ? '\n\n' : ''}Tickets and details: ${pageUrl}`;

    const menu = document.createElement('details');
    menu.className = 'event-calendar-menu';
    const toggle = document.createElement('summary');
    toggle.className = 'event-calendar-toggle';
    toggle.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4M12 13v5M9.5 15.5h5"/></svg><span>Add to calendar</span>';
    const list = document.createElement('div');
    list.className = 'event-calendar-options';
    const option = (label, href, extra = {}) => {
      const link = document.createElement('a');
      link.className = 'event-calendar-option';
      link.href = href;
      link.textContent = label;
      Object.assign(link, extra);
      link.addEventListener('click', () => {
        window.valorTrack?.('add_to_calendar', { eventId: event.id, value: label });
        menu.open = false;
      });
      return link;
    };
    const google = new URL('https://calendar.google.com/calendar/render');
    google.search = new URLSearchParams({
      action: 'TEMPLATE', text: event.title, dates: `${calendarStamp(start)}/${calendarStamp(end)}`, details, location
    }).toString();
    const outlook = new URL('https://outlook.live.com/calendar/0/action/compose');
    outlook.search = new URLSearchParams({
      path: '/calendar/action/compose', rru: 'addevent', subject: event.title,
      startdt: new Date(start).toISOString(), enddt: new Date(end).toISOString(), body: details, location
    }).toString();
    const ics = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Valor Africa Events//Event calendar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      `UID:${icsText(event.id || event.slug || calendarStamp(start))}@valorafrica.co.ke`,
      `DTSTAMP:${calendarStamp(Date.now())}`,
      `DTSTART:${calendarStamp(start)}`,
      `DTEND:${calendarStamp(end)}`,
      `SUMMARY:${icsText(event.title)}`,
      `DESCRIPTION:${icsText(details)}`,
      location ? `LOCATION:${icsText(location)}` : '',
      `URL:${icsText(pageUrl)}`,
      'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(`Tomorrow: ${event.title}`)}`, 'TRIGGER:-P1D', 'END:VALARM',
      'END:VEVENT', 'END:VCALENDAR'
    ].filter(Boolean).map(foldIcsLine).join('\r\n');
    const fileName = `${String(event.slug || event.title || 'event').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'event'}.ics`;
    const icsOption = option('Apple / other calendar (.ics)', `data:text/calendar;charset=utf-8,${encodeURIComponent(ics)}`, { download: fileName });
    list.append(
      option('Google Calendar', google.href, { target: '_blank', rel: 'noopener noreferrer' }),
      option('Outlook', outlook.href, { target: '_blank', rel: 'noopener noreferrer' }),
      icsOption
    );
    menu.append(toggle, list);
    // Close when clicking elsewhere or pressing Escape.
    document.addEventListener('click', (clickEvent) => { if (menu.open && !menu.contains(clickEvent.target)) menu.open = false; });
    menu.addEventListener('keydown', (keyEvent) => { if (keyEvent.key === 'Escape' && menu.open) { menu.open = false; toggle.focus(); } });
    return menu;
  }

  function createLoveButton(loved) {
    const loveButton = document.createElement('button');
    loveButton.type = 'button';
    loveButton.className = 'ticket-love';
    loveButton.setAttribute('aria-pressed', String(Boolean(loved)));
    loveButton.setAttribute('aria-label', loved ? 'Remove love for this event' : 'Show that you loved this event');
    const heart = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    heart.setAttribute('viewBox', '0 0 24 24');
    heart.setAttribute('aria-hidden', 'true');
    heart.classList.add('ticket-love-icon');
    const heartPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    heartPath.setAttribute('d', 'M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 0 0-.1-7.8Z');
    heart.appendChild(heartPath);
    const loveText = document.createElement('span');
    loveText.textContent = loved ? 'You loved this event' : 'I loved this event';
    loveButton.append(heart, loveText);
    return { loveButton, loveText };
  }

  function createStarRatingInput(initialValue) {
    const wrap = document.createElement('div');
    wrap.className = 'star-rating-input';
    wrap.setAttribute('role', 'radiogroup');
    wrap.setAttribute('aria-label', 'Rating out of 5 stars');
    let value = initialValue || 0;
    const starPath = 'M12 2.6l2.9 6 6.6.9-4.8 4.6 1.2 6.6L12 17.4l-5.9 3.3 1.2-6.6-4.8-4.6 6.6-.9z';
    const buttons = [1, 2, 3, 4, 5].map((n) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'star-rating-star';
      button.setAttribute('aria-label', `${n} ${n === 1 ? 'star' : 'stars'}`);
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('viewBox', '0 0 24 24');
      icon.setAttribute('aria-hidden', 'true');
      const iconPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      iconPath.setAttribute('d', starPath);
      icon.appendChild(iconPath);
      button.appendChild(icon);
      button.addEventListener('mouseenter', () => paint(n));
      button.addEventListener('focus', () => paint(n));
      button.addEventListener('click', () => {
        value = value === n ? 0 : n;
        paint(value);
        wrap.dispatchEvent(new CustomEvent('change'));
      });
      wrap.appendChild(button);
      return button;
    });
    function paint(upTo) {
      buttons.forEach((button, index) => button.classList.toggle('is-filled', index < upTo));
    }
    wrap.addEventListener('mouseleave', () => paint(value));
    paint(value);
    return {
      element: wrap,
      getValue: () => value || null,
      setValue: (next) => { value = next || 0; paint(value); }
    };
  }

  function createTicketFeedback(ticket) {
    const feedback = document.createElement('section');
    feedback.className = 'ticket-feedback';
    feedback.setAttribute('aria-label', `Feedback for ${ticket.eventTitle}`);

    const { loveButton, loveText } = createLoveButton(ticket.loved);

    const reviewForm = document.createElement('form');
    reviewForm.className = 'ticket-review-form';
    const reviewHeading = document.createElement('h3');
    reviewHeading.textContent = 'Rate & review this event';

    const hasEnded = Boolean(ticket.endsAt) && new Date(ticket.endsAt).getTime() <= Date.now();
    if (!hasEnded) {
      const notYet = document.createElement('p');
      notYet.className = 'ticket-review-pending';
      notYet.textContent = ticket.endsAt
        ? `You'll be able to rate this event once it ends, on ${new Date(ticket.endsAt).toLocaleDateString('en-KE', { dateStyle: 'medium' })}.`
        : "You'll be able to rate this event once it has ended.";
      reviewForm.append(reviewHeading, notYet);
      feedback.append(loveButton, reviewForm);
      loveButton.addEventListener('click', async () => {
        loveButton.disabled = true;
        try {
          const saved = await api(`/api/account/events/${encodeURIComponent(ticket.eventId)}/feedback`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${window.valorAccountToken()}` },
            body: JSON.stringify({
              loved: loveButton.getAttribute('aria-pressed') !== 'true',
              rating: ticket.rating || null,
              review: ticket.review || ''
            })
          });
          loveButton.setAttribute('aria-pressed', String(saved.loved));
          loveButton.setAttribute('aria-label', saved.loved ? 'Remove love for this event' : 'Show that you loved this event');
          loveText.textContent = saved.loved ? 'You loved this event' : 'I loved this event';
        } catch (error) {
          console.error('Could not update favorite:', error.message);
        } finally {
          loveButton.disabled = false;
        }
      });
      return feedback;
    }

    const starInput = createStarRatingInput(ticket.rating);
    const starField = document.createElement('div');
    starField.className = 'star-rating-field';
    const starFieldLabel = document.createElement('span');
    starFieldLabel.textContent = 'Your rating';
    starField.append(starFieldLabel, starInput.element);

    const reviewLabel = document.createElement('label');
    reviewLabel.textContent = 'Your review (optional)';
    const reviewInput = document.createElement('textarea');
    reviewInput.name = 'review';
    reviewInput.maxLength = 1200;
    reviewInput.rows = 3;
    reviewInput.placeholder = 'What did you think of the event?';
    reviewInput.value = ticket.review || '';
    reviewLabel.appendChild(reviewInput);

    const saveButton = document.createElement('button');
    saveButton.type = 'submit';
    saveButton.className = 'button button-primary';
    saveButton.textContent = 'Save review';
    const status = document.createElement('p');
    status.className = 'ticket-feedback-status';
    status.setAttribute('role', 'status');
    reviewForm.append(reviewHeading, starField, reviewLabel, saveButton, status);

    const saveFeedback = async (loved, successMessage) => {
      loveButton.disabled = true;
      saveButton.disabled = true;
      status.classList.remove('error');
      status.textContent = '';
      try {
        const saved = await api(`/api/account/events/${encodeURIComponent(ticket.eventId)}/feedback`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${window.valorAccountToken()}` },
          body: JSON.stringify({
            loved,
            rating: starInput.getValue(),
            review: reviewInput.value
          })
        });
        loveButton.setAttribute('aria-pressed', String(saved.loved));
        loveButton.setAttribute('aria-label', saved.loved ? 'Remove love for this event' : 'Show that you loved this event');
        loveText.textContent = saved.loved ? 'You loved this event' : 'I loved this event';
        starInput.setValue(saved.rating);
        status.textContent = successMessage(saved);
      } catch (error) {
        status.textContent = error.message;
        status.classList.add('error');
      } finally {
        loveButton.disabled = false;
        saveButton.disabled = false;
      }
    };

    loveButton.addEventListener('click', () => {
      const loved = loveButton.getAttribute('aria-pressed') !== 'true';
      saveFeedback(loved, (saved) => saved.loved ? 'Thanks for sharing the love!' : 'Your love was removed.');
    });
    reviewForm.addEventListener('submit', (submitEvent) => {
      submitEvent.preventDefault();
      if (!starInput.getValue() && !reviewInput.value.trim()) {
        status.textContent = 'Choose a star rating or write a review before saving.';
        status.classList.add('error');
        return;
      }
      saveFeedback(loveButton.getAttribute('aria-pressed') === 'true', () => 'Your review has been saved.');
    });
    feedback.append(loveButton, reviewForm);
    return feedback;
  }

  function loadPublicEventReviews(event) {
    const root = document.querySelector('.event-detail-main') || document.getElementById('eventDetails');
    if (!root || !event.id) return;
    const section = document.createElement('section');
    section.className = 'event-public-reviews';
    section.innerHTML = '<div class="event-review-heading"><h2>What people say</h2><p>Loading reviews…</p></div>';
    root.appendChild(section);

    api('/api/events/' + encodeURIComponent(event.id) + '/reviews').then((data) => {
      const heading = section.querySelector('.event-review-heading');
      const countLabel = data.ratingCount
        ? `${data.averageRating.toFixed(1)} out of 5 · ${data.ratingCount} ${data.ratingCount === 1 ? 'rating' : 'ratings'}`
        : data.loveCount
          ? `${data.loveCount} ${data.loveCount === 1 ? 'person loves' : 'people love'} this event`
          : 'No ratings yet';
      heading.innerHTML = '';
      const title = document.createElement('h2');
      title.textContent = 'What people say';
      const summary = document.createElement('p');
      summary.className = 'event-review-summary';
      if (data.ratingCount) {
        summary.textContent = '★'.repeat(Math.round(data.averageRating)) + '☆'.repeat(5 - Math.round(data.averageRating)) + '  ' + countLabel;
      } else {
        summary.textContent = countLabel;
      }
      heading.append(title, summary);

      if (!data.reviews.length) {
        const empty = document.createElement('p');
        empty.className = 'event-review-empty';
        empty.textContent = 'Reviews from attendees will appear here once they share them.';
        section.appendChild(empty);
        return;
      }
      const list = document.createElement('div');
      list.className = 'event-review-list';
      data.reviews.forEach((review) => {
        const article = document.createElement('article');
        article.className = 'event-review-item';
        const name = document.createElement('strong');
        name.textContent = review.displayName;
        const stars = document.createElement('span');
        stars.className = 'event-review-stars';
        stars.textContent = review.rating ? '★'.repeat(review.rating) + '☆'.repeat(5 - review.rating) : 'Valor attendee';
        const comment = document.createElement('p');
        comment.textContent = review.review;
        article.append(name, stars, comment);
        list.appendChild(article);
      });
      section.appendChild(list);
    }).catch(() => {
      section.querySelector('.event-review-heading p').textContent = 'Reviews are temporarily unavailable.';
    });
  }

  function loadEventFeedback(event) {
    if (!event.id) return;
    const token = window.valorAccountToken();
    const root = document.querySelector('.event-feedback-slot') || document.querySelector('.event-detail-poster-wrap') || document.getElementById('eventDetails');
    if (!token) {
      const signIn = document.createElement('a');
      signIn.className = 'ticket-love event-detail-love';
      signIn.href = 'account.html?returnTo=' + encodeURIComponent(window.location.pathname + window.location.search + window.location.hash);
      signIn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" class="ticket-love-icon"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 0 0-.1-7.8Z"/></svg><span>Sign in to save or review</span>';
      const note = document.createElement('p');
      note.className = 'ticket-review-pending';
      note.textContent = 'Ticket holders can rate and review this event after it ends.';
      root.append(signIn, note);
      return;
    }
    const status = document.createElement('p');
    status.className = 'ticket-feedback-status';
    status.setAttribute('role', 'status');
    status.textContent = 'Loading your event feedback…';
    root.appendChild(status);
    api('/api/account/events/' + encodeURIComponent(event.id) + '/feedback', { headers: { Authorization: 'Bearer ' + token } }).then((saved) => {
      status.remove();
      if (saved.hasTicket) {
        const feedback = createTicketFeedback({
          eventId: event.id,
          eventTitle: event.title,
          loved: saved.loved,
          rating: saved.rating,
          review: saved.review,
          endsAt: saved.endsAt || event.endsAt
        });
        feedback.classList.add('event-detail-feedback');
        root.appendChild(feedback);
        return;
      }

      const { loveButton, loveText } = createLoveButton(saved.loved);
      loveButton.classList.add('event-detail-love');
      loveButton.addEventListener('click', async () => {
        loveButton.disabled = true;
        try {
          const updated = await api('/api/account/events/' + encodeURIComponent(event.id) + '/feedback', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + token },
            body: JSON.stringify({
              loved: loveButton.getAttribute('aria-pressed') !== 'true',
              rating: saved.rating,
              review: saved.review
            })
          });
          loveButton.setAttribute('aria-pressed', String(updated.loved));
          loveButton.setAttribute('aria-label', updated.loved ? 'Remove from favorites' : 'Add to favorites');
          loveText.textContent = updated.loved ? 'You loved this event' : 'I loved this event';
          window.valorTrack?.('favorite', {
            eventId: event.id, value: updated.loved ? 'loved' : 'unloved', category: event.category, city: event.city
          });
        } catch (error) {
          console.error('Could not update favorite:', error.message);
        } finally {
          loveButton.disabled = false;
        }
      });
      const note = document.createElement('p');
      note.className = 'ticket-review-pending';
      note.append('Ticket holders can leave a rating or review after the event ends. ');
      const ticketsLink = document.createElement('a');
      ticketsLink.href = 'my-tickets.html';
      ticketsLink.textContent = 'Open tickets & feedback';
      note.appendChild(ticketsLink);
      root.append(loveButton, note);
    }).catch((error) => { status.textContent = error.message; status.classList.add('error'); });
  }

  function recordEventView(event) {
    if (!event.id) return;
    window.valorTrack?.('event_view', { eventId: event.id, category: event.category, city: event.city });
    api('/api/events/' + encodeURIComponent(event.id) + '/views', {
      method: 'POST',
      body: JSON.stringify({ valorAdClickId: window.valorAdBookingClickId?.(event.id) || '' })
    })
      .catch((error) => { console.error('Could not record this event view:', error.message); });
    const token = window.valorAccountToken();
    if (!token) return;
    api('/api/account/events/' + encodeURIComponent(event.id) + '/view', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token }
    }).catch((error) => { console.error('Could not record this event view:', error.message); });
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

  // Turns the checkout form into a one-glance ticket box: tappable ticket choices, a − / +
  // quantity stepper, payment buttons and a running total. The original <select>s stay in the
  // form (hidden) and remain the source of truth, so every checkout rule keeps working: each tap
  // sets the select and fires the same change events a person using the dropdown would.
  function enhanceTicketForm(form, event) {
    const select = form.elements.ticketType;
    const quantity = form.elements.quantity;
    const payment = form.elements.paymentMethod;
    const submit = form.querySelector('[type=submit]');
    const ticketFor = (name) => event.tickets.find((ticket) => ticket.name === name);
    const fire = (element, ...types) => types.forEach((type) => element.dispatchEvent(new Event(type, { bubbles: true })));
    let syncQueued = false;

    // Ticket choices.
    const tierField = select.closest('label');
    tierField.classList.add('is-mirrored');
    const tiers = document.createElement('fieldset');
    tiers.className = 'ticket-tier-list';
    const tiersLegend = document.createElement('legend');
    tiersLegend.textContent = 'Choose your ticket';
    tiers.appendChild(tiersLegend);
    tierField.after(tiers);
    const signature = (element) => Array.from(element.options).map((option) => `${option.value}:${option.disabled}:${option.textContent}`).join('|');
    let tiersKey = '';
    const renderTiers = () => {
      const key = signature(select);
      if (key === tiersKey) {
        tiers.querySelectorAll('.ticket-tier input').forEach((input) => { input.checked = input.value === select.value; });
        return;
      }
      tiersKey = key;
      tiers.querySelectorAll('.ticket-tier').forEach((node) => node.remove());
      Array.from(select.options).forEach((option) => {
        const ticket = ticketFor(option.value) || { name: option.value };
        const label = document.createElement('label');
        label.className = 'ticket-tier';
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = 'ticketTierChoice';
        input.value = option.value;
        input.checked = option.value === select.value;
        input.disabled = option.disabled;
        input.addEventListener('change', () => {
          select.value = option.value;
          fire(select, 'change');
        });
        const text = document.createElement('span');
        text.className = 'ticket-tier-text';
        const name = document.createElement('strong');
        name.textContent = ticket.name;
        text.appendChild(name);
        const extra = [];
        if (ticket.admits > 1) extra.push(`Admits ${ticket.admits}`);
        if (ticket.saleEnds && ticket.regularPrice && Date.parse(ticket.saleEnds) > Date.now()) {
          extra.push(`Offer ends ${new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(new Date(ticket.saleEnds))}`);
        }
        if (option.disabled) extra.push('Sign in with a funded wallet to buy');
        if (extra.length) {
          const small = document.createElement('small');
          small.textContent = extra.join(' · ');
          text.appendChild(small);
        }
        const price = document.createElement('span');
        price.className = 'ticket-tier-price';
        if (ticket.regularPrice && Number(ticket.regularPrice) > Number(ticket.price)) {
          const was = document.createElement('s');
          was.textContent = formatTicketPrice(ticket.regularPrice, ticket.currency);
          price.appendChild(was);
        }
        const now = document.createElement('b');
        now.textContent = formatTicketPrice(ticket.price, ticket.currency);
        price.appendChild(now);
        label.append(input, text, price);
        tiers.appendChild(label);
      });
    };

    // Quantity stepper around the existing number box.
    const quantityField = quantity.closest('label');
    quantityField.classList.add('ticket-qty-field');
    const stepper = document.createElement('div');
    stepper.className = 'ticket-qty';
    const stepButton = (label, text, delta) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ticket-qty-step';
      button.textContent = text;
      button.setAttribute('aria-label', label);
      button.addEventListener('click', () => {
        const max = Number(quantity.max) || 10;
        const next = Math.min(max, Math.max(1, (Number(quantity.value) || 1) + delta));
        if (String(next) === quantity.value) return;
        quantity.value = String(next);
        fire(quantity, 'input', 'change');
      });
      return button;
    };
    const minus = stepButton('One ticket fewer', '−', -1);
    const plus = stepButton('One more ticket', '+', 1);
    quantity.before(stepper);
    stepper.append(minus, quantity, plus);
    quantity.inputMode = 'numeric';

    // Payment buttons, rebuilt whenever the available methods change.
    const payField = payment.closest('label');
    payField.classList.add('is-mirrored');
    const pays = document.createElement('fieldset');
    pays.className = 'ticket-pay-list';
    const paysLegend = document.createElement('legend');
    paysLegend.textContent = 'Pay with';
    pays.appendChild(paysLegend);
    payField.after(pays);
    let paysKey = '';
    const renderPays = () => {
      const options = Array.from(payment.options).filter((option) => !option.disabled);
      pays.hidden = payField.hidden || payment.disabled || options.length === 0;
      const key = signature(payment);
      if (key === paysKey) {
        pays.querySelectorAll('.ticket-pay input').forEach((input) => { input.checked = input.value === payment.value; });
        return;
      }
      paysKey = key;
      pays.querySelectorAll('.ticket-pay').forEach((node) => node.remove());
      options.forEach((option) => {
        const label = document.createElement('label');
        label.className = 'ticket-pay';
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = 'payChoice';
        input.value = option.value;
        input.checked = option.value === payment.value;
        input.addEventListener('change', () => {
          payment.value = option.value;
          fire(payment, 'change');
        });
        const text = document.createElement('span');
        text.textContent = option.textContent;
        label.append(input, text);
        pays.appendChild(label);
      });
    };

    // The running total, just above the pay button.
    const total = document.createElement('p');
    total.className = 'ticket-total';
    total.setAttribute('aria-live', 'polite');
    submit.before(total);
    const renderTotal = () => {
      const ticket = ticketFor(select.value);
      const count = Math.max(1, Number(quantity.value) || 1);
      if (!ticket) { total.hidden = true; return; }
      total.hidden = false;
      const what = document.createElement('span');
      what.textContent = `${count} × ${ticket.name}`;
      const amount = document.createElement('strong');
      amount.textContent = formatTicketPrice(Number(ticket.price) * count, ticket.currency);
      total.replaceChildren(what, amount);
      const max = Number(quantity.max) || 10;
      minus.disabled = count <= 1;
      plus.disabled = count >= max;
    };

    const sync = () => {
      syncQueued = false;
      renderTiers();
      renderPays();
      renderTotal();
    };
    // Runs after the form's own change handlers, which may switch the payment method.
    const queueSync = () => {
      if (syncQueued) return;
      syncQueued = true;
      setTimeout(sync, 0);
    };
    select.addEventListener('change', queueSync);
    payment.addEventListener('change', queueSync);
    quantity.addEventListener('input', queueSync);
    new MutationObserver(queueSync).observe(payment, { childList: true, subtree: true, attributes: true, characterData: true });
    new MutationObserver(queueSync).observe(select, { childList: true, subtree: true, attributes: true });
    new MutationObserver(queueSync).observe(payField, { attributes: true, attributeFilter: ['hidden'] });

    // Signed out: say so before someone fills in the form, not after they press pay.
    if (!window.valorAccountToken()) {
      const signIn = document.createElement('div');
      signIn.className = 'ticket-signin';
      const text = document.createElement('p');
      text.innerHTML = '<strong>Sign in to get tickets</strong><span>Free account, takes a minute. You come straight back here.</span>';
      const link = document.createElement('a');
      link.className = 'button secondary';
      link.href = `account.html?returnTo=${encodeURIComponent(`${window.location.pathname}${window.location.search}#eventTicketForm`)}`;
      link.textContent = 'Sign in';
      link.addEventListener('click', () => window.valorTrack?.('checkout_signin', { eventId: event.id }));
      signIn.append(text, link);
      form.querySelector('h2')?.after(signIn);
    }

    // Count the start of a checkout once: the first tap inside the ticket box.
    let started = false;
    const markStarted = () => {
      if (started) return;
      started = true;
      if (typeof window.valorTrackMeta === 'function') window.valorTrackMeta('InitiateCheckout', window.valorMetaContent);
      window.valorTrackTikTok?.('InitiateCheckout', {
        content_type: 'product',
        content_ids: [String(event.id)],
        description: event.title,
        currency: event.tickets[0]?.currency || 'KES'
      });
      window.valorTrack?.('checkout_start', { eventId: event.id });
    };
    form.addEventListener('pointerdown', markStarted, { once: true });
    form.addEventListener('focusin', markStarted, { once: true });

    sync();
    return { sync, markStarted };
  }

  // Phones: a slim bar pinned to the bottom with the price and one button that jumps to the
  // ticket box. It steps aside whenever the ticket box itself is on screen.
  function createBuyBar(event, form, onStart) {
    const prices = event.tickets.map((ticket) => Number(ticket.price)).filter(Number.isFinite);
    if (!prices.length) return;
    const lowest = Math.min(...prices);
    const currency = event.tickets[0].currency;
    const bar = document.createElement('div');
    bar.className = 'event-buy-bar';
    const price = document.createElement('p');
    const caption = document.createElement('span');
    caption.textContent = lowest === 0 ? 'Tickets' : prices.length > 1 ? 'Tickets from' : 'Ticket';
    const amount = document.createElement('strong');
    amount.textContent = formatTicketPrice(lowest, currency);
    price.append(caption, amount);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button button-primary';
    button.textContent = 'Get tickets';
    button.addEventListener('click', () => {
      onStart();
      form.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
      const first = form.querySelector('.ticket-tier input:checked, .ticket-tier input:not(:disabled)');
      setTimeout(() => first?.focus({ preventScroll: true }), 450);
    });
    bar.append(price, button);
    document.body.appendChild(bar);
    document.body.classList.add('has-buy-bar');
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(([entry]) => bar.classList.toggle('is-away', entry.isIntersecting), { threshold: 0.15 }).observe(form);
    }
  }

  async function loadEventDetails() {
    const root = document.getElementById('eventDetails');
    if (!root) return;
    try {
      const params = new URLSearchParams(window.location.search);
      const slug = params.get('slug') || window.valorEventSlug || null;
      const previewId = params.get('preview');
      const sharedEvent = params.get('share');
      let event;
      if (slug) {
        ({ event } = await api(`/api/events/by-slug/${encodeURIComponent(slug)}`));
      } else if (sharedEvent) {
        event = JSON.parse(sharedEvent);
        if (!event || typeof event.title !== 'string' || !Array.isArray(event.tickets)) {
          throw new Error('This shared event link is invalid.');
        }
      } else if (previewId) {
        const preview = window.sessionStorage.getItem(`valor-preview-event-${previewId}`);
        if (!preview) throw new Error('This event preview has expired. Browse events and select it again.');
        event = JSON.parse(preview);
      } else {
        throw new Error('This event link is incomplete.');
      }
      root.classList.add('event-detail-card');
      document.title = `${event.title} | Valor Africa Events`;
      const isPublishedEvent = Boolean(slug);
      const eventDescription = event.description || `Event details and tickets for ${event.title} on Valor Africa Events.`;
      // Published events have a pre-rendered page at /event/<slug>/ (tools/build-seo-pages.js);
      // that is the URL search engines should index.
      const canonical = isPublishedEvent
        ? new URL(`event/${encodeURIComponent(slug)}/`, window.location.origin + '/')
        : new URL('event.html', document.baseURI);
      const setMeta = (selector, name, content) => {
        let element = document.head.querySelector(selector);
        if (!element) {
          element = document.createElement('meta');
          element.name = name;
          document.head.appendChild(element);
        }
        element.content = content;
      };
      setMeta('meta[name="description"]', 'description', eventDescription);
      setMeta('meta[name="robots"]', 'robots', isPublishedEvent ? 'index, follow' : 'noindex, nofollow');
      if (isPublishedEvent) {
        let canonicalLink = document.head.querySelector('link[rel="canonical"]');
        if (!canonicalLink) {
          canonicalLink = document.createElement('link');
          canonicalLink.rel = 'canonical';
          document.head.appendChild(canonicalLink);
        }
        canonicalLink.href = canonical.href;

        const setOpenGraph = (property, content) => {
          let element = document.head.querySelector(`meta[property="${property}"]`);
          if (!element) {
            element = document.createElement('meta');
            element.setAttribute('property', property);
            document.head.appendChild(element);
          }
          element.content = content;
        };
        setOpenGraph('og:type', 'event');
        setOpenGraph('og:title', document.title);
        setOpenGraph('og:description', eventDescription);
        setOpenGraph('og:url', canonical.href);
        if (event.poster) {
          setOpenGraph('og:image', new URL(event.poster, window.valorEventsApiBase || window.location.href).href);
        }

        const physicalLocation = {
          '@type': 'Place',
          name: event.venueName || event.location,
          address: {
            '@type': 'PostalAddress',
            streetAddress: event.venueName || event.location,
            addressLocality: event.city || event.location,
            addressCountry: 'KE'
          }
        };
        const virtualLocation = {
          '@type': 'VirtualLocation',
          url: canonical.href
        };
        const format = String(event.format || 'Physical').toLowerCase();
        const eventSchema = {
          '@context': 'https://schema.org',
          '@type': 'Event',
          name: event.title,
          description: eventDescription,
          startDate: new Date(event.startsAt).toISOString(),
          eventStatus: 'https://schema.org/EventScheduled',
          eventAttendanceMode: format === 'virtual'
            ? 'https://schema.org/OnlineEventAttendanceMode'
            : format === 'hybrid'
              ? 'https://schema.org/MixedEventAttendanceMode'
              : 'https://schema.org/OfflineEventAttendanceMode',
          location: format === 'virtual'
            ? virtualLocation
            : format === 'hybrid'
              ? [physicalLocation, virtualLocation]
              : physicalLocation,
          organizer: {
            '@type': 'Organization',
            name: 'Valor Africa Events',
            url: 'https://valorafrica.co.ke/'
          },
          url: canonical.href
        };
        if (event.endsAt) eventSchema.endDate = new Date(event.endsAt).toISOString();
        eventSchema.image = event.poster
          ? new URL(event.poster, window.valorEventsApiBase || window.location.href).href
          : new URL('images/events/valor-event-default.jpg', document.baseURI).href;
        if (Array.isArray(event.tickets) && event.tickets.length) {
          eventSchema.offers = event.tickets.map((ticket) => ({
            '@type': 'Offer',
            name: ticket.name,
            price: Number(ticket.price),
            priceCurrency: ticket.currency || 'KES',
            url: canonical.href
          }));
        }
        // Pre-rendered /event/<slug>/ pages already carry fuller structured data in their HTML.
        if (!window.valorEventSlug) {
          let schema = document.getElementById('eventStructuredData');
          if (!schema) {
            schema = document.createElement('script');
            schema.id = 'eventStructuredData';
            schema.type = 'application/ld+json';
            document.head.appendChild(schema);
          }
          schema.textContent = JSON.stringify(eventSchema);
        }
        window.valorMetaContent = {
          content_name: event.title,
          content_category: event.category || 'Event',
          content_ids: [String(event.id)],
          content_type: 'event'
        };
        if (typeof window.valorTrackMeta === 'function') {
          window.valorTrackMeta('ViewContent', window.valorMetaContent);
        }
        window.valorTrackTikTok?.('ViewContent', {
          content_type: 'product',
          content_ids: [String(event.id)],
          description: event.title,
          currency: event.tickets[0]?.currency || 'KES'
        });
      }
      // ---- Layout: a slim header and the ticket box on the right; poster, about and reviews on
      // the left. On phones it becomes one column: poster, header, tickets, then the rest.
      const heading = document.createElement('h1');
      heading.textContent = event.title;
      const head = document.createElement('div');
      head.className = 'event-detail-head';
      const categories = document.createElement('div');
      categories.className = 'event-detail-categories';
      [event.category, ...(event.tags || [])]
        .filter((tag) => tag && !/^Showtime:/i.test(tag))
        .slice(0, 3)
        .forEach((category) => {
          const tag = document.createElement('span');
          tag.textContent = category;
          categories.appendChild(tag);
        });
      if (event.soldOut) {
        const soldOutBadge = document.createElement('span');
        soldOutBadge.className = 'event-detail-sold-out-badge';
        soldOutBadge.textContent = 'SOLD OUT';
        categories.appendChild(soldOutBadge);
      }

      const timeZone = event.timezone || 'Africa/Nairobi';
      const start = new Date(event.startsAt);
      const end = event.endsAt ? new Date(event.endsAt) : null;
      const dateFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone });
      const timeFormat = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone });
      const zoneLabel = timeZone === 'Africa/Nairobi'
        ? 'EAT'
        : (new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' }).formatToParts(start).find((part) => part.type === 'timeZoneName')?.value || '');
      const isMidnight = (date) => timeFormat.format(date) === '12:00 AM';
      const sameDay = !end || dateFormat.format(end) === dateFormat.format(start);
      const dateText = sameDay ? dateFormat.format(start) : `${dateFormat.format(start)} – ${dateFormat.format(end)}`;
      // Organizers who skip the time leave it at midnight: say so rather than show "0:00 – 0:00".
      const timeText = isMidnight(start) && (!end || isMidnight(end))
        ? 'Time to be announced'
        : `${timeFormat.format(start)}${end && !isMidnight(end) ? ` – ${timeFormat.format(end)}` : ''} ${zoneLabel}`.trim();

      const facts = document.createElement('ul');
      facts.className = 'event-quick-facts';
      const addFact = (icon, mainText, subText, link) => {
        if (!mainText) return;
        const item = document.createElement('li');
        item.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>`;
        const text = document.createElement('div');
        const main = document.createElement('strong');
        main.textContent = mainText;
        text.appendChild(main);
        if (subText || link) {
          const sub = document.createElement('span');
          if (subText) sub.append(subText);
          if (link) {
            if (subText) sub.append(' · ');
            sub.appendChild(link);
          }
          text.appendChild(sub);
        }
        item.appendChild(text);
        facts.appendChild(item);
      };
      addFact('<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>', dateText, timeText);
      const format = String(event.format || 'Physical').toLowerCase();
      const venueName = String(event.venueName || '').trim();
      const place = String(event.location || '').trim();
      const venueMain = venueName || place || (format === 'virtual' ? 'Online event' : 'Venue to be announced');
      // Address parts not already in the venue name, each once ("Ngong Racecourse, Nairobi, Nairobi" → nothing new).
      const venueSub = [...new Set([...place.split(','), String(event.city || '')].map((part) => part.trim()).filter(Boolean))]
        .filter((part) => !venueMain.toLowerCase().includes(part.toLowerCase()))
        .join(', ');
      let directions = null;
      if (format !== 'virtual' && (venueName || place)) {
        directions = document.createElement('a');
        directions.href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([venueName, place, event.city].filter(Boolean).join(', '))}`;
        directions.target = '_blank';
        directions.rel = 'noopener noreferrer';
        directions.textContent = 'Directions';
        directions.addEventListener('click', () => window.valorTrack?.('directions', { eventId: event.id }));
      }
      addFact('<path d="M12 21s7-6.4 7-11.5A7 7 0 0 0 5 9.5C5 14.6 12 21 12 21Z"/><circle cx="12" cy="9.5" r="2.5"/>', venueMain, format === 'hybrid' ? [venueSub, 'also online'].filter(Boolean).join(' · ') : venueSub, directions);
      if (Array.isArray(event.performers) && event.performers.length) {
        addFact('<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-3.6 3.5-5.5 7-5.5s6.2 1.9 7 5.5"/>', event.performers.join(', '), 'Line-up');
      }

      // Countdown to the start and "Add to calendar", side by side under the date and venue.
      const timing = document.createElement('div');
      timing.className = 'event-timing';
      const countdown = createCountdown(event.startsAt, event.endsAt);
      const calendarMenu = createCalendarMenu(event, canonical.href);
      if (countdown) timing.appendChild(countdown);
      if (calendarMenu && Date.parse(event.endsAt || event.startsAt) > Date.now()) timing.appendChild(calendarMenu);
      head.append(categories, heading, facts);
      if (timing.childElementCount) head.appendChild(timing);

      const image = document.createElement('img');
      image.className = 'event-detail-poster';
      const apiPoster = event.poster
        ? new URL(event.poster, window.valorEventsApiBase || window.location.href).href
        : 'images/events/valor-event-default.jpg';
      // Prefer the small WebP copy on the CDN (tools/optimize-posters.js); fall back to the API.
      const posterCopy = /^\/uploads\/events\/([A-Za-z0-9-]{8,80})\.(?:jpe?g|png|webp|gif)$/.exec(event.poster || '');
      image.fetchPriority = 'high';
      image.decoding = 'async';
      if (posterCopy) {
        image.addEventListener('error', () => { image.src = apiPoster; }, { once: true });
        image.src = new URL(`images/posters/w_960/${posterCopy[1]}.webp`, document.baseURI).href;
      } else {
        image.src = apiPoster;
      }
      image.alt = `${event.title} poster`;
      const posterWrap = document.createElement('div');
      posterWrap.className = 'event-detail-poster-wrap';
      posterWrap.appendChild(image);

      const lowestTicket = event.tickets.slice().sort((left, right) => Number(left.price) - Number(right.price))[0];
      const lowestLabel = lowestTicket ? formatTicketPrice(lowestTicket.price, lowestTicket.currency) : '';
      const endTime = Date.parse(event.endsAt || '') || (Date.parse(event.startsAt) + 12 * 3600000);
      const hasEnded = endTime <= Date.now();

      const side = document.createElement('div');
      side.className = 'event-detail-side';
      side.appendChild(head);
      const ticketBox = document.createElement('section');
      ticketBox.className = 'event-ticket-box';
      ticketBox.setAttribute('aria-label', 'Tickets');
      if (!slug) {
        const list = document.createElement('ul');
        list.className = 'event-detail-ticket-list';
        event.tickets.forEach((ticket) => {
          const item = document.createElement('li');
          const name = document.createElement('span');
          name.textContent = ticket.admits > 1 ? `${ticket.name} (admits ${ticket.admits})` : ticket.name;
          const amount = document.createElement('strong');
          amount.textContent = formatTicketPrice(ticket.price, ticket.currency);
          item.append(name, amount);
          list.appendChild(item);
        });
        const previewNote = document.createElement('p');
        previewNote.className = 'event-detail-secure-note';
        previewNote.textContent = 'This is a preview listing. Ticket checkout is available for events published through Valor Africa.';
        ticketBox.append(list, previewNote);
      } else if (hasEnded || event.soldOut || !event.tickets.length) {
        const closed = document.createElement('div');
        closed.className = 'event-ticket-closed';
        const title = document.createElement('strong');
        title.textContent = hasEnded ? 'This event has ended' : event.soldOut ? 'Sold out' : 'Tickets are not on sale yet';
        const note = document.createElement('p');
        note.append(hasEnded ? 'Thanks to everyone who came. ' : 'Check back soon, or ');
        const more = document.createElement('a');
        more.href = 'events.html';
        more.textContent = hasEnded ? 'Find your next event' : 'find another great event';
        note.appendChild(more);
        closed.append(title, note);
        ticketBox.appendChild(closed);
      }
      side.appendChild(ticketBox);

      const main = document.createElement('div');
      main.className = 'event-detail-main';
      main.appendChild(posterWrap);
      if (slug) {
        // "Save" (love) and, for ticket holders after the event, rating and review.
        const feedbackSlot = document.createElement('div');
        feedbackSlot.className = 'event-feedback-slot';
        main.appendChild(feedbackSlot);
        // Share the public pre-rendered event page for every published event.
        const shareUrl = canonical.href;
        const shareActions = document.createElement('div');
        shareActions.className = 'event-card-actions event-share-row';
        const shareButton = document.createElement('button');
        shareButton.type = 'button';
        shareButton.className = 'event-share-button';
        shareButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3.5M7.5 8 12 3.5 16.5 8"/><path d="M5 12.5V19a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19v-6.5"/></svg><span>Share</span>';
        const feedback = document.createElement('span');
        feedback.className = 'event-share-feedback';
        feedback.setAttribute('role', 'status');
        feedback.setAttribute('aria-live', 'polite');
        shareButton.addEventListener('click', async () => {
          const shareText = `Check out ${event.title} on Valor Africa`;
          try {
            if (navigator.share) {
              await navigator.share({ title: event.title, text: shareText, url: shareUrl });
            } else {
              await navigator.clipboard.writeText(shareUrl);
              feedback.textContent = 'Event link copied.';
            }
          } catch (error) {
            if (error.name !== 'AbortError') feedback.textContent = `Could not share this event: ${error.message}`;
          }
        });
        const whatsappLink = document.createElement('a');
        whatsappLink.className = 'event-share-button';
        whatsappLink.href = `https://wa.me/?text=${encodeURIComponent(`Check out ${event.title} on Valor Africa: ${shareUrl}`)}`;
        whatsappLink.target = '_blank';
        whatsappLink.rel = 'noopener noreferrer';
        whatsappLink.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l1.2-3.6A8 8 0 1 1 8 19z"/><path d="M9 9.5c.3 2.2 2.3 4.2 4.5 4.6l1.1-1.1 1.8.8-.4 1.6c-3.6.4-7.7-3.6-7.3-7.2l1.6-.4.8 1.8z"/></svg><span>WhatsApp</span>';
        shareButton.addEventListener('click', () => window.valorTrack?.('share', { eventId: event.id, value: 'native' }));
        whatsappLink.addEventListener('click', () => window.valorTrack?.('share', { eventId: event.id, value: 'whatsapp' }));
        shareActions.append(shareButton, whatsappLink, feedback);
        main.appendChild(shareActions);
      }
      const paragraphs = String(event.description || '').split(/\r?\n\s*\r?\n/).map((text) => text.trim()).filter(Boolean);
      if (paragraphs.length) {
        const about = document.createElement('section');
        about.className = 'event-detail-about';
        const aboutTitle = document.createElement('h2');
        aboutTitle.textContent = 'About this event';
        const aboutText = document.createElement('div');
        aboutText.className = 'event-detail-description';
        paragraphs.forEach((text) => {
          const paragraph = document.createElement('p');
          paragraph.textContent = text;
          aboutText.appendChild(paragraph);
        });
        about.append(aboutTitle, aboutText);
        // Long descriptions start folded so the page stays short; one tap opens the rest.
        if (paragraphs.join(' ').length > 480) {
          aboutText.classList.add('is-folded');
          const more = document.createElement('button');
          more.type = 'button';
          more.className = 'event-detail-more';
          more.textContent = 'Read more';
          more.setAttribute('aria-expanded', 'false');
          more.addEventListener('click', () => {
            const open = aboutText.classList.toggle('is-folded') === false;
            more.textContent = open ? 'Show less' : 'Read more';
            more.setAttribute('aria-expanded', String(open));
          });
          about.appendChild(more);
        }
        main.appendChild(about);
      }

      const layout = document.createElement('div');
      layout.className = 'event-detail-layout';
      layout.append(main, side);
      root.replaceChildren(layout);
      if (slug) {
        loadPublicEventReviews(event);
        loadEventFeedback(event);
        recordEventView(event);
      }
      const form = document.getElementById('eventTicketForm');
      if (!slug || ticketBox.childElementCount || !form) {
        form?.setAttribute('hidden', '');
        return;
      }
      // The checkout form lives in the ticket box, right under the date and venue.
      ticketBox.append(form, document.getElementById('pageFeedback'));
      const select = form.elements.ticketType;
      const isMovieListing = /movie|cinema|film/i.test(`${event.category || ''} ${event.tags?.join(' ') || ''}`);
      // Seated movie screenings sell one seat per ticket, so group tickets are not offered there.
      select.replaceChildren(...event.tickets.filter((ticket) => !(isMovieListing && ticket.admits > 1)).map((ticket) => new Option(
        `${ticket.name} · ${formatTicketPrice(ticket.price, ticket.currency)}${ticket.admits > 1 ? ` (admits ${ticket.admits})` : ''}`,
        ticket.name
      )));
      form.hidden = false;
      const ticketUi = enhanceTicketForm(form, event);
      createBuyBar(event, form, ticketUi.markStarted);
      const giftFields = document.getElementById('giftFields');
      const deliveryRadios = form.querySelectorAll('[name="deliveryType"]');
      const updateGiftFields = () => {
        const isGift = form.elements.deliveryType.value === 'gift';
        giftFields.hidden = !isGift;
        form.elements.giftRecipientName.required = isGift;
        form.elements.giftRecipientContact.required = isGift;
      };
      deliveryRadios.forEach((radio) => radio.addEventListener('change', updateGiftFields));
      updateGiftFields();

      const movieSelection = document.getElementById('movieSelection');
      const seatSelection = document.getElementById('seatSelection');
      const seatSelectionNote = document.getElementById('seatSelectionNote');
      let selectedSeats = [];
      const isMovie = /movie|cinema|film/i.test(`${event.category || ''} ${event.tags?.join(' ') || ''}`);
      if (isMovie) {
        movieSelection.hidden = false;
        const showtimes = event.tags
          .map((tag) => typeof tag === 'string' ? tag.match(/^Showtime:\s*(.+)$/i)?.[1] : '')
          .filter((value) => value && !Number.isNaN(Date.parse(value)))
          .map((value) => new Date(value));
        if (!showtimes.length) showtimes.push(new Date(event.startsAt));
        form.elements.showtimeAt.replaceChildren(...showtimes.map((showtime) => new Option(
          new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(showtime),
          showtime.toISOString()
        )));

        const soldSeats = new Set();
        const loadSoldSeats = async () => {
          selectedSeats = [];
          soldSeats.clear();
          try {
            const response = await api(`/api/events/${encodeURIComponent(event.id)}/seats?showtimeAt=${encodeURIComponent(form.elements.showtimeAt.value)}`);
            (response.soldSeats || []).forEach((seat) => soldSeats.add(seat));
          } catch (_) { /* Seat inventory remains available until checkout validation. */ }
          const quantity = Number(form.elements.quantity.value) || 1;
          const capacity = Math.min(Number(event.capacity) || 64, 64);
          seatSelection.replaceChildren();
          const rows = Math.ceil(capacity / 8);
          for (let index = 0; index < capacity; index += 1) {
            const row = String.fromCharCode(65 + Math.floor(index / 8));
            const label = `${row}${(index % 8) + 1}`;
            const seat = document.createElement('button');
            seat.type = 'button';
            seat.className = 'seat-button';
            seat.textContent = label;
            if (soldSeats.has(label)) {
              seat.disabled = true;
              seat.classList.add('sold');
              seat.title = 'Seat already booked';
            } else {
              seat.addEventListener('click', () => {
                if (selectedSeats.includes(label)) {
                  selectedSeats = selectedSeats.filter((entry) => entry !== label);
                } else if (selectedSeats.length < quantity) {
                  selectedSeats.push(label);
                }
                Array.from(seatSelection.children).forEach((button) => button.classList.toggle('selected', selectedSeats.includes(button.textContent)));
                seatSelectionNote.textContent = `${selectedSeats.length}/${quantity} seats selected`;
              });
            }
            seatSelection.appendChild(seat);
          }
          seatSelectionNote.textContent = `0/${quantity} seats selected`;
        };
        form.elements.showtimeAt.addEventListener('change', loadSoldSeats);
        form.elements.quantity.addEventListener('change', () => {
          if (selectedSeats.length > Number(form.elements.quantity.value)) selectedSeats = selectedSeats.slice(0, Number(form.elements.quantity.value));
          Array.from(seatSelection.children).forEach((button) => button.classList.toggle('selected', selectedSeats.includes(button.textContent)));
          seatSelectionNote.textContent = `${selectedSeats.length}/${Number(form.elements.quantity.value)} seats selected`;
        });
        loadSoldSeats();
      }
      const health = await api('/api/health');
      const stripePaymentsConfigured = Boolean(health.stripePaymentsConfigured);
      const nowpaymentsConfigured = Boolean(health.nowpaymentsConfigured);
      const paypalConfigured = Boolean(health.paypalConfigured);
      const googlePayConfigured = Boolean(health.googlePayConfigured);
      const applePayServerConfigured = Boolean(health.applePayConfigured);
      const applePayConfiguredForDevice = applePayServerConfigured &&
        Boolean(window.valorApplePay && window.valorApplePay.isSupported());
      const nowpaymentsKesPerUsd = Number(health.nowpaymentsKesPerUsd);
      const googlePayKesPerUsd = Number(health.googlePayKesPerUsd);
      const applePayKesPerUsd = Number(health.applePayKesPerUsd);
      const paymentSelect = form.elements.paymentMethod;
      syncPaymentOption(paymentSelect, 'mpesa', Boolean(health.paymentsConfigured), 'M-Pesa');
      syncPaymentOption(paymentSelect, 'stripe', stripePaymentsConfigured, 'Card (Visa / Mastercard)');
      syncPaymentOption(paymentSelect, 'nowpayments', nowpaymentsConfigured, 'Cryptocurrency');
      syncPaymentOption(paymentSelect, 'paypal', paypalConfigured, 'PayPal');
      syncPaymentOption(paymentSelect, 'googlepay', googlePayConfigured, 'Google Pay');
      syncPaymentOption(paymentSelect, 'applepay', applePayConfiguredForDevice, 'Apple Pay');
      if (!paymentSelect.value) paymentSelect.value = 'wallet';
      if (!health.paymentsConfigured && form.elements.paymentMethod.value === 'mpesa') {
        form.elements.paymentMethod.value = paypalConfigured
          ? 'paypal'
          : googlePayConfigured ? 'googlepay'
            : applePayConfiguredForDevice ? 'applepay'
              : nowpaymentsConfigured ? 'nowpayments'
              : stripePaymentsConfigured ? 'stripe' : 'wallet';
      }
      const anyOnlinePaymentConfigured = Boolean(health.paymentsConfigured || stripePaymentsConfigured || nowpaymentsConfigured || paypalConfigured || googlePayConfigured || applePayConfiguredForDevice);
      const hasFreeTickets = event.tickets.some((ticket) => Number(ticket.price) === 0);
      const accountToken = window.valorAccountToken();
      if (!anyOnlinePaymentConfigured) {
        event.tickets.forEach((ticket) => {
          if (Number(ticket.price) > 0 && !accountToken) {
            const option = Array.from(select.options).find((entry) => entry.value === ticket.name);
            if (option) option.disabled = true;
          }
        });
        const freeTicket = event.tickets.find((ticket) => Number(ticket.price) === 0);
        if (freeTicket) select.value = freeTicket.name;
      }
      if (!anyOnlinePaymentConfigured && !hasFreeTickets && !accountToken) {
        const button = form.querySelector('[type=submit]');
        button.disabled = true;
        showError(document.getElementById('pageFeedback'), 'Paid checkout is not available yet. Please try again later or use a funded wallet after signing in.');
      } else if (!anyOnlinePaymentConfigured) {
        document.getElementById('pageFeedback').textContent = 'M-Pesa, Stripe, NOWPayments, PayPal, Google Pay, and Apple Pay are unavailable; free registration and funded Valor Wallet payments remain available.';
      }
      const paymentMethod = form.elements.paymentMethod;
      const phoneInput = form.elements.phone;
      const cryptoPriceNote = document.getElementById('nowpaymentsPriceNote');
      const googlePayPriceNote = document.getElementById('googlePayPriceNote');
      const googlePayButtonContainer = document.getElementById('googlePayButtonContainer');
      const googlePayStatus = document.getElementById('googlePayStatus');
      const applePayPriceNote = document.getElementById('applePayPriceNote');
      const applePayButtonContainer = document.getElementById('applePayButtonContainer');
      const applePayStatus = document.getElementById('applePayStatus');
      let googlePayReady = false;
      let googlePayPreparation = null;
      let googlePaySubmitting = false;
      let applePayReady = false;
      let applePayPreparation = null;
      let applePaySubmitting = false;
      const submitButton = form.querySelector('[type=submit]');
      const prepareGooglePay = () => {
        const accountToken = window.valorAccountToken();
        if (!googlePayConfigured || !accountToken || googlePayReady || googlePayPreparation) return;
        googlePayStatus.textContent = 'Preparing Google Pay…';
        googlePayStatus.hidden = false;
        googlePayPreparation = window.valorGooglePay.prepare({ api, accountToken })
          .then(() => {
            googlePayReady = true;
            if (paymentMethod.value === 'googlepay') {
              window.valorGooglePay.mountButton(googlePayButtonContainer, submitGooglePayTicket);
              googlePayButtonContainer.hidden = false;
              googlePayStatus.hidden = true;
              submitButton.hidden = true;
            }
          })
          .catch((error) => {
            googlePayOption.disabled = true;
            googlePayOption.textContent = 'Google Pay unavailable';
            const fallback = ['mpesa','paypal','googlepay','applepay','nowpayments','stripe','wallet'].find((method) =>
              Array.from(paymentMethod.options).some((option) => option.value === method && !option.disabled)
            );
            if (fallback) paymentMethod.value = fallback;
            updatePaymentFields();
            googlePayStatus.textContent = error.message;
            googlePayStatus.hidden = false;
          })
          .finally(() => { googlePayPreparation = null; });
      };
      const prepareApplePay = () => {
        const accountToken = window.valorAccountToken();
        if (!applePayConfiguredForDevice || !accountToken || applePayReady || applePayPreparation) return;
        applePayStatus.textContent = 'Preparing Apple Pay…';
        applePayStatus.hidden = false;
        applePayPreparation = window.valorApplePay.prepare({ api, accountToken })
          .then(() => {
            applePayReady = true;
            if (paymentMethod.value === 'applepay') {
              window.valorApplePay.mountButton(applePayButtonContainer, submitApplePayTicket);
              applePayButtonContainer.hidden = false;
              applePayStatus.hidden = true;
              submitButton.hidden = true;
            }
          })
          .catch((error) => {
            applePayOption.disabled = true;
            applePayOption.textContent = 'Apple Pay unavailable';
            const fallback = ['mpesa','paypal','googlepay','applepay','nowpayments','stripe','wallet'].find((method) =>
              Array.from(paymentMethod.options).some((option) => option.value === method && !option.disabled)
            );
            if (fallback) paymentMethod.value = fallback;
            updatePaymentFields();
            applePayStatus.textContent = error.message;
            applePayStatus.hidden = false;
          })
          .finally(() => { applePayPreparation = null; });
      };
      const updateCryptoPriceNote = () => {
        const ticket = event.tickets.find((entry) => entry.name === select.value);
        if (paymentMethod.value !== 'nowpayments' || !nowpaymentsConfigured ||
            !Number.isFinite(nowpaymentsKesPerUsd) || nowpaymentsKesPerUsd <= 0 ||
            Number(ticket && ticket.price) === 0) {
          cryptoPriceNote.hidden = true;
          cryptoPriceNote.textContent = '';
          return;
        }
        const quantity = Number(form.elements.quantity.value);
        if (!ticket || !Number.isSafeInteger(quantity) || quantity < 1) {
          cryptoPriceNote.hidden = true;
          return;
        }
        const amountKes = Number(ticket.price) * quantity;
        const amountUsd = Math.round((amountKes / nowpaymentsKesPerUsd) * 100) / 100;
        cryptoPriceNote.textContent = `Crypto invoice: KES ${amountKes.toLocaleString('en-KE')} ≈ USD ${amountUsd.toFixed(2)} (1 USD = KES ${nowpaymentsKesPerUsd.toLocaleString('en-KE')}). The USD amount is fixed when checkout starts.`;
        cryptoPriceNote.hidden = false;
      };
      const updatePaymentFields = () => {
        const selectedTicket = event.tickets.find((entry) => entry.name === select.value);
        const isFreeTicket = Number(selectedTicket && selectedTicket.price) === 0;
        if (!isFreeTicket) {
          const selectedOption = Array.from(paymentMethod.options).find((option) => option.value === paymentMethod.value);
          if (selectedOption && selectedOption.disabled) {
            const fallback = ['mpesa','paypal','googlepay','applepay','nowpayments','stripe','wallet'].find((method) =>
              Array.from(paymentMethod.options).some((option) => option.value === method && !option.disabled)
            );
            if (fallback) paymentMethod.value = fallback;
          }
        }
        const usesWallet = !isFreeTicket && paymentMethod.value === 'wallet';
        const usesStripe = !isFreeTicket && paymentMethod.value === 'stripe';
        const usesNowpayments = !isFreeTicket && paymentMethod.value === 'nowpayments';
        const usesPaypal = !isFreeTicket && paymentMethod.value === 'paypal';
        const usesGooglePay = !isFreeTicket && paymentMethod.value === 'googlepay';
        const usesApplePay = !isFreeTicket && paymentMethod.value === 'applepay';
        const paymentMethodLabel = paymentMethod.closest('label');
        if (paymentMethodLabel) paymentMethodLabel.hidden = isFreeTicket;
        paymentMethod.disabled = isFreeTicket;
        phoneInput.required = isFreeTicket || (!usesWallet && !usesNowpayments && !usesPaypal && !usesGooglePay && !usesApplePay);
        phoneInput.disabled = !isFreeTicket && (usesWallet || usesNowpayments || usesPaypal || usesGooglePay || usesApplePay);
        const phoneLabel = phoneInput.closest('label');
        if (phoneLabel) {
          phoneLabel.hidden = !isFreeTicket && (usesWallet || usesNowpayments || usesPaypal || usesGooglePay || usesApplePay);
          phoneLabel.firstChild.textContent = isFreeTicket
            ? 'WhatsApp number'
            : usesStripe ? 'Contact phone number' : 'Safaricom M-Pesa number';
        }
        submitButton.textContent = isFreeTicket ? 'Get free ticket' : usesPaypal ? 'Continue to PayPal' : `Pay with ${usesWallet
          ? 'Valor Wallet'
          : usesStripe ? 'Stripe Checkout' : usesNowpayments ? 'NOWPayments' : usesGooglePay ? 'Google Pay' : usesApplePay ? 'Apple Pay' : 'M-Pesa'}`;
        if (googlePayButtonContainer) {
          googlePayButtonContainer.hidden = !usesGooglePay || !googlePayReady;
        }
        if (googlePayStatus && !usesGooglePay) googlePayStatus.hidden = true;
        if (applePayButtonContainer) {
          applePayButtonContainer.hidden = !usesApplePay || !applePayReady;
        }
        if (applePayStatus && !usesApplePay) applePayStatus.hidden = true;
        if (googlePayPriceNote) {
          const ticket = event.tickets.find((entry) => entry.name === select.value);
          const quantity = Number(form.elements.quantity.value) || 1;
          const totalKes = Number(ticket && ticket.price) * quantity;
          const amountUsd = Math.round((totalKes / googlePayKesPerUsd) * 100) / 100;
          googlePayPriceNote.hidden = !usesGooglePay || !Number.isFinite(amountUsd) || amountUsd <= 0 ||
            !Number.isFinite(googlePayKesPerUsd) || googlePayKesPerUsd <= 0;
          googlePayPriceNote.textContent = googlePayPriceNote.hidden
            ? ''
            : `Google Pay total: USD ${amountUsd.toFixed(2)} (KES ${totalKes.toLocaleString('en-KE')} at 1 USD = KES ${googlePayKesPerUsd.toLocaleString('en-KE')}).`;
        }
        if (applePayPriceNote) {
          const ticket = event.tickets.find((entry) => entry.name === select.value);
          const quantity = Number(form.elements.quantity.value) || 1;
          const totalKes = Number(ticket && ticket.price) * quantity;
          const amountUsd = Math.round((totalKes / applePayKesPerUsd) * 100) / 100;
          applePayPriceNote.hidden = !usesApplePay || !Number.isFinite(amountUsd) || amountUsd <= 0 ||
            !Number.isFinite(applePayKesPerUsd) || applePayKesPerUsd <= 0;
          applePayPriceNote.textContent = applePayPriceNote.hidden
            ? ''
            : `Apple Pay total: USD ${amountUsd.toFixed(2)} (KES ${totalKes.toLocaleString('en-KE')} at 1 USD = KES ${applePayKesPerUsd.toLocaleString('en-KE')}).`;
        }
        if (usesGooglePay) {
          if (!window.valorAccountToken()) {
            submitButton.hidden = false;
            if (googlePayStatus && googlePayConfigured) {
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
          if (!window.valorAccountToken()) {
            submitButton.hidden = false;
            if (applePayStatus && applePayConfiguredForDevice) {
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
        updateCryptoPriceNote();
      };
      const submitGooglePayTicket = async () => {
        if (googlePaySubmitting || !form.reportValidity()) return;
        const accountToken = window.valorAccountToken();
        if (!accountToken) return;
        const ticket = event.tickets.find((entry) => entry.name === select.value);
        const quantity = Number(form.elements.quantity.value);
        if (!ticket || Number(ticket.price) <= 0 ||
            !Number.isSafeInteger(quantity) || quantity < 1) {
          showError(document.getElementById('pageFeedback'), 'Choose a valid paid ticket and quantity.');
          return;
        }
        if (isMovie && selectedSeats.length !== quantity) {
          showError(document.getElementById('pageFeedback'), `Choose exactly ${quantity} seat(s).`);
          return;
        }
        const totalKes = Number(ticket.price) * quantity;
        const amountUsd = Math.round((totalKes / googlePayKesPerUsd) * 100) / 100;
        if (!Number.isFinite(amountUsd) || amountUsd < 0.01) {
          showError(document.getElementById('pageFeedback'), 'This ticket total is below the minimum Google Pay amount.');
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
          order = await api('/api/orders/tickets', {
            method: 'POST',
            headers: { Authorization: `Bearer ${accountToken}` },
            body: JSON.stringify({
              eventId: event.id,
              ticketType: select.value,
              quantity,
              buyerName: form.elements.buyerName.value,
              phone: '',
              paymentMethod: 'googlepay',
              googlePayQuotedAmountUsd: amountUsd,
              giftRecipientName: form.elements.deliveryType.value === 'gift' ? form.elements.giftRecipientName.value : '',
              giftRecipientContact: form.elements.deliveryType.value === 'gift' ? form.elements.giftRecipientContact.value : '',
              giftMessage: form.elements.deliveryType.value === 'gift' ? form.elements.giftMessage.value : '',
              showtimeAt: isMovie ? form.elements.showtimeAt.value : '',
              seatLabels: isMovie ? selectedSeats : [],
              affiliateReferralToken: window.valorAffiliateReferralToken(),
              sponsorshipClickId: window.valorSponsorshipClickId(event.id),
              valorAdClickId: window.valorAdBookingClickId?.(event.id) || '',
              marketingConsent: window.valorMarketingConsentGranted?.() === true
            })
          });
          saveAccess(order);
          await api(`/api/orders/${encodeURIComponent(order.orderId)}/googlepay-capture`, {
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
            saveAccess(order);
            window.location.assign(`order.html?orderId=${encodeURIComponent(order.orderId)}`);
            return;
          }
          showError(document.getElementById('pageFeedback'), error.message);
          googlePayStatus.hidden = true;
        } finally {
          googlePaySubmitting = false;
        }
      };
      const submitApplePayTicket = async () => {
        if (applePaySubmitting || !form.reportValidity()) return;
        const accountToken = window.valorAccountToken();
        if (!accountToken) return;
        const ticket = event.tickets.find((entry) => entry.name === select.value);
        const quantity = Number(form.elements.quantity.value);
        if (!ticket || Number(ticket.price) <= 0 ||
            !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10) {
          showError(document.getElementById('pageFeedback'), 'Choose a valid paid ticket and quantity.');
          return;
        }
        if (isMovie && selectedSeats.length !== quantity) {
          showError(document.getElementById('pageFeedback'), `Choose exactly ${quantity} seat(s).`);
          return;
        }
        const totalKes = Number(ticket.price) * quantity;
        const amountUsd = Math.round((totalKes / applePayKesPerUsd) * 100) / 100;
        if (!Number.isFinite(amountUsd) || amountUsd < 0.01) {
          showError(document.getElementById('pageFeedback'), 'This ticket total is below the minimum Apple Pay amount.');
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
              order = await api('/api/orders/tickets', {
                method: 'POST',
                headers: { Authorization: `Bearer ${accountToken}` },
                body: JSON.stringify({
                  eventId: event.id,
                  ticketType: select.value,
                  quantity,
                  buyerName: form.elements.buyerName.value,
                  phone: '',
                  paymentMethod: 'applepay',
                  applePayQuotedAmountUsd: amountUsd,
                  giftRecipientName: form.elements.deliveryType.value === 'gift' ? form.elements.giftRecipientName.value : '',
                  giftRecipientContact: form.elements.deliveryType.value === 'gift' ? form.elements.giftRecipientContact.value : '',
                  giftMessage: form.elements.deliveryType.value === 'gift' ? form.elements.giftMessage.value : '',
                  showtimeAt: isMovie ? form.elements.showtimeAt.value : '',
                  seatLabels: isMovie ? selectedSeats : [],
                  affiliateReferralToken: window.valorAffiliateReferralToken(),
                  sponsorshipClickId: window.valorSponsorshipClickId(event.id),
                  valorAdClickId: window.valorAdBookingClickId?.(event.id) || '',
                  marketingConsent: window.valorMarketingConsentGranted?.() === true
                })
              });
              saveAccess(order);
              return api(`/api/orders/${encodeURIComponent(order.orderId)}/applepay-capture`, {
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
            saveAccess(order);
            window.location.assign(`order.html?orderId=${encodeURIComponent(order.orderId)}`);
            return;
          }
          showError(document.getElementById('pageFeedback'), error.message);
          applePayStatus.hidden = true;
        } finally {
          applePaySubmitting = false;
        }
      };
      paymentMethod.addEventListener('change', updatePaymentFields);
      select.addEventListener('change', updatePaymentFields);
      form.elements.quantity.addEventListener('input', updatePaymentFields);
      updatePaymentFields();
      ticketUi.sync();
      form.addEventListener('submit', async (submitEvent) => {
        submitEvent.preventDefault();
        const button = form.querySelector('[type=submit]');
        button.disabled = true;
        const selectedTicket = event.tickets.find((ticket) => ticket.name === select.value);
        const isFreeTicket = Number(selectedTicket && selectedTicket.price) === 0;
        const selectedMethod = isFreeTicket ? 'mpesa' : paymentMethod.value;
        const currentAccountToken = window.valorAccountToken();
        if (!currentAccountToken) {
          const feedback = document.getElementById('pageFeedback');
          feedback.replaceChildren(document.createTextNode('Sign in to your account before getting tickets. '));
          const link = document.createElement('a');
          const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`;
          link.href = `account.html?returnTo=${encodeURIComponent(returnTo)}`;
          link.textContent = 'Sign in to continue';
          feedback.appendChild(link);
          feedback.classList.add('error');
          button.disabled = false;
          return;
        }
        if (selectedMethod === 'googlepay') {
          showError(document.getElementById('pageFeedback'), 'Use the Google Pay button to authorize this payment.');
          button.disabled = false;
          return;
        }
        if (selectedMethod === 'applepay') {
          showError(document.getElementById('pageFeedback'), 'Use the Apple Pay button to authorize this payment.');
          button.disabled = false;
          return;
        }
        if (!isFreeTicket && selectedMethod === 'mpesa' && !health.paymentsConfigured) {
          showError(document.getElementById('pageFeedback'), 'M-Pesa checkout is not configured yet. Choose another available payment method.');
          button.disabled = false;
          return;
        }
        if (!isFreeTicket && selectedMethod === 'stripe' && !stripePaymentsConfigured) {
          showError(document.getElementById('pageFeedback'), 'Stripe Checkout is not configured yet. Choose another available payment method.');
          button.disabled = false;
          return;
        }
        if (!isFreeTicket && selectedMethod === 'nowpayments' && !nowpaymentsConfigured) {
          showError(document.getElementById('pageFeedback'), 'NOWPayments is not configured yet. Choose another available payment method.');
          button.disabled = false;
          return;
        }
        if (!isFreeTicket && selectedMethod === 'paypal' && !paypalConfigured) {
          showError(document.getElementById('pageFeedback'), 'PayPal is not configured yet. Choose another available payment method.');
          button.disabled = false;
          return;
        }
        if (isMovie && selectedSeats.length !== Number(form.elements.quantity.value)) {
          showError(document.getElementById('pageFeedback'), `Choose exactly ${form.elements.quantity.value} seat(s).`);
          button.disabled = false;
          return;
        }
        window.valorTrack?.('checkout_submit', { eventId: event.id, value: isFreeTicket ? 'free' : selectedMethod });
        await window.valorAffiliateReferralReady;
        await startCheckout('/api/orders/tickets', {
          eventId: event.id,
          ticketType: select.value,
          quantity: Number(form.elements.quantity.value),
          buyerName: form.elements.buyerName.value,
          phone: form.elements.phone.value,
          paymentMethod: selectedMethod,
          giftRecipientName: form.elements.deliveryType.value === 'gift' ? form.elements.giftRecipientName.value : '',
          giftRecipientContact: form.elements.deliveryType.value === 'gift' ? form.elements.giftRecipientContact.value : '',
          giftMessage: form.elements.deliveryType.value === 'gift' ? form.elements.giftMessage.value : '',
          showtimeAt: isMovie ? form.elements.showtimeAt.value : '',
          seatLabels: isMovie ? selectedSeats : [],
          affiliateReferralToken: window.valorAffiliateReferralToken(),
          sponsorshipClickId: window.valorSponsorshipClickId(event.id),
          valorAdClickId: window.valorAdBookingClickId?.(event.id) || '',
          marketingConsent: window.valorMarketingConsentGranted?.() === true
        }, document.getElementById('pageFeedback'), currentAccountToken);
        button.disabled = false;
      });
    } catch (error) {
      // A failure after the event was drawn (e.g. while setting up the ticket form) must not wipe it.
      if (root.querySelector('.event-detail-layout')) {
        console.error('Event page setup failed after the event loaded:', error);
        return;
      }
      const offline = /could not connect|failed to fetch|network/i.test(error.message) || navigator.onLine === false;
      // Pre-rendered /event/<slug>/ pages already show the event: keep that, add a slim notice above
      // it, and keep the page indexable (a brief API outage during a crawl must not drop it).
      const prerendered = root.querySelector('.seo-event');
      if (prerendered) {
        root.querySelector('.load-problem')?.remove();
        root.prepend(loadProblem({
          compact: true,
          title: offline ? 'Live tickets are taking a breather' : 'Live ticket details could not load',
          message: offline
            ? 'Our bull is pushing hard, but the ticket service is not answering. The event details below are from our last update. Try again in a moment.'
            : `${error.message} The event details below are from our last update.`
        }));
        return;
      }
      const robots = document.head.querySelector('meta[name="robots"]');
      if (robots) robots.content = 'noindex, nofollow';
      root.classList.remove('error');
      root.replaceChildren(loadProblem({
        title: offline ? 'This page is stuck' : 'We could not load this event',
        message: offline
          ? 'Even our strongest bull could not push it through. Check your connection, then try again.'
          : `${error.message} Our bull is still pushing. Try again, or find another great event.`
      }));
    }
  }

  async function startCheckout(url, values, feedback, walletToken = '') {
    try {
      const headers = walletToken ? { Authorization: `Bearer ${walletToken}` } : {};
      const order = await api(url, { method: 'POST', headers, body: JSON.stringify(values) });
      saveAccess(order);
      window.location.assign(order.checkoutUrl || `order.html?orderId=${encodeURIComponent(order.orderId)}`);
    } catch (error) {
      showError(feedback, error.message);
    }
  }

  const adPlacementLabels = {
    listing: 'Listings', category: 'Category', homepage: 'Homepage', premium: 'Premium'
  };

  function setupAdBooking() {
    const form = document.getElementById('adBookingForm');
    if (!form) return;
    const feedback = document.getElementById('pageFeedback');
    const eventSelect = form.elements.eventId;
    const tierGrid = document.getElementById('adTierGrid');
    const daysInput = form.elements.days;
    const priceSummary = document.getElementById('adPriceSummary');
    const paymentMethod = form.elements.paymentMethod;
    const phoneInput = form.elements.phone;
    let paymentsConfigured = false;
    let tiers = [];

    const adPaymentLabels = { mpesa: 'M-Pesa', wallet: 'Valor Wallet', nowpayments: 'NOWPayments', paypal: 'PayPal' };
    const updatePaymentFields = () => {
      const needsPhone = paymentMethod.value === 'mpesa';
      phoneInput.required = needsPhone;
      phoneInput.disabled = !needsPhone;
      form.querySelector('button[type=submit]').textContent = `Pay with ${adPaymentLabels[paymentMethod.value] || 'M-Pesa'}`;
    };
    paymentMethod.addEventListener('change', updatePaymentFields);
    updatePaymentFields();

    function selectedTier() {
      const checked = tierGrid.querySelector('input[name=packageId]:checked');
      return checked && tiers.find((tier) => tier.id === checked.value);
    }

    function updatePriceSummary() {
      const tier = selectedTier();
      if (!tier) {
        priceSummary.textContent = '';
        daysInput.min = '1';
        daysInput.max = '30';
        return;
      }
      daysInput.min = String(tier.minDays);
      daysInput.max = String(tier.maxDays);
      const days = Math.min(Math.max(Number(daysInput.value) || tier.minDays, tier.minDays), tier.maxDays);
      const total = days * tier.pricePerDayKes;
      priceSummary.textContent = `KES ${tier.pricePerDayKes.toLocaleString('en-KE')}/day × ${days} day${days === 1 ? '' : 's'} = KES ${total.toLocaleString('en-KE')} total`;
    }

    function renderTiers() {
      tierGrid.replaceChildren();
      tiers.forEach((tier, index) => {
        const card = document.createElement('label');
        card.className = 'ad-tier-card';
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = 'packageId';
        input.value = tier.id;
        input.required = true;
        if (index === 0) input.checked = true;
        input.addEventListener('change', updatePriceSummary);
        const badge = document.createElement('span');
        badge.className = `ad-tier-card-badge ad-tier-card-badge-${tier.placement}`;
        badge.textContent = adPlacementLabels[tier.placement] || tier.placement;
        const name = document.createElement('strong');
        name.className = 'ad-tier-card-name';
        name.textContent = tier.name;
        const price = document.createElement('span');
        price.className = 'ad-tier-card-price';
        price.textContent = `KES ${tier.pricePerDayKes.toLocaleString('en-KE')} / day`;
        const description = document.createElement('p');
        description.className = 'ad-tier-card-desc';
        description.textContent = tier.description;
        card.append(input, badge, name, price, description);
        tierGrid.appendChild(card);
      });
      updatePriceSummary();
    }

    daysInput.addEventListener('input', updatePriceSummary);

    (async () => {
      const [eventResponse, packageResponse, health] = await Promise.all([
        api('/api/events'),
        api('/api/promotions/packages'),
        api('/api/health')
      ]);
      paymentsConfigured = Boolean(health.paymentsConfigured);
      eventSelect.replaceChildren(new Option('Choose your approved event', ''));
      eventResponse.events.forEach((event) => eventSelect.add(new Option(event.title, event.id)));
      tiers = packageResponse.packages;
      renderTiers();
      // Links from the organizer 'event status' email: advertise.html?event=<id>#adBookingForm
      const linkedEventId = new URLSearchParams(window.location.search).get('event');
      if (linkedEventId && eventResponse.events.some((event) => event.id === linkedEventId)) {
        eventSelect.value = linkedEventId;
        eventSelect.dispatchEvent(new Event('change', { bubbles: true }));
        if (window.location.hash === '#adBookingForm') form.scrollIntoView({ block: 'start' });
      }
      if (!paymentsConfigured) {
        feedback.textContent = 'M-Pesa is unavailable. You can still pay from an existing funded wallet.';
      }
    })().catch((error) => showError(feedback, error.message));

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      feedback.classList.remove('error');
      const values = Object.fromEntries(new FormData(form));
      values.days = Number(values.days);
      const token = window.valorAccountToken();
      if (values.paymentMethod === 'wallet' && !token) {
        showError(feedback, 'Sign in to your account and link a phone wallet before paying with your balance.');
        return;
      }
      if (values.paymentMethod === 'mpesa' && !paymentsConfigured) {
        showError(feedback, 'M-Pesa checkout is not available yet. Choose Valor Wallet or try again later.');
        return;
      }
      if (values.paymentMethod === 'mpesa' && !window.valorEventsApiBase) {
        showError(feedback, 'Ad checkout is not connected to the Valor Africa event service yet.');
        return;
      }
      const button = form.querySelector('button[type=submit]');
      button.disabled = true;
      startCheckout('/api/orders/ads', values, feedback, token).finally(() => { button.disabled = false; });
    });
  }

  const trackedOrderResults = new Set();

  async function loadOrder() {
    const root = document.getElementById('orderStatus');
    if (!root) return;
    const params = new URLSearchParams(window.location.search);
    const orderId = params.get('orderId');
    const token = orderId && window.sessionStorage.getItem(`valor-order-${orderId}`);
    if (!orderId || !token) {
      root.replaceChildren();
      const heading = document.createElement('h1');
      heading.textContent = 'Order link unavailable';
      const text = document.createElement('p');
      text.textContent = 'Open this page on the same browser used to start checkout, or contact Valor Africa support with your order details.';
      root.append(heading, text);
      return;
    }
    const paypalCaptureKey = `valor-order-paypal-captured-${orderId}`;
    if (params.get('payment') === 'paypal' && !window.sessionStorage.getItem(paypalCaptureKey)) {
      window.sessionStorage.setItem(paypalCaptureKey, '1');
      try {
        await api(`/api/orders/${encodeURIComponent(orderId)}/paypal-capture`, {
          method: 'POST',
          headers: { 'X-Order-Access': token }
        });
      } catch (error) {
        console.error('Could not confirm the PayPal payment automatically:', error.message);
      }
    }
    try {
      const headers = new Headers({ 'X-Order-Access': token });
      const accountToken = window.valorAccountToken();
      if (accountToken) headers.set('Authorization', `Bearer ${accountToken}`);
      const order = await api(`/api/orders/${encodeURIComponent(orderId)}`, { headers });
      if (typeof window.valorTrackPurchase === 'function') {
        window.valorTrackPurchase(order);
      }
      if (order.status !== 'pending' && !trackedOrderResults.has(orderId)) {
        trackedOrderResults.add(orderId);
        window.valorTrack?.('checkout_result', { eventId: order.eventId, value: order.status });
      }
      const heading = document.createElement('h1');
      heading.textContent = order.status === 'paid' ? 'Payment confirmed' : order.status === 'confirmed' ? 'Free registration confirmed' : order.status === 'failed' ? 'Payment not completed' : order.status === 'review' ? 'Payment needs support review' : order.paymentMethod === 'stripe' ? 'Waiting for Stripe payment confirmation' : order.paymentMethod === 'nowpayments' ? 'Waiting for crypto payment confirmation' : order.paymentMethod === 'paypal' ? 'Waiting for PayPal payment confirmation' : order.paymentMethod === 'googlepay' ? 'Waiting for Google Pay payment confirmation' : order.paymentMethod === 'applepay' ? 'Waiting for Apple Pay payment confirmation' : 'Waiting for M-Pesa payment';
      const details = document.createElement('p');
      const cryptoPrice = order.cryptoPriceAmountUsd !== null &&
        order.cryptoPriceAmountUsd !== undefined &&
        Number.isFinite(Number(order.cryptoPriceAmountUsd))
        ? ` · NOWPayments invoice: USD ${Number(order.cryptoPriceAmountUsd).toFixed(2)}`
        : '';
      const paypalPrice = order.paypalAmountUsd !== null &&
        order.paypalAmountUsd !== undefined &&
        Number.isFinite(Number(order.paypalAmountUsd))
        ? ` · PayPal: USD ${Number(order.paypalAmountUsd).toFixed(2)}`
        : '';
      const googlePayPrice = order.googlePayAmountUsd !== null &&
        order.googlePayAmountUsd !== undefined &&
        Number.isFinite(Number(order.googlePayAmountUsd))
        ? ` · Google Pay: USD ${Number(order.googlePayAmountUsd).toFixed(2)}`
        : '';
      const applePayPrice = order.applePayAmountUsd !== null &&
        order.applePayAmountUsd !== undefined &&
        Number.isFinite(Number(order.applePayAmountUsd))
        ? ` · Apple Pay: USD ${Number(order.applePayAmountUsd).toFixed(2)}`
        : '';
      const total = order.orderType === 'ticket' && Number(order.amountKes) === 0
        ? 'Free'
        : `KES ${Number(order.amountKes).toLocaleString('en-KE')}`;
      details.textContent = `${order.orderType === 'ticket' ? `${order.quantity} ${order.ticketType} ticket(s)` : `Advertising: ${order.campaign?.packageName || 'Event promotion'}`} · ${total}${cryptoPrice}${paypalPrice}${googlePayPrice}${applePayPrice}${order.receipt ? ` · Receipt ${order.receipt}` : ''}`;
      root.replaceChildren(heading, details);
      if (order.status === 'pending') {
        const explanation = document.createElement('p');
        explanation.textContent = order.paymentMethod === 'stripe'
          ? 'Complete payment in Stripe Checkout. This page checks for confirmation automatically.'
          : order.paymentMethod === 'nowpayments'
            ? 'Complete the crypto payment on NOWPayments. Tickets are issued after the payment is confirmed; this page checks for confirmation automatically.'
            : order.paymentMethod === 'paypal'
              ? 'Complete the payment on PayPal. This page confirms it automatically when you return.'
              : order.paymentMethod === 'googlepay'
                ? 'Google Pay was authorized. The API is confirming the Braintree transaction; this page checks for the result automatically.'
                : order.paymentMethod === 'applepay'
                  ? 'Apple Pay was authorized. The API is confirming the Braintree transaction; this page checks for the result automatically.'
              : 'Approve the payment prompt on your phone. This page checks for confirmation automatically.';
        root.appendChild(explanation);
        window.setTimeout(loadOrder, order.paymentMethod === 'stripe' ? 2500 : 5000);
      } else if (['paid','confirmed'].includes(order.status) && order.tickets?.length) {
        order.tickets.forEach((ticket) => {
          const section = document.createElement('article');
          section.className = 'issued-ticket';
          const title = document.createElement('h2');
          title.textContent = `${ticket.eventTitle} · ${ticket.ticketType}`;
          const info = document.createElement('p');
          info.textContent = `${escapeDate(ticket.startsAt)} · ${ticket.venueName || ticket.city} · Ticket ${ticket.code}`;
          const qr = document.createElement('img');
          qr.src = ticket.qr;
          qr.alt = `QR entry pass for ${ticket.eventTitle}`;
          section.append(title, info, qr);
          root.appendChild(section);
        });
        const emailNotice = document.createElement('p');
        emailNotice.className = 'ticket-delivery-note checkout-note';
        emailNotice.textContent = order.ticketEmailStatus === 'sent'
          ? 'Ticket confirmation sent to your account email.'
          : order.ticketEmailStatus === 'sending'
            ? 'Ticket email is being sent to your account. Your QR passes are available below.'
            : order.ticketEmailStatus === 'failed'
              ? 'Email delivery could not be confirmed. Your QR passes are available below; contact support if the email does not arrive.'
              : 'Email delivery is not confirmed yet. Your QR passes are available below.';
        root.appendChild(emailNotice);

        const ticketLinks = order.tickets.map((ticket) => {
          const ticketUrl = new URL('ticket.html', document.baseURI);
          ticketUrl.searchParams.set('code', ticket.code);
          return `${ticket.eventTitle || ticket.title} (${ticket.ticketType}): ${ticketUrl.href}`;
        });
        const message = [
          `My Valor Africa ticket${order.tickets.length === 1 ? '' : 's'}:`,
          ...ticketLinks,
          'Keep these ticket links private. Show the QR pass at the event.'
        ].join('\n');
        const whatsappLink = document.createElement('a');
        whatsappLink.className = 'button button-primary whatsapp-ticket-share';
        whatsappLink.href = `https://wa.me/?text=${encodeURIComponent(message)}`;
        whatsappLink.target = '_blank';
        whatsappLink.rel = 'noopener noreferrer';
        whatsappLink.textContent = 'Send tickets on WhatsApp';
        root.appendChild(whatsappLink);

        const whatsappNote = document.createElement('p');
        whatsappNote.className = 'ticket-whatsapp-note';
        whatsappNote.textContent = 'WhatsApp opens with a prepared message. Review it and tap Send; ticket links grant entry, so keep them private.';
        root.appendChild(whatsappNote);
      } else if (order.status === 'paid' && order.campaign) {
        const campaign = document.createElement('p');
        campaign.textContent = `${order.campaign.eventTitle} promotion is active until ${new Date(order.campaign.endsAt).toLocaleString('en-KE')}.`;
        root.appendChild(campaign);
        if (order.campaign.analytics) {
          const report = document.createElement('section');
          report.className = 'ad-analytics-bookings';
          const title = document.createElement('h2');
          title.textContent = 'Your campaign results';
          const metrics = order.campaign.analytics;
          const summary = document.createElement('p');
          summary.textContent = `${Number(metrics.clicks).toLocaleString('en-KE')} clicks · `
            + `${Number(metrics.views).toLocaleString('en-KE')} event views · `
            + `${Number(metrics.checkouts).toLocaleString('en-KE')} checkouts · `
            + `${Number(metrics.paidOrders).toLocaleString('en-KE')} paid orders · `
            + `${Number(metrics.ticketsSold).toLocaleString('en-KE')} tickets · `
            + `KES ${Number(metrics.grossKes).toLocaleString('en-KE')} sales · `
            + `${Math.round(Number(metrics.purchaseRate) * 100)}% click-to-purchase`;
          const note = document.createElement('p');
          note.textContent = 'Checkout attribution requires optional-cookie consent and uses a 30-day referral window. Only backend-confirmed paid orders count as purchases.';
          report.append(title, summary, note);
          root.appendChild(report);
        }
      }
      if (order.resultDescription) {
        const message = document.createElement('p');
        message.textContent = order.resultDescription;
        root.appendChild(message);
      }
    } catch (error) {
      root.replaceChildren();
      showError(root, error.message);
    }
  }

  async function loadTicket() {
    const root = document.getElementById('ticketStatus');
    if (!root) return;
    const code = new URLSearchParams(window.location.search).get('code');
    if (!code) return showError(root, 'Ticket code is missing.');
    try {
      const ticket = await api(`/api/tickets/${encodeURIComponent(code)}/verify`);
      const heading = document.createElement('h1');
      heading.textContent = 'Valid ticket';
      const event = document.createElement('h2');
      event.textContent = ticket.eventTitle;
      const details = document.createElement('p');
      details.textContent = `${ticket.ticketType} · ${escapeDate(ticket.startsAt)} · ${ticket.venueName || ticket.city}`;
      const codeText = document.createElement('p');
      codeText.textContent = `Ticket code: ${ticket.code}`;
      const checkedIn = document.createElement('p');
      checkedIn.textContent = ticket.checkedInAt ? `Already checked in at ${new Date(ticket.checkedInAt).toLocaleString('en-KE')}.` : 'Ready for event check-in.';
      root.replaceChildren(heading, event, details, codeText, checkedIn);
    } catch (error) {
      root.replaceChildren();
      showError(root, error.message);
    }
  }

  async function loadMyTickets() {
    const root = document.getElementById('myTickets');
    if (!root) return;
    const token = window.valorAccountToken();
    if (!token) {
      root.replaceChildren();
      showError(root, 'Sign in to view your tickets. ');
      const link = document.createElement('a');
      link.href = `account.html?returnTo=${encodeURIComponent(`${window.location.pathname}${window.location.search}`)}`;
      link.textContent = 'Sign in';
      root.appendChild(link);
      return;
    }
    try {
      const result = await api('/api/account/tickets', {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!result.tickets.length) {
        const message = document.createElement('p');
        message.textContent = 'You do not have any confirmed tickets yet.';
        const link = document.createElement('a');
        link.href = 'events.html';
        link.textContent = 'Browse events';
        root.replaceChildren(message, link);
        return;
      }
      const fragment = document.createDocumentFragment();
      const emailNotices = new Set();
      const feedbackEvents = new Set();
      const feedbackDashboard = document.createElement('section');
      feedbackDashboard.className = 'ticket-feedback-dashboard';
      feedbackDashboard.setAttribute('aria-labelledby', 'ticketFeedbackHeading');
      const feedbackHeading = document.createElement('h2');
      feedbackHeading.id = 'ticketFeedbackHeading';
      feedbackHeading.textContent = 'Your event feedback';
      const feedbackIntro = document.createElement('p');
      feedbackIntro.textContent = 'Rate and review events you attended. Feedback opens after the event ends.';
      const feedbackList = document.createElement('div');
      feedbackList.className = 'ticket-feedback-dashboard-list';
      feedbackDashboard.append(feedbackHeading, feedbackIntro, feedbackList);
      const ticketList = document.createElement('section');
      ticketList.className = 'ticket-pass-list';
      const ticketHeading = document.createElement('h2');
      ticketHeading.textContent = 'Your tickets';
      ticketList.appendChild(ticketHeading);
      result.tickets.forEach((ticket) => {
        const section = document.createElement('article');
        section.className = 'issued-ticket';
        const title = document.createElement('h2');
        title.textContent = `${ticket.eventTitle} · ${ticket.ticketType}`;
        const details = document.createElement('p');
        details.textContent = `${new Intl.DateTimeFormat('en-KE', {
          dateStyle: 'full',
          timeStyle: 'short',
          timeZone: ticket.timezone
        }).format(new Date(ticket.startsAt))} · ${ticket.venueName || ticket.city}`;
        const code = document.createElement('p');
        code.textContent = `Ticket ${ticket.code}`;
        const qr = document.createElement('img');
        qr.src = ticket.qr;
        qr.alt = `QR entry pass for ${ticket.eventTitle}`;
        const eventLink = document.createElement('a');
        eventLink.href = `event.html?slug=${encodeURIComponent(ticket.eventSlug)}`;
        eventLink.textContent = 'Event details';
        section.append(title, details, code, qr, eventLink);
        if (!feedbackEvents.has(ticket.eventId)) {
          feedbackEvents.add(ticket.eventId);
          const feedbackItem = document.createElement('article');
          feedbackItem.className = 'ticket-feedback-dashboard-item';
          const feedbackTitle = document.createElement('h3');
          feedbackTitle.textContent = ticket.eventTitle;
          const feedbackDate = document.createElement('p');
          feedbackDate.textContent = `${escapeDate(ticket.startsAt)} · ${ticket.venueName || ticket.city}`;
          const feedback = createTicketFeedback({
            eventId: ticket.eventId,
            eventTitle: ticket.eventTitle,
            loved: ticket.loved,
            rating: ticket.rating,
            review: ticket.review,
            endsAt: ticket.endsAt
          });
          feedbackItem.append(feedbackTitle, feedbackDate, feedback);
          feedbackList.appendChild(feedbackItem);
        }
        if (['not_sent','sending','failed'].includes(ticket.ticketEmailStatus) && !emailNotices.has(ticket.orderId)) {
          const notice = document.createElement('p');
          notice.textContent = 'Your QR pass is available here. The confirmation email is pending delivery.';
          section.appendChild(notice);
          emailNotices.add(ticket.orderId);
        }
        ticketList.appendChild(section);
      });
      fragment.append(feedbackDashboard, ticketList);
      root.replaceChildren(fragment);
    } catch (error) {
      if (/sign in|session has expired/i.test(error.message)) {
        window.valorClearAccountToken();
        root.replaceChildren();
        showError(root, 'Your session has expired. ');
        const link = document.createElement('a');
        link.href = `account.html?returnTo=${encodeURIComponent(`${window.location.pathname}${window.location.search}`)}`;
        link.textContent = 'Sign in again';
        root.appendChild(link);
      } else {
        root.replaceChildren();
        showError(root, error.message);
      }
    }
  }

  loadEventDetails();
  setupAdBooking();
  loadOrder();
  loadTicket();
  loadMyTickets();
})();
