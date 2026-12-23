// Fonction Supabase « Trading » : infos en direct, chiffres publiés, alertes avant les grosses annonces, résumé du matin.
// Tout est gratuit : aucune IA payante. Les infos viennent des fils publics (FinancialJuice, investingLive, Bloomberg, MarketWatch),
// triées par mots-clés ; la traduction en français se fait dans Chrome, sur le PC.
// Les clés des notifications se créent toutes seules au premier usage (table privée trading_push_config).
import webpush from "npm:web-push@3.6.7";
import postgres from "npm:postgres@3.4.5";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 3 });
const SUPA = Deno.env.get("SUPABASE_URL")!;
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
// Tri sans IA : mots-clés qui font bouger le S&P 500
const HOT = /\b(fed|fomc|powell|warsh|hassett|waller|rate (cut|hike|decision)|interest rates?|cpi|ppi|pce|inflation|non-?farm|payrolls|nfp|jobless|unemployment|gdp|ism|retail sales|jolts|adp|durable goods|consumer confidence|michigan|trump|tariffs?|white house|bessent|lutnick|war|missiles?|strikes?|attacks?|invasion|nuclear|ceasefire|sanctions?|shutdown|default|downgrade)\b/i;
const WARM = /\b(ecb|boj|boe|pboc|lagarde|ueda|bailey|oil|crude|brent|wti|opec|yields?|treasur\w*|bonds?|10-year|2-year|china|chinese|xi|beijing|earnings|guidance|revenue|nvidia|apple|microsoft|tesla|amazon|meta|alphabet|google|broadcom|netflix|s&p|spx|nasdaq|dow|futures|stocks|equities|wall street|vix|dollar|gold|recession|layoffs|ai|iran|israel|russia|ukraine|middle east|hormuz|taiwan)\b/i;
const COLD = /\b(bitcoin|crypto\w*|ether(eum)?|solana|xrp|doge\w*|nzd|aud|cad|chf|sek|nok|mxn|zar|try|inr|brl|krw|cricket|football|soccer|horoscope|podcast|opinion|how to|best \w+ to buy)\b/i;
const isData = (t: string) => /\b(vs\.?|expected|exp\.?|est\.?|prior|forecast)\b/i.test(t) && /\d/.test(t);
function score(it: Item) {
  const t = it.title;
  const flash = it.src === "FinancialJuice" || it.src === "investingLive";
  if (COLD.test(t) && !HOT.test(t)) return 0;
  if (HOT.test(t) || (flash && isData(t) && /\b(us|u\.s\.|united states)\b/i.test(t))) return flash ? 3 : 2;
  if (WARM.test(t)) return 2;
  return 1;
}
let cache: { at: number; items: { id: string; at: number; title: string; impact: number; src: string }[] } = { at: 0, items: [] };
async function news() {
  if (Date.now() - cache.at > 40_000) {
    const items = await fetchFeeds();
    if (items.length) cache = { at: Date.now(), items: items.map((i) => ({ id: i.id, at: i.pub, title: i.title, impact: score(i), src: i.src })) };
  }
  return cache.items.filter((i) => i.impact >= 1 && Date.now() - i.at < 4 * 3600_000).slice(0, 30);
}

/* ---------- Chiffres publiés : repris du fil FinancialJuice / investingLive juste après l'annonce ---------- */
const DATA_KEYS: [RegExp, RegExp][] = [
  [/\b(cpi|ipc|inflation)\b/i, /\bcpi\b/i],
  [/\bppi\b|prix à la production/i, /\bppi\b/i],
  [/\bpce\b/i, /\bpce\b/i],
  [/\b(nfp|non[- ]?farm|emplois? non agricoles?|rapport sur l'emploi)\b/i, /non-?farm|payrolls/i],
  [/taux de chômage|unemployment/i, /unemployment rate/i],
  [/inscriptions au chômage|demandes d'allocations|jobless|chômage/i, /jobless claims|initial claims/i],
  [/ventes au détail|retail/i, /retail sales/i],
  [/\b(pib|gdp)\b/i, /\bgdp\b/i],
  [/\bism\b/i, /\bism\b/i],
  [/\bjolts\b|offres d'emploi/i, /jolts|job openings/i],
  [/\badp\b/i, /\badp\b/i],
  [/biens durables|durable/i, /durable goods/i],
  [/confiance|michigan|sentiment/i, /consumer confidence|michigan|sentiment/i],
  [/logements|immobilier|mises en chantier|permis de construire|home sales|housing/i, /home sales|housing starts|building permits|pending home/i],
  [/\b(fed|fomc)\b|taux directeur|décision de taux/i, /\b(fed|fomc)\b.*\b(rate|holds|cuts|raises|hikes|leaves)\b|rate decision/i],
];
async function fillActuals(now: { min: number; date: string }) {
  const r = await sql`select data from public.trading_brief where id = 'current'`;
  const data = r[0]?.data;
  if (!data?.events) return [] as Ev[];
  const pending = (data.events as Ev[]).filter((e) => e && e.date === now.date && !e.actual && /^\d\d:\d\d$/.test(String(e.time)) && now.min - minutes(e.time) >= 0 && now.min - minutes(e.time) <= 60);
  if (!pending.length) return [] as Ev[];
  const items = (await fetchFeeds()).filter((i) => i.src === "FinancialJuice" || i.src === "investingLive");
  const fresh: Ev[] = [];
  for (const e of pending) {
    const name = (e.short || "") + " " + e.title;
    const key = DATA_KEYS.find(([fr]) => fr.test(name));
    if (!key) continue;
    const t0 = Date.now() - (now.min - minutes(e.time) + 3) * 60_000, t1 = t0 + 63 * 60_000; // heure de l'annonce (heure de Paris) ramenée à maintenant
    const hit = items.filter((i) => i.pub >= t0 && i.pub <= t1 && key[1].test(i.title) && (/\d/.test(i.title))).sort((a, b) => a.pub - b.pub);
    if (!hit.length) continue;
    e.actual = hit.slice(0, 2).map((i) => i.title).join(" · ").slice(0, 240); e.comment = ""; e.lang = "en";
    fresh.push(e);
  }
  if (fresh.length) await sql`update public.trading_brief set data = ${sql.json(data)}, updated_at = now() where id = 'current'`;
  return fresh;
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
type Ev = { date: string; time: string; title: string; short?: string; stars: number; forecast?: string; previous?: string; actual?: string; comment?: string; tries?: number; lang?: string };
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
    if (action === "coach" || action === "read") return json({ error: "Cette fonction est passée en version gratuite : mets l'appli à jour (bouton Actualiser)." }, 410);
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
