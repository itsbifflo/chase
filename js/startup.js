// Startup recovery and initial shared-launch shell monitor loaded before the module graph.
(() => {
  const root = document.documentElement;
  let completed = false;
  let timeout;

  function isSharedLaunch() {
    const hash = window.location?.hash || '';
    return hash.startsWith('#') && typeof URLSearchParams === 'function' &&
      new URLSearchParams(hash.slice(1)).has('share');
  }

  function stopMonitoring() {
    clearTimeout(timeout);
    window.removeEventListener('error', onError, true);
  }

  function complete() {
    if (completed) return;
    completed = true;
    stopMonitoring();
    root.classList.remove('startup-failed');
    root.classList.remove('startup-shared');
  }

  function fail() {
    if (completed) return;
    stopMonitoring();
    root.classList.add('startup-failed');
  }

  function onError(event) {
    if (event.target?.id === 'app-module') fail();
  }

  root.classList.add('js');
  // Hide own-list chrome before first paint when launching a shared link (valid or broken).
  if (isSharedLaunch()) root.classList.add('startup-shared');
  // Keep icon ligature names hidden until the icon font loads, including
  // when app.js fails or stalls and the recovery button is shown.
  document.fonts?.load?.('500 24px "Material Symbols Rounded"')?.then(fonts => {
    if (fonts.length) root.classList.add('icons-ready');
  }).catch(() => {});
  window.ChaseStartup = { complete, fail };
  window.addEventListener('error', onError, true);
  document.addEventListener('click', event => {
    if (event.target.closest?.('#startup-reload')) window.location.reload();
  });
  timeout = setTimeout(fail, 15000);
})();
