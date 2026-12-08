/* Wiper SKU finder. Reads assets/wiper-fitment-index.json and adds the matched blade variants in one click.
   Self-contained: no globals beyond one load guard, no dependencies, no changes to another section's code.
   The cart payload mirrors buildCartItemsForVehicle in scripts/build-wiper-fitment.mjs. ES5 only. */
(function () {
  'use strict';

  if (window.__wiperSkuFinderLoaded) return;
  window.__wiperSkuFinderLoaded = true;

  var SLOT_LABEL = { driver: 'Driver', passenger: 'Passenger', rear: 'Rear' };
  var PLACEHOLDER = /PLACEHOLDER/i;

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function money(amount) {
    return '$' + (Math.round(Number(amount || 0) * 100) / 100).toFixed(2);
  }

  function isSet(url) {
    return !!url && !PLACEHOLDER.test(url);
  }

  // A YouTube watch, short or embed link becomes an embed; anything else ending in a video file plays inline.
  function videoFor(url) {
    if (!isSet(url)) return null;
    var id = null;
    var watch = url.match(/[?&]v=([A-Za-z0-9_-]{6,})/);
    var short = url.match(/youtu\.be\/([A-Za-z0-9_-]{6,})/);
    var embed = url.match(/youtube(?:-nocookie)?\.com\/embed\/([A-Za-z0-9_-]{6,})/);
    if (watch) id = watch[1];
    else if (short) id = short[1];
    else if (embed) id = embed[1];
    if (id) return { kind: 'youtube', src: 'https://www.youtube-nocookie.com/embed/' + id };
    if (/\.(mp4|webm|mov)(\?|$)/i.test(url)) return { kind: 'file', src: url };
    return null;
  }

  function slug(text) {
    return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  }

  function groupByMake(vehicles) {
    var makes = {};
    for (var i = 0; i < vehicles.length; i++) {
      var v = vehicles[i];
      if (!makes[v.make]) makes[v.make] = {};
      if (!makes[v.make][v.model]) makes[v.make][v.model] = [];
      makes[v.make][v.model].push(v);
    }
    return makes;
  }

  function sortedKeys(object) {
    return Object.keys(object).sort(function (a, b) { return a.localeCompare(b); });
  }

  // Newest generation wins when two ranges share a year, so a 2022 RAV4 resolves to the 2019-2024 row.
  function vehicleForYear(list, year) {
    var best = null;
    for (var i = 0; i < list.length; i++) {
      var v = list[i];
      if (year < v.yearFrom || year > v.yearTo) continue;
      if (!best || v.yearFrom > best.yearFrom) best = v;
    }
    return best;
  }

  function yearsFor(list) {
    var seen = {};
    var years = [];
    for (var i = 0; i < list.length; i++) {
      for (var y = list[i].yearTo; y >= list[i].yearFrom; y--) {
        if (!seen[y]) { seen[y] = true; years.push(y); }
      }
    }
    return years.sort(function (a, b) { return b - a; });
  }

  function bladeFor(index, sku) {
    return sku ? index.skus[sku] || null : null;
  }

  function adaptorFor(index, key) {
    return key ? index.adaptors[key] || null : null;
  }

  function adaptorLabel(index, key) {
    var adaptor = adaptorFor(index, key);
    return adaptor ? adaptor.adaptorLabel : '';
  }

  // One item per physical blade, in Driver, Passenger, Rear order, priced from the SKU table.
  function buildItems(index, vehicle, year, includeRear) {
    var kit = index.kits[vehicle.kit];
    if (!kit) return [];
    var slots = includeRear ? ['driver', 'passenger', 'rear'] : ['driver', 'passenger'];
    var fitsVehicle = year + ' ' + vehicle.make + ' ' + vehicle.model;
    var items = [];
    for (var i = 0; i < slots.length; i++) {
      var slot = slots[i];
      var sku = kit[slot];
      var blade = bladeFor(index, sku);
      if (!blade) continue;
      items.push({
        id: blade.variantId || null,
        quantity: 1,
        properties: {
          'Fits Vehicle': fitsVehicle,
          Adaptor: adaptorLabel(index, slot === 'rear' ? kit.rearAdaptor : kit.frontAdaptor),
          Position: SLOT_LABEL[slot] || slot
        },
        sku: sku,
        sizeIn: blade.sizeIn,
        position: slot
      });
    }
    return items;
  }

  function unboundSkus(items) {
    var skus = [];
    for (var i = 0; i < items.length; i++) if (!items[i].id) skus.push(items[i].sku);
    return skus;
  }

  function setPrice(index, skus) {
    var total = 0;
    for (var i = 0; i < skus.length; i++) {
      var blade = bladeFor(index, skus[i]);
      if (blade) total += blade.priceAud || 0;
    }
    return total;
  }

  function renderCard(index, vehicle, year, includeRear, allowRear) {
    var kit = index.kits[vehicle.kit] || {};
    var frontLabel = adaptorLabel(index, kit.frontAdaptor);
    var frontAdaptor = adaptorFor(index, kit.frontAdaptor) || {};
    var rearLabel = bladeFor(index, kit.rear) ? adaptorLabel(index, kit.rearAdaptor) : '';
    var slots = ['driver', 'passenger', 'rear'].filter(function (slot) {
      return !!bladeFor(index, kit[slot]);
    });
    var rows = slots.map(function (slot) {
      var blade = bladeFor(index, kit[slot]);
      return '<li class="wf__blade">' +
        '<span class="wf__blade-pos">' + esc(SLOT_LABEL[slot]) + '</span>' +
        '<span>' + esc(blade.sizeIn) + '" blade' + (slot === 'passenger' && kit.passenger === kit.driver ? ' (same size both sides)' : '') + '</span>' +
        '<code class="wf__blade-sku">' + esc(kit[slot]) + '</code>' +
        '</li>';
    }).join('');

    // A rear blade clips into its own adaptor, and 20 cars have no confirmed rear connector yet, so the rear
    // label is shown whenever a rear blade is offered: "Needs staff check" must reach the shopper, not the sheet.
    var adaptorRows = '<li><span>Front adaptor</span><strong>' + esc(frontLabel) + '</strong></li>';
    if (rearLabel) adaptorRows += '<li><span>Rear adaptor</span><strong>' + esc(rearLabel) + '</strong></li>';

    var kitHtml = isSet(frontAdaptor.mattKitImageUrl)
      ? '<figure class="wf__kit"><img src="' + esc(frontAdaptor.mattKitImageUrl) + '" alt="Kit contents for the ' +
        esc(frontLabel) + ' adaptor" loading="lazy" width="640" height="360">' +
        '<figcaption>' + esc(frontLabel) + ' adaptor kit</figcaption></figure>'
      : '<p class="wf__kit-note">Kit photo for the ' + esc(frontLabel) + ' adaptor is coming soon.</p>';

    var video = videoFor(frontAdaptor.mattVideoUrl);
    var videoHtml;
    if (!video) {
      videoHtml = '<p class="wf__video-note">Fitting video for the ' + esc(frontLabel) + ' adaptor is coming soon.</p>';
    } else if (video.kind === 'youtube') {
      videoHtml = '<div class="wf__video-frame"><iframe src="' + esc(video.src) + '" title="How to fit the ' +
        esc(frontLabel) + ' adaptor" loading="lazy" allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe></div>';
    } else {
      videoHtml = '<div class="wf__video-frame"><video controls preload="metadata" playsinline src="' + esc(video.src) +
        '">How to fit the ' + esc(frontLabel) + ' adaptor</video></div>';
    }

    var frontItems = buildItems(index, vehicle, year, false);
    var setItems = buildItems(index, vehicle, year, true);
    var frontPrice = setPrice(index, [kit.driver, kit.passenger]);
    var bothPrice = setPrice(index, [kit.driver, kit.passenger, kit.rear]);
    var hasRear = !!(allowRear && bladeFor(index, kit.rear));
    var pairLabel = frontItems.length > 1 ? 'Front pair' : 'Front blade';
    var group = 'wf-set-' + slug(vehicle.make + ' ' + vehicle.model + ' ' + year);
    var options = '<label class="wf__radio-row' + (hasRear && includeRear ? '' : ' is-checked') + '">' +
      '<input class="wf__radio" type="radio" name="' + esc(group) + '" value="front"' + (hasRear && includeRear ? '' : ' checked') + '>' +
      '<span>' + esc(pairLabel) + '</span><span class="wf__radio-price">' + money(frontPrice) + '</span></label>';
    if (hasRear) {
      options += '<label class="wf__radio-row' + (includeRear ? ' is-checked' : '') + '">' +
        '<input class="wf__radio" type="radio" name="' + esc(group) + '" value="both"' + (includeRear ? ' checked' : '') + '>' +
        '<span>Front &amp; rear (' + setItems.length + ' blades)</span><span class="wf__radio-price">' + money(bothPrice) + '</span></label>';
    }

    var total = hasRear && includeRear ? bothPrice : frontPrice;
    return '<article class="wf__match">' +
      '<h3 class="wf__match-title">' + esc(year + ' ' + vehicle.make + ' ' + vehicle.model) + '</h3>' +
      '<p class="wf__match-sub">Blades in stock for this car</p>' +
      '<ul class="wf__blades">' + rows + '</ul>' +
      '<ul class="wf__adaptors">' + adaptorRows + '</ul>' +
      kitHtml +
      '<div class="wf__video">' + videoHtml + '</div>' +
      '<fieldset class="wf__set"><legend>Your set</legend>' + options + '</fieldset>' +
      '<button class="wf__add" type="button" data-wf-add>Add set to cart &middot; ' + money(total) + '</button>' +
      '<p class="wf__msg" data-wf-msg></p>' +
      '</article>';
  }

  function init(root) {
    var cardEl = root.querySelector('[data-wf-card]');
    var statusEl = root.querySelector('[data-wf-status]');
    var makeEl = root.querySelector('[data-wf-select="make"]');
    var modelEl = root.querySelector('[data-wf-select="model"]');
    var yearEl = root.querySelector('[data-wf-select="year"]');
    if (!cardEl || !statusEl || !makeEl || !modelEl || !yearEl) return;

    var cartUrl = root.getAttribute('data-cart-url') || '/cart';
    var allowRear = root.getAttribute('data-allow-rear') !== 'false';
    var index = { skus: {}, adaptors: {}, kits: [], vehicles: [] };
    var makes = {};
    var current = null;
    var state = { vehicle: null, year: null, includeRear: false };

    function setStatus(text, isError) {
      statusEl.textContent = text || '';
      statusEl.className = 'wf__status' + (isError ? ' is-error' : '');
    }

    function fillSelect(select, placeholder, values) {
      var html = '<option value="">' + esc(placeholder) + '</option>';
      for (var i = 0; i < values.length; i++) {
        html += '<option value="' + esc(values[i]) + '">' + esc(values[i]) + '</option>';
      }
      select.innerHTML = html;
      select.disabled = values.length === 0;
    }

    function currentItems() {
      if (!state.vehicle || !state.year) return [];
      return buildItems(index, state.vehicle, state.year, state.includeRear);
    }

    function paint() {
      if (!state.vehicle) { cardEl.hidden = true; cardEl.innerHTML = ''; return; }
      cardEl.hidden = false;
      cardEl.innerHTML = renderCard(index, state.vehicle, state.year, state.includeRear, allowRear);
      var img = cardEl.querySelector('.wf__kit img');
      if (img) {
        img.addEventListener('error', function () {
          var figure = cardEl.querySelector('.wf__kit');
          if (!figure) return;
          figure.outerHTML = '<p class="wf__kit-note">Kit photo for the ' +
            esc(adaptorLabel(index, (index.kits[state.vehicle.kit] || {}).frontAdaptor)) + ' adaptor is coming soon.</p>';
        });
      }
    }

    function addToCart() {
      var items = currentItems();
      var msg = cardEl.querySelector('[data-wf-msg]');
      var button = cardEl.querySelector('[data-wf-add]');
      if (!msg || !button || !items.length) return;
      var preview = unboundSkus(items);
      if (preview.length) {
        msg.className = 'wf__msg';
        msg.innerHTML = 'Preview only: this set maps to ' + esc(preview.join(', ')) +
          ' but the Shopify variant IDs are not bound yet, so nothing was added.';
        return;
      }
      button.disabled = true;
      msg.className = 'wf__msg';
      msg.textContent = 'Adding…';
      var body = items.map(function (item) {
        return { id: Number(item.id), quantity: item.quantity, properties: item.properties };
      });
      fetch('/cart/add.js', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ items: body })
      }).then(function (response) {
        if (response.ok) return response.json();
        return response.json().catch(function () { return {}; }).then(function (data) {
          throw new Error(data && (data.description || data.message) ? data.description || data.message : '');
        });
      }).then(function () {
        document.dispatchEvent(new CustomEvent('cart:updated'));
        msg.innerHTML = 'Added. <a href="' + esc(cartUrl) + '">View cart and check out</a>';
      }).catch(function (error) {
        msg.className = 'wf__msg is-error';
        msg.textContent = error && error.message ? 'Could not add to cart: ' + error.message : 'Could not add to cart. Please try again.';
      }).then(function () {
        button.disabled = false;
      });
    }

    makeEl.addEventListener('change', function () {
      var make = makeEl.value;
      current = make ? makes[make] : null;
      state.vehicle = null;
      state.year = null;
      paint();
      fillSelect(modelEl, 'Select model', current ? sortedKeys(current) : []);
      fillSelect(yearEl, 'Select year', []);
      setStatus(current ? 'Now pick your model.' : '');
    });

    modelEl.addEventListener('change', function () {
      var list = current && current[modelEl.value] ? current[modelEl.value] : null;
      state.vehicle = null;
      state.year = null;
      paint();
      fillSelect(yearEl, 'Select year', list ? yearsFor(list) : []);
      setStatus(list ? 'Now pick your year.' : '');
    });

    yearEl.addEventListener('change', function () {
      var list = current && current[modelEl.value] ? current[modelEl.value] : null;
      var year = Number(yearEl.value);
      state.vehicle = list && year ? vehicleForYear(list, year) : null;
      state.year = state.vehicle ? year : null;
      state.includeRear = false;
      paint();
      setStatus(state.vehicle ? '' : 'No blades listed for that year.');
    });

    cardEl.addEventListener('change', function (event) {
      var input = event.target;
      if (!input || !input.classList.contains('wf__radio')) return;
      state.includeRear = input.value === 'both';
      paint();
    });

    cardEl.addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('[data-wf-add]') : null;
      if (!button || button.disabled) return;
      addToCart();
    });

    makeEl.disabled = true;
    setStatus('Loading cars…');
    var indexUrl = root.getAttribute('data-index-url');
    if (!indexUrl) { setStatus('This finder has no car list configured.', true); return; }
    fetch(indexUrl, { credentials: 'same-origin' })
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.json();
      })
      .then(function (loaded) {
        var vehicles = loaded && loaded.vehicles ? loaded.vehicles : [];
        if (!vehicles.length) { setStatus('No cars are listed yet.', true); return; }
        index = {
          skus: loaded.skus || {},
          adaptors: loaded.adaptors || {},
          kits: loaded.kits || [],
          vehicles: vehicles
        };
        makes = groupByMake(vehicles);
        fillSelect(makeEl, 'Select make', sortedKeys(makes));
        setStatus('Now pick your make.');
      })
      .catch(function () {
        setStatus('Could not load the car list. Please refresh the page.', true);
      });
  }

  function boot() {
    var roots = document.querySelectorAll('[data-wiper-finder]');
    for (var i = 0; i < roots.length; i++) init(roots[i]);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
