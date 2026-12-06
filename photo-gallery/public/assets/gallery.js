(function () {
  const grid = document.getElementById('grid');
  const lightbox = document.getElementById('lightbox');
  const lbImg = document.getElementById('lb-img');
  const lbTitle = document.getElementById('lb-title');
  const lbNum = document.getElementById('lb-num');
  let photos = [];
  let current = -1;
  let lastFocus = null;

  const pad = (n) => String(n).padStart(2, '0');

  fetch('/api/gallery', { cache: 'no-store' })
    .then((r) => {
      if (r.status === 401) { location.href = '/enter'; throw new Error('locked'); }
      return r.json();
    })
    .then(render)
    .catch(() => {});

  function render(data) {
    document.title = data.title;
    document.getElementById('site-title').textContent = data.title;
    document.getElementById('footer-title').textContent = data.title;
    document.getElementById('year').textContent = new Date().getFullYear();
    const sub = document.getElementById('site-subtitle');
    sub.textContent = data.subtitle || '';
    sub.hidden = !data.subtitle;

    photos = data.photos;
    document.getElementById('site-count').textContent =
      photos.length ? `${photos.length} ${photos.length === 1 ? 'photograph' : 'photographs'}` : '';
    document.getElementById('empty').hidden = photos.length > 0;

    grid.textContent = '';
    photos.forEach((p, i) => {
      const fig = document.createElement('figure');
      fig.className = 'plate';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'plate-frame';
      btn.setAttribute('aria-label', `Open ${p.title || 'photo ' + (i + 1)}`);
      if (p.width && p.height) btn.style.aspectRatio = `${p.width} / ${p.height}`;
      btn.addEventListener('click', () => open(i));

      const img = document.createElement('img');
      img.addEventListener('load', () => fig.classList.add('loaded'));
      img.addEventListener('error', () => fig.classList.add('loaded'));
      img.alt = p.title || '';
      img.loading = i < 6 ? 'eager' : 'lazy';
      img.decoding = 'async';
      img.src = p.src;
      btn.appendChild(img);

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
    });
  }

  function show(i) {
    current = (i + photos.length) % photos.length;
    const p = photos[current];
    lbImg.src = p.src;
    lbImg.alt = p.title || '';
    lbTitle.textContent = p.title || 'Untitled';
    lbNum.textContent = `${pad(current + 1)} / ${pad(photos.length)}`;
    // Warm up the neighbours so arrowing through feels instant.
    [current + 1, current - 1].forEach((j) => {
      const n = photos[(j + photos.length) % photos.length];
      if (n) new Image().src = n.src;
    });
  }

  function open(i) {
    lastFocus = document.activeElement;
    show(i);
    lightbox.hidden = false;
    document.body.classList.add('no-scroll');
    lightbox.querySelector('.lb-close').focus();
  }

  function close() {
    lightbox.hidden = true;
    document.body.classList.remove('no-scroll');
    lbImg.removeAttribute('src');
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

  // Swipe left / right on phones.
  let touchX = null;
  lightbox.addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; }, { passive: true });
  lightbox.addEventListener('touchend', (e) => {
    if (touchX === null) return;
    const dx = e.changedTouches[0].clientX - touchX;
    if (Math.abs(dx) > 50) show(current + (dx < 0 ? 1 : -1));
    touchX = null;
  });
})();
