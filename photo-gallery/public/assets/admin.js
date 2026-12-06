(function () {
  const $ = (id) => document.getElementById(id);
  const queueEl = $('queue');
  const listEl = $('photo-list');
  const form = $('settings-form');
  let photos = [];
  let queue = []; // { file, url, title, width, height, li, bar, status }
  let maxBytes = 25 * 1024 * 1024;
  let hasViewerPassword = false;

  // ---------------------------------------------------------------- api --

  async function api(method, path, body) {
    const res = await fetch('/api/admin' + path, {
      method,
      headers: { 'X-Requested-With': 'dashboard', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) { location.reload(); throw new Error('Signed out'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Something went wrong.');
    return data;
  }

  let toastTimer;
  function toast(msg, isError) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.toggle('error', !!isError);
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
  }

  // -------------------------------------------------------------- state --

  async function load() {
    const data = await api('GET', '/state');
    maxBytes = data.maxUploadMb * 1024 * 1024;
    $('site-title').textContent = data.settings.title;
    document.title = `Dashboard · ${data.settings.title}`;
    form.elements.title.value = data.settings.title;
    form.elements.subtitle.value = data.settings.subtitle;
    form.elements.watermark.checked = data.settings.watermark;
    form.elements.watermarkText.value = data.settings.watermarkText || '';
    form.elements.watermarkText.placeholder = `${data.settings.title} · Confidential`;
    form.querySelector(`input[name="visibility"][value="${data.settings.visibility}"]`).checked = true;
    hasViewerPassword = data.settings.hasViewerPassword;
    updatePasswordField();
    photos = data.photos;
    renderPhotos();
  }

  // ------------------------------------------------------------- upload --

  const titleFromName = (name) =>
    name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();

  function addFiles(files) {
    for (const file of files) {
      if (!/^image\/(jpeg|png|webp|avif)$/.test(file.type)) {
        toast(`${file.name}: only JPG, PNG, WebP or AVIF images can be uploaded.`, true);
        continue;
      }
      const item = { file, url: URL.createObjectURL(file), title: titleFromName(file.name) };
      queue.push(item);
      renderQueueItem(item);
    }
    $('queue-actions').hidden = queue.length === 0;
  }

  function renderQueueItem(item) {
    const li = document.createElement('li');
    li.className = 'queue-item';
    const img = document.createElement('img');
    img.src = item.url;
    img.alt = '';
    const body = document.createElement('div');
    body.className = 'queue-body';
    const input = document.createElement('input');
    input.type = 'text';
    input.value = item.title;
    input.placeholder = 'Title';
    input.maxLength = 200;
    input.setAttribute('aria-label', `Title for ${item.file.name}`);
    input.addEventListener('input', () => { item.title = input.value; });
    const meta = document.createElement('small');
    meta.className = 'muted';
    meta.textContent = `${item.file.name} · ${(item.file.size / 1024 / 1024).toFixed(1)} MB`;
    const bar = document.createElement('div');
    bar.className = 'progress';
    bar.appendChild(document.createElement('span'));
    body.append(input, meta, bar);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'icon-btn';
    remove.setAttribute('aria-label', 'Remove from upload list');
    remove.innerHTML = '&times;';
    remove.addEventListener('click', () => {
      if (item.status === 'uploading') return;
      queue = queue.filter((q) => q !== item);
      URL.revokeObjectURL(item.url);
      li.remove();
      $('queue-actions').hidden = queue.length === 0;
    });
    li.append(img, body, remove);
    item.li = li;
    item.bar = bar.firstChild;
    item.input = input;
    queueEl.appendChild(li);
  }

  // Shrink the photo to screen size in the browser before uploading. The full-size
  // original never leaves this computer, and its hidden data (GPS location,
  // camera details) is dropped because only the pixels are redrawn.
  const MAX_EDGE = 2000;
  async function prepare(item) {
    const bmp = await createImageBitmap(item.file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, MAX_EDGE / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * scale);
    const h = Math.round(bmp.height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close && bmp.close();
    const blob = await new Promise((res, rej) =>
      canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not read this photo.'))), 'image/jpeg', 0.9));
    return { blob, width: w, height: h };
  }

  async function uploadOne(item) {
    let prepared;
    try { prepared = await prepare(item); } catch { throw new Error('Could not read this photo.'); }
    return new Promise((resolve, reject) => {
      const qs = new URLSearchParams({ title: item.title.trim(), w: prepared.width, h: prepared.height });
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/admin/photos?' + qs);
      xhr.setRequestHeader('X-Requested-With', 'dashboard');
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) item.bar.style.width = `${(e.loaded / e.total) * 100}%`;
      };
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText); } catch {}
        if (xhr.status === 401) { location.reload(); return; }
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(new Error(data.error || 'Upload failed.'));
      };
      xhr.onerror = () => reject(new Error('Network error. Check your connection.'));
      xhr.send(prepared.blob);
    });
  }

  async function uploadAll() {
    const btn = $('upload-all');
    btn.disabled = true;
    $('clear-queue').disabled = true;
    let done = 0;
    let failed = 0;
    for (const item of queue.slice()) {
      if (item.status === 'done') continue;
      item.status = 'uploading';
      item.li.classList.add('uploading');
      item.input.disabled = true;
      try {
        const photo = await uploadOne(item);
        item.status = 'done';
        photos.unshift(photo);
        renderPhotos();
        queue = queue.filter((q) => q !== item);
        URL.revokeObjectURL(item.url);
        item.li.remove();
        done++;
      } catch (err) {
        item.status = 'failed';
        item.li.classList.remove('uploading');
        item.li.classList.add('failed');
        item.input.disabled = false;
        item.bar.style.width = '0';
        toast(`${item.file.name}: ${err.message}`, true);
        failed++;
      }
    }
    btn.disabled = false;
    $('clear-queue').disabled = false;
    $('queue-actions').hidden = queue.length === 0;
    if (done) toast(`${done} ${done === 1 ? 'photo' : 'photos'} uploaded${failed ? `, ${failed} failed` : ''}.`, !!failed);
  }

  const dz = $('dropzone');
  $('file-input').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('over'); }));
  dz.addEventListener('drop', (e) => addFiles(e.dataTransfer.files));
  $('upload-all').addEventListener('click', uploadAll);
  $('clear-queue').addEventListener('click', () => {
    queue.forEach((q) => URL.revokeObjectURL(q.url));
    queue = [];
    queueEl.textContent = '';
    $('queue-actions').hidden = true;
  });

  // ------------------------------------------------------------- photos --

  function renderPhotos() {
    $('photo-count').textContent = photos.length ? `(${photos.length})` : '';
    $('no-photos').hidden = photos.length > 0;
    listEl.textContent = '';
    photos.forEach((p, i) => {
      const li = document.createElement('li');
      li.className = 'photo-card';

      const img = document.createElement('img');
      img.src = p.src;
      img.alt = p.title || '';
      img.loading = 'lazy';

      const input = document.createElement('input');
      input.type = 'text';
      input.value = p.title;
      input.placeholder = 'Untitled';
      input.maxLength = 200;
      input.setAttribute('aria-label', 'Photo title');
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
      input.addEventListener('change', async () => {
        try {
          const updated = await api('PATCH', '/photos/' + p.id, { title: input.value });
          p.title = updated.title;
          input.value = updated.title;
          toast('Title saved.');
        } catch (err) { toast(err.message, true); }
      });

      const tools = document.createElement('div');
      tools.className = 'card-tools';
      const up = tool('&#8593;', 'Move earlier', i === 0, () => move(i, -1));
      const down = tool('&#8595;', 'Move later', i === photos.length - 1, () => move(i, 1));
      const del = tool('Delete', 'Delete photo', false, async () => {
        if (!confirm(`Delete “${p.title || 'this photo'}”? This can’t be undone.`)) return;
        try {
          await api('DELETE', '/photos/' + p.id);
          photos = photos.filter((x) => x.id !== p.id);
          renderPhotos();
          toast('Photo deleted.');
        } catch (err) { toast(err.message, true); }
      });
      del.classList.add('danger');
      tools.append(up, down, del);

      li.append(img, input, tools);
      listEl.appendChild(li);
    });
  }

  function tool(html, label, disabled, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tool';
    b.innerHTML = html;
    b.title = label;
    b.setAttribute('aria-label', label);
    b.disabled = disabled;
    b.addEventListener('click', onClick);
    return b;
  }

  async function move(i, dir) {
    const j = i + dir;
    if (j < 0 || j >= photos.length) return;
    const before = photos.slice();
    [photos[i], photos[j]] = [photos[j], photos[i]];
    renderPhotos();
    try {
      await api('PUT', '/order', { ids: photos.map((p) => p.id) });
    } catch (err) {
      photos = before;
      renderPhotos();
      toast(err.message, true);
    }
  }

  // ----------------------------------------------------------- settings --

  function updatePasswordField() {
    const isPrivate = form.elements.visibility.value === 'private';
    $('viewer-pw-label').hidden = !isPrivate;
    form.elements.viewerPassword.required = isPrivate && !hasViewerPassword;
    form.elements.viewerPassword.placeholder = hasViewerPassword ? 'Leave empty to keep the current password' : 'Choose a password for visitors';
    $('viewer-pw-hint').textContent = hasViewerPassword
      ? 'Changing it signs out everyone who entered the old password.'
      : 'Share this password with the people who should see the photos.';
  }
  form.addEventListener('change', (e) => { if (e.target.name === 'visibility') updatePasswordField(); });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const status = $('settings-status');
    status.textContent = 'Saving…';
    try {
      const res = await api('PUT', '/settings', {
        title: form.elements.title.value,
        subtitle: form.elements.subtitle.value,
        watermark: form.elements.watermark.checked,
        watermarkText: form.elements.watermarkText.value,
        visibility: form.elements.visibility.value,
        viewerPassword: form.elements.viewerPassword.value,
      });
      hasViewerPassword = res.hasViewerPassword;
      form.elements.viewerPassword.value = '';
      updatePasswordField();
      $('site-title').textContent = form.elements.title.value;
      document.title = `Dashboard · ${form.elements.title.value}`;
      status.textContent = 'Saved.';
      setTimeout(() => { status.textContent = ''; }, 2500);
    } catch (err) {
      status.textContent = '';
      toast(err.message, true);
    }
  });

  load().catch((err) => toast(err.message, true));
})();
