// content.js — orchestrates: scan stories -> batch fetch -> inject ONE thumbnail
// per story, with hover preview card, click lightbox, hcker.news settings-panel
// controls, and a keyboard shortcut. Runs at document_idle on hcker.news.

(function () {
  const HANDLED_ATTR = 'data-vhn-thumb'; // marks an injected story container
  // imageSize: 'xxs' (extra-small fixed column) | 'xs' (small fixed column) |
  //            'md' (medium fixed column) | 'large' (block above title)
  const DEFAULT_SETTINGS = { enabled: true, apiBase: '', imageSize: 'xs', aspectRatio: '4:3', orientation: 'landscape', imagePosition: 'right', showFavicons: false, showDescriptions: true, showHoverPreview: true, showRankBadges: true, stickyHeader: false };
  const WEB_DEFAULTS = window.VHN_WEB_DEFAULTS || {};
  const hasChromeStorage =
    typeof chrome !== 'undefined' && chrome.storage && chrome.storage.sync;

  // 2026-09 (v58): the old single `aspectRatio` dropdown (square | portrait |
  // landscape) split into two settings — `orientation` (square | portrait |
  // landscape) and `aspectRatio` (square | 4:3 | 16:9). Stored values from
  // the old dropdown carry orientation words; map them onto the new pair.
  function migrateAspectRatioSettings(s) {
    if (
      s.aspectRatio === 'square' || s.aspectRatio === 'portrait' || s.aspectRatio === 'landscape'
    ) {
      s.orientation = s.aspectRatio;
      s.aspectRatio = '4:3';
    }
  }

  let settings = { ...DEFAULT_SETTINGS, ...WEB_DEFAULTS };
  let scanScheduled = false;
  let observer = null;
  let lastPointerMoveAt = -1;

  // Live coverage counters for the status line.
  const stats = { matched: 0, loaded: 0, apiOk: null };

  // ---------------------------------------------------------------- settings
  async function loadSettings() {
    try {
      if (hasChromeStorage) {
        const stored = await chrome.storage.sync.get({ ...DEFAULT_SETTINGS, ...WEB_DEFAULTS });
        settings = { ...DEFAULT_SETTINGS, ...WEB_DEFAULTS, ...stored };
        migrateAspectRatioSettings(settings);
        if (WEB_DEFAULTS.apiBase) settings.apiBase = WEB_DEFAULTS.apiBase;
        return;
      }
      const raw = window.localStorage && window.localStorage.getItem('vhn-preview-settings');
      const stored = raw ? JSON.parse(raw) : {};
      settings = { ...DEFAULT_SETTINGS, ...WEB_DEFAULTS, ...stored };
      migrateAspectRatioSettings(settings);
      if (WEB_DEFAULTS.apiBase) settings.apiBase = WEB_DEFAULTS.apiBase;
    } catch (e) {
      settings = { ...DEFAULT_SETTINGS, ...WEB_DEFAULTS };
    }
  }

  async function saveSetting(key, value) {
    try {
      if (hasChromeStorage) {
        await chrome.storage.sync.set({ [key]: value });
        return;
      }
      const raw = window.localStorage && window.localStorage.getItem('vhn-preview-settings');
      const stored = raw ? JSON.parse(raw) : {};
      stored[key] = value;
      window.localStorage && window.localStorage.setItem('vhn-preview-settings', JSON.stringify(stored));
    } catch (e) {
      /* storage may be unavailable; in-memory state still applies */
    }
  }

  function applyEnabledState() {
    document.documentElement.classList.toggle('vhn-disabled', !settings.enabled);
    if (settings.enabled) scheduleScan();
  }

  // ---------------------------------------------------------------- thumbnail
  // opts: { large: bool, storyHref: string|null, title: Element|null }
  //  large -> <a> block above title; click opens the story link; hovering it
  //           highlights the title (shared hover group); NO zoom modal/preview.
  //  xs    -> small fixed column thumb; hover preview card; click opens the
  //           zoom lightbox.
  function orientationClass() {
    if (settings.orientation === 'square') return 'vhn-or-square';
    return settings.orientation === 'portrait' ? 'vhn-or-portrait' : 'vhn-or-landscape';
  }

  function aspectRatioClass() {
    if (settings.aspectRatio === 'square') return 'vhn-ar-square';
    return settings.aspectRatio === '4:3' ? 'vhn-ar-4x3' : 'vhn-ar-16x9';
  }

  function buildThumb(entry, opts) {
    const large = opts.large;
    const wrap = document.createElement(large ? 'a' : 'span');
    wrap.className =
      'vhn-thumb-wrap ' +
      (large ? 'vhn-large' : 'vhn-' + settings.imageSize) +
      ' ' + aspectRatioClass() + ' ' + orientationClass() +
      ' vhn-pos-' + settings.imagePosition;
    if (large && opts.storyHref) wrap.href = opts.storyHref;

    // Clipped frame so the 10% zoom (scale 1.1) is cropped to the thumb box
    // without overflowing — and without clipping the absolute hover preview,
    // which lives on the wrap, not the frame.
    const frame = document.createElement('span');
    frame.className = 'vhn-thumb-frame';

    const thumb = document.createElement('img');
    thumb.className = 'vhn-thumb';
    thumb.src = entry.image_url;
    thumb.alt = entry.title || '';
    thumb.loading = 'lazy';
    if (!large) thumb.title = 'Click to enlarge';

    if (large) {
      // Image is part of the title's hover group: hovering it activates the
      // title, and clicking navigates to the story (native <a> href).
      // Also: hovering the title should zoom the image and underline the title.
      if (opts.title) {
        wrap.addEventListener('mouseenter', () => {
          opts.title.classList.add('vhn-title-hot');
          wrap.classList.add('vhn-title-hovered');
        });
        wrap.addEventListener('mouseleave', () => {
          opts.title.classList.remove('vhn-title-hot');
          wrap.classList.remove('vhn-title-hovered');
        });
        opts.title.addEventListener('mouseenter', () => {
          opts.title.classList.add('vhn-title-hot');
          wrap.classList.add('vhn-title-hovered');
        });
        opts.title.addEventListener('mouseleave', () => {
          opts.title.classList.remove('vhn-title-hot');
          wrap.classList.remove('vhn-title-hovered');
        });
      }
    } else {
      // Larger floating preview card on hover (xs only, CSS-driven).
      const createdAt = performance.now();
      const preview = document.createElement('span');
      preview.className = 'vhn-preview';
      const pimg = document.createElement('img');
      pimg.className = 'vhn-preview-img';
      pimg.src = entry.image_url;
      pimg.alt = '';
      pimg.loading = 'lazy';
      preview.appendChild(pimg);

      // favicon + domain caption (empty span collapses via CSS when no domain).
      const meta = document.createElement('span');
      meta.className = 'vhn-preview-meta';
      if (entry.domain) {
        if (entry.favicon) {
          const fav = document.createElement('img');
          fav.className = 'vhn-favicon';
          fav.src = entry.favicon;
          fav.alt = '';
          fav.loading = 'lazy';
          meta.appendChild(fav);
        }
        const dom = document.createElement('span');
        dom.className = 'vhn-preview-domain';
        dom.textContent = entry.domain;
        meta.appendChild(dom);
      }
      preview.appendChild(meta);
      wrap._preview = preview; // appended after the frame below

      // Keep the floating card inside the viewport. The open class is set
      // before measuring so the card has its real box (hidden cards collapse
      // to zero width).
      const positionPreview = () => {
        const rect = preview.getBoundingClientRect();
        const thumb = wrap.getBoundingClientRect();
        wrap.classList.toggle(
          'vhn-preview-flip-y',
          rect.height > 0 && thumb.top + rect.height > window.innerHeight
        );
        // A left-positioned card opens to the right; near the right edge
        // (more likely in a multi-column feed) flip it to the left.
        wrap.classList.toggle(
          'vhn-preview-flip-x',
          settings.imagePosition === 'left' &&
            rect.height > 0 &&
            rect.right > window.innerWidth - 4
        );
      };
      pimg.addEventListener('load', () => {
        if (wrap.classList.contains('vhn-preview-open')) {
          positionPreview();
        }
      });

      // Do not open a card just because a newly-injected thumb materialized
      // under a stationary cursor during refresh. It opens only after the
      // pointer has moved since this thumb was created and then entered it.
      wrap.addEventListener('mouseenter', () => {
        if (settings.showHoverPreview && lastPointerMoveAt > createdAt) {
          wrap.classList.add('vhn-preview-open');
          positionPreview();
        }
      });
      wrap.addEventListener('mouseleave', () => {
        wrap.classList.remove('vhn-preview-open');
      });

      thumb.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        openModal(entry);
      });
    }

    // A broken remote og:image (dead URL, non-image content) → swap in a
    // spacer so the row keeps its image column width instead of collapsing.
    thumb.addEventListener('error', () => {
      thumb.remove();
      var spacer = document.createElement('span');
      spacer.className = 'vhn-thumb-spacer';
      frame.appendChild(spacer);
      if (wrap._preview) wrap._preview.remove();
    });

    frame.appendChild(thumb);
    wrap.appendChild(frame);
    if (wrap._preview) wrap.appendChild(wrap._preview);
    return wrap;
  }

  // The favicon before the title, wrapped in an inverse-theme circle badge.
  // The badge background uses var(--text-color) — hcker.news's own theme
  // variable which is always the inverse luminance of the page background
  // (#000 on light themes, #fff/#b8c1d1 on dark themes). This makes the badge
  // respond instantly to theme/mode changes WITHOUT requiring a re-injection
  // or page refresh, because CSS variables cascade live from body.
  function buildFavicon(entry) {
    const badge = document.createElement('span');
    badge.className = 'vhn-fav-badge';
    const fav = document.createElement('img');
    fav.className = 'vhn-title-favicon';
    fav.src = entry.favicon;
    fav.alt = '';
    fav.loading = 'lazy';
    fav.referrerPolicy = 'no-referrer';
    badge.appendChild(fav);
    return badge;
  }

  // The og/meta description on its own line under the title + url.
  function buildDescription(entry) {
    const desc = document.createElement('div');
    desc.className = 'vhn-desc';
    desc.textContent = entry.description;
    return desc;
  }

  // Rank overlay for top-30 HN stories. Top-3 get trophy emoji (🥇🥈🥉);
  // ranks 4-30 get a bare number with a trend arrow only when the story is
  // actively moving (no marker for "same"). The server tracks each story's
  // front-page position (1-30) and movement since the last 15-min scrape;
  // we only badge stories with a real tracked rank.
  const RANK_MEDALS = ['\u{1F947}', '\u{1F948}', '\u{1F949}'];
  function buildRankBadge(entry) {
    const rank = entry && typeof entry.position === 'number' ? entry.position : 0;
    if (rank < 1 || rank > 30) return null;

    const badge = document.createElement('span');
    badge.className = 'vhn-rank-badge';

    if (rank <= 3) {
      badge.classList.add('vhn-rank-trophy');
      badge.setAttribute('data-rank', String(rank));
      badge.textContent = RANK_MEDALS[rank - 1];
      return badge;
    }

    const num = document.createElement('span');
    num.className = 'vhn-rank-num';
    num.textContent = String(rank);
    badge.appendChild(num);

    const trend = (entry && entry.trend) || 'same';
    if (trend === 'up' || trend === 'down') {
      const arrow = document.createElement('span');
      arrow.className = 'vhn-rank-trend vhn-trend-' + trend;
      arrow.textContent = trend === 'up' ? '\u25B2' : '\u25BC';
      badge.appendChild(arrow);
    }

    return badge;
  }

  // Placeholder that holds the image column's space when no image exists.
  function buildSpacer() {
    const wrap = document.createElement('span');
    const sizeClass = settings.imageSize === 'large' ? 'vhn-large' : 'vhn-' + settings.imageSize;
    wrap.className =
      'vhn-thumb-wrap vhn-spacer ' + sizeClass +
      ' ' + aspectRatioClass() + ' ' + orientationClass() +
      ' vhn-pos-' + settings.imagePosition;
    const frame = document.createElement('span');
    frame.className = 'vhn-thumb-frame';
    const spacer = document.createElement('span');
    spacer.className = 'vhn-thumb-spacer';
    frame.appendChild(spacer);
    wrap.appendChild(frame);
    return wrap;
  }

  function injectInto(row, anchor, entry, position) {
    // Clean any stale VHN elements (idempotent — prevents duplicate images
    // when the SPA re-renders rows during comments sidebar open/close, where
    // old row elements briefly coexist with new ones in the DOM).
    _cleanRow(row);

    const title = window.VHN.titleAnchor(row, anchor);
    const host = window.VHN.titleHost(row, title);
    const large = settings.imageSize === 'large';
    row.classList.toggle(
      'vhn-hckr-left-preview',
      !large && settings.imagePosition === 'left'
    );
    const storyHref = title ? title.getAttribute('href') : null;

    const node = buildThumb(entry, { large, storyHref, title });

    // Rank chip for top-30 stories (number + trend arrow).
    // Use page-order rank (position param), not entry.position (stale server
    // data from 15-min-old scrape). Otherwise trophies can be jumbled — e.g.
    // two silvers and no gold — when page order has drifted from scrape order.
    if (settings.showRankBadges) {
      const badge = buildRankBadge({ ...entry, position: position });
      if (badge) node.appendChild(badge);
    }

    // textHost = where favicon/description land. In xs/md mode the image sits
    // beside the site's text in the persisted left/right position.
    let textHost = host;
    if (large) {
      // Large mode: insert thumb AFTER the description (which is appended to textHost)
      // We'll insert it after textHost's content, effectively at the end of host
      // Favicon immediately before the title text (inline, in the title's line).
      if (entry.favicon && settings.showFavicons && title && title.parentElement) {
        title.parentElement.insertBefore(buildFavicon(entry), title);
      }

      // Description as a new line after the title/url.
      if (entry.description && settings.showDescriptions) {
        textHost.appendChild(buildDescription(entry));
      }

      // Image goes after description (at end of host)
      host.appendChild(node);
    } else {
      host.classList.add('vhn-xs-host');
      const text = document.createElement('div');
      text.className = 'vhn-xs-text';
      while (host.firstChild) text.appendChild(host.firstChild);
      if (settings.imagePosition === 'right') {
        host.appendChild(text);
        host.appendChild(node);
      } else {
        host.appendChild(node);
        host.appendChild(text);
      }
      textHost = text;

      // Favicon immediately before the title text (inline, in the title's line).
      if (entry.favicon && settings.showFavicons && title && title.parentElement) {
        title.parentElement.insertBefore(buildFavicon(entry), title);
      }

      // Description as a new line after the title/url.
      if (entry.description && settings.showDescriptions) {
        textHost.appendChild(buildDescription(entry));
      }
    }
  }

  // Remove stale VHN elements from a row without disturbing the site's own
  // DOM. Used to make injection idempotent — safe to call on a fresh or
  // already-injected row.
  function _cleanRow(row) {
    row.classList.remove('vhn-hckr-left-preview');
    row.querySelectorAll(
      '.vhn-thumb-wrap, .vhn-fav-badge, .vhn-desc, .vhn-rank-badge'
    ).forEach((n) => n.remove());
    const host = row.querySelector('.vhn-xs-host');
    if (host) {
      const text = host.querySelector('.vhn-xs-text');
      if (text) {
        while (text.firstChild) host.appendChild(text.firstChild);
        text.remove();
      }
      host.classList.remove('vhn-xs-host');
    }
  }

  function injectSpacer(row, rank) {
    // Idempotent: clean stale elements before injecting (same rationale as
    // injectInto — prevents duplicates on SPA re-render).
    _cleanRow(row);

    const title = window.VHN.titleAnchor(row);
    const host = window.VHN.titleHost(row, title);
    const large = settings.imageSize === 'large';
    row.classList.toggle(
      'vhn-hckr-left-preview',
      !large && settings.imagePosition === 'left'
    );

    row.setAttribute(HANDLED_ATTR, '1');

    let node;
    if (large) {
      node = buildSpacer();
      host.appendChild(node);
    } else {
      host.classList.add('vhn-xs-host');
      const text = document.createElement('div');
      text.className = 'vhn-xs-text';
      while (host.firstChild) text.appendChild(host.firstChild);
      node = buildSpacer();
      if (settings.imagePosition === 'right') {
        host.appendChild(text);
        host.appendChild(node);
      } else {
        host.appendChild(node);
        host.appendChild(text);
      }
    }

    // Badge the gray fallback with its front-page rank, mirroring real
    // thumbnails so position info is visible even without an image.
    if (settings.showRankBadges && rank) {
      const badge = buildRankBadge({ position: rank, trend: 'same' });
      if (badge) node.appendChild(badge);
    }
  }

  // Reverse injectInto for a row: remove our nodes and unwrap the xs text
  // column, restoring the site's original DOM so a re-scan injects cleanly in
  // whatever mode is now active.
  function removeInjections(row) {
    row.classList.remove('vhn-hckr-left-preview');
    row.querySelectorAll('.vhn-thumb-wrap, .vhn-fav-badge, .vhn-desc, .vhn-rank-badge').forEach((n) => n.remove());
    row.querySelectorAll('.vhn-title-hot').forEach((n) => n.classList.remove('vhn-title-hot'));
    const host = row.querySelector('.vhn-xs-host');
    if (host) {
      const text = host.querySelector('.vhn-xs-text');
      if (text) {
        while (text.firstChild) host.appendChild(text.firstChild);
        text.remove();
      }
      host.classList.remove('vhn-xs-host');
    }
    row.removeAttribute(HANDLED_ATTR);
  }

  // Tear down every injected story and re-scan in the current settings.
  function reapplyInjections() {
    document.querySelectorAll('[' + HANDLED_ATTR + ']').forEach(removeInjections);
    stats.matched = 0;
    stats.loaded = 0;
    scheduleScan();
  }

  async function setSize(value) {
    if (settings.imageSize === value) return;
    settings.imageSize = value;
    await saveSetting('imageSize', value);
    reapplyInjections();
    renderVhnSettings();
  }

  async function setShowFavicons(value) {
    if (settings.showFavicons === value) return;
    settings.showFavicons = value;
    await saveSetting('showFavicons', value);
    reapplyInjections();
    renderVhnSettings();
  }

  async function setShowDescriptions(value) {
    if (settings.showDescriptions === value) return;
    settings.showDescriptions = value;
    await saveSetting('showDescriptions', value);
    reapplyInjections();
    renderVhnSettings();
  }

  async function setShowHoverPreview(value) {
    if (settings.showHoverPreview === value) return;
    settings.showHoverPreview = value;
    await saveSetting('showHoverPreview', value);
    applyHoverPreviewState();
    renderVhnSettings();
  }

  async function setShowRankBadges(value) {
    if (settings.showRankBadges === value) return;
    settings.showRankBadges = value;
    await saveSetting('showRankBadges', value);
    reapplyInjections();
    renderVhnSettings();
  }

  function applyStickyHeaderState() {
    document.documentElement.classList.toggle('vhn-header-static', !settings.stickyHeader);
  }

  async function setStickyHeader(value) {
    if (settings.stickyHeader === value) return;
    settings.stickyHeader = value;
    await saveSetting('stickyHeader', value);
    applyStickyHeaderState();
    renderVhnSettings();
  }

  function applyHoverPreviewState() {
    document.documentElement.classList.toggle('vhn-hover-disabled', !settings.showHoverPreview);
  }

  async function setAspectRatio(value) {
    if (settings.aspectRatio === value) return;
    settings.aspectRatio = value;
    await saveSetting('aspectRatio', value);
    reapplyInjections();
    renderVhnSettings();
  }

  async function setOrientation(value) {
    if (settings.orientation === value) return;
    settings.orientation = value;
    await saveSetting('orientation', value);
    reapplyInjections();
    renderVhnSettings();
  }

  async function setImagePosition(value) {
    if (settings.imagePosition === value) return;
    settings.imagePosition = value;
    await saveSetting('imagePosition', value);
    reapplyInjections();
    renderVhnSettings();
  }

  // ---------------------------------------------------------------- lightbox
  // Full-screen picture viewer ported from learntube's image-viewer:
  // drag to pan, wheel or pinch to zoom, double-click to toggle,
  // click beside the picture to close. Smooth easing towards the target.
  var modalEl = null;
  var modalImg = null;
  var modalStage = null;
  var animFrame = null;
  var MIN_SCALE = 0.05;
  var MAX_SCALE = 8;
  var EASE = 0.18;

  // Target view and the view currently painted (eased towards target).
  var target = { x: 0, y: 0, scale: 1 };
  var shown = { x: 0, y: 0, scale: 1 };

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  // Zoom so the point (px, py), measured from the stage's centre, keeps the
  // same spot of the image.
  function zoomAt(view, px, py, scale) {
    var next = clamp(scale, MIN_SCALE, MAX_SCALE);
    var ratio = next / view.scale;
    return { x: px - (px - view.x) * ratio, y: py - (py - view.y) * ratio, scale: next };
  }

  function fitScale(stageBox, image) {
    return clamp(
      Math.min(stageBox.width / image.width, stageBox.height / image.height) * 0.92,
      MIN_SCALE,
      MAX_SCALE
    );
  }

  function updateTransform() {
    if (modalImg) {
      modalImg.style.transform =
        'translate(' + shown.x + 'px, ' + shown.y + 'px) scale(' + shown.scale + ')';
    }
  }

  function animLoop() {
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var ease = reduce ? 1 : EASE;
    var moving = false;
    [['x', 0.05], ['y', 0.05], ['scale', 0.001]].forEach(function(pair) {
      var key = pair[0], near = pair[1];
      var gap = target[key] - shown[key];
      if (Math.abs(gap) > near) { shown[key] += gap * ease; moving = true; }
      else { shown[key] = target[key]; }
    });
    updateTransform();
    animFrame = moving ? requestAnimationFrame(animLoop) : 0;
  }

  function go(view) {
    target = view;
    if (!animFrame) animFrame = requestAnimationFrame(animLoop);
  }

  function fit() {
    if (!modalImg || !modalStage || !modalImg.naturalWidth) return;
    go({
      x: 0,
      y: 0,
      scale: fitScale(modalStage.getBoundingClientRect(), {
        width: modalImg.naturalWidth,
        height: modalImg.naturalHeight,
      }),
    });
  }

  // A screen point, measured from the stage's centre.
  function stagePoint(clientX, clientY) {
    var box = modalStage.getBoundingClientRect();
    return [clientX - box.left - box.width / 2, clientY - box.top - box.height / 2];
  }

  function zoomBy(factor, px, py) {
    go(zoomAt(target, px || 0, py || 0, target.scale * factor));
  }

  var pointers = new Map();
  var dragged = false;
  var downOnImage = false;

  function middle() {
    var list = Array.from(pointers.values());
    var a = list[0], b = list[1] || a;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, gap: Math.hypot(b.x - a.x, b.y - a.y) };
  }

  function onPtrDown(e) {
    if (!modalEl || !modalEl.classList.contains('vhn-open')) return;
    e.preventDefault();
    modalStage.setPointerCapture(e.pointerId);
    if (!pointers.size) {
      dragged = false;
      var box = modalImg.getBoundingClientRect();
      downOnImage =
        e.clientX >= box.left && e.clientX <= box.right &&
        e.clientY >= box.top && e.clientY <= box.bottom;
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }

  function onPtrMove(e) {
    var last = pointers.get(e.pointerId);
    if (!last) return;
    e.preventDefault();
    var before = middle();
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    var after = middle();
    if (pointers.size > 1 || Math.hypot(e.clientX - last.x, e.clientY - last.y) > 0) {
      dragged = true;
    }
    var view = target;
    if (before.gap > 0 && after.gap > 0) {
      var p = stagePoint(before.x, before.y);
      view = zoomAt(target, p[0], p[1], target.scale * after.gap / before.gap);
    }
    go({
      x: view.x + after.x - before.x,
      y: view.y + after.y - before.y,
      scale: view.scale,
    });
  }

  function onPtrUp(e) {
    if (!pointers.delete(e.pointerId)) return;
    if (pointers.size === 0 && !dragged && !downOnImage && e.type === 'pointerup') {
      closeModal();
    }
  }

  function onWheel(e) {
    if (!modalEl || !modalEl.classList.contains('vhn-open')) return;
    if (e.target.closest('.vhn-modal-bar')) return;
    e.preventDefault();
    var p = stagePoint(e.clientX, e.clientY);
    zoomBy(Math.exp(-e.deltaY * 0.0015), p[0], p[1]);
  }

  function onDblClick(e) {
    if (!modalEl || !modalEl.classList.contains('vhn-open')) return;
    if (e.target.closest('.vhn-modal-bar, .vhn-modal-close')) return;
    e.preventDefault();
    if (target.scale > 1.2) {
      fit();
    } else {
      var p = stagePoint(e.clientX, e.clientY);
      go(zoomAt(target, p[0], p[1], 2));
    }
  }

  function onModalKeydown(e) {
    if (e.key === '+' || e.key === '=') zoomBy(1.25);
    else if (e.key === '-') zoomBy(0.8);
    else if (e.key === '0') fit();
    else return;
    e.preventDefault();
  }

  function cleanupModal() {
    if (modalEl) modalEl.classList.remove('vhn-open');
    pointers.clear();
    dragged = false;
    downOnImage = false;
    if (animFrame) { cancelAnimationFrame(animFrame); animFrame = 0; }
  }

  function ensureModal() {
    if (modalEl) return modalEl;
    modalEl = document.createElement('dialog');
    modalEl.className = 'vhn-modal';
    modalEl.setAttribute('aria-label', 'Picture viewer');
    modalEl.innerHTML =
      '<button type="button" class="vhn-modal-close" aria-label="Close picture" title="Close picture">\u2715</button>' +
      '<div class="vhn-modal-stage"><img class="vhn-modal-img" alt="" draggable="false" referrerpolicy="no-referrer" /></div>' +
      '<div class="vhn-modal-bar">' +
      '<span class="vhn-modal-info">' +
      '<img class="vhn-favicon vhn-modal-favicon" alt="" />' +
      '<span class="vhn-modal-text">' +
      '<a class="vhn-modal-title" href="#" target="_blank" rel="noopener noreferrer"></a>' +
      '<span class="vhn-modal-desc"></span>' +
      '</span>' +
      '</span>' +
      '<span class="vhn-modal-keys">' +
      '<button type="button" class="vhn-zoom-btn" data-zoom="in" aria-label="Zoom in" title="Zoom in">+</button>' +
      '<button type="button" class="vhn-zoom-btn" data-zoom="out" aria-label="Zoom out" title="Zoom out">\u2212</button>' +
      '<button type="button" class="vhn-zoom-btn" data-zoom="actual" aria-label="Actual size (1:1)" title="Actual size (1:1)">1:1</button>' +
      '<button type="button" class="vhn-zoom-btn" data-zoom="fit" aria-label="Fit to screen" title="Fit to screen">Fit</button>' +
      '</span>' +
      '</div>';

    modalStage = modalEl.querySelector('.vhn-modal-stage');
    modalImg = modalEl.querySelector('.vhn-modal-img');

    modalEl.querySelector('.vhn-modal-close').addEventListener('click', closeModal);
    modalEl.querySelectorAll('.vhn-zoom-btn').forEach(function(btn) {
      btn.addEventListener('click', function(ev) {
        ev.stopPropagation();
        var action = btn.getAttribute('data-zoom');
        if (action === 'fit') fit();
        else if (action === 'actual') go({ x: 0, y: 0, scale: 1 });
        else if (action === 'in') zoomBy(1.25);
        else if (action === 'out') zoomBy(0.8);
      });
    });

    modalStage.addEventListener('pointerdown', onPtrDown);
    modalStage.addEventListener('pointermove', onPtrMove);
    modalStage.addEventListener('pointerup', onPtrUp);
    modalStage.addEventListener('pointercancel', onPtrUp);
    modalStage.addEventListener('wheel', onWheel, { passive: false });
    modalStage.addEventListener('dblclick', onDblClick);
    modalEl.addEventListener('keydown', onModalKeydown);
    modalEl.addEventListener('cancel', function(ev) {
      ev.preventDefault();
      closeModal();
    });
    modalEl.addEventListener('close', cleanupModal);

    window.addEventListener('resize', function() {
      if (modalEl && modalEl.classList.contains('vhn-open')) fit();
    });

    document.body.appendChild(modalEl);
    return modalEl;
  }

  function openModal(entry) {
    var el = ensureModal();
    modalImg.classList.remove('vhn-ready');
    modalImg.alt = entry.title || '';
    var titleEl = el.querySelector('.vhn-modal-title');
    titleEl.textContent = entry.title || '';
    titleEl.href = entry.url || '#';
    el.querySelector('.vhn-modal-desc').textContent = entry.description || '';
    el.setAttribute('aria-label', entry.title || 'Picture viewer');

    var fav = el.querySelector('.vhn-modal-favicon');
    if (entry.favicon) {
      fav.src = entry.favicon;
      fav.alt = entry.domain || '';
      fav.style.display = '';
    } else {
      fav.removeAttribute('src');
      fav.style.display = 'none';
    }

    // Reset viewer state (no animation — snap).
    target = { x: 0, y: 0, scale: 1 };
    shown = { x: 0, y: 0, scale: 1 };
    if (animFrame) { cancelAnimationFrame(animFrame); animFrame = 0; }
    updateTransform();
    pointers.clear();
    dragged = false;
    downOnImage = false;

    function onLoad() {
      if (!modalImg.naturalWidth || !modalStage) return;
      target = {
        x: 0,
        y: 0,
        scale: fitScale(modalStage.getBoundingClientRect(), {
          width: modalImg.naturalWidth,
          height: modalImg.naturalHeight,
        }),
      };
      shown = { x: target.x, y: target.y, scale: target.scale };
      updateTransform();
      modalImg.classList.add('vhn-ready');
    }
    modalImg.onload = onLoad;
    modalImg.onerror = function() { modalImg.classList.remove('vhn-ready'); };
    modalImg.src = entry.image_url;
    if (modalImg.complete && modalImg.naturalWidth) onLoad();

    el.classList.add('vhn-open');
    if (typeof el.showModal === 'function') {
      if (!el.open) el.showModal();
    } else {
      el.setAttribute('open', '');
    }
  }

  function closeModal() {
    if (!modalEl) return;
    modalEl.classList.remove('vhn-open');
    if (typeof modalEl.close === 'function' && modalEl.open) modalEl.close();
    cleanupModal();
  }

  // ------------------------------------------------ hcker.news settings panel
  // Owns a dedicated 'Previews' category: a tab button in #settings-tablist and
  // a matching .settings-tab-panel in #settings-tab-panels, alongside the
  // upstream 'Main' / 'Filters' tabs. Falls back to injecting the section into
  // the existing tab panel when upstream's tab shell is missing.
  let vhnSectionEl = null;
  let vhnTabEl = null;
  let vhnTabPanelEl = null;
  let settingsRenderScheduled = false;

  function findSettingsPanel() {
    return document.querySelector('#settings-panel, .settings-panel');
  }

  function clearVhnTabActive() {
    if (vhnTabEl) {
      vhnTabEl.classList.remove('is-active');
      vhnTabEl.setAttribute('aria-selected', 'false');
      vhnTabEl.setAttribute('tabindex', '-1');
    }
    if (vhnTabPanelEl) {
      vhnTabPanelEl.classList.remove('is-active');
      vhnTabPanelEl.hidden = true;
    }
  }

  function activateVhnTab() {
    if (!vhnTabEl || !vhnTabPanelEl) return;
    const tablist = vhnTabEl.parentElement;
    const panelsHost = vhnTabPanelEl.parentElement;
    tablist.querySelectorAll('.settings-tab-button').forEach((b) => {
      const active = b === vhnTabEl;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', String(active));
      b.setAttribute('tabindex', active ? '0' : '-1');
    });
    panelsHost.querySelectorAll('.settings-tab-panel').forEach((p) => {
      const active = p === vhnTabPanelEl;
      p.classList.toggle('is-active', active);
      p.hidden = !active;
    });
  }

  function wireVhnTabEvents(tablist) {
    if (tablist.dataset.vhnTabWired) return;
    tablist.dataset.vhnTabWired = '1';
    // Upstream's tab handler only tracks its own tabs — a native click never
    // deactivates ours, so listen in capture phase and clear it ourselves.
    tablist.addEventListener(
      'click',
      (ev) => {
        const btn = ev.target.closest('.settings-tab-button');
        if (!btn || btn.id === 'settings-tab-vhn') return;
        clearVhnTabActive();
      },
      true
    );
  }

  function buildVhnSection() {
    const section = document.createElement('section');
    section.id = 'vhn-previews-settings-section';
    section.className = 'settings-section vhn-settings-section';
    section.innerHTML =
      '<h2 class="settings-section-title">Previews</h2>' +
      '<div class="settings-section-content">' +
      '<div class="settings-row">' +
      '<span class="settings-label">Image Size</span>' +
      '<div class="settings-options">' +
      '<div class="vhn-custom-dropdown" id="vhn-size-dropdown">' +
      '<button type="button" class="vhn-dropdown-trigger" id="vhn-size-trigger" aria-haspopup="listbox" aria-expanded="false">' +
      '<span class="vhn-dropdown-selected-text">Small</span>' +
      '<svg class="vhn-dropdown-arrow" width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
      '</button>' +
      '<div class="vhn-dropdown-menu" id="vhn-size-menu" role="listbox" aria-hidden="true">' +
      '<button type="button" class="vhn-dropdown-option" role="option" aria-selected="false" data-vhn-size="xxs">XS</button>' +
      '<button type="button" class="vhn-dropdown-option" role="option" aria-selected="true" data-vhn-size="xs">Small</button>' +
      '<button type="button" class="vhn-dropdown-option" role="option" aria-selected="false" data-vhn-size="md">Medium</button>' +
      '<button type="button" class="vhn-dropdown-option" role="option" aria-selected="false" data-vhn-size="large">Large</button>' +
      '</div>' +
      '</div>' +
      '</div>' +
      '</div>' +
      '<div class="settings-row">' +
      '<span class="settings-label">Aspect Ratio</span>' +
      '<div class="settings-options">' +
      '<div class="vhn-custom-dropdown" id="vhn-ar-dropdown">' +
      '<button type="button" class="vhn-dropdown-trigger" id="vhn-ar-trigger" aria-haspopup="listbox" aria-expanded="false">' +
      '<span class="vhn-dropdown-selected-text">16:9</span>' +
      '<svg class="vhn-dropdown-arrow" width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
      '</button>' +
      '<div class="vhn-dropdown-menu" id="vhn-ar-menu" role="listbox" aria-hidden="true">' +
      '<button type="button" class="vhn-dropdown-option" role="option" aria-selected="false" data-vhn-ar="square">Square</button>' +
      '<button type="button" class="vhn-dropdown-option" role="option" aria-selected="false" data-vhn-ar="4:3">4:3</button>' +
      '<button type="button" class="vhn-dropdown-option" role="option" aria-selected="true" data-vhn-ar="16:9">16:9</button>' +
      '</div>' +
      '</div>' +
      '</div>' +
      '</div>' +
      '<div class="settings-row">' +
      '<span class="settings-label">Orientation</span>' +
      '<div class="settings-options">' +
      '<div class="vhn-custom-dropdown" id="vhn-or-dropdown">' +
      '<button type="button" class="vhn-dropdown-trigger" id="vhn-or-trigger" aria-haspopup="listbox" aria-expanded="false">' +
      '<span class="vhn-dropdown-selected-text">Landscape</span>' +
      '<svg class="vhn-dropdown-arrow" width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
      '</button>' +
      '<div class="vhn-dropdown-menu" id="vhn-or-menu" role="listbox" aria-hidden="true">' +
      '<button type="button" class="vhn-dropdown-option" role="option" aria-selected="false" data-vhn-or="square">Square</button>' +
      '<button type="button" class="vhn-dropdown-option" role="option" aria-selected="false" data-vhn-or="portrait">Portrait</button>' +
      '<button type="button" class="vhn-dropdown-option" role="option" aria-selected="true" data-vhn-or="landscape">Landscape</button>' +
      '</div>' +
      '</div>' +
      '</div>' +
      '</div>' +
      '<div class="settings-row">' +
      '<span class="settings-label">Image Position</span>' +
      '<div class="settings-options"><div class="vhn-position-toggle" role="radiogroup" aria-label="Image position">' +
      '<button type="button" class="vhn-position-option" role="radio" data-vhn-position="left" aria-checked="true">Left</button>' +
      '<button type="button" class="vhn-position-option" role="radio" data-vhn-position="right" aria-checked="false">Right</button>' +
      '</div></div>' +
      '</div>' +
      '<div class="settings-row">' +
      '<label class="settings-label" for="vhn-show-favicons">Title favicons</label>' +
      '<div class="settings-options"><label class="toggle-switch"><input type="checkbox" id="vhn-show-favicons"><span class="toggle-slider"></span></label></div>' +
      '</div>' +
      '<div class="settings-row">' +
      '<label class="settings-label" for="vhn-show-descriptions">Descriptions</label>' +
      '<div class="settings-options"><label class="toggle-switch"><input type="checkbox" id="vhn-show-descriptions"><span class="toggle-slider"></span></label></div>' +
      '</div>' +
      '<div class="settings-row">' +
      '<label class="settings-label" for="vhn-show-hover-preview">Hover preview</label>' +
      '<div class="settings-options"><label class="toggle-switch"><input type="checkbox" id="vhn-show-hover-preview"><span class="toggle-slider"></span></label></div>' +
      '</div>' +
      '<div class="settings-row">' +
      '<label class="settings-label" for="vhn-show-rank-badges">Rank badges</label>' +
      '<div class="settings-options"><label class="toggle-switch"><input type="checkbox" id="vhn-show-rank-badges"><span class="toggle-slider"></span></label></div>' +
      '</div>' +
      '<div class="settings-row">' +
      '<label class="settings-label" for="vhn-sticky-header">Sticky header</label>' +
      '<div class="settings-options"><label class="toggle-switch"><input type="checkbox" id="vhn-sticky-header"><span class="toggle-slider"></span></label></div>' +
      '</div>' +
      '</div>';

    // Image Size dropdown
    const sizeTrigger = section.querySelector('#vhn-size-trigger');
    const sizeMenu = section.querySelector('#vhn-size-menu');
    sizeTrigger.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const expanded = sizeTrigger.getAttribute('aria-expanded') === 'true';
      closeAllDropdowns(section);
      if (!expanded) {
        sizeTrigger.setAttribute('aria-expanded', 'true');
        sizeMenu.setAttribute('aria-hidden', 'false');
      }
    });
    sizeMenu.querySelectorAll('.vhn-dropdown-option').forEach((opt) => {
      opt.addEventListener('click', (ev) => {
        ev.stopPropagation();
        setSize(opt.getAttribute('data-vhn-size'));
        closeAllDropdowns(section);
      });
    });

    // Aspect Ratio dropdown
    const arTrigger = section.querySelector('#vhn-ar-trigger');
    const arMenu = section.querySelector('#vhn-ar-menu');
    arTrigger.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const expanded = arTrigger.getAttribute('aria-expanded') === 'true';
      closeAllDropdowns(section);
      if (!expanded) {
        arTrigger.setAttribute('aria-expanded', 'true');
        arMenu.setAttribute('aria-hidden', 'false');
      }
    });
    arMenu.querySelectorAll('.vhn-dropdown-option').forEach((opt) => {
      opt.addEventListener('click', (ev) => {
        ev.stopPropagation();
        setAspectRatio(opt.getAttribute('data-vhn-ar'));
        closeAllDropdowns(section);
      });
    });

    // Orientation dropdown
    const orTrigger = section.querySelector('#vhn-or-trigger');
    const orMenu = section.querySelector('#vhn-or-menu');
    orTrigger.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const expanded = orTrigger.getAttribute('aria-expanded') === 'true';
      closeAllDropdowns(section);
      if (!expanded) {
        orTrigger.setAttribute('aria-expanded', 'true');
        orMenu.setAttribute('aria-hidden', 'false');
      }
    });
    orMenu.querySelectorAll('.vhn-dropdown-option').forEach((opt) => {
      opt.addEventListener('click', (ev) => {
        ev.stopPropagation();
        setOrientation(opt.getAttribute('data-vhn-or'));
        closeAllDropdowns(section);
      });
    });

    section.querySelectorAll('.vhn-position-option').forEach((opt) => {
      opt.addEventListener('click', () => setImagePosition(opt.getAttribute('data-vhn-position')));
    });

    // Close dropdowns on outside click
    document.addEventListener('click', () => closeAllDropdowns(section));

    section
      .querySelector('#vhn-show-favicons')
      .addEventListener('change', (ev) => setShowFavicons(ev.target.checked));
    section
      .querySelector('#vhn-show-descriptions')
      .addEventListener('change', (ev) => setShowDescriptions(ev.target.checked));
    section
      .querySelector('#vhn-show-hover-preview')
      .addEventListener('change', (ev) => setShowHoverPreview(ev.target.checked));
    section
      .querySelector('#vhn-show-rank-badges')
      .addEventListener('change', (ev) => setShowRankBadges(ev.target.checked));
    section
      .querySelector('#vhn-sticky-header')
      .addEventListener('change', (ev) => setStickyHeader(ev.target.checked));

    return section;
  }

  function closeAllDropdowns(section) {
    if (!section) section = document.querySelector('#vhn-previews-settings-section');
    if (!section) return;
    section.querySelectorAll('.vhn-dropdown-trigger').forEach((t) => t.setAttribute('aria-expanded', 'false'));
    section.querySelectorAll('.vhn-dropdown-menu').forEach((m) => m.setAttribute('aria-hidden', 'true'));
  }

  function updateDropdownText(triggerSel, menuSel, value) {
    const trigger = document.querySelector(triggerSel);
    const menu = document.querySelector(menuSel);
    if (!trigger || !menu) return;
    trigger.querySelector('.vhn-dropdown-selected-text').textContent =
      menu.querySelector('[data-vhn-size="' + value + '"], [data-vhn-ar="' + value + '"], [data-vhn-or="' + value + '"]')?.textContent || value;
    menu.querySelectorAll('.vhn-dropdown-option').forEach((opt) => {
      const optVal = opt.getAttribute('data-vhn-size') || opt.getAttribute('data-vhn-ar') || opt.getAttribute('data-vhn-or');
      const active = optVal === value;
      opt.classList.toggle('active', active);
      opt.setAttribute('aria-selected', String(active));
    });
  }

  function updateImagePositionToggle(section) {
    section.querySelectorAll('.vhn-position-option').forEach((opt) => {
      const active = opt.getAttribute('data-vhn-position') === settings.imagePosition;
      opt.classList.toggle('active', active);
      opt.setAttribute('aria-checked', String(active));
    });
  }

  function ensureVhnSettingsPanel() {
    const settingsPanel = findSettingsPanel();
    if (!settingsPanel) return false;

    const tablist =
      settingsPanel.querySelector('#settings-tablist') ||
      settingsPanel.querySelector('.settings-tablist');
    const panelsHost =
      settingsPanel.querySelector('#settings-tab-panels') ||
      settingsPanel.querySelector('.settings-tab-panels');

    vhnSectionEl = settingsPanel.querySelector('#vhn-previews-settings-section');
    vhnTabEl = settingsPanel.querySelector('#settings-tab-vhn');
    vhnTabPanelEl = settingsPanel.querySelector('#settings-tab-panel-vhn');

    if (!tablist || !panelsHost) {
      // Upstream tab shell missing: fall back to section inside the tab panel.
      if (!vhnSectionEl) {
        const targetPanel =
          settingsPanel.querySelector('.settings-tab-panel') ||
          settingsPanel.querySelector('#settings-content') ||
          settingsPanel;
        const wrapper = targetPanel.querySelector('.settings-sections-wrapper') || targetPanel;
        vhnSectionEl = buildVhnSection();
        wrapper.prepend(vhnSectionEl);
      }
      return true;
    }

    wireVhnTabEvents(tablist);

    // SPA re-renders may replace the tablist/panels wholesale; rebuild ours.
    if (!vhnSectionEl || !vhnTabEl || !vhnTabPanelEl) {
      if (vhnTabPanelEl && vhnTabPanelEl.parentElement !== panelsHost) vhnTabPanelEl = null;
      if (vhnTabEl && vhnTabEl.parentElement !== tablist) vhnTabEl = null;

      if (!vhnTabEl) {
        vhnTabEl = document.createElement('button');
        vhnTabEl.type = 'button';
        vhnTabEl.id = 'settings-tab-vhn';
        vhnTabEl.className = 'settings-tab-button';
        vhnTabEl.setAttribute('role', 'tab');
        vhnTabEl.setAttribute('aria-selected', 'false');
        vhnTabEl.setAttribute('aria-controls', 'settings-tab-panel-vhn');
        vhnTabEl.setAttribute('tabindex', '-1');
        vhnTabEl.setAttribute('data-settings-tab', 'vhn');
        const label = document.createElement('span');
        label.className = 'settings-tab-label';
        label.textContent = 'Previews';
        vhnTabEl.appendChild(label);
        const filtersTab = tablist.querySelector('#settings-tab-filters');
        if (filtersTab && filtersTab.nextSibling) {
          tablist.insertBefore(vhnTabEl, filtersTab.nextSibling);
        } else {
          tablist.appendChild(vhnTabEl);
        }
      }

      if (!vhnTabPanelEl) {
        vhnTabPanelEl = document.createElement('div');
        vhnTabPanelEl.id = 'settings-tab-panel-vhn';
        vhnTabPanelEl.className = 'settings-tab-panel';
        vhnTabPanelEl.setAttribute('role', 'tabpanel');
        vhnTabPanelEl.setAttribute('aria-labelledby', 'settings-tab-vhn');
        vhnTabPanelEl.setAttribute('data-settings-tab-panel', 'vhn');
        vhnTabPanelEl.hidden = true;
        const wrap = document.createElement('div');
        wrap.className = 'settings-sections-wrapper';
        vhnTabPanelEl.appendChild(wrap);
        panelsHost.appendChild(vhnTabPanelEl);
      }

      if (!vhnSectionEl) {
        vhnSectionEl = buildVhnSection();
        vhnTabPanelEl.querySelector('.settings-sections-wrapper').appendChild(vhnSectionEl);
      }

      vhnTabEl.addEventListener('click', (ev) => {
        ev.stopPropagation();
        activateVhnTab();
      });
    }

    if (vhnTabEl.classList.contains('is-active')) {
      vhnTabPanelEl.classList.add('is-active');
      vhnTabPanelEl.hidden = false;
    }

    return true;
  }

  function renderVhnSettings() {
    if (!ensureVhnSettingsPanel()) return;
    const vhnPanelEl = vhnSectionEl;

    const tabActive = vhnTabEl && vhnTabEl.classList.contains('is-active');
    if (vhnTabEl && vhnTabPanelEl) {
      vhnTabEl.setAttribute('aria-selected', String(tabActive));
      vhnTabPanelEl.classList.toggle('is-active', tabActive);
      vhnTabPanelEl.hidden = !tabActive;
    }

    updateDropdownText('#vhn-size-trigger', '#vhn-size-menu', settings.imageSize);
    updateDropdownText('#vhn-ar-trigger', '#vhn-ar-menu', settings.aspectRatio);
    updateDropdownText('#vhn-or-trigger', '#vhn-or-menu', settings.orientation);
    updateImagePositionToggle(vhnPanelEl);

    const showFavicons = vhnPanelEl.querySelector('#vhn-show-favicons');
    if (showFavicons && showFavicons.checked !== settings.showFavicons) showFavicons.checked = settings.showFavicons;

    const showDescriptions = vhnPanelEl.querySelector('#vhn-show-descriptions');
    if (showDescriptions && showDescriptions.checked !== settings.showDescriptions) showDescriptions.checked = settings.showDescriptions;

    const showHoverPreview = vhnPanelEl.querySelector('#vhn-show-hover-preview');
    if (showHoverPreview && showHoverPreview.checked !== settings.showHoverPreview) showHoverPreview.checked = settings.showHoverPreview;

    const showRankBadges = vhnPanelEl.querySelector('#vhn-show-rank-badges');
    if (showRankBadges && showRankBadges.checked !== settings.showRankBadges) showRankBadges.checked = settings.showRankBadges;

    const stickyHeader = vhnPanelEl.querySelector('#vhn-sticky-header');
    if (stickyHeader && stickyHeader.checked !== settings.stickyHeader) stickyHeader.checked = settings.stickyHeader;
  }

  function scheduleSettingsRender() {
    if (settingsRenderScheduled) return;
    settingsRenderScheduled = true;
    setTimeout(() => {
      settingsRenderScheduled = false;
      renderVhnSettings();
    }, 250);
  }

  // ---------------------------------------------------------------- scanning
  function isFeedPage() {
    // Only scan on the homepage / feed — not on comment/search/item SPA views.
    const q = window.location.search;
    return !q.includes("comments=") && !q.includes("item=") && !q.includes("search=");
  }

  async function scan() {
    scanScheduled = false;
    if (!settings.enabled || !isFeedPage()) return;

    const rows = window.VHN.findRows(document).filter((r) => !r.row.hasAttribute(HANDLED_ATTR));
    if (rows.length === 0) return;

    // Mark immediately so a concurrent mutation scan does not double-inject.
    rows.forEach((r) => r.row.setAttribute(HANDLED_ATTR, '1'));
    stats.matched += rows.length;

    const ids = [...new Set(rows.map((r) => r.id))];
    const images = await window.VHN.fetchImages(ids, settings);
    stats.apiOk = window.VHN.apiOk;

    let injected = 0;
    rows.forEach((r, index) => {
      const entry = images.get(r.id);
      if (entry) {
        injectInto(r.row, r.anchor, entry, index + 1);
        stats.loaded += 1;
        injected += 1;
      } else {
        injectSpacer(r.row, index + 1);
      }
    });

    // Hard network failure with nothing resolved: let these rows retry later.
    if (stats.apiOk === false && injected === 0) {
      rows.forEach((r) => r.row.removeAttribute(HANDLED_ATTR));
      stats.matched -= rows.length;
    }
    renderVhnSettings();
  }

  function scheduleScan() {
    if (scanScheduled) return;
    scanScheduled = true;
    setTimeout(scan, 150); // debounce bursts of mutations
  }

  function onMutation() {
    if (!isFeedPage()) return;
    scheduleScan();
    if (
      !vhnSectionEl ||
      !document.documentElement.contains(vhnSectionEl) ||
      !vhnTabEl ||
      !document.documentElement.contains(vhnTabEl)
    ) {
      vhnSectionEl = null;
      scheduleSettingsRender();
    }
  }

  // ---------------------------------------------------------------- keyboard
  function onKeydown(ev) {
    if (ev.key === 'Escape' && modalEl && modalEl.classList.contains('vhn-open')) {
      closeModal();
      return;
    }
    // Ignore shortcut while typing in hcker.news search/inputs.
    const t = ev.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
    if (!typing && (ev.key === 'i' || ev.key === 'I') && !ev.metaKey && !ev.ctrlKey) {
      settings.enabled = !settings.enabled;
      saveSetting('enabled', settings.enabled);
      applyEnabledState();
    }
  }

  // ---------------------------------------------------------------- init
  async function init() {
    document.addEventListener('pointermove', () => {
      lastPointerMoveAt = performance.now();
    }, { passive: true });
    await loadSettings();
    applyEnabledState();
    applyHoverPreviewState();
    applyStickyHeaderState();
    scheduleSettingsRender();
    if (settings.enabled) scan();

    observer = new MutationObserver(onMutation);
    observer.observe(document.body, { childList: true, subtree: true });

    document.addEventListener('keydown', onKeydown, true);

    // Watch for SPA navigation (pushState/replaceState) — hcker.news stays on
    // / but switches views via query params (?comments=X, ?search=...).
    var lastUrl = location.href;
    setInterval(function() {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        if (settings.enabled) {
          if (isFeedPage()) {
            // Returned to feed — re-inject
            document.querySelectorAll('[' + HANDLED_ATTR + ']').forEach(removeInjections);
            scheduleScan();
          } else {
            // Navigated to comments/search — clean up injections
            document.querySelectorAll('[' + HANDLED_ATTR + ']').forEach(removeInjections);
          }
        }
      }
    }, 500);

    // React to live option changes without a page reload.
    if (hasChromeStorage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'sync') return;
        loadSettings().then(() => {
          applyEnabledState();
          if (changes.imageSize || changes.aspectRatio || changes.orientation || changes.imagePosition || changes.showFavicons || changes.showDescriptions) reapplyInjections();
          if (changes.showHoverPreview) applyHoverPreviewState();
          if (changes.stickyHeader) applyStickyHeaderState();
        });
      });
    }
  }

  init();
})();
