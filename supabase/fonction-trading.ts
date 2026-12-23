// Fonction Supabase « Trading » : coach IA (avec captures d'écran), alerte avant les grosses annonces, résumé du matin.
// Secret utilisé : ANTHROPIC_API_KEY (le même que pour Cuisine, déjà dans le projet).
// Les clés des notifications se créent toutes seules au premier usage (table privée trading_push_config).
import webpush from "npm:web-push@3.6.7";
import postgres from "npm:postgres@3.4.5";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 3 });
const SUPA = Deno.env.get("SUPABASE_URL")!;
const MODEL = "claude-sonnet-5-5";
const FAST = "claude-haiku-5-5"; // modèle rapide et ~3x moins cher : lecture de la case Position et tri des infos
const SITE = "https://jorissou.github.io/Trading/";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });

async function who(req: Request): Promise<string | null> {
  const r = await fetch(SUPA + "/auth/v1/user", {
    headers: { apikey: req.headers.get("apikey") || Deno.env.get("SUPABASE_ANON_KEY") || "", Authorization: req.headers.get("authorization") || "" },
  });
  const u = r.ok ? await r.json() : null;
  return u?.id || null;
}

/* ---------- Coach : Claude lit le plan et les captures ---------- */
type Msg = { role: "user" | "assistant"; content: string };
type Img = { media_type: string; data: string };
const OK_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
async function coach(system: string, messages: Msg[], images: Img[]) {
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) throw new Error("Clé Anthropic manquante dans les secrets Supabase");
  const msgs = messages.filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-12).map((m) => ({ role: m.role, content: [{ type: "text", text: m.content.slice(0, 8000) }] as unknown[] }));
  if (!msgs.length || msgs[msgs.length - 1].role !== "user") throw new Error("demande vide");
  const imgs = (images || []).filter((i) => i && OK_TYPES.includes(i.media_type) && typeof i.data === "string" && i.data.length < 7_000_000).slice(0, 5);
  const firstUser = msgs.find((m) => m.role === "user");
  if (firstUser && imgs.length) firstUser.content = [...imgs.map((i) => ({ type: "image", source: { type: "base64", media_type: i.media_type, data: i.data } })), ...firstUser.content];
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: 6000, system: String(system || "").slice(0, 12000), messages: msgs }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error("IA : " + (j?.error?.message || r.status));
  const text = (j.content || []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("");
  console.log("coach", JSON.stringify({ stop: j.stop_reason, len: text.length, imgs: imgs.length, start: text.slice(0, 80) }));
  if (!text.trim()) throw new Error("IA : réponse vide (" + (j.stop_reason || "inconnu") + ")");
  return text;
}

/* ---------- Chiffres publiés : Claude va chercher le résultat d'une annonce juste après sa sortie ---------- */
async function lookupActual(e: Ev, date: string) {
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) return null;
  const prompt = `Annonce économique américaine publiée aujourd'hui (${date}) à ${e.time} heure de Paris : « ${e.title} »${e.forecast ? ", prévision : " + e.forecast : ""}${e.previous ? ", précédent : " + e.previous : ""}.
Cherche sur le web le chiffre réellement publié (ou la décision réellement annoncée). Réponds UNIQUEMENT avec un objet JSON sur une ligne :
{"published": true ou false, "actual": "<le chiffre ou la décision, court, en français, ex. 3,8 % sur un an>", "comment": "<une phrase courte en français : au-dessus, en dessous ou conforme à la prévision, et l'effet probable sur le S&P 500>"}
Si tu ne trouves pas de source fiable qui donne le chiffre publié aujourd'hui, réponds {"published": false}. N'invente jamais de chiffre.`;
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: 800, tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 3 }], messages: [{ role: "user", content: prompt }] }),
  });
  if (!r.ok) return null;
  const j = await r.json();
  const text = (j.content || []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("");
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { const o = JSON.parse(m[0]); return o && o.published && o.actual ? { actual: String(o.actual).slice(0, 120), comment: String(o.comment || "").slice(0, 300) } : null; } catch { return null; }
}
async function fillActuals(now: { min: number; date: string }) {
  const r = await sql`select data from public.trading_brief where id = 'current'`;
  const data = r[0]?.data;
  if (!data?.events) return [] as Ev[];
  const fresh: Ev[] = [];
  let changed = false;
  for (const e of data.events as Ev[]) {
    if (!e || e.date !== now.date || e.actual || !/^\d\d:\d\d$/.test(String(e.time))) continue;
    const since = now.min - minutes(e.time);
    if (since < 2 || since > 60 || (e.tries || 0) >= 6) continue;
    e.tries = (e.tries || 0) + 1; changed = true;
    const got = await lookupActual(e, now.date).catch(() => null);
    if (got) { e.actual = got.actual; e.comment = got.comment; fresh.push(e); }
  }
  if (changed) await sql`update public.trading_brief set data = ${sql.json(data)}, updated_at = now() where id = 'current'`;
  return fresh;
}

