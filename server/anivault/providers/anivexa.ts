import { buildLocalHlsProxyUrl } from '../../watchAnimeWorldService.ts';

// ==========================================
// ANIVEXA BACKUP PROVIDER CLIENT
// Additive failover source configured via ANIVEXA_API_URL
// Never overwrites existing Railway/local servers; validates identity & episode strictly.
// ==========================================

export function getAnivexaBaseUrl(): string {
  const envUrl = (process.env.ANIVEXA_API_URL || '').trim();
  const base = envUrl || 'https://anivexaapi2endbekap.vercel.app';
  return base.replace(/\/+$/, '');
}

const FAST_ANIVEXA_PROVIDERS = ['reanime', 'animesalt', 'kaa', 'mmani', 'animedunya'] as const;
const BLOCKED_ANIVEXA_PROVIDERS = new Set([
  'anihq',
  'aniwaves',
  'anizone',
  'pahenime',
  'animenosub',
  'animeonsen',
  'anipm',
  'animeheaven',
  'anikoto',
  'unknown',
]);

const REGIONAL_BLOCK_RE = /\b(tamil|tam|telugu|tel|kannada|kan|malayalam|mal|bengali|ben|marathi|mar|multi-audio|multiaudio)\b/i;

const PROVIDER_DISPLAY_LABELS: Record<string, string> = {
  reanime: 'ReAnime',
  animesalt: 'AnimeSalt',
  kaa: 'KAA Stream',
  mmani: 'MMani HD',
  animegg: 'AnimeGG',
  animedunya: 'AnimeDunya',
};

export interface AnivexaDownloadLink {
  label: string;
  url: string;
  quality?: string;
}

export interface AnivexaCategorizedItem {
  id: string;
  name: string;
  category: 'sub' | 'englishDub' | 'hindiDub' | 'koreanDub' | 'embed';
  provider: string;
  railwaySource: 'external';
  type: 'sub' | 'dub';
  lang: 'japanese' | 'english' | 'hindi' | 'korean';
  playbackType: 'hls' | 'iframe' | 'mp4';
  isAv?: boolean;
  status: 'ready';
  tag?: string;
  embedUrl?: string | null;
  streamUrl?: string | null;
  downloadUrl?: string | null;
  downloads?: AnivexaDownloadLink[];
}

export interface AnivexaResolvedStream {
  anilistId?: number | null;
  malId?: number | null;
  animeTitle?: string;
  episode: number;
  streamUrl: string;
  m3u8?: string | null;
  mp4?: string | null;
  embedUrl?: string | null;
  downloadUrl?: string | null;
  downloads?: AnivexaDownloadLink[];
  playbackMode: 'hls' | 'mp4' | 'iframe';
  serverName: string;
  provider: string;
  subtitles: Array<{ url: string; lang: string; label?: string; default?: boolean }>;
  intro?: { start: number; end: number } | null;
  outro?: { start: number; end: number } | null;
  detectedLanguage: 'japanese' | 'english' | 'hindi' | 'korean';
}

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const avxCache = new Map<string, CacheEntry<any>>();
const avxInFlight = new Map<string, Promise<any>>();

function getCached<T>(key: string): T | null {
  const hit = avxCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    avxCache.delete(key);
    return null;
  }
  return hit.data as T;
}

function setCached<T>(key: string, data: T, ttlSec: number): void {
  if (avxCache.size > 1200) {
    const oldest = avxCache.keys().next().value;
    if (oldest) avxCache.delete(oldest);
  }
  avxCache.set(key, { data, expiresAt: Date.now() + ttlSec * 1000 });
}

export function isPlaceholderAnivexaName(raw?: string | null): boolean {
  if (typeof raw !== 'string') return true;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  return /^(?:anivexa(?:\s+api)?\s+unknown|api\s+unknown|unknown(?:\s+(?:server|api|source|provider))?|undefined|null|none|n\/a)$/i.test(
    trimmed
  );
}

export function sanitizeAnivexaServerLabel(
  rawName: any,
  fallbackProvider?: string | null,
  langTag?: string | null
): string {
  const candidates = [rawName];
  for (const cand of candidates) {
    if (typeof cand !== 'string') continue;
    let cleaned = cand
      .replace(/anivexa\s*api\s*unknown/gi, '')
      .replace(/\s*\((sub|dub)\)\s*/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned && !isPlaceholderAnivexaName(cleaned)) {
      if (langTag && !cleaned.toLowerCase().includes(langTag.toLowerCase())) {
        return `${cleaned} (${langTag})`;
      }
      return cleaned;
    }
  }
  const provKey = String(fallbackProvider || '').trim().toLowerCase();
  const baseLabel = PROVIDER_DISPLAY_LABELS[provKey] || (provKey && !isPlaceholderAnivexaName(provKey) ? provKey.toUpperCase() : 'Backup Stream');
  return langTag ? `${baseLabel} (${langTag})` : baseLabel;
}

