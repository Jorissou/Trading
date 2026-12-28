// Fait passer les messages de la page Tradovate vers l'extension.
window.addEventListener('message', e => {
  if (e.source !== window || !e.data || e.data.__tvPont !== 1) return;
  try { chrome.runtime.sendMessage({ tv: e.data.type, data: e.data.data }).catch(() => {}); } catch (x) {}
});
