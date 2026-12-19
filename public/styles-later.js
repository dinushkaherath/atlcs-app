// The Glimmer and Team stylesheets are marked media=print in index.html, so they do not hold up the first screen.
// They keep their place (the cascade is unchanged) and switch on here: at once when this launch needs them,
// otherwise as soon as they finish loading.
(() => {
  let staff = false;
  try { staff = Boolean(JSON.parse(localStorage.getItem('atlcs:offline-profile'))?.profile?.staff); } catch {}
  const glimmer = /^#(?:glimmers|new-glimmer|reels|new-reel)(?:\/|$)/.test(location.hash);
  for (const link of document.querySelectorAll('link[data-later]')) {
    const now = link.dataset.later === 'staff' ? staff || /^#(?:team|staff|files)(?:\/|$)/.test(location.hash) : glimmer;
    const on = () => { link.media = 'all'; };
    if (now || link.sheet) on();
    else { link.addEventListener('load', on, { once: true }); link.addEventListener('error', on, { once: true }); }
  }
})();
