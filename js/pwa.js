export function initPWA({ installBtn, statusPill, diagSw, diagMode, diagNet }) {
  let deferredPrompt = null;

  const isStandalone = () =>
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;

  const updateDisplayMode = () => {
    const standalone = isStandalone();
    if (statusPill) {
      statusPill.textContent = standalone ? 'App' : 'Web';
    }
    if (diagMode) {
      diagMode.textContent = standalone ? 'Standalone PWA' : 'Browser Tab';
    }
  };

  const updateNetwork = () => {
    if (diagNet) {
      diagNet.textContent = navigator.onLine ? 'Online' : 'Offline';
    }
  };

  updateDisplayMode();
  updateNetwork();

  window.addEventListener('online', updateNetwork);
  window.addEventListener('offline', updateNetwork);

  const standaloneMedia = window.matchMedia('(display-mode: standalone)');
  if (typeof standaloneMedia.addEventListener === 'function') {
    standaloneMedia.addEventListener('change', updateDisplayMode);
  }

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
    if (installBtn) {
      installBtn.hidden = false;
    }
  });

  if (installBtn) {
    installBtn.addEventListener('click', async () => {
      if (!deferredPrompt) return;
      installBtn.disabled = true;
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      deferredPrompt = null;
      if (outcome === 'accepted') {
        installBtn.hidden = true;
      } else {
        installBtn.disabled = false;
      }
    });
  }

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    if (installBtn) {
      installBtn.hidden = true;
    }
    updateDisplayMode();
  });

  if ('serviceWorker' in navigator) {
    let refreshing = false;
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !refreshing) {
        refreshing = true;
        window.location.reload();
      }
    });

    window.addEventListener('load', async () => {
      try {
        const reg = await navigator.serviceWorker.register('./sw.js', {
          scope: './',
          updateViaCache: 'none'
        });
        reg.update().catch(() => {});
        if (diagSw) diagSw.textContent = 'Active';
      } catch (err) {
        console.error('Service worker registration failed:', err);
        if (diagSw) diagSw.textContent = 'Unavailable';
      }
    });
  } else if (diagSw) {
    diagSw.textContent = 'Unsupported';
  }
}