function safeHttpUrl(val: any): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  if (/anivexa\s*api\s*unknown|undefined|null$/i.test(trimmed) && !trimmed.includes('?')) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      return u.toString();
    }
  } catch {}
  return null;
}

function isBrokenUpstreamUrl(url: string | null | undefined): boolean {
  if (!url) return true;
  const low = url.toLowerCase();
  return (
    low.includes('gdmirror') ||
    low.includes('gd_mirror') ||
    low.includes('error=224003') ||
    low.includes('anikoto') ||
    low.includes('animeheaven') ||
    low.includes('anihq')
  );
}

function extractTitleTokens(s?: string | null): string[] {
  if (!s) return [];
  const stop = new Set(['the', 'of', 'and', 'to', 'in', 'a', 'an', 'no', 'tv', 'ova', 'ona', 'special', 'movie', 'season']);
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !stop.has(w));
}

function extractSeasonNum(s?: string | null): number | null {
  if (!s) return null;
  const m =
    s.match(/\bseason\s*(\d+)\b/i) ||
    s.match(/\b(\d+)(?:st|nd|rd|th)\s+season\b/i) ||
    s.match(/\bs(\d+)\b/i);
  if (m && m[1]) {
    const n = parseInt(m[1], 10);
    return Number.isFinite(n) && n >= 1 && n <= 30 ? n : null;
  }
  return null;
}

function titlesMatchStrictly(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return true;
  if (isPlaceholderAnivexaName(a) || isPlaceholderAnivexaName(b)) return false;
  const sA = extractSeasonNum(a);
  const sB = extractSeasonNum(b);
  if (sA && sB && sA !== sB) return false;
  if ((sA && sA > 1 && !sB) || (sB && sB > 1 && !sA)) return false;
  const ta = extractTitleTokens(a);
  const tb = extractTitleTokens(b);
  if (ta.length === 0 && tb.length === 0) {
    const rawA = a.trim().toLowerCase();
    const rawB = b.trim().toLowerCase();
    return rawA === rawB || rawA.includes(rawB) || rawB.includes(rawA);
  }
  if (ta.length === 0 || tb.length === 0) return false;
  const setB = new Set(tb);
  return ta.some((w) => setB.has(w));
}

async function fetchAnivexaJson<T = any>(
  pathWithQuery: string,
  opts: { timeoutMs?: number; ttlSec?: number } = {}
): Promise<T | null> {
  const cleanPath = pathWithQuery.startsWith('/') ? pathWithQuery : `/${pathWithQuery}`;
  const ttlSec = opts.ttlSec ?? 0;
  if (ttlSec > 0) {
    const cached = getCached<T>(cleanPath);
    if (cached !== null) return cached;
  }

  const existing = avxInFlight.get(cleanPath);
  if (existing) return existing as Promise<T | null>;

  const run = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 5000);
    try {
      const url = `${getAnivexaBaseUrl()}${cleanPath}`;
      const res = await fetch(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'AnOvA-Web/2.0',
        },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) return null;
      const json: any = await res.json().catch(() => null);
      if (!json || typeof json !== 'object' || json.error) return null;
      if (ttlSec > 0) setCached(cleanPath, json, ttlSec);
      return json as T;
    } catch {
      clearTimeout(timer);
      return null;
    }
  })().finally(() => {
    avxInFlight.delete(cleanPath);
  });

  avxInFlight.set(cleanPath, run);
  return run;
}

function normalizeWatchPath(rawId: string, provider: string, alId: number, audioKey: 'sub' | 'dub'): string {
  const clean = String(rawId || '').trim().replace(/^\/+/, '');
  if (clean.startsWith('watch/')) return `/${clean}`;
  return `/watch/${encodeURIComponent(provider)}/${alId}/${audioKey}/${encodeURIComponent(clean)}`;
}