/* ---------- Lecture de l'écran Tradovate (suivi des trades en direct) ---------- */
const num = (v: unknown) => {
  if (typeof v === "number") return isFinite(v) ? v : null;
  let t = String(v ?? "").replace(/[^0-9,.\-]/g, "");
  if (!t) return null;
  if (/,\d{1,2}$/.test(t) && !/\.\d/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
  else t = t.replace(/,/g, "");
  const n = parseFloat(t);
  return isFinite(n) ? n : null;
};
async function readScreen(images: Img[]) {
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) throw new Error("Clé Anthropic manquante");
  const imgs = images.filter((i) => i && OK_TYPES.includes(i.media_type) && typeof i.data === "string" && i.data.length < 5_000_000).slice(0, 2);
  if (!imgs.length) throw new Error("image manquante");
  const content: unknown[] = imgs.map((i) => ({ type: "image", source: { type: "base64", media_type: i.media_type, data: i.data } }));
  if (imgs.length === 1) content.push({ type: "text", text: `Cette image est la case « Position » de la plateforme Tradovate (agrandie). Lis le nombre de contrats qu'elle affiche (négatif si vendeur, 0 si aucune position). Réponds UNIQUEMENT avec un objet JSON sur une ligne : {"position": <nombre>, "last": null, "equity": null, "stop": null, "target": null, "seen": "<en 15 mots max, ce que montre l'image : textes et chiffres visibles>"}. Si tu ne peux pas lire le nombre avec certitude, mets "position": null.` });
  else content.push({ type: "text", text: `Image 1 : la case « Position » de la plateforme Tradovate (agrandie). Image 2 : l'écran complet de Tradovate.
Lis et réponds UNIQUEMENT avec un objet JSON sur une ligne :
{"box_ok": <true si l'image 1 montre bien la case ou la colonne « Position » de Tradovate, sinon false>, "seen": "<en 15 mots max, ce que montre l'image 1>", "position": <nombre de contrats en position sur MES, négatif si vendeur (short), 0 si aucune position : lis la case Position de l'image 1 ; si elle est mal cadrée, vide ou illisible, lis la position sur l'écran complet (module de positions, case Position du DOM ou étiquette de position sur le graphique)>, "last": <le prix « Dernier » (last) de l'instrument MES, ou null>, "equity": <le montant « Équité » du compte, ou null>, "stop": <le prix de l'ordre stop loss de la position, lu sur le graphique (ligne d'ordre stop, souvent rouge, avec son prix) ou dans la liste des ordres, ou null>, "target": <le prix de l'ordre take profit / limite de sortie, ou null>}
Pour stop et target, ne prends que des ordres en attente qui protègent ou ferment la position en cours (pas la ligne de prix actuel, pas les niveaux ou indicateurs tracés). S'il n'y a pas de position ou pas d'ordre visible, mets null.
Si tu ne peux pas lire la position avec certitude, mets "position": null. N'invente rien.` });
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: imgs.length === 1 ? FAST : MODEL, max_tokens: 400, messages: [{ role: "user", content }] }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error("IA : " + (j?.error?.message || r.status));
  const text = (j.content || []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("");
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return { position: null, last: null, equity: null, stop: null, target: null };
  try {
    const o = JSON.parse(m[0]);
    const p = num(o.position);
    return { position: p === null ? null : Math.round(p), last: num(o.last), equity: num(o.equity), stop: num(o.stop), target: num(o.target), seen: typeof o.seen === "string" ? o.seen.slice(0, 160) : undefined, box_ok: typeof o.box_ok === "boolean" ? o.box_ok : undefined };
  } catch { return { position: null, last: null, equity: null, stop: null, target: null }; }
}


