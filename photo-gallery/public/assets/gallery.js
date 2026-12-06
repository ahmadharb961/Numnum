(function () {
  'use strict';

  const grid = document.getElementById('grid');
  const lightbox = document.getElementById('lightbox');
  const lbCanvas = document.getElementById('lb-canvas');
  const lbTitle = document.getElementById('lb-title');
  const lbNum = document.getElementById('lb-num');
  const shield = document.getElementById('shield');
  let photos = [];
  let watermark = '';
  let current = -1;
  let lastFocus = null;
  const bitmaps = new Map();   // id -> Promise<ImageBitmap>

  const pad = (n) => String(n).padStart(2, '0');

  // ------------------------------------------------------- protection --
  // A website cannot fully stop screenshots or a phone camera pointed at the
  // screen. What we can do is make saving hard and leaks traceable.

  const block = (e) => { e.preventDefault(); return false; };
  document.addEventListener('contextmenu', block);
  document.addEventListener('dragstart', block);
  document.addEventListener('selectstart', block);
  document.addEventListener('copy', block);

  document.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    const mod = e.ctrlKey || e.metaKey;
    if (
      (mod && ['s', 'p', 'u', 'c'].includes(k)) ||                       // save, print, view source, copy
      (mod && e.shiftKey && ['i', 'j', 'c', 's', '3', '4', '5'].includes(k)) || // dev tools, screenshot shortcuts
      k === 'f12' || k === 'printscreen'
    ) {
      e.preventDefault();
      if (k === 'printscreen' || (e.shiftKey && ['3', '4', '5', 's'].includes(k))) cover(true);
    }
  });
  document.addEventListener('keyup', (e) => {
    if (e.key === 'PrintScreen') {
      cover(true);
      // Overwrite whatever the screenshot put on the clipboard.
      if (navigator.clipboard) navigator.clipboard.writeText(' ').catch(() => {});
    }
  });

  // Hide everything the moment the page loses focus. Most screenshot tools
  // (Snipping Tool, the Mac screenshot bar, phone app switchers) take focus first.
  function cover(on) { shield.hidden = !on; document.body.classList.toggle('shielded', on); }
  window.addEventListener('blur', () => cover(true));
  document.addEventListener('visibilitychange', () => { if (document.hidden) cover(true); });
  window.addEventListener('pagehide', () => cover(true));
  shield.addEventListener('click', () => cover(false));
  window.addEventListener('focus', () => cover(false));
  window.addEventListener('beforeprint', () => cover(true));

  // ----------------------------------------------------------- loading --

  fetch('/api/gallery', { cache: 'no-store' })
    .then((r) => {
      if (r.status === 401) { location.href = '/enter'; throw new Error('locked'); }
      return r.json();
    })
    .then(render)
    .catch(() => {});

  // Fetch the scrambled bytes and put the picture back together in memory only.
  function loadBitmap(id) {
    if (!bitmaps.has(id)) {
      bitmaps.set(id, fetch('/api/view/' + id, {
        headers: { 'X-Requested-With': 'gallery' },
        cache: 'no-store',
        credentials: 'same-origin',
      }).then(async (r) => {
        if (r.status === 401) { location.href = '/enter'; throw new Error('locked'); }
        if (!r.ok) throw new Error('failed');
        const key = Uint8Array.from(atob(r.headers.get('X-K')), (c) => c.charCodeAt(0));
        const data = new Uint8Array(await r.arrayBuffer());
        for (let i = 0; i < data.length; i++) data[i] ^= key[i & 63] ^ ((i * 31) & 255);
        return createImageBitmap(new Blob([data]));
      }));
    }
    return bitmaps.get(id);
  }

  function drawWatermark(ctx, w, h) {
    if (!watermark) return;
    const size = Math.max(12, Math.round(Math.min(w, h) / 22));
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate(-Math.PI / 6);
    ctx.font = `${size}px Georgia, serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const text = watermark.toUpperCase().split('').join(String.fromCharCode(8202));
    const stepX = ctx.measureText(text).width + size * 3;
    const stepY = size * 4.5;
    const span = Math.hypot(w, h);
    let row = 0;
    for (let y = -span / 2; y < span / 2; y += stepY, row++) {
      for (let x = -span / 2 + (row % 2) * stepX / 2; x < span / 2; x += stepX) {
        ctx.fillStyle = 'rgba(0,0,0,0.16)';
        ctx.fillText(text, x + 1, y + 1);
        ctx.fillStyle = 'rgba(255,255,255,0.22)';
        ctx.fillText(text, x, y);
      }
    }
    ctx.restore();
  }

  // Draw a photo into a canvas at the size the canvas is shown, never larger.
  function paint(canvas, bmp, cssW, cssH) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, h);
    drawWatermark(ctx, w, h);
  }

  // ------------------------------------------------------------ render --

  function render(data) {
    document.title = data.title;
    document.getElementById('site-title').textContent = data.title;
    document.getElementById('footer-title').textContent = data.title;
    document.getElementById('year').textContent = new Date().getFullYear();
    const sub = document.getElementById('site-subtitle');
    sub.textContent = data.subtitle || '';
    sub.hidden = !data.subtitle;
    watermark = data.watermark || '';

    photos = data.photos;
    document.getElementById('site-count').textContent =
      photos.length ? `${photos.length} ${photos.length === 1 ? 'photograph' : 'photographs'}` : '';
    document.getElementById('empty').hidden = photos.length > 0;

    grid.textContent = '';
    const io = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (!en.isIntersecting) return;
        io.unobserve(en.target);
        drawPlate(en.target);
      });
    }, { rootMargin: '600px 0px' });

    photos.forEach((p, i) => {
      const fig = document.createElement('figure');
      fig.className = 'plate';
      fig.dataset.index = i;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'plate-frame';
      btn.setAttribute('aria-label', `Open ${p.title || 'photo ' + (i + 1)}`);
      btn.style.aspectRatio = p.width && p.height ? `${p.width} / ${p.height}` : '4 / 3';
      btn.addEventListener('click', () => open(i));

      const canvas = document.createElement('canvas');
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', p.title || 'Photo');
      btn.appendChild(canvas);

      const cap = document.createElement('figcaption');
      const num = document.createElement('span');
      num.className = 'num';
      num.textContent = pad(i + 1);
      const title = document.createElement('span');
      title.className = 'title';
      title.textContent = p.title || 'Untitled';
      cap.append(num, title);

      fig.append(btn, cap);
      grid.appendChild(fig);
      io.observe(fig);
    });
  }

  function drawPlate(fig) {
    const p = photos[Number(fig.dataset.index)];
    const btn = fig.querySelector('.plate-frame');
    loadBitmap(p.id).then((bmp) => {
      if (!p.width) btn.style.aspectRatio = `${bmp.width} / ${bmp.height}`;
      const r = btn.getBoundingClientRect();
      paint(btn.querySelector('canvas'), bmp, r.width, r.width * bmp.height / bmp.width);
      fig.classList.add('loaded');
    }).catch(() => fig.classList.add('loaded'));
  }

  // Redraw at the new size when the window is resized.
  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      document.querySelectorAll('.plate.loaded').forEach(drawPlate);
      if (!lightbox.hidden) show(current);
    }, 200);
  });

  // ---------------------------------------------------------- lightbox --

  function show(i) {
    current = (i + photos.length) % photos.length;
    const p = photos[current];
    lbTitle.textContent = p.title || 'Untitled';
    lbNum.textContent = `${pad(current + 1)} / ${pad(photos.length)}`;
    const want = current;
    loadBitmap(p.id).then((bmp) => {
      if (want !== current) return;
      const fig = lbCanvas.parentElement;
      const maxW = fig.clientWidth;
      const maxH = fig.clientHeight - 90;
      const scale = Math.min(maxW / bmp.width, maxH / bmp.height, 1);
      paint(lbCanvas, bmp, bmp.width * scale, bmp.height * scale);
      lbCanvas.style.width = `${bmp.width * scale}px`;
      lbCanvas.style.height = `${bmp.height * scale}px`;
    }).catch(() => {});
    [current + 1, current - 1].forEach((j) => loadBitmap(photos[(j + photos.length) % photos.length].id).catch(() => {}));
  }

  function open(i) {
    lastFocus = document.activeElement;
    lightbox.hidden = false;
    document.body.classList.add('no-scroll');
    show(i);
    lightbox.querySelector('.lb-close').focus();
  }

  function close() {
    lightbox.hidden = true;
    document.body.classList.remove('no-scroll');
    lbCanvas.width = lbCanvas.height = 0;
    if (lastFocus) lastFocus.focus();
  }

  lightbox.querySelector('.lb-close').addEventListener('click', close);
  lightbox.querySelector('.lb-prev').addEventListener('click', () => show(current - 1));
  lightbox.querySelector('.lb-next').addEventListener('click', () => show(current + 1));
  lightbox.addEventListener('click', (e) => { if (e.target === lightbox) close(); });

  document.addEventListener('keydown', (e) => {
    if (lightbox.hidden) return;
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowRight') show(current + 1);
    else if (e.key === 'ArrowLeft') show(current - 1);
  });

  let touchX = null;
  lightbox.addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; }, { passive: true });
  lightbox.addEventListener('touchend', (e) => {
    if (touchX === null) return;
    const dx = e.changedTouches[0].clientX - touchX;
    if (Math.abs(dx) > 50) show(current + (dx < 0 ? 1 : -1));
    touchX = null;
  });
})();