function verifyAnivexaBlockIdentity(
  meta: any,
  expected: { alId: number; malId?: number | null; titles?: string[]; matchedByAniListMapping?: boolean }
): boolean {
  if (!meta || typeof meta !== 'object') return true;
  const metaAl = meta.anilistId ?? meta.aniId;
  if (metaAl !== undefined && metaAl !== null && /^\d+$/.test(String(metaAl))) {
    if (Number(metaAl) !== expected.alId) return false;
  }
  const metaMal = meta.malId;
  if (expected.malId && metaMal !== undefined && metaMal !== null && /^\d+$/.test(String(metaMal))) {
    if (Number(metaMal) !== expected.malId) return false;
  }
  // When Anivexa explicitly matched this block by exact AniList ID mapping (e.g. mmani returns romaji title "Ore dake Level Up na Ken BD"), allow valid romaji alias
  if (expected.matchedByAniListMapping && String(meta.matchedBy || '').toLowerCase() === 'anilist-id') {
    return true;
  }
  const metaTitle = typeof meta.title === 'string' ? meta.title.trim() : '';
  if (metaTitle && expected.titles && expected.titles.length > 0 && !isPlaceholderAnivexaName(metaTitle)) {
    const validTitles = expected.titles.filter((t) => t && t !== 'Anime Stream');
    if (validTitles.length > 0 && !validTitles.some((t) => titlesMatchStrictly(metaTitle, t))) {
      return false;
    }
  }
  return true;
}

function verifyAnivexaWatchPayload(
  payload: any,
  expected: { alId?: number | null; malId?: number | null; ep: number; titles?: string[] }
): boolean {
  if (!payload || typeof payload !== 'object' || payload.error) return false;
  const pAl = payload.anilistId !== undefined && payload.anilistId !== null && /^\d+$/.test(String(payload.anilistId))
    ? Number(payload.anilistId)
    : null;
  if (expected.alId && pAl && pAl !== expected.alId) return false;

  const pMal = payload.malId !== undefined && payload.malId !== null && /^\d+$/.test(String(payload.malId))
    ? Number(payload.malId)
    : null;
  if (expected.malId && pMal && pMal !== expected.malId) return false;

  const pEp = payload.episode ?? payload.ep;
  if (pEp !== undefined && pEp !== null && /^\d+$/.test(String(pEp))) {
    if (Number(pEp) !== expected.ep) return false;
  }

  const pTitle = typeof payload.anime === 'string' ? payload.anime : (typeof payload.title === 'string' ? payload.title : '');
  if (pTitle && expected.titles && expected.titles.length > 0 && !isPlaceholderAnivexaName(pTitle)) {
    const validTitles = expected.titles.filter((t) => t && t !== 'Anime Stream');
    if (validTitles.length > 0 && !validTitles.some((t) => titlesMatchStrictly(pTitle, t))) {
      return false;
    }
  }
  return true;
}

function classifyAnivexaStreamLanguage(
  streamObj: any,
  defaultAudio: 'sub' | 'dub'
): 'japanese' | 'english' | 'hindi' | 'korean' | 'blocked' {
  const txt = `${streamObj?.language || ''} ${streamObj?.lang || ''} ${streamObj?.label || ''} ${streamObj?.server || ''} ${streamObj?.name || ''}`.toLowerCase();
  if (REGIONAL_BLOCK_RE.test(txt)) return 'blocked';
  if (/\b(hindi|hin|hi)\b/i.test(txt)) return 'hindi';
  if (/\b(korean|kor|ko)\b/i.test(txt)) return 'korean';
  if (/\b(japanese|jpn|ja|sub)\b/i.test(txt)) return 'japanese';
  if (/\b(english|eng|en)\b/i.test(txt)) return 'english';
  return defaultAudio === 'sub' ? 'japanese' : 'english';
}