/* ---------- Fil d'infos en direct (RSS) ---------- */
type Item = { id: string; title: string; pub: number; src: string };
const unesc = (t: string) => t.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16))).replace(/^FinancialJuice:\s*/i, "").trim();
function parseRss(xml: string, src = ""): Item[] {
  const out: Item[] = [];
  for (const m of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/g)) {
    const b = m[0];
    const g = (tag: string) => { const x = b.match(new RegExp("<" + tag + "[^>]*>([\\s\\S]*?)<\\/" + tag + ">")); return x ? unesc(x[1]) : ""; };
    const title = g("title"); if (!title) continue;
    const pub = Date.parse(g("pubDate") || g("dc:date")) || Date.now();
    out.push({ id: (g("guid") || g("link") || title).slice(0, 300), title: title.slice(0, 300), pub, src });
  }
  return out;
}


// Sources de titres en direct (les sources qui ne répondent pas sont ignorées)
const FEEDS = [
  ["FinancialJuice", "https://www.financialjuice.com/feed.ashx?xy=rss"],
  ["investingLive", "https://investinglive.com/feed/news"],
  ["Bloomberg", "https://feeds.bloomberg.com/markets/news.rss"],
  ["MarketWatch", "https://feeds.content.dowjones.io/public/rss/mw_bulletins"],
];
let lastFetch = 0, lastRaw: Item[] = [];
async function fetchFeeds(): Promise<Item[]> {
  const res = await Promise.all(FEEDS.map(async ([src, u]) => {
    try { const r = await fetch(u, { headers: { "user-agent": "Mozilla/5.0 (compatible; TradingDesk/1.0)" }, signal: AbortSignal.timeout(7000) }); return r.ok ? parseRss(await r.text(), src) : []; }
    catch { return []; }
  }));
  const seen = new Set<string>(), out: Item[] = [];
  for (const it of res.flat().sort((a, b) => b.pub - a.pub)) {
    const k = it.title.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 60);
    if (seen.has(k) || Date.now() - it.pub > 3 * 3600_000) continue;
    seen.add(k); out.push({ ...it, id: k });
  }
  return out.slice(0, 60);
}
async function classify(items: Item[]) {
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key || !items.length) return [] as { id: string; fr: string; impact: number }[];
  const list = items.map((it, i) => i + ". " + it.title).join("\n");
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: FAST, max_tokens: 3000, messages: [{ role: "user", content: `Tu aides un trader qui scalpe le MES (micro S&P 500) en 1 minute. Voici des titres d'actualité financière en direct :
${list}

Pour chaque titre, donne :
- "fr" : le titre traduit en français, court et parlé (20 mots max), à lire à voix haute. Garde les chiffres. Ne mets pas de sigles obscurs.
- "impact" : 3 = peut faire bouger le S&P 500 tout de suite (Fed, chiffre macro américain publié, déclaration de Trump ou du président de la Fed, droits de douane, géopolitique grave, grosse surprise sur une méga-cap comme Nvidia ou Apple, mouvement brutal du marché) ; 2 = utile à savoir pendant la séance (autre banque centrale, pétrole, taux, Chine, résultats d'une grande entreprise, mouvement notable des indices) ; 1 = contexte ; 0 = sans intérêt pour le S&P 500 (devises exotiques, crypto mineure, sport, conseils, publicité, analyse d'opinion).
Réponds UNIQUEMENT avec un tableau JSON : [{"i": <numéro>, "fr": "...", "impact": <0-3>}, ...]` }] }),
  });
  if (!r.ok) { console.error("news IA", r.status, (await r.text()).slice(0, 300)); return []; }
  const j = await r.json();
  const text = (j.content || []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("");
  const m = text.match(/\[[\s\S]*\]/);
  if (!m) return [];
  try {
    return (JSON.parse(m[0]) as { i: number; fr: string; impact: number }[])
      .filter((o) => items[o.i]).map((o) => ({ id: items[o.i].id, fr: String(o.fr || items[o.i].title).slice(0, 240), impact: Math.max(0, Math.min(3, Math.round(Number(o.impact) || 0))) }));
  } catch { return []; }
}
async function news() {
  if (Date.now() - lastFetch > 40_000) {
    lastFetch = Date.now();
    const items = await fetchFeeds();
    lastRaw = items.filter((i) => i.src === "FinancialJuice" || i.src === "investingLive");
    if (items.length) {
      const ids = items.map((i) => i.id);
      const known = new Set((await sql`select id from public.trading_news where id = any(${ids})`).map((r) => r.id as string));
      const fresh = items.filter((i) => !known.has(i.id)).slice(0, 30);
      if (fresh.length) {
        const cl = await classify(fresh);
        const by = new Map(cl.map((c) => [c.id, c]));
        for (const it of fresh) {
          const c = by.get(it.id);
          if (!c) continue; // pas classé : on réessaiera au prochain passage
          await sql`insert into public.trading_news (id, pub, title, fr, impact, src) values (${it.id}, ${new Date(it.pub)}, ${it.title}, ${c.fr}, ${c.impact}, ${it.src}) on conflict (id) do nothing`;
        }
      }
    }
    await sql`delete from public.trading_news where pub < now() - interval '2 days'`;
  }
  const rows = await sql`select id, pub, fr, title, impact, src from public.trading_news where pub > now() - interval '4 hours' and impact >= 1 order by pub desc limit 30`;
  if (!rows.length && lastRaw.length) return lastRaw.slice(0, 15).map((i) => ({ id: "raw_" + i.id, at: i.pub, fr: i.title, title: i.title, impact: 1, src: i.src + " (non traduit)" }));
  return rows.map((r) => ({ id: r.id, at: new Date(r.pub as string).getTime(), fr: r.fr, title: r.title, impact: r.impact, src: r.src }));
}

