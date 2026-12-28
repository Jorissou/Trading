// Pont Tradovate → Trading : lit les messages que Tradovate envoie à sa propre page (lecture seule).
(() => {
  if (window.__tvPont) return; window.__tvPont = 1;
  const S = { accounts: {}, positions: {}, orders: {}, versions: {}, contracts: {}, cash: {}, px: {}, fills: {}, frames: 0, props: 0, lastPos: null };
  const post = (type, data) => { try { window.postMessage({ __tvPont: 1, type, data }, '*'); } catch (e) {} };
  const PLURAL = { positions: 'position', orders: 'order', orderVersions: 'orderVersion', fills: 'fill', contracts: 'contract', accounts: 'account', cashBalances: 'cashBalance' };
  const slimFill = e => ({ id: e.id, ts: Date.parse(e.timestamp) || Date.now(), action: e.action, qty: e.qty, price: e.price, contractId: e.contractId, contract: (S.contracts[e.contractId] || {}).name || null, accountId: (S.orders[e.orderId] || {}).accountId ?? null });
  let dirty = false;
  function ingest(type, e, ev, old) {
    if (!e || typeof e !== 'object') return;
    dirty = true;
    switch (type) {
      case 'fill':
        if (e.id == null || S.fills[e.id]) return;
        S.fills[e.id] = 1;
        if (!old && ev !== 'Deleted' && e.active !== false) post('fill', slimFill(e));
        return;
      case 'position': if (ev === 'Deleted') delete S.positions[e.id]; else { S.positions[e.id] = e; S.lastPos = e; } return;
      case 'order': if (ev === 'Deleted') delete S.orders[e.id]; else S.orders[e.id] = e; return;
      case 'orderVersion': { const p = S.versions[e.orderId]; if (!p || e.id >= p.id) S.versions[e.orderId] = e; return; }
      case 'contract': S.contracts[e.id] = e; return;
      case 'account': S.accounts[e.id] = e; return;
      case 'cashBalance': S.cash[e.accountId] = e; return;
    }
  }
  // réponses de type « liste » sans nom d'entité : on devine d'après les champs
  function guess(e) {
    if (!e || typeof e !== 'object') return null;
    if ('netPos' in e) return 'position';
    if ('ordStatus' in e) return 'order';
    if ('orderType' in e && 'orderQty' in e) return 'orderVersion';
    if ('orderId' in e && 'price' in e && 'qty' in e && 'action' in e) return 'fill';
    if ('contractMaturityId' in e && 'name' in e) return 'contract';
    if ('realizedPnL' in e && 'accountId' in e) return 'cashBalance';
    if ('accountType' in e && 'name' in e) return 'account';
    return null;
  }
  function parse(raw) {
    if (typeof raw !== 'string' || raw[0] !== 'a') return;
    let arr; try { arr = JSON.parse(raw.slice(1)); } catch (e) { return; }
    if (!Array.isArray(arr)) return;
    S.frames++;
    for (const m of arr) {
      if (!m || typeof m !== 'object') continue;
      if (m.e === 'props' && m.d) { S.props++; ingest(m.d.entityType, m.d.entity, m.d.eventType, false); continue; }
      if (m.e === 'md' && m.d && Array.isArray(m.d.quotes)) {
        for (const q of m.d.quotes) { const t = q && q.entries && q.entries.Trade; if (t && t.price != null) { S.px[q.contractId] = t.price; dirty = true; } }
        continue;
      }
      const d = m.d;
      if (Array.isArray(d)) { for (const e of d) { const t = guess(e); if (t) ingest(t, e, 'Created', true); } continue; }
      if (d && typeof d === 'object') {
        let hit = false;
        for (const k in PLURAL) if (Array.isArray(d[k])) { hit = true; for (const e of d[k]) ingest(PLURAL[k], e, 'Created', true); }
        if (!hit) { const t = guess(d); if (t) ingest(t, d, 'Created', true); }
      }
    }
    if (dirty) schedule();
  }
  const STOPS = /stop/i, LIMITS = /^(Limit|MIT)$/i;
  function snapshot() {
    const live = Object.values(S.positions).filter(p => p.netPos);
    const p = live.sort((a, b) => (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0))[0] || S.lastPos;
    const pos = p ? (p.netPos || 0) : 0, cid = p ? p.contractId : null, acc = p ? p.accountId : (Object.keys(S.accounts)[0] ?? null);
    const px = cid != null ? (S.px[cid] ?? null) : null;
    let stop = null, target = null;
    if (pos) {
      const ref = px ?? p.netPrice, exit = pos > 0 ? 'Sell' : 'Buy', stops = [], lims = [];
      for (const o of Object.values(S.orders)) {
        if (o.contractId !== cid || o.action !== exit || !/^(Working|Accepted|PendingNew)$/.test(o.ordStatus || '')) continue;
        const v = S.versions[o.id]; if (!v) continue;
        if (STOPS.test(v.orderType || '') && v.stopPrice != null) stops.push(v.stopPrice);
        else if (LIMITS.test(v.orderType || '') && v.price != null) lims.push(v.price);
      }
      const near = (l, f) => l.filter(f).sort((a, b) => Math.abs(a - ref) - Math.abs(b - ref))[0] ?? null;
      stop = pos > 0 ? near(stops, v => ref == null || v < ref) : near(stops, v => ref == null || v > ref);
      target = pos > 0 ? near(lims, v => ref == null || v > ref) : near(lims, v => ref == null || v < ref);
    }
    const a = acc != null ? S.accounts[acc] : null, c = acc != null ? S.cash[acc] : null;
    return { ready: S.props > 0 || Object.keys(S.accounts).length > 0 || !!p, pos, avg: pos ? p.netPrice : null, contract: cid != null ? ((S.contracts[cid] || {}).name || null) : null,
      px, stop, target, account: a ? a.name : null, balance: c ? c.amount : null, realized: c ? c.realizedPnL : null, frames: S.frames, at: Date.now() };
  }
  let tmr = null, lastSent = 0;
  function flush() { clearTimeout(tmr); tmr = null; dirty = false; lastSent = Date.now(); post('state', snapshot()); }
  function schedule() { if (tmr) return; const wait = Math.max(0, 250 - (Date.now() - lastSent)); tmr = setTimeout(flush, wait); }
  setInterval(() => { if (Date.now() - lastSent > 1800) flush(); }, 2000);
  const NW = window.WebSocket;
  if (NW) {
    const onMsg = ev => { try { parse(ev.data); } catch (e) {} };
    window.WebSocket = new Proxy(NW, { construct(t, args, nt) { const ws = Reflect.construct(t, args, nt); try { ws.addEventListener('message', onMsg); } catch (e) {} return ws; } });
  }
  window.__tvPontDebug = () => ({ ...S, snapshot: snapshot() });
})();