function buildProxiedStreamInfo(
  streamObj: any,
  rootPayload: any,
  provider: string,
  lang: 'japanese' | 'english' | 'hindi' | 'korean'
): {
  streamUrl: string;
  embedUrl: string | null;
  m3u8: string | null;
  mp4: string | null;
  playbackMode: 'hls' | 'mp4' | 'iframe';
  downloads: AnivexaDownloadLink[];
} | null {
  const rawType = String(streamObj?.type || '').toLowerCase();
  const rawUrl = safeHttpUrl(streamObj?.url);
  const rawEmbed = safeHttpUrl(streamObj?.embed);
  const referer =
    safeHttpUrl(streamObj?.headers?.Referer || streamObj?.headers?.referer || streamObj?.referer || rootPayload?.headers?.Referer) ||
    '';

  const downloads: AnivexaDownloadLink[] = [];
  const backupUrl = safeHttpUrl(streamObj?.backup);
  if (backupUrl && !isBrokenUpstreamUrl(backupUrl)) {
    downloads.push({
      label: streamObj?.quality ? `Download (${streamObj.quality})` : 'Backup Download',
      url: backupUrl,
      quality: streamObj?.quality ? String(streamObj.quality) : undefined,
    });
  }

  if (rawUrl && !isBrokenUpstreamUrl(rawUrl)) {
    const hasEncryptedPlaylist = Boolean(streamObj?.playlist_key || streamObj?.key);
    const isEmbedOnly =
      rawType === 'embed' ||
      hasEncryptedPlaylist ||
      (!rawUrl.includes('.m3u8') && !rawUrl.includes('/stream/') && !rawUrl.includes('.mp4') && Boolean(rawEmbed && rawEmbed === rawUrl));
    if (isEmbedOnly) {
      const targetEmbed = (hasEncryptedPlaylist ? rawEmbed : (rawEmbed || rawUrl)) || '';
      if (!targetEmbed || isBrokenUpstreamUrl(targetEmbed)) return null;
      return {
        streamUrl: targetEmbed,
        embedUrl: targetEmbed,
        m3u8: null,
        mp4: null,
        playbackMode: 'iframe',
        downloads,
      };
    }

    if (rawType === 'mp4' || /\.mp4(?:$|\?)/i.test(rawUrl)) {
      const mp4Playable = referer
        ? `/api/anivault/proxy/video?url=${encodeURIComponent(rawUrl)}&ref=${encodeURIComponent(referer)}`
        : rawUrl;
      return {
        streamUrl: mp4Playable,
        embedUrl: rawEmbed,
        m3u8: null,
        mp4: rawUrl,
        playbackMode: 'mp4',
        downloads: downloads.length > 0 ? downloads : [{ label: streamObj?.quality ? `MP4 ${streamObj.quality}` : 'MP4 Download', url: rawUrl }],
      };
    }

    const proxiedHls = buildLocalHlsProxyUrl(rawUrl, referer, lang);
    return {
      streamUrl: proxiedHls,
      embedUrl: rawEmbed,
      m3u8: rawUrl,
      mp4: null,
      playbackMode: 'hls',
      downloads,
    };
  }

  if (rawEmbed && !isBrokenUpstreamUrl(rawEmbed)) {
    return {
      streamUrl: rawEmbed,
      embedUrl: rawEmbed,
      m3u8: null,
      mp4: null,
      playbackMode: 'iframe',
      downloads,
    };
  }

  return null;
}

function normalizeAnivexaSubtitles(rawSubs: any, referer?: string): Array<{ url: string; lang: string; label?: string; default?: boolean }> {
  if (!Array.isArray(rawSubs)) return [];
  const out: Array<{ url: string; lang: string; label?: string; default?: boolean }> = [];
  const seen = new Set<string>();
  for (const s of rawSubs) {
    const url = safeHttpUrl(s?.url || s?.src || s?.file);
    if (!url || seen.has(url.toLowerCase())) continue;
    seen.add(url.toLowerCase());
    const lang = String(s?.lang || s?.label || s?.language || 'English').trim() || 'English';
    if (/thumbnails?/i.test(lang)) continue;
    const refPart = referer ? `&ref=${encodeURIComponent(referer)}` : '';
    out.push({
      url: `/api/anivault/proxy/subtitle?url=${encodeURIComponent(url)}${refPart}`,
      lang,
      label: lang,
      default: /eng/i.test(lang),
    });
  }
  return out;
}

