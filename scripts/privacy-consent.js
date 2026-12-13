(function () {
  'use strict';

  // The old key recorded consent to Meta ad measurement only; the current choice also covers
  // first-party activity tracking and personalisation, so everyone is asked once again.
  const consentKey = 'valor-cookie-consent';
  const legacyConsentKey = 'valor-meta-pixel-consent';
  const pixelId = '2071976333431874';

  function readStorage(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (error) {
      return null;
    }
  }

  function writeStorage(key, value) {
    try {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    } catch (error) {
      // Storage can be blocked (private browsing); the choice then lasts for this page only.
    }
  }

  writeStorage(legacyConsentKey, null);
  let sessionChoice = null;
  const storedConsent = readStorage(consentKey);
  const pageName = window.location.pathname.split('/').pop();
  const privatePages = new Set([
    'account.html',
    'wallet.html',
    'my-tickets.html',
    'order.html',
    'ticket.html',
    'organizer-dashboard.html'
  ]);
  const isOrderPage = pageName === 'order.html'
    && new URLSearchParams(window.location.search).has('orderId');
  const eventSlug = pageName === 'event.html'
    ? new URLSearchParams(window.location.search).get('slug')
    : null;
  let pixelLoaded = false;
  let tiktokPixelLoaded = false;
  let tiktokPixelLoading = false;
  let tiktokPixelLoadQueued = false;
  let tiktokPixelId = '';
  const pendingTikTokEvents = [];
  let confirmedPurchase = false;
  let pendingPurchase = null;

  function hasValidPixelId() {
    return /^\d+$/.test(pixelId);
  }

  function isEligiblePage() {
    return (isOrderPage || !privatePages.has(pageName))
      && (pageName !== 'event.html' || Boolean(eventSlug));
  }

  function hasConsent() {
    return (readStorage(consentKey) || sessionChoice) === 'accepted';
  }

  window.valorConsent = {
    granted: hasConsent,
    open() {}
  };

  function loadPixel() {
    if (pixelLoaded
      || !hasValidPixelId()
      || !hasConsent()
      || !isEligiblePage()
      || (isOrderPage && !confirmedPurchase)) return;

    pixelLoaded = true;
    (function (f, b, e, v, n, t, s) {
      if (f.fbq) return;
      n = f.fbq = function () {
        n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments);
      };
      if (!f._fbq) f._fbq = n;
      n.push = n;
      n.loaded = true;
      n.version = '2.0';
      n.queue = [];
      t = b.createElement(e);
      t.async = true;
      t.src = v;
      s = b.getElementsByTagName(e)[0];
      s.parentNode.insertBefore(t, s);
    }(window, document, 'script', 'https://connect.facebook.net/en_US/fbevents.js'));

    window.fbq('init', pixelId);
    if (!isOrderPage) window.fbq('track', 'PageView');
    if (!isOrderPage && window.valorMetaContent) {
      window.fbq('track', 'ViewContent', window.valorMetaContent);
    }
  }

  function trackPendingPurchase() {
    if (!pendingPurchase || !hasConsent() || !hasValidPixelId()) return;
    const dedupeKey = `valor-meta-purchase-${pendingPurchase.orderId}`;
    if (readStorage(dedupeKey) === 'sent') {
      pendingPurchase = null;
      return;
    }
    loadPixel();
    if (!pixelLoaded || typeof window.fbq !== 'function') return;
    writeStorage(dedupeKey, 'sent');
    window.fbq('track', 'Purchase', {
      value: pendingPurchase.value,
      currency: 'KES'
    }, {
      eventID: pendingPurchase.orderId
    });
    pendingPurchase = null;
  }

  function flushTikTokEvents() {
    if (!tiktokPixelLoaded || !hasConsent() || !isEligiblePage()) return;
    while (pendingTikTokEvents.length) {
      const event = pendingTikTokEvents.shift();
      if (event.dedupeKey && readStorage(event.dedupeKey) === 'sent') continue;
      if (event.dedupeKey) writeStorage(event.dedupeKey, 'sent');
      window.ttq.track(event.name, event.parameters);
    }
  }

  function setupTikTokQueue() {
    const ttq = window.ttq = window.ttq || [];
    if (typeof ttq.load === 'function') return;
    ttq.methods = ['page','track','identify','instances','debug','on','off','once','ready','alias','group','enableCookie','disableCookie','holdConsent','revokeConsent','grantConsent'];
    ttq.setAndDefer = function (queue, method) {
      queue[method] = function () {
        queue.push([method].concat(Array.prototype.slice.call(arguments)));
      };
    };
    ttq.methods.forEach((method) => ttq.setAndDefer(ttq, method));
    ttq.load = function (id) {
      const source = 'https://analytics.tiktok.com/i18n/pixel/events.js';
      ttq._i = ttq._i || {};
      ttq._i[id] = [];
      ttq._i[id]._u = source;
      ttq._t = ttq._t || {};
      ttq._t[id] = Date.now();
      ttq._o = ttq._o || {};
      ttq._o[id] = {};
      const script = document.createElement('script');
      script.async = true;
      script.src = `${source}?sdkid=${encodeURIComponent(id)}&lib=ttq`;
      const firstScript = document.getElementsByTagName('script')[0];
      firstScript.parentNode.insertBefore(script, firstScript);
    };
  }

  function loadTikTokPixel() {
    if (tiktokPixelLoaded || tiktokPixelLoading || !hasConsent() || !isEligiblePage()
      || (isOrderPage && !confirmedPurchase)) return;
    if (document.readyState === 'loading') {
      if (!tiktokPixelLoadQueued) {
        tiktokPixelLoadQueued = true;
        document.addEventListener('DOMContentLoaded', function () {
          tiktokPixelLoadQueued = false;
          loadTikTokPixel();
        }, { once: true });
      }
      return;
    }
    tiktokPixelLoading = true;
    const healthRequest = typeof window.valorEventsApi === 'function'
      ? window.valorEventsApi('/api/health')
      : fetch(`${window.VALOR_EVENTS_API || 'https://valor-events-api-odp2.onrender.com'}/api/health`)
        .then((response) => {
          if (!response.ok) throw new Error(`The event service returned ${response.status}.`);
          return response.json();
        });
    healthRequest.then((health) => {
      if (!hasConsent() || !isEligiblePage() || (isOrderPage && !confirmedPurchase)) {
        pendingTikTokEvents.length = 0;
        return;
      }
      tiktokPixelId = typeof health.tiktokPixelId === 'string' ? health.tiktokPixelId : '';
      if (!/^[A-Za-z0-9_-]{8,64}$/.test(tiktokPixelId)) {
        pendingTikTokEvents.length = 0;
        return;
      }
      setupTikTokQueue();
      window.ttq.load(tiktokPixelId);
      window.ttq.page();
      tiktokPixelLoaded = true;
      flushTikTokEvents();
    }).catch((error) => {
      console.error('Could not configure TikTok Pixel:', error.message);
    }).finally(() => {
      tiktokPixelLoading = false;
    });
  }

  window.valorTrackTikTok = function (eventName, parameters, dedupeId) {
    if (!hasConsent() || !isEligiblePage() || (isOrderPage && !confirmedPurchase)) return;
    const dedupeKey = dedupeId ? `valor-tiktok-${eventName}-${dedupeId}` : '';
    if (dedupeKey && readStorage(dedupeKey) === 'sent') return;
    pendingTikTokEvents.push({ name: eventName, parameters: parameters || {}, dedupeKey });
    if (tiktokPixelLoaded) flushTikTokEvents();
    else loadTikTokPixel();
  };

  window.valorTrackMeta = function (eventName, parameters) {
    if (!hasConsent() || !hasValidPixelId() || !isEligiblePage() || typeof window.fbq !== 'function') return;
    window.fbq('track', eventName, parameters || {});
  };

  window.valorTrackPurchase = function (order) {
    if (!isOrderPage
      || !order
      || order.status !== 'paid'
      || typeof order.orderId !== 'string'
      || !order.orderId
      || !Number.isFinite(Number(order.amountKes))
      || Number(order.amountKes) <= 0) return;
    confirmedPurchase = true;
    pendingPurchase = {
      orderId: order.orderId,
      value: Number(order.amountKes)
    };
    trackPendingPurchase();
    loadTikTokPixel();
    window.valorTrackTikTok('Purchase', {
      value: Number(order.amountKes),
      currency: 'KES',
      content_type: 'product',
      content_ids: order.eventId ? [String(order.eventId)] : [],
      quantity: Number(order.quantity) || 1
    }, order.orderId);
  };

  function createConsentControls() {
    if (!isEligiblePage()) return;

    const panel = document.createElement('section');
    panel.className = 'privacy-consent';
    panel.setAttribute('aria-label', 'Cookie preferences');
    panel.setAttribute('role', 'region');
    panel.hidden = true;

    const message = document.createElement('div');
    message.className = 'privacy-consent-copy';
    const title = document.createElement('strong');
    title.textContent = 'Personalise your Valor Africa experience';
    const description = document.createElement('p');
    description.append(
      document.createTextNode('Accept for “Recently viewed” and “Recommended for you” picks, to help us improve the site, and to measure our ads (Meta and, when configured, TikTok Pixel) and connect promoted-event checkouts to campaign results. Rejecting keeps everything working; change it any time in Cookie settings. '),
      Object.assign(document.createElement('a'), {
        href: 'privacy-policy.html',
        textContent: 'Read our Privacy Policy'
      })
    );
    message.append(title, description);

    const actions = document.createElement('div');
    actions.className = 'privacy-consent-actions';
    const reject = document.createElement('button');
    reject.type = 'button';
    reject.className = 'privacy-consent-secondary';
    reject.textContent = 'Reject optional cookies';
    const accept = document.createElement('button');
    accept.type = 'button';
    accept.className = 'privacy-consent-primary';
    accept.textContent = 'Accept and personalise';
    actions.append(reject, accept);
    panel.append(message, actions);

    const settings = document.createElement('button');
    settings.type = 'button';
    settings.className = 'privacy-consent-settings';
    settings.textContent = 'Cookie settings';
    settings.setAttribute('aria-expanded', 'false');

    function closePanel() {
      panel.hidden = true;
      settings.setAttribute('aria-expanded', 'false');
    }

    function saveChoice(choice) {
      const alreadyAccepted = hasConsent();
      sessionChoice = choice;
      writeStorage(consentKey, choice);
      if (choice === 'accepted') {
        if (pixelLoaded && typeof window.fbq === 'function') {
          window.fbq('consent', 'grant');
          if (!alreadyAccepted) {
            if (!isOrderPage) {
              window.fbq('track', 'PageView');
              if (window.valorMetaContent) window.fbq('track', 'ViewContent', window.valorMetaContent);
            }
          }
        } else loadPixel();
        if (window.ttq && typeof window.ttq.grantConsent === 'function') {
          window.ttq.grantConsent();
        }
        loadTikTokPixel();
        trackPendingPurchase();
      } else if (typeof window.fbq === 'function') {
        window.fbq('consent', 'revoke');
      }
      if (choice !== 'accepted' && window.ttq
        && typeof window.ttq.revokeConsent === 'function') window.ttq.revokeConsent();
      settings.classList.add('is-chosen');
      closePanel();
      document.dispatchEvent(new CustomEvent('valor:consent-change', {
        detail: { choice, granted: choice === 'accepted', previouslyGranted: alreadyAccepted }
      }));
    }

    function openPanel() {
      panel.hidden = false;
      settings.setAttribute('aria-expanded', 'true');
      accept.focus();
    }
    window.valorConsent.open = openPanel;

    reject.addEventListener('click', function () {
      saveChoice('rejected');
    });
    accept.addEventListener('click', function () {
      saveChoice('accepted');
    });
    settings.addEventListener('click', function () {
      if (panel.hidden) openPanel();
      else closePanel();
    });

    document.body.append(panel, settings);
    if (storedConsent) settings.classList.add('is-chosen');

    // Phones: once a choice is made, the round cookie button would sit on top of page buttons,
    // so the page footer carries a "Cookie settings" link instead (see privacy-consent.css).
    const footerBottom = document.querySelector('.footer-bottom');
    if (footerBottom) {
      const footerLink = document.createElement('button');
      footerLink.type = 'button';
      footerLink.className = 'footer-cookie-link';
      footerLink.textContent = 'Cookie settings';
      footerLink.addEventListener('click', openPanel);
      footerBottom.appendChild(footerLink);
      document.documentElement.classList.add('has-footer-cookie-link');
    }
    if (!storedConsent) {
      panel.hidden = false;
      settings.setAttribute('aria-expanded', 'true');
    }
  }

  if (hasConsent()) {
    loadPixel();
    loadTikTokPixel();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', createConsentControls, { once: true });
  } else {
    createConsentControls();
  }
}());
