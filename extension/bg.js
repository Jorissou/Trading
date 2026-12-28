// Relais : Tradovate → onglets de l'appli Trading ouverts.
const ports = new Set();
let last = null, pending = [];
const ready = chrome.storage.session.get('pending').then(r => { if (Array.isArray(r.pending)) pending = r.pending; }).catch(() => {});
const save = () => chrome.storage.session.set({ pending }).catch(() => {});
chrome.runtime.onConnect.addListener(async p => {
  if (p.name !== 'trading-app') return;
  await ready;
  ports.add(p);
  p.onDisconnect.addListener(() => ports.delete(p));
  for (const f of pending) p.postMessage({ tv: 'fill', data: f });
  if (pending.length) { pending = []; save(); }
  if (last) p.postMessage({ tv: 'state', data: last });
});
chrome.runtime.onMessage.addListener(async m => {
  if (!m || !m.tv) return;
  await ready;
  if (m.tv === 'state') last = m.data;
  if (m.tv === 'fill' && !ports.size) { pending.push(m.data); if (pending.length > 200) pending.shift(); save(); return; }
  for (const p of ports) { try { p.postMessage(m); } catch (e) {} }
});