export async function discoverAnivexaServers(params: {
  anilistId?: number | null;
  malId?: number | null;
  title?: string;
  titles?: string[];
  ep: number;
}): Promise<{
  sub: AnivexaCategorizedItem[];
  englishDub: AnivexaCategorizedItem[];
  hindiDub: AnivexaCategorizedItem[];
  koreanDub: AnivexaCategorizedItem[];
  embed: AnivexaCategorizedItem[];
}> {
  const empty = { sub: [], englishDub: [], hindiDub: [], koreanDub: [], embed: [] };
  const alId = params.anilistId && Number.isFinite(params.anilistId) ? Number(params.anilistId) : null;
  if (!alId || alId <= 0) return empty;
  const ep = Math.max(1, Number(params.ep) || 1);
  const titleList = params.titles?.length ? params.titles : (params.title ? [params.title] : []);

  const cacheKey = `avx_disc_v1:${alId}:${ep}`;
  const cached = getCached<typeof empty>(cacheKey);
  if (cached) return cached;

  const path = `/episodes/${FAST_ANIVEXA_PROVIDERS.join('/')}/${alId}`;
  const epBundle = await fetchAnivexaJson<any>(path, { timeoutMs: 5000, ttlSec: 240 });
  if (!epBundle || typeof epBundle !== 'object') return empty;

  const mappings = epBundle.mappings && typeof epBundle.mappings === 'object' ? epBundle.mappings : null;
  const mappingAlId = mappings?.id ?? mappings?.aniId;
  if (mappingAlId !== undefined && mappingAlId !== null && /^\d+$/.test(String(mappingAlId)) && Number(mappingAlId) !== alId) {
    return empty;
  }
  if (params.malId && mappings?.malId && Number(mappings.malId) !== params.malId) {
    return empty;
  }
  const expandedTitles = Array.from(
    new Set(
      [
        ...titleList,
        typeof mappings?.title === 'string' ? mappings.title : '',
        typeof mappings?.romaji === 'string' ? mappings.romaji : '',
      ].filter((t) => t && !isPlaceholderAnivexaName(t))
    )
  );
  if (titleList.length > 0 && mappings?.title && !titleList.some((t) => titlesMatchStrictly(t, mappings.title))) {
    return empty;
  }

  const providerBlocks: Array<{ provider: string; meta?: any; episodes?: any; error?: any }> = Array.isArray(epBundle.providers)
    ? epBundle.providers
    : FAST_ANIVEXA_PROVIDERS.map((pKey) =>
        epBundle[pKey] && typeof epBundle[pKey] === 'object'
          ? { provider: pKey, ...epBundle[pKey] }
          : null
      ).filter((x): x is { provider: string; meta?: any; episodes?: any; error?: any } => Boolean(x));

  const sub: AnivexaCategorizedItem[] = [];
  const englishDub: AnivexaCategorizedItem[] = [];
  const hindiDub: AnivexaCategorizedItem[] = [];
  const koreanDub: AnivexaCategorizedItem[] = [];
  const embed: AnivexaCategorizedItem[] = [];

  const animesaltWatchTasks: Array<Promise<void>> = [];

  for (const block of providerBlocks) {
    if (!block || block.error) continue;
    const prov = String(block.provider || '').trim().toLowerCase();
    if (!prov || BLOCKED_ANIVEXA_PROVIDERS.has(prov)) continue;
    if (
      !verifyAnivexaBlockIdentity(block.meta, {
        alId,
        malId: params.malId,
        titles: expandedTitles,
        matchedByAniListMapping: Boolean(mappingAlId && Number(mappingAlId) === alId),
      })
    ) {
      continue;
    }

    const epsObj = block.episodes || {};
    for (const audioKey of ['sub', 'dub'] as const) {
      const epArr = Array.isArray(epsObj[audioKey]) ? epsObj[audioKey] : [];
      const matchEp = epArr.find((e: any) => Number(e?.number ?? e?.ep) === ep && typeof e?.id === 'string' && e.id.trim());
      if (!matchEp) continue;

      const watchPath = normalizeWatchPath(matchEp.id, prov, alId, audioKey);
      // Remember valid watchPath in cache so explicit resolve never guesses
      setCached(`avx_watchpath:${prov}:${alId}:${audioKey}:${ep}`, watchPath, 300);

      // AnimeSalt bundles Hindi, English, and regional tracks together under `dub`,
      // so probe its /watch payload quickly in parallel to isolate Hindi vs English accurately.
      if (prov === 'animesalt') {
        animesaltWatchTasks.push(
          (async () => {
            const watchData = await fetchAnivexaJson<any>(watchPath, { timeoutMs: 3800, ttlSec: 300 });
            if (!watchData || !verifyAnivexaWatchPayload(watchData, { alId, malId: params.malId, ep, titles: titleList })) {
              return;
            }
            const streams: any[] = Array.isArray(watchData.streams) ? watchData.streams : [];
            streams.forEach((st, idx) => {
              const lang = classifyAnivexaStreamLanguage(st, audioKey);
              if (lang === 'blocked') return;
              const info = buildProxiedStreamInfo(st, watchData, prov, lang);
              if (!info) return;

              const rawServer = st?.server || st?.name || st?.label;
              const langDisplay =
                lang === 'hindi' ? 'Hindi' : lang === 'korean' ? 'Korean' : lang === 'japanese' ? 'Sub' : 'English';
              const cleanName = sanitizeAnivexaServerLabel(rawServer, prov, langDisplay);
              const cat: AnivexaCategorizedItem['category'] =
                info.playbackMode === 'iframe'
                  ? 'embed'
                  : lang === 'hindi'
                  ? 'hindiDub'
                  : lang === 'korean'
                  ? 'koreanDub'
                  : lang === 'japanese'
                  ? 'sub'
                  : 'englishDub';
              const itemId = `anivexa-${prov}-${lang}-${idx}-${info.playbackMode}`;
              const entry: AnivexaCategorizedItem = {
                id: itemId,
                name: cleanName,
                category: cat,
                provider: `anivexa:${prov}:${audioKey}:${ep}:${lang}:${idx}`,
                railwaySource: 'external',
                type: lang === 'japanese' ? 'sub' : 'dub',
                lang,
                playbackType: info.playbackMode,
                isAv: info.playbackMode !== 'iframe',
                status: 'ready',
                tag: info.playbackMode === 'iframe' ? 'Embed' : info.playbackMode.toUpperCase(),
                embedUrl: info.embedUrl,
                streamUrl: info.streamUrl,
                downloadUrl: info.downloads[0]?.url || null,
                downloads: info.downloads.length > 0 ? info.downloads : undefined,
              };

              if (info.playbackMode === 'iframe') {
                embed.push(entry);
                if (lang === 'hindi') {
                  hindiDub.push({ ...entry, id: `anivexa-${prov}-hindi-emb-${idx}`, category: 'hindiDub' });
                }
              } else if (cat === 'hindiDub') {
                hindiDub.push(entry);
              } else if (cat === 'koreanDub') {
                koreanDub.push(entry);
              } else if (cat === 'sub') {
                sub.push(entry);
              } else {
                englishDub.push(entry);
              }
            });
          })()
        );
        continue;
      }

      const baseDisplay = PROVIDER_DISPLAY_LABELS[prov] || sanitizeAnivexaServerLabel(prov, prov);
      const isDub = audioKey === 'dub';
      const targetCat: AnivexaCategorizedItem['category'] = isDub ? 'englishDub' : 'sub';
      const item: AnivexaCategorizedItem = {
        id: `anivexa-${prov}-${audioKey}`,
        name: isDub ? `${baseDisplay} (Dub)` : baseDisplay,
        category: targetCat,
        provider: `anivexa:${prov}:${audioKey}:${ep}`,
        railwaySource: 'external',
        type: audioKey,
        lang: isDub ? 'english' : 'japanese',
        playbackType: prov === 'animegg' ? 'mp4' : 'hls',
        isAv: true,
        status: 'ready',
        tag: prov === 'animegg' ? 'MP4' : 'Backup HLS',
      };
      if (isDub) {
        englishDub.push(item);
      } else {
        sub.push(item);
      }
    }
  }

  if (animesaltWatchTasks.length > 0) {
    await Promise.race([
      Promise.allSettled(animesaltWatchTasks),
      new Promise<void>((resolve) => setTimeout(resolve, 4000)),
    ]);
  }

  const out = { sub, englishDub, hindiDub, koreanDub, embed };
  if (sub.length > 0 || englishDub.length > 0 || hindiDub.length > 0 || koreanDub.length > 0 || embed.length > 0) {
    setCached(cacheKey, out, 240);
  }
  return out;
}

