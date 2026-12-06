// Shared by the dashboard sign-in page and the private-gallery password page.
(function () {
  fetch('/api/site').then((r) => r.json()).then((s) => {
    document.getElementById('site-title').textContent = s.title;
  }).catch(() => {});

  const error = new URLSearchParams(location.search).get('error');
  if (error) {
    const el = document.getElementById('error');
    el.textContent = error === 'wait'
      ? 'Too many attempts. Please wait a few minutes and try again.'
      : 'That didn’t match. Please try again.';
    el.hidden = false;
  }
})();
