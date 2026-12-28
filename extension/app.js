// Dans l'appli Trading : reçoit ce que l'extension voit dans Tradovate.
(() => {
  try { document.documentElement.dataset.tvPont = chrome.runtime.getManifest().version; } catch (e) { return; }
  let dead = false, pageReady = false, started = false;
  const q = [];
  const out = m => window.postMessage({ __tvPontApp: 1, type: m.tv, data: m.data }, location.origin);
  function connect() {
    if (dead) return;
    let port;
    try { port = chrome.runtime.connect({ name: 'trading-app' }); } catch (e) { dead = true; return; }
    port.onMessage.addListener(m => { if (pageReady) out(m); else q.push(m); });
    port.onDisconnect.addListener(() => { void chrome.runtime.lastError; setTimeout(connect, 1000); });
  }
  // l'appli dit quand elle écoute : rien ne se perd au chargement
  window.addEventListener('message', e => {
    if (e.source !== window || !e.data || e.data.__tvPontReady !== 1 || pageReady) return;
    pageReady = true; while (q.length) out(q.shift());
  });
  if (!started) { started = true; connect(); }
})();