export async function resolveAnivexaServer(params: {
  provider: string;
  serverId?: string;
  anilistId?: number | null;
  malId?: number | null;
  title?: string;
  titles?: string[];
  ep: number;
  type: 'sub' | 'dub';
  lang?: string;
}): Promise<AnivexaResolvedStream | { unavailable: true; error: string } | null> {
  const alId = params.anilistId && Number.isFinite(params.anilistId) ? Number(params.anilistId) : null;
  const ep = Math.max(1, Number(params.ep) || 1);
  if (!alId) {
    return { unavailable: true, error: 'Anivexa backup requires a valid AniList ID.' };
  }

  // Format: anivexa:<prov>:<sub|dub>:<ep>[:<lang>:<idx>]
  const parts = String(params.provider || '').split(':');
  const prov = (parts[1] || '').toLowerCase();
  const audioKey: 'sub' | 'dub' = parts[2] === 'sub' ? 'sub' : parts[2] === 'dub' ? 'dub' : params.type;
  const requestedLang = (parts[4] || params.lang || (audioKey === 'dub' ? 'english' : 'japanese')).toLowerCase();
  const explicitIdx = parts[5] !== undefined && /^\d+$/.test(parts[5]) ? Number(parts[5]) : null;
  const titleList = params.titles?.length ? params.titles : (params.title ? [params.title] : []);

  if (!prov || BLOCKED_ANIVEXA_PROVIDERS.has(prov)) {
    return { unavailable: true, error: 'Selected backup source is disabled.' };
  }

  let watchPath = getCached<string>(`avx_watchpath:${prov}:${alId}:${audioKey}:${ep}`);
  if (!watchPath) {
    const epBundle = await fetchAnivexaJson<any>(`/episodes/${encodeURIComponent(prov)}/${alId}`, {
      timeoutMs: 4500,
      ttlSec: 240,
    });
    const mappingAlId = epBundle?.mappings?.id ?? epBundle?.mappings?.aniId;
    if (mappingAlId && Number(mappingAlId) !== alId) {
      return { unavailable: true, error: `${PROVIDER_DISPLAY_LABELS[prov] || prov} did not match AniList ID ${alId}.` };
    }
    const block = Array.isArray(epBundle?.providers)
      ? epBundle.providers.find((b: any) => String(b?.provider || '').toLowerCase() === prov && !b.error)
      : epBundle?.[prov] && typeof epBundle[prov] === 'object' && !epBundle[prov].error
      ? { provider: prov, ...epBundle[prov] }
      : null;
    const mappingTitle = typeof epBundle?.mappings?.title === 'string' ? epBundle.mappings.title.trim() : '';
    if (titleList.length > 0 && mappingTitle && !isPlaceholderAnivexaName(mappingTitle)) {
      if (!titleList.some((t) => titlesMatchStrictly(t, mappingTitle))) {
        return { unavailable: true, error: `${PROVIDER_DISPLAY_LABELS[prov] || prov} did not match "${titleList[0]}".` };
      }
    }
    const expandedTitles = Array.from(
      new Set([...titleList, mappingTitle].filter((t) => t && !isPlaceholderAnivexaName(t)))
    );
    if (
      !block ||
      !verifyAnivexaBlockIdentity(block.meta, {
        alId,
        malId: params.malId,
        titles: expandedTitles,
        matchedByAniListMapping: Boolean(mappingAlId && Number(mappingAlId) === alId),
      })
    ) {
      return { unavailable: true, error: `${PROVIDER_DISPLAY_LABELS[prov] || prov} did not match this anime.` };
    }
    const epArr = Array.isArray(block.episodes?.[audioKey]) ? block.episodes[audioKey] : [];
    const matchEp = epArr.find((e: any) => Number(e?.number ?? e?.ep) === ep && typeof e?.id === 'string');
    if (!matchEp) {
      return { unavailable: true, error: `${PROVIDER_DISPLAY_LABELS[prov] || prov} does not have Episode ${ep}.` };
    }
    watchPath = normalizeWatchPath(matchEp.id, prov, alId, audioKey);
    setCached(`avx_watchpath:${prov}:${alId}:${audioKey}:${ep}`, watchPath, 300);
  }

  const watchData = await fetchAnivexaJson<any>(watchPath, { timeoutMs: 5500, ttlSec: 300 });
  if (!watchData) {
    return { unavailable: true, error: `${PROVIDER_DISPLAY_LABELS[prov] || prov} stream timed out.` };
  }
  const explicitCallerTitle = params.title && params.title !== 'Anime Stream' && !isPlaceholderAnivexaName(params.title)
    ? params.title.trim()
    : '';
  const effectiveTitlesForMatch = titleList.length > 0
    ? titleList
    : (explicitCallerTitle ? [explicitCallerTitle] : []);
  const watchTitle = typeof watchData.anime === 'string' ? watchData.anime : (typeof watchData.title === 'string' ? watchData.title : '');
  const titleMismatchWhenExplicit =
    Boolean(effectiveTitlesForMatch.length > 0 && watchTitle && !isPlaceholderAnivexaName(watchTitle)) &&
    !effectiveTitlesForMatch.some((t) => titlesMatchStrictly(t, watchTitle));
  if (
    titleMismatchWhenExplicit ||
    !verifyAnivexaWatchPayload(watchData, {
      alId,
      malId: params.malId,
      ep,
      titles: effectiveTitlesForMatch,
    })
  ) {
    return { unavailable: true, error: `${PROVIDER_DISPLAY_LABELS[prov] || prov} returned a mismatched show or episode.` };
  }

  const streams: any[] = Array.isArray(watchData.streams) ? watchData.streams : [];
  const chosenRaw =
    explicitIdx !== null && streams[explicitIdx]
      ? [streams[explicitIdx]]
      : streams.filter((s) => {
          const cLang = classifyAnivexaStreamLanguage(s, audioKey);
          if (cLang === 'blocked') return false;
          if (requestedLang === 'hindi') return cLang === 'hindi';
          if (requestedLang === 'korean') return cLang === 'korean';
          if (requestedLang === 'japanese') return cLang === 'japanese';
          return cLang === 'english' || cLang === 'japanese';
        });

  const candidates = chosenRaw.length > 0 ? chosenRaw : [];
  if (candidates.length === 0 && watchData.stream_url) {
    candidates.push({
      url: watchData.stream_url,
      type: String(watchData.stream_url).includes('.mp4') ? 'mp4' : 'hls',
      server: watchData.server,
      subtitles: watchData.subtitles,
      intro: watchData.intro,
      outro: watchData.outro,
    });
  }

  for (const st of candidates) {
    const lang = classifyAnivexaStreamLanguage(st, audioKey);
    if (lang === 'blocked') continue;
    if (requestedLang === 'hindi' && lang !== 'hindi') continue;

    const info = buildProxiedStreamInfo(st, watchData, prov, lang);
    if (!info) continue;

    const referer =
      safeHttpUrl(st?.headers?.Referer || st?.headers?.referer || st?.referer || watchData?.headers?.Referer) || '';
    const subs = normalizeAnivexaSubtitles(st?.subtitles || watchData?.subtitles, referer);
    const intro =
      st?.intro && typeof st.intro.start === 'number' && typeof st.intro.end === 'number'
        ? st.intro
        : watchData?.intro && typeof watchData.intro.start === 'number'
        ? watchData.intro
        : null;
    const outro =
      st?.outro && typeof st.outro.start === 'number' && typeof st.outro.end === 'number'
        ? st.outro
        : watchData?.outro && typeof watchData.outro.start === 'number'
        ? watchData.outro
        : null;

    const cleanServer = sanitizeAnivexaServerLabel(
      st?.server || st?.name || st?.label || watchData?.server,
      prov,
      lang === 'hindi' ? 'Hindi' : lang === 'korean' ? 'Korean' : undefined
    );

    return {
      anilistId: alId,
      malId: params.malId || null,
      animeTitle: typeof watchData.anime === 'string' && !isPlaceholderAnivexaName(watchData.anime) ? watchData.anime : params.title,
      episode: ep,
      streamUrl: info.streamUrl,
      m3u8: info.m3u8,
      mp4: info.mp4,
      embedUrl: info.embedUrl,
      downloadUrl: info.downloads[0]?.url || null,
      downloads: info.downloads.length > 0 ? info.downloads : undefined,
      playbackMode: info.playbackMode,
      serverName: cleanServer,
      provider: params.provider,
      subtitles: subs,
      intro,
      outro,
      detectedLanguage: lang,
    };
  }

  return { unavailable: true, error: `${PROVIDER_DISPLAY_LABELS[prov] || prov} has no playable stream for Episode ${ep}.` };
}

