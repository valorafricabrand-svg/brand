(function () {
  'use strict';

  // Product names, descriptions, prices and image names live in scripts/shop-products.json
  // (images are built by scripts/optimize-shop-images.js). The server keeps its own copy of the
  // prices in backend-events/src/shop-catalog.json and charges from that, never from this page.
  const OPTIMIZED_WIDTHS = [640, 1024, 1600];
  const SIZES = ['S', 'M', 'L', 'XL', 'XXL'];
  const SIZED = /Hoodie|Sweatshirt|T-Shirt|Joggers|Shorts/;
  const CART_KEY = 'valor-shop-cart';
  const REQUEST_KEY = 'valor-shop-request';
  const money = (amount) => `KSh ${Number(amount).toLocaleString('en-KE')}`;

  const productGrid = document.getElementById('shopProducts');
  if (!productGrid) return;
  const products = new Map();

  // ---------- Cart storage ----------
  function readCart() {
    try {
      const cart = JSON.parse(window.localStorage.getItem(CART_KEY) || '[]');
      return Array.isArray(cart) ? cart.filter((line) => line && typeof line.id === 'string' && Number.isInteger(line.quantity)) : [];
    } catch (error) {
      return [];
    }
  }
  let cart = readCart();
  function saveCart() {
    window.localStorage.setItem(CART_KEY, JSON.stringify(cart));
    window.sessionStorage.removeItem(REQUEST_KEY);
    renderCart();
  }
  function cartLines() {
    return cart.filter((line) => products.has(line.id)).map((line) => ({ ...line, product: products.get(line.id) }));
  }
  function cartTotal() {
    return cartLines().reduce((sum, line) => sum + line.product.priceKes * line.quantity, 0);
  }
  function addToCart(product, size) {
    const existing = cart.find((line) => line.id === product.image && line.size === size);
    if (existing) existing.quantity = Math.min(10, existing.quantity + 1);
    else cart.push({ id: product.image, size, quantity: 1 });
    saveCart();
  }

  // ---------- Product cards ----------
  function buildProductPicture(product) {
    const basename = product.image.replace(/\.[^.]+$/, '');
    const picture = document.createElement('picture');
    const source = document.createElement('source');
    source.type = 'image/webp';
    source.srcset = OPTIMIZED_WIDTHS.map((w) => `images/optimized/w_${w}/${basename}.webp ${w}w`).join(', ');
    source.sizes = '(max-width: 640px) 50vw, 33vw';

    const image = document.createElement('img');
    image.className = 'shop-product-image';
    image.src = `images/optimized/w_1024/${basename}.jpg`;
    image.srcset = OPTIMIZED_WIDTHS.map((w) => `images/optimized/w_${w}/${basename}.jpg ${w}w`).join(', ');
    image.sizes = source.sizes;
    image.alt = product.name;
    image.loading = 'lazy';
    image.addEventListener('error', () => {
      image.alt = `${product.name} image could not be loaded`;
    }, { once: true });

    picture.append(source, image);
    return picture;
  }

  function renderProduct(product) {
    const card = document.createElement('article');
    card.className = 'shop-product-card';

    const details = document.createElement('div');
    details.className = 'shop-product-details';

    const brand = document.createElement('span');
    brand.className = 'shop-product-brand';
    brand.textContent = 'VALOR AFRICA';

    const name = document.createElement('h3');
    name.textContent = product.name;

    const description = document.createElement('p');
    description.textContent = product.description;

    details.append(brand, name, description);

    const sized = SIZED.test(product.name);
    const priced = Number(product.priceKes) > 0;
    if (priced) {
      const price = document.createElement('p');
      price.className = 'shop-product-price';
      price.textContent = money(product.priceKes);
      details.appendChild(price);
    }

    let sizeSelect = null;
    if (priced && sized) {
      const sizeLabel = document.createElement('label');
      sizeLabel.className = 'shop-size';
      sizeLabel.append('Size');
      sizeSelect = document.createElement('select');
      sizeSelect.setAttribute('aria-label', `Size for ${product.name}`);
      sizeSelect.append(new Option('Choose', ''));
      SIZES.forEach((size) => sizeSelect.append(new Option(size, size)));
      sizeLabel.appendChild(sizeSelect);
      details.appendChild(sizeLabel);
    }

    const note = document.createElement('p');
    note.className = 'shop-product-note';
    note.setAttribute('role', 'status');

    if (priced) {
      const actions = document.createElement('div');
      actions.className = 'shop-product-actions';
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'shop-add-button';
      add.textContent = 'Add to cart';
      const buy = document.createElement('button');
      buy.type = 'button';
      buy.className = 'shop-buy-button';
      buy.textContent = 'Buy now';
      const choose = (openCheckout) => {
        const size = sizeSelect ? sizeSelect.value : '';
        if (sizeSelect && !size) {
          note.textContent = 'Choose your size first.';
          note.classList.add('is-error');
          sizeSelect.focus();
          return;
        }
        addToCart(product, size);
        note.classList.remove('is-error');
        note.textContent = `Added to your cart${size ? ` (size ${size})` : ''}.`;
        if (openCheckout) openCart();
      };
      add.addEventListener('click', () => choose(false));
      buy.addEventListener('click', () => choose(true));
      if (sizeSelect) sizeSelect.addEventListener('change', () => { note.textContent = ''; note.classList.remove('is-error'); });
      actions.append(add, buy);
      details.append(actions, note);
    }

    const inquiry = document.createElement('a');
    inquiry.className = 'shop-product-inquiry';
    inquiry.href = `mailto:hello@valorafrica.co.ke?subject=${encodeURIComponent(`Merchandise enquiry: ${product.name}`)}`;
    inquiry.textContent = 'Ask about this item';
    details.appendChild(inquiry);

    card.append(buildProductPicture(product), details);
    productGrid.appendChild(card);
  }

  // ---------- Cart button and drawer ----------
  const bagIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 7h12l1 13H5L6 7Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M9 7V6a3 3 0 0 1 6 0v1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  const cartButton = document.createElement('button');
  cartButton.type = 'button';
  cartButton.className = 'shop-cart-button';
  cartButton.hidden = true;

  const dialog = document.createElement('dialog');
  dialog.className = 'shop-cart';
  dialog.setAttribute('aria-labelledby', 'shopCartTitle');
  dialog.innerHTML = `
    <div class="shop-cart-head">
      <h2 id="shopCartTitle">Your cart</h2>
      <button type="button" class="shop-cart-close" aria-label="Close cart">×</button>
    </div>
    <div class="shop-cart-body">
      <ul class="shop-cart-lines"></ul>
      <p class="shop-cart-empty">Your cart is empty. Add something you love from the collection.</p>
      <div class="shop-cart-summary">
        <p><span>Delivery</span><strong>Free</strong></p>
        <p class="shop-cart-total"><span>Total</span><strong data-cart-total></strong></p>
      </div>
      <div class="shop-cart-signin" hidden>
        <p>Sign in to check out. It's free and takes a minute; your cart is saved and you come straight back here.</p>
        <a class="shop-pay-button" data-signin-link href="account.html">Sign in to check out</a>
      </div>
      <form class="shop-checkout" novalidate>
        <label>Your name<input name="customerName" autocomplete="name" maxlength="120" required></label>
        <label>Phone number<input name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="07..., 011..., or +254..." required></label>
        <label>Delivery location<textarea name="deliveryAddress" rows="2" maxlength="500" placeholder="Area, building or landmark, town" required></textarea></label>
        <fieldset>
          <legend>Pay with</legend>
          <label class="shop-pay-option"><input type="radio" name="paymentMethod" value="mpesa" checked> M-Pesa</label>
          <label class="shop-pay-option"><input type="radio" name="paymentMethod" value="wallet"> Valor Wallet</label>
        </fieldset>
        <p class="shop-pay-hint" data-pay-hint>We'll send an M-Pesa prompt to this number.</p>
        <button type="submit" class="shop-pay-button" data-pay-button></button>
        <p class="shop-checkout-message" role="status" aria-live="polite"></p>
      </form>
      <div class="shop-cart-done" hidden>
        <p class="shop-cart-done-title">Order paid. Thank you!</p>
        <p data-done-text></p>
        <button type="button" class="shop-add-button" data-done-close>Keep shopping</button>
      </div>
    </div>`;
  document.body.append(cartButton, dialog);

  const linesList = dialog.querySelector('.shop-cart-lines');
  const emptyNote = dialog.querySelector('.shop-cart-empty');
  const summary = dialog.querySelector('.shop-cart-summary');
  const form = dialog.querySelector('.shop-checkout');
  const signin = dialog.querySelector('.shop-cart-signin');
  const done = dialog.querySelector('.shop-cart-done');
  const message = form.querySelector('.shop-checkout-message');
  const payButton = form.querySelector('[data-pay-button]');
  const payHint = form.querySelector('[data-pay-hint]');
  let busy = false;

  function setMessage(text, isError) {
    message.textContent = text;
    message.classList.toggle('is-error', Boolean(isError));
  }

  function renderCart() {
    const lines = cartLines();
    const count = lines.reduce((sum, line) => sum + line.quantity, 0);
    const total = cartTotal();
    cartButton.hidden = count === 0;
    cartButton.innerHTML = `${bagIcon}<span>Cart</span><span class="shop-cart-count">${count}</span><span>${money(total)}</span>`;
    cartButton.setAttribute('aria-label', `Open cart: ${count} item${count === 1 ? '' : 's'}, ${money(total)}`);

    linesList.replaceChildren(...lines.map((line) => {
      const item = document.createElement('li');
      const info = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = line.product.name.replace(/^Valor Africa /, '');
      const meta = document.createElement('span');
      meta.textContent = `${line.size ? `Size ${line.size} · ` : ''}${money(line.product.priceKes)}`;
      info.append(title, meta);
      const qty = document.createElement('div');
      qty.className = 'shop-qty';
      const minus = document.createElement('button');
      minus.type = 'button';
      minus.textContent = '−';
      minus.setAttribute('aria-label', `One fewer ${line.product.name}`);
      const value = document.createElement('span');
      value.textContent = line.quantity;
      const plus = document.createElement('button');
      plus.type = 'button';
      plus.textContent = '+';
      plus.disabled = line.quantity >= 10;
      plus.setAttribute('aria-label', `One more ${line.product.name}`);
      const change = (delta) => {
        if (busy) return;
        const stored = cart.find((entry) => entry.id === line.id && entry.size === line.size);
        if (!stored) return;
        stored.quantity += delta;
        if (stored.quantity < 1) cart = cart.filter((entry) => entry !== stored);
        saveCart();
      };
      minus.addEventListener('click', () => change(-1));
      plus.addEventListener('click', () => change(1));
      qty.append(minus, value, plus);
      item.append(info, qty);
      return item;
    }));

    const empty = lines.length === 0;
    emptyNote.hidden = !empty || !done.hidden;
    summary.hidden = empty;
    dialog.querySelector('[data-cart-total]').textContent = money(total);
    const signedIn = Boolean(window.valorAccountToken && window.valorAccountToken());
    signin.hidden = empty || signedIn || !done.hidden;
    form.hidden = empty || !signedIn || !done.hidden;
    const method = new FormData(form).get('paymentMethod');
    payButton.textContent = method === 'wallet' ? `Pay ${money(total)} from Valor Wallet` : `Pay ${money(total)} with M-Pesa`;
    payHint.textContent = method === 'wallet'
      ? 'Paid from your Valor Wallet balance. We call this number to arrange delivery.'
      : "We'll send an M-Pesa prompt to this number.";
  }

  function openCart() {
    done.hidden = true;
    setMessage('');
    renderCart();
    if (!dialog.open) dialog.showModal();
  }
  function closeCart() {
    if (dialog.open) dialog.close();
  }
  cartButton.addEventListener('click', openCart);
  dialog.querySelector('.shop-cart-close').addEventListener('click', closeCart);
  dialog.querySelector('[data-done-close]').addEventListener('click', closeCart);
  dialog.addEventListener('click', (event) => { if (event.target === dialog) closeCart(); });
  form.addEventListener('change', renderCart);
  dialog.querySelector('[data-signin-link]').addEventListener('click', (event) => {
    const returnTo = '/shop.html#cart';
    window.localStorage.setItem('valor-account-return-to', returnTo);
    event.currentTarget.href = `account.html?returnTo=${encodeURIComponent(returnTo)}`;
  });

  // ---------- Checkout ----------
  function requestId() {
    let id = window.sessionStorage.getItem(REQUEST_KEY);
    if (!id) {
      id = window.crypto.randomUUID();
      window.sessionStorage.setItem(REQUEST_KEY, id);
    }
    return id;
  }
  const authHeaders = () => ({ Authorization: `Bearer ${window.valorAccountToken()}` });
  const wait = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

  function finishPaid(order, phone) {
    cart = [];
    window.localStorage.setItem(CART_KEY, '[]');
    window.sessionStorage.removeItem(REQUEST_KEY);
    done.hidden = false;
    done.querySelector('[data-done-text]').textContent =
      `Order ${order.orderId.slice(0, 8).toUpperCase()} · ${money(order.amountKes)}. We'll call ${phone} to arrange your free delivery.`;
    renderCart();
  }

  async function waitForMpesa(order, phone) {
    for (let attempt = 0; attempt < 45; attempt += 1) {
      await wait(4000);
      let status;
      try {
        status = await window.valorEventsApi(`/api/shop/orders/${encodeURIComponent(order.orderId)}`, { headers: authHeaders() });
      } catch (error) {
        continue;
      }
      if (status.status === 'paid') return finishPaid({ ...order, amountKes: status.amountKes }, phone);
      if (status.status === 'failed') {
        window.sessionStorage.removeItem(REQUEST_KEY);
        throw new Error('The M-Pesa payment was cancelled or did not go through. Your cart is saved; try again.');
      }
      if (status.status === 'review') {
        throw new Error('We received your payment but need to check it. Our team will contact you shortly.');
      }
    }
    throw new Error('We have not received the M-Pesa confirmation yet. If you paid, we will contact you; otherwise try again.');
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(form);
    const customerName = String(data.get('customerName') || '').trim();
    const phone = String(data.get('phone') || '').trim();
    const deliveryAddress = String(data.get('deliveryAddress') || '').trim();
    if (!customerName || !phone || !deliveryAddress) {
      setMessage('Enter your name, phone number and delivery location.', true);
      return;
    }
    const items = cartLines().map((line) => ({ productId: line.id, size: line.size || '', quantity: line.quantity }));
    if (!items.length) return;
    busy = true;
    payButton.disabled = true;
    setMessage('Placing your order…');
    try {
      const order = await window.valorEventsApi('/api/shop/orders', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          items, customerName, phone, deliveryAddress,
          paymentMethod: data.get('paymentMethod'),
          clientRequestId: requestId()
        })
      });
      if (order.status === 'paid') {
        finishPaid(order, phone);
      } else {
        setMessage('Check your phone and enter your M-Pesa PIN to pay. Keep this page open…');
        await waitForMpesa(order, phone);
      }
    } catch (error) {
      if (!/could not connect|timed out|network/i.test(error.message)) window.sessionStorage.removeItem(REQUEST_KEY);
      if (/sign in|session has expired/i.test(error.message) && window.valorClearAccountToken) {
        window.valorClearAccountToken();
        renderCart();
      }
      setMessage(error.message, true);
    } finally {
      busy = false;
      payButton.disabled = false;
    }
  });

  // ---------- Load products ----------
  fetch('scripts/shop-products.json?v=shop-cart-1')
    .then((response) => {
      if (!response.ok) throw new Error(`The product list returned ${response.status}.`);
      return response.json();
    })
    .then((list) => {
      list.forEach((product) => {
        products.set(product.image, product);
        renderProduct(product);
      });
      renderCart();
      if (window.location.hash === '#cart' && cartLines().length) openCart();
    })
    .catch((error) => {
      console.error('Could not load shop products:', error.message);
      const note = document.createElement('p');
      note.className = 'shop-products-error';
      note.textContent = 'Products could not be loaded. Please refresh to try again.';
      productGrid.appendChild(note);
    });
  document.addEventListener('valor:account-session', renderCart);
})();