/* ---------- Notifications ---------- */
type Cfg = { public_key: string; private_key: string; cron_token: string };
async function config(): Promise<Cfg> {
  let rows = await sql`select public_key, private_key, cron_token from public.trading_push_config where id = 1`;
  if (!rows.length || !rows[0].public_key) {
    const k = webpush.generateVAPIDKeys();
    await sql`insert into public.trading_push_config (id, public_key, private_key, cron_token)
              values (1, ${k.publicKey}, ${k.privateKey}, ${crypto.randomUUID()})
              on conflict (id) do update set public_key = excluded.public_key, private_key = excluded.private_key, cron_token = excluded.cron_token
              where public.trading_push_config.public_key is null`;
    rows = await sql`select public_key, private_key, cron_token from public.trading_push_config where id = 1`;
  }
  return rows[0] as unknown as Cfg;
}
function parisNow() {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(new Date());
  const g = (t: string) => p.find((x) => x.type === t)?.value || "";
  return { min: Number(g("hour")) * 60 + Number(g("minute")), date: g("year") + "-" + g("month") + "-" + g("day"), wd: g("weekday") };
}
const minutes = (hhmm: string) => Number(String(hhmm).slice(0, 2)) * 60 + Number(String(hhmm).slice(3, 5));
type Ev = { date: string; time: string; title: string; short?: string; stars: number; forecast?: string; previous?: string; actual?: string; comment?: string; tries?: number };
async function events(): Promise<Ev[]> {
  const r = await sql`select data from public.trading_brief where id = 'current'`;
  return ((r[0]?.data?.events || []) as Ev[]).filter((e) => e && e.date && /^\d\d:\d\d$/.test(String(e.time)));
}
type Sub = { endpoint: string; user_id: string; sub: unknown; lead_min: number; morning_at: string; morning_on: boolean; last_morning: string | null; sent: string[] };
async function send(cfg: Cfg, s: Sub, msg: { title: string; body: string; tag: string }) {
  webpush.setVapidDetails(SITE, cfg.public_key, cfg.private_key);
  try { await webpush.sendNotification(s.sub as any, JSON.stringify(msg), { TTL: 1800, urgency: "high" }); return true; }
  catch (e) {
    const code = (e as { statusCode?: number }).statusCode;
    if (code === 404 || code === 410) await sql`delete from public.trading_push_subs where endpoint = ${s.endpoint}`;
    return false;
  }
}
const big = (e: Ev) => Number(e.stars) >= 3;
function morningText(evs: Ev[], date: string) {
  const today = evs.filter((e) => e.date === date).sort((a, b) => a.time.localeCompare(b.time));
  const b = today.filter(big);
  if (!b.length) return { title: "Desk de trading", body: "Pas d'annonce majeure aujourd'hui." + (today.length ? " À surveiller : " + today.map((e) => e.time + " " + (e.short || e.title)).join(", ") + "." : "") };
  return { title: "🔴 " + b.length + " grosse" + (b.length > 1 ? "s" : "") + " annonce" + (b.length > 1 ? "s" : "") + " aujourd'hui", body: b.map((e) => e.time + " " + e.title).join(" · ") };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const action = new URL(req.url).searchParams.get("action");
  try {
    if (action === "key") return json({ publicKey: (await config()).public_key });

    if (action === "cron" && req.method === "POST") {
      const cfg = await config();
      if (req.headers.get("x-cron-token") !== cfg.cron_token) return json({ error: "interdit" }, 403);
      const now = parisNow();
      const published = await fillActuals(now).catch(() => [] as Ev[]);
      const evs = await events();
      const subs = (await sql`select endpoint, user_id::text as user_id, sub, lead_min, morning_at, morning_on, last_morning::text as last_morning, sent from public.trading_push_subs`) as unknown as Sub[];
      const weekday = !["Sat", "Sun"].includes(now.wd);
      let sent = 0;
      for (const s of subs) {
        if (weekday && s.morning_on && s.last_morning !== now.date) {
          const d = now.min - minutes(s.morning_at);
          if (d >= 0 && d < 30) {
            await sql`update public.trading_push_subs set last_morning = ${now.date} where endpoint = ${s.endpoint}`;
            if (await send(cfg, s, { ...morningText(evs, now.date), tag: "trading-matin" })) sent++;
          }
        }
        const done = new Set((s.sent || []).map(String));
        for (const e of evs.filter((x) => x.date === now.date && big(x))) {
          const k = e.date + "_" + e.time + "_" + (e.short || e.title);
          const left = minutes(e.time) - now.min;
          if (left < 0 || left > (s.lead_min || 15) || done.has(k)) continue;
          done.add(k);
          await sql`update public.trading_push_subs set sent = ${sql.json([...done].slice(-40))} where endpoint = ${s.endpoint}`;
          const body = (left <= 1 ? "Maintenant" : "Dans " + left + " min") + " : " + e.title + (e.forecast ? " (prévu " + e.forecast + ")" : "") + ". Attention à la volatilité.";
          if (await send(cfg, s, { title: "🔴 Grosse annonce à " + e.time, body, tag: "trading-" + k })) sent++;
        }
        for (const e of published.filter(big)) {
          const body = (e.actual || "") + (e.forecast ? " (prévu " + e.forecast + ")" : "") + (e.comment ? ". " + e.comment : "");
          if (await send(cfg, s, { title: "📢 Publié : " + (e.short || e.title), body, tag: "trading-pub-" + e.time })) sent++;
        }
      }
      return json({ sent, subscriptions: subs.length });
    }

    // tout le reste demande d'être connecté à l'appli
    const uid = await who(req);
    if (!uid) return json({ error: "non connecté" }, 401);

    if (action === "news") return json({ items: await news() });
    if (action === "coach" && req.method === "POST") {
      const { system, messages, images } = await req.json();
      return json({ text: await coach(system, messages, images) });
    }
    if (action === "read" && req.method === "POST") {
      const { images } = await req.json();
      const res = await readScreen(images || []);
      // journal de diagnostic : on garde les 30 dernières lectures (résultat + image de la case) pour comprendre une erreur de lecture
      try {
        await sql`insert into public.trading_debug (user_id, n, result, img) values (${uid}, ${(images || []).length}, ${sql.json(res)}, ${images?.[0]?.data ?? null})`;
        await sql`delete from public.trading_debug where id < (select coalesce(max(id),0) - 30 from public.trading_debug)`;
      } catch (_) { /* jamais bloquant */ }
      return json(res);
    }
    if (action === "test" && req.method === "POST") {
      const cfg = await config();
      const subs = (await sql`select endpoint, user_id::text as user_id, sub from public.trading_push_subs where user_id = ${uid}`) as unknown as Sub[];
      let n = 0;
      for (const s of subs) if (await send(cfg, s, { title: "🔴 Test du Desk", body: "Les alertes avant les grosses annonces arriveront comme ça.", tag: "trading-test" })) n++;
      return json({ sent: n, subscriptions: subs.length });
    }
    return json({ error: "action inconnue" }, 400);
  } catch (e) {
    console.error("erreur", action, String((e as Error).message || e));
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