export async function resolveAnivexaFallbackStream(params: {
  anilistId?: number | null;
  malId?: number | null;
  title?: string;
  titles?: string[];
  ep: number;
  preferredLang: 'japanese' | 'english' | 'hindi' | 'korean';
}): Promise<AnivexaResolvedStream | null> {
  const discovered = await discoverAnivexaServers({
    anilistId: params.anilistId,
    malId: params.malId,
    title: params.title,
    titles: params.titles,
    ep: params.ep,
  }).catch(() => null);
  if (!discovered) return null;

  const pool =
    params.preferredLang === 'hindi'
      ? discovered.hindiDub
      : params.preferredLang === 'korean'
      ? discovered.koreanDub
      : params.preferredLang === 'japanese'
      ? discovered.sub
      : discovered.englishDub;

  for (const item of pool) {
    if (item.streamUrl && item.playbackType !== 'iframe') {
      return {
        anilistId: params.anilistId || null,
        malId: params.malId || null,
        animeTitle: params.title,
        episode: params.ep,
        streamUrl: item.streamUrl,
        embedUrl: item.embedUrl || null,
        downloadUrl: item.downloadUrl || null,
        downloads: item.downloads,
        playbackMode: item.playbackType,
        serverName: item.name,
        provider: item.provider,
        subtitles: [],
        detectedLanguage: item.lang,
      };
    }
    const resolved = await resolveAnivexaServer({
      provider: item.provider,
      serverId: item.id,
      anilistId: params.anilistId,
      malId: params.malId,
      title: params.title,
      titles: params.titles,
      ep: params.ep,
      type: item.type,
      lang: item.lang,
    }).catch(() => null);
    if (resolved && !('unavailable' in resolved) && resolved.streamUrl) {
      return resolved;
    }
  }
  return null;
}
