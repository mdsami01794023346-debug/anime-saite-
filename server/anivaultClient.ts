import {
  getWatchAnimeWorldEpisodeSources,
  buildLocalHlsProxyUrl,
} from './watchAnimeWorldService.ts';
import {
  discoverExternalApiServers,
  resolveExternalApiServer,
  type ServerDownloadLink,
} from './providers/providerRegistry.ts';
import {
  findDesidubSlug,
  getDesidubEpisodes,
  getDesidubServers,
  getDesidubStream,
  isDesidubInCooldown,
} from './anivault/scrapers/desidub.ts';
import {
  findAnikotoSlug,
  getAnikotoEpisodes,
  getAnikotoServers,
  getAnikotoEmbedUrl,
  type AnikotoServer,
} from './anivault/scrapers/anikoto.ts';
import {
  checkMegaPlayAvailability,
  getMegaPlayStream,
} from './anivault/scrapers/megaplay.ts';
import {
  getZokoAnimeStream,
} from './anivault/providers/zokoanime.ts';
import {
  discoverAnivexaServers,
  resolveAnivexaServer,
  resolveAnivexaFallbackStream,
  sanitizeAnivexaServerLabel,
  isPlaceholderAnivexaName,
} from './anivault/providers/anivexa.ts';

// ==========================================
// ANIVAULT RAILWAY BACKEND CLIENT + VERCEL BACKUP + ANILIST GRAPHQL FALLBACK
// Configured via ANIVAULT_API_URL, ANIVAULT_BACKUP_URL & ANIVEXA_API_URL
// ==========================================

export function getAniVaultBaseUrl(): string {
  const envUrl = (process.env.ANIVAULT_API_URL || '').trim();
  const base = envUrl || 'https://anivault-api-production-00a3056a.up.railway.app';
  return base.replace(/\/+$/, '');
}

export function getAniVaultBackupUrl(): string {
  const envUrl = (process.env.ANIVAULT_BACKUP_URL || '').trim();
  const base = envUrl || 'https://anivaulanime.vercel.app';
  return base.replace(/\/+$/, '');
}

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry<any>>();

function getCache<T>(key: string): T | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    cache.delete(key);
    return null;
  }
  return hit.data as T;
}

function setCache<T>(key: string, data: T, ttlSec: number): void {
  if (cache.size > 2000) {
    const first = cache.keys().next().value;
    if (first) cache.delete(first);
  }
  cache.set(key, { data, expiresAt: Date.now() + ttlSec * 1000 });
}

const railwayInFlight = new Map<string, Promise<{ ok: boolean; status: number; data: any | null; error?: string }>>();

async function railwayFetchJson<T = any>(
  pathWithQuery: string,
  opts: { timeoutMs?: number; ttlSec?: number; cache404TtlSec?: number; cacheKey?: string } = {}
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  const ttlSec = opts.ttlSec ?? 0;
  const cache404TtlSec = opts.cache404TtlSec ?? 0;
  const cacheKey = opts.cacheKey || pathWithQuery;
  if (ttlSec > 0 || cache404TtlSec > 0) {
    const cached = getCache<any>(cacheKey);
    if (cached !== null) {
      if (cached && typeof cached === 'object' && cached.__cached404) {
        return { ok: false, status: cached.status || 404, data: cached.data ?? null, error: cached.error };
      }
      return { ok: true, status: 200, data: cached as T };
    }
  }

  const inFlightKey = pathWithQuery;
  const existing = railwayInFlight.get(inFlightKey);
  if (existing) {
    return existing as Promise<{ ok: boolean; status: number; data: T | null; error?: string }>;
  }

  const fetchFromHost = async (baseUrl: string, timeoutMs: number): Promise<{ ok: boolean; status: number; data: any | null; error?: string }> => {
    const cleanPath = pathWithQuery.startsWith('/') ? pathWithQuery : `/${pathWithQuery}`;
    const url = `${baseUrl}${cleanPath}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'AnOvA-Web/2.0',
        },
        signal: controller.signal,
      });
      clearTimeout(timeout);
      const text = await res.text();
      let parsed: any = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          data: parsed,
          error: parsed?.error || parsed?.message || `HTTP ${res.status}`,
        };
      }
      return { ok: true, status: res.status, data: parsed };
    } catch (err: any) {
      clearTimeout(timeout);
      return {
        ok: false,
        status: 0,
        data: null,
        error: err?.name === 'AbortError' ? 'Request timed out' : (err?.message || 'Network error'),
      };
    }
  };

  const run = (async () => {
    const primaryBase = getAniVaultBaseUrl();
    const backupBase = getAniVaultBackupUrl();
    const primaryRes = await fetchFromHost(primaryBase, opts.timeoutMs ?? 12000);

    if (primaryRes.ok && primaryRes.data !== null) {
      if (ttlSec > 0) setCache(cacheKey, primaryRes.data, ttlSec);
      return primaryRes as { ok: boolean; status: number; data: T | null; error?: string };
    }

    // Automatic failover to secondary Vercel AniVault mirror when primary fails/times out/errors
    if (backupBase && backupBase !== primaryBase) {
      const backupTimeout = Math.min(opts.timeoutMs ?? 10000, 6500);
      const backupRes = await fetchFromHost(backupBase, backupTimeout);
      if (backupRes.ok && backupRes.data !== null) {
        if (ttlSec > 0) setCache(cacheKey, backupRes.data, ttlSec);
        return backupRes as { ok: boolean; status: number; data: T | null; error?: string };
      }
    }

    if (cache404TtlSec > 0 && primaryRes.status === 404) {
      setCache(cacheKey, { __cached404: true, status: primaryRes.status, data: primaryRes.data, error: primaryRes.error }, cache404TtlSec);
    }
    return primaryRes as { ok: boolean; status: number; data: T | null; error?: string };
  })().finally(() => {
    railwayInFlight.delete(inFlightKey);
  });

  railwayInFlight.set(inFlightKey, run);
  return run;
}

async function aniListGraphQL<T = any>(
  query: string,
  variables: Record<string, any>,
  opts: { ttlSec?: number; timeoutMs?: number; cacheKey?: string } = {}
): Promise<T | null> {
  const ttlSec = opts.ttlSec ?? 600;
  const cacheKey = opts.cacheKey || `al_gql:${JSON.stringify(variables)}:${query.slice(0, 48)}`;
  if (ttlSec > 0) {
    const cached = getCache<T>(cacheKey);
    if (cached !== null) return cached;
  }

  try {
    const res = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'AnOvA-Web/2.0',
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10000),
    });
    if (!res.ok) return null;
    const json: any = await res.json();
    if (!json?.data) return null;
    if (ttlSec > 0) setCache(cacheKey, json.data, ttlSec);
    return json.data as T;
  } catch {
    return null;
  }
}

// Known slug / legacy Kryzox ID -> AniList & MAL pairs
const KNOWN_ID_MAP: Record<string, { anilistId: number; malId: number; title?: string }> = {
  // Legacy Kryzox numeric IDs (only verified non-colliding IDs)
  '1': { anilistId: 21, malId: 21, title: 'One Piece' },
  '6436': { anilistId: 16498, malId: 16498, title: 'Attack on Titan' },
  '15334': { anilistId: 101922, malId: 38000, title: 'Demon Slayer: Kimetsu no Yaiba' },
  '11777': { anilistId: 113415, malId: 40748, title: 'JUJUTSU KAISEN' },
  '16262': { anilistId: 151807, malId: 52299, title: 'Solo Leveling' },
  '13508': { anilistId: 127720, malId: 44511, title: 'Chainsaw Man' },
  '16467': { anilistId: 154587, malId: 52991, title: "Frieren: Beyond Journey's End" },
  '238': { anilistId: 269, malId: 269, title: 'Bleach' },
  '8568': { anilistId: 97940, malId: 34572, title: 'Black Clover' },
  '8127': { anilistId: 21519, malId: 32281, title: 'Your Name.' },
  '15358': { anilistId: 140501, malId: 50594, title: 'Suzume' },
  '7678': { anilistId: 20954, malId: 28851, title: 'A Silent Voice' },
  '10832': { anilistId: 106286, malId: 38826, title: 'Weathering With You' },
  '19706': { anilistId: 97940, malId: 34572, title: 'Black Clover' },

  // Curated catalog string slugs
  'your-name': { anilistId: 21519, malId: 32281, title: 'Your Name.' },
  'suzume': { anilistId: 140501, malId: 50594, title: 'Suzume' },
  'weathering-with-you': { anilistId: 106286, malId: 38826, title: 'Weathering With You' },
  'a-silent-voice': { anilistId: 20954, malId: 28851, title: 'A Silent Voice' },
  'jujutsu-kaisen-0': { anilistId: 131573, malId: 48561, title: 'JUJUTSU KAISEN 0' },
  'mugen-train': { anilistId: 112151, malId: 40456, title: 'Demon Slayer -Kimetsu no Yaiba- The Movie: Mugen Train' },
  'one-piece-film-red': { anilistId: 141902, malId: 50410, title: 'One Piece Film Red' },
  'dragon-ball-super-broly': { anilistId: 101302, malId: 36946, title: 'Dragon Ball Super: Broly' },
  'spirited-away': { anilistId: 199, malId: 199, title: 'Spirited Away' },
  'howls-moving-castle': { anilistId: 431, malId: 431, title: "Howl's Moving Castle" },
  'princess-mononoke': { anilistId: 164, malId: 164, title: 'Princess Mononoke' },
  'the-boy-and-the-heron': { anilistId: 153518, malId: 52211, title: 'The Boy and the Heron' },
  'i-want-to-eat-your-pancreas': { anilistId: 99750, malId: 36098, title: 'I Want to Eat Your Pancreas' },
  '5-centimeters-per-second': { anilistId: 1689, malId: 1689, title: '5 Centimeters per Second' },
  'the-garden-of-words': { anilistId: 16782, malId: 16782, title: 'The Garden of Words' },
  'one-piece': { anilistId: 21, malId: 21, title: 'One Piece' },
  'naruto': { anilistId: 20, malId: 20, title: 'Naruto' },
  'naruto-shippuden': { anilistId: 1735, malId: 1735, title: 'Naruto: Shippuden' },
  'attack-on-titan': { anilistId: 16498, malId: 16498, title: 'Attack on Titan' },
  'demon-slayer': { anilistId: 101922, malId: 38000, title: 'Demon Slayer: Kimetsu no Yaiba' },
  'demon-slayer-kimetsu-no-yaiba': { anilistId: 101922, malId: 38000, title: 'Demon Slayer: Kimetsu no Yaiba' },
  'kimetsu-no-yaiba': { anilistId: 101922, malId: 38000, title: 'Demon Slayer: Kimetsu no Yaiba' },
  'jujutsu-kaisen': { anilistId: 113415, malId: 40748, title: 'JUJUTSU KAISEN' },
  'solo-leveling': { anilistId: 151807, malId: 52299, title: 'Solo Leveling' },
  'chainsaw-man': { anilistId: 127720, malId: 44511, title: 'Chainsaw Man' },
  'chainsaw-man-reze-arc': { anilistId: 172156, malId: 57555, title: 'Chainsaw Man: Reze Arc' },
  'frieren': { anilistId: 154587, malId: 52991, title: "Frieren: Beyond Journey's End" },
  'bleach': { anilistId: 269, malId: 269, title: 'Bleach' },
  'bleach-tybw': { anilistId: 116674, malId: 41467, title: 'Bleach: Thousand-Year Blood War' },
  'black-clover': { anilistId: 97940, malId: 34572, title: 'Black Clover' },
  'death-note': { anilistId: 1535, malId: 1535, title: 'Death Note' },
  'spy-x-family': { anilistId: 140960, malId: 50265, title: 'SPY x FAMILY' },
  'kaiju-no-8': { anilistId: 153288, malId: 52588, title: 'Kaiju No. 8' },
  'dandadan': { anilistId: 171018, malId: 57334, title: 'DAN DA DAN' },
  'blue-lock': { anilistId: 137822, malId: 49596, title: 'BLUELOCK' },
  'fullmetal-alchemist-brotherhood': { anilistId: 5114, malId: 5114, title: 'Fullmetal Alchemist: Brotherhood' },
  'hunter-x-hunter': { anilistId: 11061, malId: 11061, title: 'Hunter x Hunter (2011)' },
  'vinland-saga': { anilistId: 101348, malId: 37521, title: 'Vinland Saga' },
  'code-geass': { anilistId: 1575, malId: 1575, title: 'Code Geass: Lelouch of the Rebellion' },
  'tokyo-ghoul': { anilistId: 20605, malId: 22319, title: 'Tokyo Ghoul' },
  'cowboy-bebop': { anilistId: 1, malId: 1, title: 'Cowboy Bebop' },
  'steins-gate': { anilistId: 9253, malId: 9253, title: 'Steins;Gate' },
  'wind-breaker': { anilistId: 163270, malId: 54900, title: 'Wind Breaker' },
  'oshi-no-ko': { anilistId: 150672, malId: 52034, title: 'Oshi no Ko' },
  'kaguya-sama': { anilistId: 101921, malId: 37999, title: 'Kaguya-sama: Love Is War' },
  'konosuba': { anilistId: 21202, malId: 30831, title: "KonoSuba: God's Blessing on This Wonderful World!" },
  'horimiya': { anilistId: 124080, malId: 42897, title: 'Horimiya' },
  'bocchi-the-rock': { anilistId: 130003, malId: 47917, title: 'Bocchi the Rock!' },
  'another': { anilistId: 11111, malId: 11111, title: 'Another' },
  'parasyte': { anilistId: 20623, malId: 22535, title: 'Parasyte -the maxim-' },
  'monster': { anilistId: 19, malId: 19, title: 'Monster' },
  'cyberpunk-edgerunners': { anilistId: 120377, malId: 42310, title: 'Cyberpunk: Edgerunners' },
  'neon-genesis-evangelion': { anilistId: 30, malId: 30, title: 'Neon Genesis Evangelion' },
  're-zero': { anilistId: 21355, malId: 31240, title: 'Re:ZERO -Starting Life in Another World-' },
  'one-punch-man-season-3': { anilistId: 154388, malId: 52807, title: 'One Punch Man Season 3' },
  'my-hero-academia-final-season': { anilistId: 174070, malId: 59597, title: 'My Hero Academia: Final Season' },
  'jujutsu-kaisen-season-3': { anilistId: 172463, malId: 57658, title: 'Jujutsu Kaisen: Culling Game' },
  'my-hero-academia': { anilistId: 21459, malId: 31964, title: 'My Hero Academia' },
  'one-punch-man': { anilistId: 21087, malId: 30276, title: 'One-Punch Man' },
  'dragon-ball-z': { anilistId: 813, malId: 813, title: 'Dragon Ball Z' },
  'dragon-ball-super': { anilistId: 21175, malId: 30694, title: 'Dragon Ball Super' },
  'haikyu': { anilistId: 20464, malId: 20583, title: 'Haikyu!!' },
  'dr-stone': { anilistId: 105333, malId: 38691, title: 'Dr. STONE' },
  'overlord': { anilistId: 20832, malId: 29803, title: 'Overlord' },
  'that-time-i-got-reincarnated-as-a-slime': { anilistId: 101280, malId: 37430, title: 'That Time I Got Reincarnated as a Slime' },
  'mob-psycho-100': { anilistId: 21507, malId: 32182, title: 'Mob Psycho 100' },
  'sword-art-online': { anilistId: 11757, malId: 11757, title: 'Sword Art Online' },
  'fairy-tail': { anilistId: 6702, malId: 6702, title: 'Fairy Tail' },
};

const MATCH_STOPWORDS = new Set([
  'the', 'of', 'and', 'to', 'in', 'a', 'an', 'no', 'wa', 'ni', 'ga', 'de', 'wo',
  'tv', 'ova', 'ona', 'special', 'movie', 'film', 'part', 'season',
]);

function extractMatchSeasonNumber(s?: string | null): number | null {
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

function normalizeTitleTokens(s?: string | null): string[] {
  if (!s) return [];
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !MATCH_STOPWORDS.has(w));
}

function titlesRoughlyMatch(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return true;
  if (/^unknown$/i.test(a.trim()) || /^unknown$/i.test(b.trim())) return false;
  const sA = extractMatchSeasonNumber(a);
  const sB = extractMatchSeasonNumber(b);
  if (sA && sB && sA !== sB) return false;
  if ((sA && sA > 1 && !sB) || (sB && sB > 1 && !sA)) return false;

  const ta = normalizeTitleTokens(a);
  const tb = normalizeTitleTokens(b);
  if (ta.length === 0 && tb.length === 0) {
    const rawA = a.trim().toLowerCase();
    const rawB = b.trim().toLowerCase();
    return rawA === rawB || rawA.includes(rawB) || rawB.includes(rawA);
  }
  if (ta.length === 0 || tb.length === 0) return false;
  const setB = new Set(tb);
  const overlap = ta.filter((w) => setB.has(w)).length;
  return overlap > 0;
}

function verifyUpstreamPayload(
  payload: any,
  expected: { alId?: number | null; malId?: number | null; ep: number }
): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const pEp = payload.episode ?? payload.ep;
  if (pEp !== undefined && pEp !== null && pEp !== '') {
    const numEp = Number(pEp);
    if (Number.isFinite(numEp) && numEp > 0 && numEp !== expected.ep) {
      return false;
    }
  }
  const pAl = payload.anilistId !== undefined && payload.anilistId !== null ? Number(payload.anilistId) : null;
  if (expected.alId && pAl && Number.isFinite(pAl) && pAl !== expected.alId) {
    return false;
  }
  const pMal = payload.malId !== undefined && payload.malId !== null ? Number(payload.malId) : null;
  if (expected.malId && pMal && Number.isFinite(pMal) && pMal !== expected.malId) {
    return false;
  }
  return true;
}

function isValidInfoPayload(d: any): boolean {
  if (!d) return false;
  const t = String(d.title || '').trim();
  if (!t || /^unknown$/i.test(t)) {
    return Boolean(d.malId && Object.keys(d.siteIds || {}).length > 0);
  }
  return true;
}

export interface ResolvedAnimeIds {
  anilistId: number | null;
  malId: number | null;
  title: string | null;
  romajiTitle?: string | null;
  format?: string | null;
  episodeCount: number | null;
  siteIds: Record<string, string>;
}

const AL_MEDIA_FIELDS = `
  id
  idMal
  title {
    english
    romaji
    native
  }
  description(asHtml: false)
  coverImage {
    extraLarge
    large
  }
  bannerImage
  episodes
  duration
  status
  format
  season
  seasonYear
  averageScore
  genres
  studios(isMain: true) {
    nodes {
      name
    }
  }
`;

function mapAniListMediaToCard(m: any) {
  if (!m || !m.id) return null;
  const alId = Number(m.id);
  const malId = m.idMal ? Number(m.idMal) : undefined;
  const poster = m.coverImage?.extraLarge || m.coverImage?.large || '';
  const banner = m.bannerImage || poster;
  const title = m.title?.english || m.title?.romaji || m.title?.native || `Anime #${alId}`;
  const desc = typeof m.description === 'string'
    ? m.description.replace(/<[^>]+>/g, '').trim()
    : '';
  return {
    id: String(alId),
    al_id: alId,
    anilistId: alId,
    mal_id: malId,
    malId,
    title,
    romajiTitle: m.title?.romaji || undefined,
    japaneseTitle: m.title?.native || undefined,
    description: desc,
    poster,
    banner,
    episodes: m.episodes || undefined,
    rating: m.averageScore ? (Number(m.averageScore) / 10).toFixed(1) : undefined,
    format: m.format || 'TV',
    type: m.format === 'MOVIE' ? 'Movie' : (m.format || 'TV'),
    status: m.status || undefined,
    season: m.season && m.seasonYear ? `${m.season} ${m.seasonYear}` : undefined,
    duration: m.duration ? `${m.duration}m` : undefined,
    genres: Array.isArray(m.genres) ? m.genres : [],
    studio: m.studios?.nodes?.[0]?.name || undefined,
    subAvailable: true,
    dubAvailable: undefined as boolean | undefined,
    source: 'anivault',
  };
}

export async function resolveAnimeIdentifiers(params: {
  id?: string | number | null;
  title?: string | null;
  malId?: number | null;
  anilistId?: number | null;
}): Promise<ResolvedAnimeIds | null> {
  const rawId = params.id !== undefined && params.id !== null ? String(params.id).trim() : '';
  const titleHint = (params.title || '').trim();
  const explicitAl = params.anilistId && Number.isFinite(params.anilistId) && params.anilistId > 0 ? Number(params.anilistId) : null;
  const explicitMal = params.malId && Number.isFinite(params.malId) && params.malId > 0 ? Number(params.malId) : null;

  const cacheKey = `resolve_ids:${rawId}:${explicitAl || ''}:${explicitMal || ''}:${titleHint.toLowerCase()}`;
  const cached = getCache<ResolvedAnimeIds>(cacheKey);
  if (cached) return cached;

  // 1. Check explicit known slug/legacy map first
  const slugKey = rawId.toLowerCase();
  if (rawId && KNOWN_ID_MAP[slugKey]) {
    const known = KNOWN_ID_MAP[slugKey];
    const infoRes = await railwayFetchJson<any>(`/api/info?anilistId=${known.anilistId}`, { ttlSec: 1800 });
    if (infoRes.ok && isValidInfoPayload(infoRes.data)) {
      const resolved: ResolvedAnimeIds = {
        anilistId: infoRes.data.anilistId ?? known.anilistId,
        malId: infoRes.data.malId ?? known.malId,
        title: (infoRes.data.title && infoRes.data.title !== 'Unknown' ? infoRes.data.title : null) || known.title || titleHint || null,
        episodeCount: infoRes.data.episodeCount ?? null,
        siteIds: infoRes.data.siteIds || {},
      };
      setCache(cacheKey, resolved, 1800);
      return resolved;
    }
    const fallbackKnown: ResolvedAnimeIds = {
      anilistId: known.anilistId,
      malId: known.malId,
      title: known.title || titleHint || null,
      episodeCount: null,
      siteIds: {},
    };
    setCache(cacheKey, fallbackKnown, 600);
    return fallbackKnown;
  }

  // 2. If explicit anilistId or malId provided
  if (explicitAl || explicitMal) {
    const qs = explicitAl ? `anilistId=${explicitAl}` : `malId=${explicitMal}`;
    const infoRes = await railwayFetchJson<any>(`/api/info?${qs}`, { ttlSec: 1800 });
    if (infoRes.ok && isValidInfoPayload(infoRes.data)) {
      const resolved: ResolvedAnimeIds = {
        anilistId: infoRes.data.anilistId ?? explicitAl,
        malId: infoRes.data.malId ?? explicitMal,
        title: (infoRes.data.title && infoRes.data.title !== 'Unknown' ? infoRes.data.title : null) || titleHint || null,
        episodeCount: infoRes.data.episodeCount ?? null,
        siteIds: infoRes.data.siteIds || {},
      };
      setCache(cacheKey, resolved, 1800);
      return resolved;
    }
  }

  // 3. If rawId is numeric, try Railway /api/info as AniList ID first (rejecting empty/Unknown payloads), then MAL ID, then AniList GraphQL
  if (rawId && /^\d+$/.test(rawId)) {
    const numId = Number(rawId);
    const alTry = await railwayFetchJson<any>(`/api/info?anilistId=${numId}`, { ttlSec: 1800 });
    if (alTry.ok && isValidInfoPayload(alTry.data)) {
      if (!titleHint || titlesRoughlyMatch(titleHint, alTry.data.title)) {
        const resolved: ResolvedAnimeIds = {
          anilistId: alTry.data.anilistId ?? numId,
          malId: alTry.data.malId ?? null,
          title: (alTry.data.title && alTry.data.title !== 'Unknown' ? alTry.data.title : null) || titleHint || null,
          episodeCount: alTry.data.episodeCount ?? null,
          siteIds: alTry.data.siteIds || {},
        };
        setCache(cacheKey, resolved, 1800);
        return resolved;
      }
    }

    // Try as MAL ID (e.g. Frieren MAL ID 52991 or recommendation links passing MAL IDs)
    const malTry = await railwayFetchJson<any>(`/api/info?malId=${numId}`, { ttlSec: 1800 });
    if (malTry.ok && isValidInfoPayload(malTry.data)) {
      if (!titleHint || titlesRoughlyMatch(titleHint, malTry.data.title)) {
        const resolved: ResolvedAnimeIds = {
          anilistId: malTry.data.anilistId ?? null,
          malId: malTry.data.malId ?? numId,
          title: (malTry.data.title && malTry.data.title !== 'Unknown' ? malTry.data.title : null) || titleHint || null,
          episodeCount: malTry.data.episodeCount ?? null,
          siteIds: malTry.data.siteIds || {},
        };
        setCache(cacheKey, resolved, 1800);
        return resolved;
      }
    }

    // Try Railway /api/anilist/id?malId=
    const alIdRes = await railwayFetchJson<any>(`/api/anilist/id?malId=${numId}`, { ttlSec: 1800 });
    if (alIdRes.ok && alIdRes.data?.anilistId) {
      const info2 = await railwayFetchJson<any>(`/api/info?anilistId=${alIdRes.data.anilistId}`, { ttlSec: 1800 });
      if (info2.ok && isValidInfoPayload(info2.data) && (!titleHint || titlesRoughlyMatch(titleHint, info2.data.title))) {
        const resolved: ResolvedAnimeIds = {
          anilistId: info2.data.anilistId ?? alIdRes.data.anilistId,
          malId: info2.data.malId ?? numId,
          title: (info2.data.title && info2.data.title !== 'Unknown' ? info2.data.title : null) || titleHint || null,
          episodeCount: info2.data.episodeCount ?? null,
          siteIds: info2.data.siteIds || {},
        };
        setCache(cacheKey, resolved, 1800);
        return resolved;
      }
    }

    // Direct AniList GraphQL lookup (tries id first, then idMal)
    const gqlRes = await aniListGraphQL<any>(
      `query ($id: Int) {
        byAl: Media(id: $id, type: ANIME) { id idMal title { english romaji } episodes }
      }`,
      { id: numId },
      { ttlSec: 1800 }
    );
    if (gqlRes?.byAl?.id) {
      const m = gqlRes.byAl;
      const gTitle = m.title?.english || m.title?.romaji || titleHint || null;
      const matchesHint =
        !titleHint ||
        titlesRoughlyMatch(titleHint, m.title?.english) ||
        titlesRoughlyMatch(titleHint, m.title?.romaji);
      if (matchesHint) {
        const resolved: ResolvedAnimeIds = {
          anilistId: m.id,
          malId: m.idMal || null,
          title: gTitle,
          episodeCount: m.episodes || null,
          siteIds: {},
        };
        setCache(cacheKey, resolved, 1800);
        return resolved;
      }
    }

    const gqlMalRes = await aniListGraphQL<any>(
      `query ($idMal: Int) {
        byMal: Media(idMal: $idMal, type: ANIME) { id idMal title { english romaji } episodes }
      }`,
      { idMal: numId },
      { ttlSec: 1800 }
    );
    if (gqlMalRes?.byMal?.id) {
      const m = gqlMalRes.byMal;
      const matchesHint =
        !titleHint ||
        titlesRoughlyMatch(titleHint, m.title?.english) ||
        titlesRoughlyMatch(titleHint, m.title?.romaji);
      if (matchesHint) {
        const resolved: ResolvedAnimeIds = {
          anilistId: m.id,
          malId: m.idMal || numId,
          title: m.title?.english || m.title?.romaji || titleHint || null,
          episodeCount: m.episodes || null,
          siteIds: {},
        };
        setCache(cacheKey, resolved, 1800);
        return resolved;
      }
    }
  }

  // 4. Fallback: search Railway + AniList GraphQL by titleHint or cleaned slug (require real title match!)
  const searchQuery =
    titleHint ||
    rawId
      .replace(/^(custom|yt-pl|single|movie-yt|toonstream|moviebox|anikoto)-/i, '')
      .replace(/[-_]+/g, ' ')
      .trim();

  if (searchQuery && searchQuery.length >= 2 && !/^\d+$/.test(searchQuery)) {
    const searchRes = await railwayFetchJson<any>(
      `/api/search?q=${encodeURIComponent(searchQuery)}&limit=8`,
      { ttlSec: 900 }
    );
    const list: any[] = searchRes.ok && Array.isArray(searchRes.data?.results) ? searchRes.data.results : [];
    if (list.length > 0) {
      const qNorm = searchQuery.toLowerCase().replace(/[^a-z0-9]/g, '');
      const best =
        list.find((r) => String(r.title || '').toLowerCase().replace(/[^a-z0-9]/g, '') === qNorm) ||
        list.find((r) => titlesRoughlyMatch(searchQuery, r.title));
      if (best && (best.id || best.malId)) {
        const infoQs = best.id ? `anilistId=${best.id}` : `malId=${best.malId}`;
        const infoRes = await railwayFetchJson<any>(`/api/info?${infoQs}`, { ttlSec: 1800 });
        const resolved: ResolvedAnimeIds = {
          anilistId: infoRes.data?.anilistId ?? best.id ?? null,
          malId: infoRes.data?.malId ?? best.malId ?? null,
          title: (infoRes.data?.title && infoRes.data.title !== 'Unknown' ? infoRes.data.title : null) || best.title || searchQuery,
          episodeCount: infoRes.data?.episodeCount ?? best.episodes ?? null,
          siteIds: infoRes.data?.siteIds || {},
        };
        setCache(cacheKey, resolved, 1800);
        return resolved;
      }
    }

    const gqlSearch = await aniListGraphQL<any>(
      `query ($search: String) {
        Page(page: 1, perPage: 6) {
          media(search: $search, type: ANIME, sort: [SEARCH_MATCH, POPULARITY_DESC]) {
            id idMal title { english romaji } episodes
          }
        }
      }`,
      { search: searchQuery },
      { ttlSec: 900 }
    );
    const mediaList: any[] = gqlSearch?.Page?.media || [];
    const matchedMedia =
      mediaList.find(
        (m) =>
          String(m.title?.english || '').toLowerCase().replace(/[^a-z0-9]/g, '') ===
            searchQuery.toLowerCase().replace(/[^a-z0-9]/g, '') ||
          String(m.title?.romaji || '').toLowerCase().replace(/[^a-z0-9]/g, '') ===
            searchQuery.toLowerCase().replace(/[^a-z0-9]/g, '')
      ) ||
      mediaList.find(
        (m) => titlesRoughlyMatch(searchQuery, m.title?.english) || titlesRoughlyMatch(searchQuery, m.title?.romaji)
      );
    if (matchedMedia) {
      const resolved: ResolvedAnimeIds = {
        anilistId: matchedMedia.id,
        malId: matchedMedia.idMal || null,
        title: matchedMedia.title?.english || matchedMedia.title?.romaji || searchQuery,
        episodeCount: matchedMedia.episodes || null,
        siteIds: {},
      };
      setCache(cacheKey, resolved, 900);
      return resolved;
    }
  }

  return null;
}

export async function aniVaultGetHealth() {
  return railwayFetchJson<any>('/api/health', { timeoutMs: 6000, ttlSec: 30 });
}

export async function aniVaultSearch(q: string, limit: number = 20) {
  const clean = (q || '').trim();
  if (!clean) return [];

  const [res, gqlRes] = await Promise.all([
    railwayFetchJson<any>(
      `/api/search?q=${encodeURIComponent(clean)}&limit=${Math.min(50, Math.max(1, limit))}`,
      { ttlSec: 300, timeoutMs: 9000 }
    ),
    aniListGraphQL<any>(
      `query ($search: String, $perPage: Int) {
        Page(page: 1, perPage: $perPage) {
          media(search: $search, type: ANIME, isAdult: false, sort: [SEARCH_MATCH, POPULARITY_DESC]) {
            ${AL_MEDIA_FIELDS}
          }
        }
      }`,
      { search: clean, perPage: Math.min(30, Math.max(1, limit)) },
      { ttlSec: 300, timeoutMs: 8000 }
    ),
  ]);

  const gqlCards: any[] = Array.isArray(gqlRes?.Page?.media)
    ? gqlRes.Page.media.map(mapAniListMediaToCard).filter(Boolean)
    : [];
  const gqlByAlId = new Map<number, any>(gqlCards.map((c) => [Number(c.al_id), c]));

  if (res.ok && Array.isArray(res.data?.results) && res.data.results.length > 0) {
    const railwayCards = res.data.results.map((r: any) => {
      const alId = r.id ? Number(r.id) : undefined;
      const malId = r.malId ? Number(r.malId) : undefined;
      const gqlMatch = alId ? gqlByAlId.get(alId) : undefined;
      return {
        id: String(alId || malId || ''),
        al_id: alId,
        anilistId: alId,
        mal_id: malId ?? gqlMatch?.malId,
        malId: malId ?? gqlMatch?.malId,
        title: gqlMatch?.title || r.title || 'Unknown Title',
        poster: gqlMatch?.poster || r.coverImage || '',
        banner: gqlMatch?.banner || r.bannerImage || r.coverImage || '',
        description: gqlMatch?.description || '',
        genres: gqlMatch?.genres || [],
        rating: gqlMatch?.rating || undefined,
        episodes: r.episodes || gqlMatch?.episodes || undefined,
        status: r.status || gqlMatch?.status || undefined,
        format: r.format || gqlMatch?.format || undefined,
        type: r.format === 'MOVIE' ? 'Movie' : (r.format || gqlMatch?.type || 'TV'),
        subAvailable: true,
        dubAvailable: undefined as boolean | undefined,
        source: 'anivault',
      };
    });

    // Merge unique additional AniList matches at the tail
    const seenIds = new Set(railwayCards.map((c: any) => String(c.id)));
    for (const c of gqlCards) {
      if (!seenIds.has(String(c.id))) {
        seenIds.add(String(c.id));
        railwayCards.push(c);
      }
    }
    return railwayCards;
  }

  if (gqlCards.length > 0) {
    return gqlCards;
  }

  // Fallback to Railway MAL search
  const malRes = await railwayFetchJson<any>(
    `/api/mal/search?q=${encodeURIComponent(clean)}&limit=${Math.min(25, Math.max(1, limit))}`,
    { ttlSec: 300 }
  );
  if (malRes.ok && Array.isArray(malRes.data?.data)) {
    return malRes.data.data.map((m: any) => ({
      id: String(m.malId),
      mal_id: Number(m.malId),
      malId: Number(m.malId),
      title: m.title || 'Unknown Title',
      poster: m.image || '',
      banner: m.image || '',
      episodes: m.episodes || undefined,
      rating: m.score ? String(m.score) : undefined,
      type: m.type || 'TV',
      format: m.type || 'TV',
      subAvailable: true,
      dubAvailable: undefined as boolean | undefined,
      source: 'anivault',
    }));
  }

  return [];
}

function extractAniListIdFromImageUrl(url?: string | null): number | null {
  if (!url) return null;
  const m = String(url).match(/\/(?:bx|banner\/)(\d+)(?:-|\/|\.)/i);
  if (m && m[1]) {
    const n = Number(m[1]);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

export async function aniVaultGetCatalogue() {
  const [seasonRes, bannersRes] = await Promise.all([
    railwayFetchJson<any>('/api/anilist/season', { ttlSec: 600 }),
    railwayFetchJson<any>('/api/anilist/top-banners?limit=200', { ttlSec: 1800 }),
  ]);

  const bannersMap: Record<string, string> = bannersRes.ok && bannersRes.data?.data ? bannersRes.data.data : {};
  const media: any[] = seasonRes.ok && Array.isArray(seasonRes.data?.media) ? seasonRes.data.media : [];

  const seasonalItems = media.map((m: any) => {
    const malId = m.idMal ? Number(m.idMal) : undefined;
    const extractedAlId =
      m.id ||
      extractAniListIdFromImageUrl(m.coverImage?.extraLarge || m.coverImage?.large) ||
      extractAniListIdFromImageUrl(m.bannerImage) ||
      undefined;
    const poster = m.coverImage?.extraLarge || m.coverImage?.large || '';
    const banner = (malId && bannersMap[String(malId)]) || m.bannerImage || poster;
    const title = m.title?.english || m.title?.romaji || 'Untitled Anime';
    return {
      id: String(extractedAlId || malId || ''),
      al_id: extractedAlId,
      anilistId: extractedAlId,
      mal_id: malId,
      malId: malId,
      title,
      romajiTitle: m.title?.romaji,
      description: m.description || '',
      poster,
      banner,
      genres: Array.isArray(m.genres) ? m.genres : [],
      episodes: m.episodes || undefined,
      rating: m.averageScore ? (Number(m.averageScore) / 10).toFixed(1) : undefined,
      format: m.format || 'TV',
      type: m.format === 'MOVIE' ? 'Movie' : (m.format || 'TV'),
      status: m.status || 'RELEASING',
      source: 'anivault',
    };
  }).filter((item: any) => Boolean(item.id));

  return {
    season: seasonRes.data?.season || null,
    seasonYear: seasonRes.data?.seasonYear || null,
    seasonal: seasonalItems,
    banners: bannersMap,
  };
}

// ==========================================
// ANILIST GRAPHQL BACKED CATALOGUES (Replaces dead api.emnexanime.site HTTP 530)
// ==========================================

export async function aniVaultGetTrending(page: number = 1, perPage: number = 50) {
  const data = await aniListGraphQL<any>(
    `query ($page: Int, $perPage: Int) {
      Page(page: $page, perPage: $perPage) {
        media(type: ANIME, isAdult: false, sort: TRENDING_DESC) {
          ${AL_MEDIA_FIELDS}
        }
      }
    }`,
    { page, perPage: Math.min(50, Math.max(1, perPage)) },
    { ttlSec: 600 }
  );
  return (data?.Page?.media || []).map(mapAniListMediaToCard).filter(Boolean);
}

export async function aniVaultGetPopular(page: number = 1, perPage: number = 50) {
  const data = await aniListGraphQL<any>(
    `query ($page: Int, $perPage: Int) {
      Page(page: $page, perPage: $perPage) {
        media(type: ANIME, isAdult: false, sort: POPULARITY_DESC) {
          ${AL_MEDIA_FIELDS}
        }
      }
    }`,
    { page, perPage: Math.min(50, Math.max(1, perPage)) },
    { ttlSec: 600 }
  );
  return (data?.Page?.media || []).map(mapAniListMediaToCard).filter(Boolean);
}

export async function aniVaultGetRecent(page: number = 1, perPage: number = 50) {
  const data = await aniListGraphQL<any>(
    `query ($page: Int, $perPage: Int) {
      Page(page: $page, perPage: $perPage) {
        media(type: ANIME, isAdult: false, status: RELEASING, sort: [UPDATED_AT_DESC, POPULARITY_DESC]) {
          ${AL_MEDIA_FIELDS}
        }
      }
    }`,
    { page, perPage: Math.min(50, Math.max(1, perPage)) },
    { ttlSec: 300 }
  );
  return (data?.Page?.media || []).map(mapAniListMediaToCard).filter(Boolean);
}

export async function aniVaultGetSeasonal(season?: string, year?: number, page: number = 1, perPage: number = 50) {
  const now = new Date();
  const month = now.getMonth() + 1;
  const computedSeason =
    season?.toUpperCase() ||
    (month <= 3 ? 'WINTER' : month <= 6 ? 'SPRING' : month <= 9 ? 'SUMMER' : 'FALL');
  const computedYear = year || now.getFullYear();

  const data = await aniListGraphQL<any>(
    `query ($page: Int, $perPage: Int, $season: MediaSeason, $year: Int) {
      Page(page: $page, perPage: $perPage) {
        media(type: ANIME, isAdult: false, season: $season, seasonYear: $year, sort: POPULARITY_DESC) {
          ${AL_MEDIA_FIELDS}
        }
      }
    }`,
    { page, perPage: Math.min(50, Math.max(1, perPage)), season: computedSeason, year: computedYear },
    { ttlSec: 900 }
  );
  const items = (data?.Page?.media || []).map(mapAniListMediaToCard).filter(Boolean);
  if (items.length > 0) return items;
  const cat = await aniVaultGetCatalogue();
  return cat.seasonal || [];
}

export async function aniVaultGetGenre(genre: string, page: number = 1, perPage: number = 50) {
  const clean = genre.trim();
  const isFormatMovie = /^movie/i.test(clean);
  const data = await aniListGraphQL<any>(
    isFormatMovie
      ? `query ($page: Int, $perPage: Int) {
          Page(page: $page, perPage: $perPage) {
            media(type: ANIME, isAdult: false, format: MOVIE, sort: POPULARITY_DESC) {
              ${AL_MEDIA_FIELDS}
            }
          }
        }`
      : `query ($page: Int, $perPage: Int, $genre: String) {
          Page(page: $page, perPage: $perPage) {
            media(type: ANIME, isAdult: false, genre: $genre, sort: POPULARITY_DESC) {
              ${AL_MEDIA_FIELDS}
            }
          }
        }`,
    isFormatMovie ? { page, perPage: Math.min(50, Math.max(1, perPage)) } : { page, perPage: Math.min(50, Math.max(1, perPage)), genre: clean },
    { ttlSec: 600 }
  );
  return (data?.Page?.media || []).map(mapAniListMediaToCard).filter(Boolean);
}

export interface DirectoryQueryParams {
  page?: number;
  perPage?: number;
  q?: string;
  genre?: string;
  type?: string;
  status?: string;
  season?: string;
  year?: number;
  sort?: string;
}

export async function aniVaultGetDirectory(params: DirectoryQueryParams = {}) {
  const page = Math.max(1, Number(params.page) || 1);
  const perPage = Math.min(50, Math.max(1, Number(params.perPage) || 50));
  const cleanQ = (params.q || '').trim();
  const cleanGenre = (params.genre || '').trim();
  const cleanType = (params.type || '').trim().toUpperCase();
  const cleanStatus = (params.status || '').trim().toUpperCase();
  const cleanSeason = (params.season || '').trim().toUpperCase();
  const cleanYear = params.year && Number.isFinite(Number(params.year)) ? Number(params.year) : undefined;
  const cleanSort = (params.sort || '').trim().toLowerCase();

  let sortEnum: string[] = ['POPULARITY_DESC'];
  if (cleanSort === 'score' || cleanSort === 'top_rated' || cleanSort === 'rating') {
    sortEnum = ['SCORE_DESC', 'POPULARITY_DESC'];
  } else if (cleanSort === 'latest' || cleanSort === 'newest' || cleanSort === 'recent') {
    sortEnum = ['START_DATE_DESC', 'POPULARITY_DESC'];
  } else if (cleanSort === 'trending') {
    sortEnum = ['TRENDING_DESC', 'POPULARITY_DESC'];
  } else if (cleanSort === 'title' || cleanSort === 'az') {
    sortEnum = ['TITLE_ROMAJI'];
  } else if (cleanQ) {
    sortEnum = ['SEARCH_MATCH', 'POPULARITY_DESC'];
  }

  let formatIn: string[] | undefined;
  if (cleanType === 'MOVIE' || cleanType === 'MOVIES') {
    formatIn = ['MOVIE'];
  } else if (cleanType === 'TV' || cleanType === 'SERIES') {
    formatIn = ['TV', 'TV_SHORT'];
  } else if (cleanType === 'OVA') {
    formatIn = ['OVA'];
  } else if (cleanType === 'ONA') {
    formatIn = ['ONA'];
  } else if (cleanType === 'SPECIAL') {
    formatIn = ['SPECIAL'];
  }

  let statusEnum: string | undefined;
  if (cleanStatus === 'RELEASING' || cleanStatus === 'ONGOING' || cleanStatus === 'AIRING') {
    statusEnum = 'RELEASING';
  } else if (cleanStatus === 'FINISHED' || cleanStatus === 'COMPLETED') {
    statusEnum = 'FINISHED';
  } else if (cleanStatus === 'NOT_YET_RELEASED' || cleanStatus === 'UPCOMING') {
    statusEnum = 'NOT_YET_RELEASED';
  }

  const validSeasons = new Set(['WINTER', 'SPRING', 'SUMMER', 'FALL']);
  const seasonEnum = validSeasons.has(cleanSeason) ? cleanSeason : undefined;

  const isMovieGenre = /^movies?$/i.test(cleanGenre);
  if (isMovieGenre && !formatIn) {
    formatIn = ['MOVIE'];
  }
  const genreFilter =
    cleanGenre && !isMovieGenre && !/^all$/i.test(cleanGenre) && !/^hindi/i.test(cleanGenre) && !/^cartoon/i.test(cleanGenre)
      ? cleanGenre
      : undefined;

  const varDefs: string[] = ['$page: Int', '$perPage: Int', '$sort: [MediaSort]'];
  const argList: string[] = ['type: ANIME', 'isAdult: false', 'sort: $sort'];
  const variables: Record<string, any> = { page, perPage, sort: sortEnum };

  if (cleanQ) {
    varDefs.push('$search: String');
    argList.push('search: $search');
    variables.search = cleanQ;
  }
  if (genreFilter) {
    varDefs.push('$genre: String');
    argList.push('genre: $genre');
    variables.genre = genreFilter;
  }
  if (formatIn) {
    varDefs.push('$formatIn: [MediaFormat]');
    argList.push('format_in: $formatIn');
    variables.formatIn = formatIn;
  }
  if (statusEnum) {
    varDefs.push('$status: MediaStatus');
    argList.push('status: $status');
    variables.status = statusEnum;
  }
  if (seasonEnum) {
    varDefs.push('$season: MediaSeason');
    argList.push('season: $season');
    variables.season = seasonEnum;
  }
  if (cleanYear) {
    varDefs.push('$seasonYear: Int');
    argList.push('seasonYear: $seasonYear');
    variables.seasonYear = cleanYear;
  }

  const query = `query (${varDefs.join(', ')}) {
    Page(page: $page, perPage: $perPage) {
      pageInfo {
        total
        currentPage
        lastPage
        hasNextPage
        perPage
      }
      media(${argList.join(', ')}) {
        ${AL_MEDIA_FIELDS}
      }
    }
  }`;

  const cacheKey = `al_dir_v1:${JSON.stringify(variables)}`;
  const data = await aniListGraphQL<any>(query, variables, { ttlSec: 600, timeoutMs: 12000, cacheKey });

  const items = (data?.Page?.media || []).map(mapAniListMediaToCard).filter(Boolean);
  const rawPageInfo = data?.Page?.pageInfo || {};

  return {
    items,
    pageInfo: {
      total: Number(rawPageInfo.total) || items.length,
      currentPage: Number(rawPageInfo.currentPage) || page,
      lastPage: Number(rawPageInfo.lastPage) || page,
      hasNextPage: Boolean(rawPageInfo.hasNextPage),
      perPage: Number(rawPageInfo.perPage) || perPage,
    },
  };
}

export async function aniVaultGetBulkCatalogue(pages: number = 5) {
  const safePages = Math.min(8, Math.max(1, pages));
  const cacheKey = `al_bulk_catalogue_v1:${safePages}`;
  const cached = getCache<any[]>(cacheKey);
  if (cached) return cached;

  const pageNumbers = Array.from({ length: safePages }, (_, idx) => idx + 1);
  const results = await Promise.all([
    ...pageNumbers.map((p) => aniVaultGetDirectory({ page: p, perPage: 50, sort: 'popular' })),
    aniVaultGetDirectory({ page: 1, perPage: 50, type: 'MOVIE', sort: 'popular' }),
  ]);

  const seenIds = new Set<string>();
  const combined: any[] = [];
  for (const res of results) {
    for (const item of res?.items || []) {
      const id = String(item?.id || '');
      if (id && !seenIds.has(id)) {
        seenIds.add(id);
        combined.push(item);
      }
    }
  }

  if (combined.length > 0) {
    setCache(cacheKey, combined, 1800);
  }
  return combined;
}

export async function aniVaultGetGenres(): Promise<string[]> {
  const data = await aniListGraphQL<any>(
    `query { GenreCollection }`,
    {},
    { ttlSec: 86400, cacheKey: 'al_genre_collection' }
  );
  const list: string[] = Array.isArray(data?.GenreCollection)
    ? data.GenreCollection.filter((g: string) => g && g !== 'Hentai')
    : [];
  if (list.length > 0) return list;
  return [
    'Action', 'Adventure', 'Comedy', 'Drama', 'Fantasy',
    'Horror', 'Mecha', 'Music', 'Mystery', 'Psychological',
    'Romance', 'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller',
  ];
}

export async function aniVaultGetHome() {
  const cached = getCache<any>('anivault_home_payload_v3');
  if (cached) return cached;

  const data = await aniListGraphQL<any>(
    `query {
      trending: Page(page: 1, perPage: 25) {
        media(type: ANIME, isAdult: false, sort: TRENDING_DESC) { ${AL_MEDIA_FIELDS} }
      }
      popular: Page(page: 1, perPage: 25) {
        media(type: ANIME, isAdult: false, sort: POPULARITY_DESC) { ${AL_MEDIA_FIELDS} }
      }
      topAiring: Page(page: 1, perPage: 25) {
        media(type: ANIME, isAdult: false, status: RELEASING, sort: SCORE_DESC) { ${AL_MEDIA_FIELDS} }
      }
      latest: Page(page: 1, perPage: 25) {
        media(type: ANIME, isAdult: false, status: RELEASING, sort: UPDATED_AT_DESC) { ${AL_MEDIA_FIELDS} }
      }
      completed: Page(page: 1, perPage: 25) {
        media(type: ANIME, isAdult: false, status: FINISHED, sort: SCORE_DESC) { ${AL_MEDIA_FIELDS} }
      }
      favorites: Page(page: 1, perPage: 25) {
        media(type: ANIME, isAdult: false, sort: FAVOURITES_DESC) { ${AL_MEDIA_FIELDS} }
      }
      upcoming: Page(page: 1, perPage: 25) {
        media(type: ANIME, isAdult: false, status: NOT_YET_RELEASED, sort: POPULARITY_DESC) { ${AL_MEDIA_FIELDS} }
      }
      movies: Page(page: 1, perPage: 25) {
        media(type: ANIME, format: MOVIE, isAdult: false, sort: POPULARITY_DESC) { ${AL_MEDIA_FIELDS} }
      }
    }`,
    {},
    { ttlSec: 600, timeoutMs: 12000, cacheKey: 'al_home_query_v3' }
  );

  const mapList = (arr: any[]) => (Array.isArray(arr) ? arr.map(mapAniListMediaToCard).filter(Boolean) : []);
  const trending = mapList(data?.trending?.media);
  const mostPopular = mapList(data?.popular?.media);
  const topAiringAll = mapList(data?.topAiring?.media);
  const latestEpisode = mapList(data?.latest?.media);
  const completedAnimes = mapList(data?.completed?.media);
  const mostFavoriteAnimes = mapList(data?.favorites?.media);
  const topUpcomingAnimes = mapList(data?.upcoming?.media);
  const movies = mapList(data?.movies?.media);

  const payload = {
    spotlight: trending.slice(0, 8),
    trending,
    mostPopular,
    newAdded: latestEpisode,
    latestEpisode,
    completedAnimes,
    mostFavoriteAnimes,
    topUpcomingAnimes,
    movies,
    topAiring: { all: topAiringAll, dub: topAiringAll },
  };
  setCache('anivault_home_payload_v3', payload, 600);
  return payload;
}

export async function aniVaultGetSchedule() {
  const nowSec = Math.floor(Date.now() / 1000);
  const endSec = nowSec + 7 * 86400;
  const data = await aniListGraphQL<any>(
    `query ($start: Int, $end: Int) {
      Page(page: 1, perPage: 40) {
        airingSchedules(airingAt_greater: $start, airingAt_lesser: $end, sort: TIME) {
          airingAt
          episode
          media {
            id
            idMal
            isAdult
            title { english romaji }
            coverImage { extraLarge large }
            format
          }
        }
      }
    }`,
    { start: nowSec, end: endSec },
    { ttlSec: 900 }
  );
  const schedules: any[] = data?.Page?.airingSchedules || [];
  return schedules
    .filter((s) => s?.media && !s.media.isAdult)
    .map((s) => ({
      id: String(s.media.id),
      al_id: s.media.id,
      mal_id: s.media.idMal,
      title: s.media.title?.english || s.media.title?.romaji || 'Anime',
      poster: s.media.coverImage?.extraLarge || s.media.coverImage?.large || '',
      episode: s.episode,
      airingAt: s.airingAt,
      time: new Date(s.airingAt * 1000).toISOString(),
      source: 'anivault',
    }));
}

export async function aniVaultGetAnimeSeasons(rawId: string) {
  const resolved = await resolveAnimeIdentifiers({ id: rawId });
  const alId = resolved?.anilistId;
  if (!alId) return [];
  const data = await aniListGraphQL<any>(
    `query ($id: Int) {
      Media(id: $id, type: ANIME) {
        relations {
          edges {
            relationType
            node {
              id
              idMal
              title { english romaji }
              coverImage { extraLarge large }
              format
              episodes
              status
            }
          }
        }
      }
    }`,
    { id: alId },
    { ttlSec: 1800 }
  );
  const edges: any[] = data?.Media?.relations?.edges || [];
  const validRel = new Set(['PREQUEL', 'SEQUEL', 'SIDE_STORY', 'PARENT', 'ALTERNATIVE']);
  return edges
    .filter((e) => validRel.has(e.relationType) && e.node?.id)
    .map((e) => ({
      id: String(e.node.id),
      al_id: e.node.id,
      mal_id: e.node.idMal,
      title: e.node.title?.english || e.node.title?.romaji || `Anime #${e.node.id}`,
      poster: e.node.coverImage?.extraLarge || e.node.coverImage?.large || '',
      format: e.node.format || 'TV',
      episodes: e.node.episodes || undefined,
      relation: e.relationType,
    }));
}

export async function aniVaultGetAnimeDetails(rawId: string, titleHint?: string) {
  const resolved = await resolveAnimeIdentifiers({ id: rawId, title: titleHint });
  if (!resolved || (!resolved.malId && !resolved.anilistId)) {
    return null;
  }

  const malId = resolved.malId;
  const alId = resolved.anilistId;

  const [animeRes, bannersRes, recRes, gqlDetails] = await Promise.all([
    malId ? railwayFetchJson<any>(`/api/anime?malId=${malId}`, { ttlSec: 900 }) : Promise.resolve({ ok: false, status: 404, data: null }),
    railwayFetchJson<any>('/api/anilist/top-banners?limit=200', { ttlSec: 1800 }),
    malId ? railwayFetchJson<any>(`/api/mal/anime/${malId}/recommendations`, { ttlSec: 1800 }) : Promise.resolve({ ok: false, status: 404, data: null }),
    alId
      ? aniListGraphQL<any>(
          `query ($id: Int) {
            Media(id: $id, type: ANIME) {
              ${AL_MEDIA_FIELDS}
              recommendations(page: 1, perPage: 12, sort: RATING_DESC) {
                nodes {
                  mediaRecommendation {
                    id
                    idMal
                    title { english romaji }
                    coverImage { extraLarge large }
                    format
                    episodes
                    averageScore
                  }
                }
              }
            }
          }`,
          { id: alId },
          { ttlSec: 1800 }
        )
      : Promise.resolve(null),
  ]);

  const d = animeRes.ok && animeRes.data?.data ? animeRes.data.data : null;
  const gqlMedia = gqlDetails?.Media || null;
  const bannersMap: Record<string, string> = bannersRes.ok && bannersRes.data?.data ? bannersRes.data.data : {};

  let alArtwork: any = null;
  if ((!d || !d.poster) && !gqlMedia?.coverImage && malId) {
    const alArtRes = await railwayFetchJson<any>(`/api/anilist/anime?malId=${malId}`, { ttlSec: 900 });
    if (alArtRes.ok) alArtwork = alArtRes.data;
  }

  const poster =
    gqlMedia?.coverImage?.extraLarge ||
    gqlMedia?.coverImage?.large ||
    d?.poster ||
    alArtwork?.poster ||
    '';
  const topBanner = malId ? bannersMap[String(malId)] : undefined;
  const banner = topBanner || gqlMedia?.bannerImage || d?.cover || alArtwork?.cover || poster;
  const gqlTitle = gqlMedia?.title?.english || gqlMedia?.title?.romaji;
  const displayTitle =
    d?.titleEnglish ||
    d?.title ||
    gqlTitle ||
    (resolved.title && resolved.title !== 'Unknown' ? resolved.title : null) ||
    titleHint ||
    `Anime #${rawId}`;

  // Prefer AniList recommendations (which have genuine AniList IDs) and merge MAL recs cleanly
  const gqlRecNodes: any[] = gqlMedia?.recommendations?.nodes || [];
  let recommendations: any[] = gqlRecNodes
    .map((n: any) => n?.mediaRecommendation)
    .filter((m: any) => m?.id)
    .slice(0, 12)
    .map((m: any) => ({
      id: String(m.id),
      al_id: m.id,
      anilistId: m.id,
      mal_id: m.idMal || undefined,
      malId: m.idMal || undefined,
      title: m.title?.english || m.title?.romaji || 'Recommended Anime',
      poster: m.coverImage?.extraLarge || m.coverImage?.large || '',
      banner: m.coverImage?.extraLarge || m.coverImage?.large || '',
      type: m.format === 'MOVIE' ? 'Movie' : (m.format || 'TV'),
      episodes: m.episodes || undefined,
      rating: m.averageScore ? (Number(m.averageScore) / 10).toFixed(1) : undefined,
      source: 'anivault',
    }));

  if (recommendations.length === 0 && recRes.ok && Array.isArray(recRes.data?.data)) {
    recommendations = recRes.data.data.slice(0, 12).map((r: any) => ({
      id: String(r.animeId),
      mal_id: Number(r.animeId),
      malId: Number(r.animeId),
      title: r.title,
      poster: r.image,
      banner: r.image,
      source: 'anivault',
    }));
  }

  const cleanDesc =
    d?.synopsis ||
    (typeof gqlMedia?.description === 'string' ? gqlMedia.description.replace(/<[^>]+>/g, '').trim() : '') ||
    '';

  return {
    id: String(alId || malId || rawId),
    al_id: alId || undefined,
    anilistId: alId || undefined,
    mal_id: malId || gqlMedia?.idMal || undefined,
    malId: malId || gqlMedia?.idMal || undefined,
    title: displayTitle,
    romajiTitle: d?.title || gqlMedia?.title?.romaji || undefined,
    japaneseTitle: d?.titleJapanese || gqlMedia?.title?.native || undefined,
    description: cleanDesc,
    poster,
    banner,
    logo: d?.logo || undefined,
    type: d?.type || (gqlMedia?.format === 'MOVIE' ? 'Movie' : gqlMedia?.format) || 'TV',
    format: d?.type || gqlMedia?.format || 'TV',
    episodes: d?.episodes || resolved.episodeCount || gqlMedia?.episodes || undefined,
    status: d?.status || gqlMedia?.status || undefined,
    released: d?.aired || undefined,
    season: d?.premiered || (gqlMedia?.season && gqlMedia?.seasonYear ? `${gqlMedia.season} ${gqlMedia.seasonYear}` : undefined),
    duration: d?.duration || (gqlMedia?.duration ? `${gqlMedia.duration}m` : undefined),
    rating: d?.score ? String(d.score) : (gqlMedia?.averageScore ? (Number(gqlMedia.averageScore) / 10).toFixed(1) : undefined),
    genres: Array.isArray(d?.genres) && d.genres.length > 0 ? d.genres : (Array.isArray(gqlMedia?.genres) ? gqlMedia.genres : []),
    studio: (Array.isArray(d?.studios) && d.studios[0]) || gqlMedia?.studios?.nodes?.[0]?.name || undefined,
    streamingPlatforms: Array.isArray(d?.streamingPlatforms) ? d.streamingPlatforms : [],
    siteIds: resolved.siteIds,
    recommendations,
    subAvailable: true,
    dubAvailable: undefined as boolean | undefined,
    source: 'anivault',
  };
}

export async function aniVaultGetEpisodes(rawId: string, titleHint?: string) {
  const resolved = await resolveAnimeIdentifiers({ id: rawId, title: titleHint });
  if (!resolved || (!resolved.malId && !resolved.anilistId)) {
    return [];
  }

  const idParam = resolved.anilistId ? `anilistId=${resolved.anilistId}` : `malId=${resolved.malId}`;
  const malId = resolved.malId;

  const [anikotoRes, megaplayRes, malEpRes, alEpRes] = await Promise.all([
    railwayFetchJson<any>(`/api/episodes?${idParam}&source=anikoto`, { ttlSec: 600, timeoutMs: 12000 }),
    railwayFetchJson<any>(`/api/episodes?${idParam}&source=megaplay`, { ttlSec: 600, timeoutMs: 10000 }),
    malId ? railwayFetchJson<any>(`/api/mal/anime/${malId}/episodes?page=1`, { ttlSec: 900, timeoutMs: 10000 }) : Promise.resolve({ ok: false, status: 404, data: null }),
    malId ? railwayFetchJson<any>(`/api/anilist/episodes?malId=${malId}`, { ttlSec: 900, timeoutMs: 10000 }) : Promise.resolve({ ok: false, status: 404, data: null }),
  ]);

  const anikotoEps: any[] = anikotoRes.ok && Array.isArray(anikotoRes.data?.episodes) ? anikotoRes.data.episodes : [];
  const megaplayEps: any[] = megaplayRes.ok && Array.isArray(megaplayRes.data?.episodes) ? megaplayRes.data.episodes : [];
  const malEps: any[] = malEpRes.ok && Array.isArray(malEpRes.data?.data) ? malEpRes.data.data : [];
  const alEps: any[] = alEpRes.ok && Array.isArray(alEpRes.data?.episodes) ? alEpRes.data.episodes : [];

  const malByNum = new Map<number, any>();
  for (const m of malEps) {
    const num = Number(m.malId ?? m.episode ?? m.number);
    if (Number.isFinite(num) && num > 0) malByNum.set(num, m);
  }

  const alThumbByNum = new Map<number, { title?: string; thumbnail?: string }>();
  for (const a of alEps) {
    const match = String(a.title || '').match(/(?:Episode|Ep\.?)\s*(\d+)/i);
    if (match && match[1]) {
      const num = Number(match[1]);
      if (Number.isFinite(num) && num > 0) {
        const cleanTitle = String(a.title).replace(/^Episode\s*\d+\s*[-–:]\s*/i, '').trim();
        alThumbByNum.set(num, { title: cleanTitle || a.title, thumbnail: a.thumbnail });
      }
    }
  }

  const baseList = anikotoEps.length > 0 ? anikotoEps : megaplayEps;
  if (baseList.length === 0 && malEps.length > 0) {
    return malEps.map((m: any, idx: number) => {
      const num = Number(m.malId || idx + 1);
      const alInfo = alThumbByNum.get(num);
      return {
        id: `${resolved.anilistId || malId}-ep-${num}`,
        number: num,
        episodeNumber: num,
        title: m.title || alInfo?.title || `Episode ${num}`,
        thumbnail: alInfo?.thumbnail || '',
        aired: m.aired || undefined,
        filler: Boolean(m.filler),
        recap: Boolean(m.recap),
      };
    });
  }

  return baseList.map((ep: any, idx: number) => {
    const num = Number(ep.num ?? ep.number ?? idx + 1);
    const malInfo = malByNum.get(num);
    const alInfo = alThumbByNum.get(num);
    return {
      id: ep.id || `${resolved.anilistId || malId}-ep-${num}`,
      number: num,
      episodeNumber: num,
      title: malInfo?.title || alInfo?.title || ep.title || `Episode ${num}`,
      thumbnail: alInfo?.thumbnail || '',
      aired: malInfo?.aired || undefined,
      filler: Boolean(malInfo?.filler),
      recap: Boolean(malInfo?.recap),
    };
  });
}

// Strict language-isolated + Embed server model (SUB, ENGLISH DUB, HINDI DUB, KOREAN DUB, EMBED — NO REGIONAL MULTI-AUDIO)
export interface CategorizedServerItem {
  id: string;
  name: string;
  category: 'sub' | 'englishDub' | 'hindiDub' | 'koreanDub' | 'embed';
  provider: string;
  railwaySource?: 'anikoto' | 'megaplay' | 'desidub' | 'zokoanime' | 'watchanimeworld' | 'animeheaven' | 'external';
  railwayServerName?: string;
  type: 'sub' | 'dub';
  lang: 'japanese' | 'english' | 'hindi' | 'korean';
  playbackType: 'hls' | 'iframe' | 'mp4';
  isAv?: boolean;
  status: 'active' | 'ready' | 'loading' | 'error';
  tag?: string;
  embedUrl?: string | null;
  streamUrl?: string | null;
  downloadUrl?: string | null;
  downloads?: ServerDownloadLink[];
}

function cleanAnikotoServerName(rawName: string): string {
  return String(rawName || 'Server')
    .replace(/\s*\((sub|dub)\)\s*/gi, '')
    .trim();
}

function extractSafeHttpUrl(val: any): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {}
  return null;
}

function extractDownloadsFromObject(payload: any): ServerDownloadLink[] {
  const results: ServerDownloadLink[] = [];
  const seen = new Set<string>();
  const add = (label: string, rawUrl: any, quality?: string) => {
    const clean = extractSafeHttpUrl(rawUrl);
    if (!clean || seen.has(clean.toLowerCase())) return;
    seen.add(clean.toLowerCase());
    results.push({ label: label || 'Download', url: clean, quality });
  };
  const walk = (node: any, keyHint: string = '', depth: number = 0) => {
    if (!node || depth > 5) return;
    if (typeof node === 'string') {
      if (keyHint.toLowerCase().includes('download')) add('Download', node);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, keyHint, depth + 1);
      return;
    }
    if (typeof node === 'object') {
      if (node.downloadUrl) add(String(node.downloadLabel || node.label || node.name || 'Download'), node.downloadUrl, node.quality);
      if (node.download_url) add(String(node.downloadLabel || node.label || node.name || 'Download'), node.download_url, node.quality);
      if (typeof node.download === 'string') add(String(node.label || node.name || 'Download'), node.download, node.quality);
      if (typeof node.url === 'string' && keyHint.toLowerCase().includes('download')) {
        add(String(node.label || node.name || node.quality || 'Download'), node.url, node.quality);
      }
      for (const [k, v] of Object.entries(node)) {
        const kLow = k.toLowerCase();
        if (kLow === 'download' || kLow === 'downloads' || kLow === 'downloadlinks' || kLow === 'links') {
          walk(v, 'download', depth + 1);
        }
      }
    }
  };
  walk(payload);
  return results;
}

function collectNestedServerItems(
  node: any,
  hintSource?: string,
  hintCategory?: CategorizedServerItem['category'],
  depth: number = 0
): Array<{ raw: any; source?: string; category?: CategorizedServerItem['category'] }> {
  const out: Array<{ raw: any; source?: string; category?: CategorizedServerItem['category'] }> = [];
  if (!node || depth > 6) return out;
  if (Array.isArray(node)) {
    for (const item of node) {
      if (typeof item === 'string') {
        const url = extractSafeHttpUrl(item);
        if (url || item.trim()) {
          out.push({
            raw: url ? { name: hintCategory === 'embed' ? 'Embed Server' : 'Server', url, embedUrl: hintCategory === 'embed' ? url : undefined } : { name: item.trim() },
            source: hintSource,
            category: hintCategory,
          });
        }
      } else {
        out.push(...collectNestedServerItems(item, hintSource, hintCategory, depth + 1));
      }
    }
    return out;
  }
  if (typeof node !== 'object') return out;

  const looksLikeServer =
    typeof node.name === 'string' ||
    typeof node.serverName === 'string' ||
    typeof node.server === 'string' ||
    typeof node.sourceId === 'string' ||
    typeof node.embedUrl === 'string' ||
    typeof node.streamUrl === 'string' ||
    typeof node.m3u8 === 'string' ||
    typeof node.hlsProxyUrl === 'string';

  if (looksLikeServer) {
    out.push({ raw: node, source: hintSource, category: hintCategory });
  }

  const keyMap: Array<[RegExp, CategorizedServerItem['category'] | undefined]> = [
    [/^(sub|japanese|jpn)$/i, 'sub'],
    [/^(englishdub|engdub|english|dub)$/i, 'englishDub'],
    [/^(hindidub|hindi|hin|desidub)$/i, 'hindiDub'],
    [/^(koreandub|korean|kor|ko)$/i, 'koreanDub'],
    [/^(embed|embeds|iframe|iframes)$/i, 'embed'],
    [/^(servers|hls|sources|streams|availableservers|links|data|results|mirrors)$/i, hintCategory],
  ];

  for (const [k, v] of Object.entries(node)) {
    if (!v || typeof v !== 'object') continue;
    for (const [re, nextCat] of keyMap) {
      if (re.test(k)) {
        out.push(...collectNestedServerItems(v, hintSource, nextCat, depth + 1));
        break;
      }
    }
  }
  return out;
}

function pushUniqueCategorizedServer(
  list: CategorizedServerItem[],
  item: CategorizedServerItem
): void {
  const cleanName = sanitizeAnivexaServerLabel(item.name, item.railwaySource || item.provider);
  const sanitizedItem: CategorizedServerItem = {
    ...item,
    name: cleanName,
  };
  if (sanitizedItem.railwaySource === 'external' && !sanitizedItem.streamUrl && !sanitizedItem.embedUrl && !sanitizedItem.provider.startsWith('anivexa:')) {
    return;
  }
  // Deduplicate ONLY true exact duplicates (same category, name, playbackType, provider, and url)
  const normName = sanitizedItem.name.trim().toLowerCase();
  const normUrl = String(sanitizedItem.streamUrl || sanitizedItem.embedUrl || '').trim().toLowerCase();
  const isDup = list.some(
    (existing) =>
      existing.category === sanitizedItem.category &&
      existing.playbackType === sanitizedItem.playbackType &&
      existing.name.trim().toLowerCase() === normName &&
      existing.provider.trim().toLowerCase() === sanitizedItem.provider.trim().toLowerCase() &&
      String(existing.streamUrl || existing.embedUrl || '').trim().toLowerCase() === normUrl
  );
  if (!isDup) {
    list.push(sanitizedItem);
  }
}

async function fetchLocalDesidubServersFallback(
  titleCandidates: string[],
  ep: number
): Promise<Array<{ name: string; sourceId: string; type: 'sub' | 'dub' | 'raw' }>> {
  if (isDesidubInCooldown()) return [];
  for (const cand of titleCandidates) {
    if (!cand || cand === 'Anime Stream' || isDesidubInCooldown()) continue;
    try {
      const slug = await findDesidubSlug(cand);
      if (!slug || isDesidubInCooldown()) continue;
      const eps = await getDesidubEpisodes(slug);
      const matchEp = eps.find((e) => Number(e.num) === ep);
      if (!matchEp || isDesidubInCooldown()) continue;
      const servers = await getDesidubServers(matchEp.id);
      if (servers.length > 0) return servers;
    } catch {
      // Try next title candidate
    }
  }
  return [];
}

async function fetchLocalAnikotoServersFallback(
  titleCandidates: string[],
  ep: number
): Promise<AnikotoServer[]> {
  const uniqueTitles = Array.from(
    new Set(titleCandidates.map((t) => String(t || '').trim()).filter((t) => t && t !== 'Anime Stream' && t.length >= 3))
  ).slice(0, 3);
  if (uniqueTitles.length === 0) return [];

  const cacheKey = `local_anikoto_srvs:${uniqueTitles[0].toLowerCase()}:${ep}`;
  const cached = getCache<AnikotoServer[]>(cacheKey);
  if (cached !== null) return cached;

  try {
    // Search top title candidates in parallel for fast slug resolution
    const slugHits = await Promise.all(
      uniqueTitles.map((t) =>
        Promise.race([
          findAnikotoSlug(t).catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
        ])
      )
    );
    const slug = slugHits.find((s): s is string => Boolean(s));
    if (!slug) {
      setCache(cacheKey, [], 180);
      return [];
    }
    const eps = await Promise.race([
      getAnikotoEpisodes(slug).catch(() => []),
      new Promise<[]>((resolve) => setTimeout(() => resolve([]), 4000)),
    ]);
    const matchEp = eps.find((e) => Number(e.num) === ep);
    if (!matchEp) {
      setCache(cacheKey, [], 180);
      return [];
    }
    const servers = await Promise.race([
      getAnikotoServers(matchEp.id).catch(() => []),
      new Promise<AnikotoServer[]>((resolve) => setTimeout(() => resolve([]), 4000)),
    ]);
    if (servers.length > 0) {
      setCache(cacheKey, servers, 240);
    } else {
      setCache(cacheKey, [], 120);
    }
    return servers;
  } catch {
    return [];
  }
}

async function fetchLocalZokoAnimeData(
  alId: number | null,
  malId: number | null,
  ep: number,
  type: 'sub' | 'dub'
) {
  const keysToTry: string[] = [];
  if (malId) keysToTry.push(`mal::${malId}::${ep}::${type}`);
  if (alId) keysToTry.push(`anilist::${alId}::${ep}::${type}`);
  if (keysToTry.length === 0) return null;

  for (const key of keysToTry) {
    try {
      const stream = await getZokoAnimeStream(key);
      if (stream && stream.m3u8) {
        return {
          anilistId: alId || undefined,
          malId: malId || undefined,
          episode: ep,
          m3u8: stream.m3u8,
          embedUrl: stream.embedUrl,
          downloadUrl: stream.downloadUrl || undefined,
          subtitles: stream.subtitles.map((s) => ({
            url: s.src,
            lang: s.label || s.lang || 'Unknown',
            default: s.default,
          })),
          skip: stream.skip,
        };
      }
    } catch {
      // try next id type
    }
  }
  return null;
}

function storeLocalAnikotoServersMap(
  alId: number | null,
  malId: number | null,
  ep: number,
  servers: AnikotoServer[]
) {
  const idPart = `${alId || ''}:${malId || ''}`;
  for (const srv of servers) {
    if (srv.type !== 'sub' && srv.type !== 'dub') continue;
    const cleanName = cleanAnikotoServerName(srv.name).toLowerCase();
    const key = `anikoto_src:${idPart}:${ep}:${srv.type}:${cleanName}`;
    setCache(key, srv.sourceId, 300);
    const listKey = `anikoto_list:${idPart}:${ep}:${srv.type}`;
    const existing = getCache<AnikotoServer[]>(listKey) || [];
    if (!existing.some((e) => e.sourceId === srv.sourceId)) {
      setCache(listKey, [...existing, srv], 300);
    }
  }
}

async function fetchTitleAliasesAndFormat(alId: number | null, malId: number | null, fallbackTitle: string): Promise<{
  titles: string[];
  isMovie: boolean;
}> {
  const cacheKey = `title_aliases_v1:${alId || ''}:${malId || ''}:${fallbackTitle.toLowerCase().trim()}`;
  const cached = getCache<{ titles: string[]; isMovie: boolean }>(cacheKey);
  if (cached) return cached;

  const titles: string[] = [];
  if (fallbackTitle && fallbackTitle !== 'Anime Stream') titles.push(fallbackTitle);
  let isMovie = false;

  if (alId || malId) {
    const gql = await aniListGraphQL<any>(
      alId
        ? `query ($id: Int) { Media(id: $id, type: ANIME) { format title { english romaji } synonyms } }`
        : `query ($idMal: Int) { Media(idMal: $idMal, type: ANIME) { format title { english romaji } synonyms } }`,
      alId ? { id: alId } : { idMal: malId },
      { ttlSec: 3600, timeoutMs: 4000 }
    );
    const m = gql?.Media;
    if (m) {
      if (m.format === 'MOVIE') isMovie = true;
      for (const t of [m.title?.english, m.title?.romaji, ...(Array.isArray(m.synonyms) ? m.synonyms : [])]) {
        if (typeof t === 'string' && t.trim() && !titles.includes(t.trim())) {
          titles.push(t.trim());
        }
      }
    }
  }

  const res = { titles: titles.length > 0 ? titles : [fallbackTitle], isMovie };
  setCache(cacheKey, res, 1800);
  return res;
}

const categorizedInFlight = new Map<string, Promise<any>>();

function applyActiveTypeToCategorizedPayload(basePayload: any, activeType: 'sub' | 'dub') {
  const cats = basePayload.categories || { sub: [], englishDub: [], hindiDub: [], koreanDub: [], embed: [] };
  return {
    ...basePayload,
    activeType,
    categories: {
      ...cats,
      hls:
        activeType === 'sub'
          ? (cats.sub || []).filter((s: CategorizedServerItem) => s.playbackType !== 'iframe')
          : (cats.englishDub || []).filter((s: CategorizedServerItem) => s.playbackType !== 'iframe'),
    },
  };
}

export async function aniVaultGetCategorizedServers(params: {
  id?: string;
  title?: string;
  ep: number;
  type: 'sub' | 'dub';
  malId?: number;
  anilistId?: number;
}) {
  const ep = Math.max(1, Number(params.ep) || 1);
  const activeType: 'sub' | 'dub' = params.type === 'dub' ? 'dub' : 'sub';

  const hintAlId = params.anilistId && Number.isFinite(params.anilistId) ? Number(params.anilistId) : (params.id && /^\d+$/.test(String(params.id)) ? Number(params.id) : null);
  const hintMalId = params.malId && Number.isFinite(params.malId) ? Number(params.malId) : null;

  // Overlap ID resolution with title aliases lookup when numeric ID hints exist
  const [resolved, preAliases] = await Promise.all([
    resolveAnimeIdentifiers({
      id: params.id,
      title: params.title,
      malId: params.malId,
      anilistId: params.anilistId,
    }),
    hintAlId || hintMalId
      ? fetchTitleAliasesAndFormat(hintAlId, hintMalId, params.title || 'Anime Stream')
      : Promise.resolve(null),
  ]);

  const alId = resolved?.anilistId ?? params.anilistId ?? null;
  const malId = resolved?.malId ?? params.malId ?? null;
  const animeTitle = (resolved?.title && resolved.title !== 'Unknown' ? resolved.title : null) || params.title || 'Anime Stream';

  const catCacheKey = `cat_srv_v2:${alId || ''}:${malId || ''}:${!alId && !malId ? String(params.id || '').trim().toLowerCase() : ''}:${ep}:${animeTitle.toLowerCase().trim()}`;
  const cachedCat = getCache<any>(catCacheKey);
  if (cachedCat) {
    return applyActiveTypeToCategorizedPayload(cachedCat, activeType);
  }

  const existingInFlight = categorizedInFlight.get(catCacheKey);
  if (existingInFlight) {
    const res = await existingInFlight;
    return applyActiveTypeToCategorizedPayload(res, activeType);
  }

  const buildPromise = (async () => {
    const aliasResult =
      preAliases && (alId === hintAlId || malId === hintMalId) && preAliases.titles.length > 0
        ? preAliases
        : await fetchTitleAliasesAndFormat(alId, malId, animeTitle);

    const wawTitleCandidates = aliasResult.titles.includes(animeTitle)
      ? aliasResult.titles
      : [animeTitle, ...aliasResult.titles];
    const isMovie = aliasResult.isMovie;

    const idParam = alId ? `anilistId=${alId}` : (malId ? `malId=${malId}` : '');

    const anikotoTask = (async () => {
      const rwRes = idParam
        ? await railwayFetchJson<any>(`/api/servers?${idParam}&ep=${ep}&type=all&source=anikoto`, { ttlSec: 180, timeoutMs: 5500 })
        : { ok: false, status: 0, data: null };

      const rwValid = rwRes.ok && rwRes.data && verifyUpstreamPayload(rwRes.data, { alId, malId, ep });
      const rwRawItems = rwValid ? collectNestedServerItems(rwRes.data, 'anikoto') : [];
      const rwHasSub = rwRawItems.some(({ raw, category }) => {
        const t = String(raw.type || category || '').toLowerCase();
        return t === 'sub' || /\(sub\)/i.test(String(raw.name || ''));
      });
      const rwHasDub = rwRawItems.some(({ raw, category }) => {
        const t = String(raw.type || category || '').toLowerCase();
        return t === 'dub' || t === 'englishdub' || /\(dub\)/i.test(String(raw.name || ''));
      });

      let localItems: AnikotoServer[] = [];
      if (!rwValid || !rwHasSub || !rwHasDub) {
        localItems = await fetchLocalAnikotoServersFallback(wawTitleCandidates, ep).catch(() => []);
        if (localItems.length > 0) {
          storeLocalAnikotoServersMap(alId, malId, ep, localItems);
        }
      }

      return { rwRawItems, localItems };
    })();

    const megaplayTask = (async () => {
      const [rwSub, rwDub, localSubAvail, localDubAvail] = await Promise.all([
        idParam
          ? railwayFetchJson<any>(`/api/servers?${idParam}&ep=${ep}&type=sub&source=megaplay`, { ttlSec: 180, timeoutMs: 4200 })
          : Promise.resolve({ ok: false, status: 0, data: null }),
        idParam
          ? railwayFetchJson<any>(`/api/servers?${idParam}&ep=${ep}&type=dub&source=megaplay`, { ttlSec: 180, timeoutMs: 4200 })
          : Promise.resolve({ ok: false, status: 0, data: null }),
        alId || malId ? checkMegaPlayAvailability(malId, alId, ep, 'sub').catch(() => false) : Promise.resolve(false),
        alId || malId ? checkMegaPlayAvailability(malId, alId, ep, 'dub').catch(() => false) : Promise.resolve(false),
      ]);
      return { rwSub, rwDub, localSubAvail, localDubAvail };
    })();

    const zokoTask = (async () => {
      const [rwSub, rwDub] = await Promise.all([
        idParam
          ? railwayFetchJson<any>(`/api/watch?${idParam}&ep=${ep}&type=sub&source=zokoanime`, { ttlSec: 300, timeoutMs: 4500 })
          : Promise.resolve({ ok: false, status: 0, data: null }),
        idParam
          ? railwayFetchJson<any>(`/api/watch?${idParam}&ep=${ep}&type=dub&source=zokoanime`, { ttlSec: 300, timeoutMs: 4500 })
          : Promise.resolve({ ok: false, status: 0, data: null }),
      ]);

      const rwSubOk = rwSub.ok && rwSub.data && verifyUpstreamPayload(rwSub.data, { alId, malId, ep }) && (rwSub.data.m3u8 || rwSub.data.hlsProxyUrl);
      const rwDubOk = rwDub.ok && rwDub.data && verifyUpstreamPayload(rwDub.data, { alId, malId, ep }) && (rwDub.data.m3u8 || rwDub.data.hlsProxyUrl);

      const [localSub, localDub] = await Promise.all([
        !rwSubOk && (alId || malId) ? fetchLocalZokoAnimeData(alId, malId, ep, 'sub').catch(() => null) : Promise.resolve(null),
        !rwDubOk && (alId || malId) ? fetchLocalZokoAnimeData(alId, malId, ep, 'dub').catch(() => null) : Promise.resolve(null),
      ]);

      return {
        subData: rwSubOk ? rwSub.data : localSub,
        dubData: rwDubOk ? rwDub.data : localDub,
      };
    })();

    const desidubTask = (async () => {
      const rwDesi = idParam
        ? await railwayFetchJson<any>(`/api/servers?${idParam}&ep=${ep}&type=all&source=desidub`, {
            ttlSec: 120,
            cache404TtlSec: 120,
            timeoutMs: 4500,
          })
        : { ok: false, status: 0, data: null };

      let entries =
        rwDesi.ok && rwDesi.data && verifyUpstreamPayload(rwDesi.data, { alId, malId, ep })
          ? collectNestedServerItems(rwDesi.data, 'desidub', 'hindiDub')
          : [];

      if (entries.length === 0 && !isDesidubInCooldown()) {
        const localDesi = await Promise.race([
          fetchLocalDesidubServersFallback(wawTitleCandidates, ep),
          new Promise<Array<{ name: string; sourceId: string; type: 'sub' | 'dub' | 'raw' }>>((resolve) =>
            setTimeout(() => resolve([]), 3800)
          ),
        ]);
        entries = localDesi
          .filter((s) => s.type === 'dub' || s.name.toLowerCase().includes('hindi'))
          .map((s) => ({ raw: s, source: 'desidub', category: 'hindiDub' as const }));
      }
      return entries;
    })();

    const [
      anikotoResult,
      megaplayResult,
      zokoResult,
      animeheavenSub,
      desidubEntries,
      wawSources,
      externalDiscovered,
      anivexaDiscovered,
    ] = await Promise.all([
      anikotoTask,
      megaplayTask,
      zokoTask,
      idParam
        ? railwayFetchJson<any>(`/api/servers?${idParam}&ep=${ep}&type=sub&source=animeheaven`, { ttlSec: 180, timeoutMs: 4500 })
        : Promise.resolve({ ok: false, status: 0, data: null }),
      desidubTask,
      Promise.race([
        getWatchAnimeWorldEpisodeSources({ titles: wawTitleCandidates, title: animeTitle, isMovie }, ep),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 6500)),
      ]).catch(() => null),
      discoverExternalApiServers({
        id: params.id,
        anilistId: alId,
        malId,
        title: animeTitle,
        titles: wawTitleCandidates,
        ep,
        isMovie,
      }).catch(() => ({ sub: [], englishDub: [], hindiDub: [], koreanDub: [], embed: [] })),
      Promise.race([
        discoverAnivexaServers({
          anilistId: alId,
          malId,
          title: animeTitle,
          titles: wawTitleCandidates,
          ep,
        }),
        new Promise<{ sub: any[]; englishDub: any[]; hindiDub: any[]; koreanDub: any[]; embed: any[] }>((resolve) =>
          setTimeout(() => resolve({ sub: [], englishDub: [], hindiDub: [], koreanDub: [], embed: [] }), 5500)
        ),
      ]).catch(() => ({ sub: [], englishDub: [], hindiDub: [], koreanDub: [], embed: [] })),
    ]);

    const sub: CategorizedServerItem[] = [];
    const englishDub: CategorizedServerItem[] = [];
    const hindiDub: CategorizedServerItem[] = [];
    const koreanDub: CategorizedServerItem[] = [];
    const embed: CategorizedServerItem[] = [];
    const ctxCheck = { alId, malId, ep };
    const episodeDownloads: Array<ServerDownloadLink & { type?: string; lang?: string; serverName?: string }> = [];

    const recordDownloads = (
      links: ServerDownloadLink[],
      meta?: { type?: string; lang?: string; serverName?: string }
    ) => {
      for (const lnk of links) {
        const idx = episodeDownloads.findIndex((d) => d.url.toLowerCase() === lnk.url.toLowerCase());
        if (idx === -1) {
          episodeDownloads.push({
            ...lnk,
            type: meta?.type,
            lang: meta?.lang,
            serverName: meta?.serverName || lnk.label,
          });
        } else if (meta) {
          episodeDownloads[idx] = {
            ...episodeDownloads[idx],
            type: episodeDownloads[idx].type || meta.type,
            lang: episodeDownloads[idx].lang || meta.lang,
            serverName: episodeDownloads[idx].serverName || meta.serverName,
          };
        }
      }
    };

    const wawTracks = wawSources?.audioTracks || [];
    const wawAbyss = wawSources?.abyssEmbeds || [];

    // ------------------ 1. SUB SERVERS (Japanese Audio + Subtitles) ------------------
    const { rwSub: megaplaySub, rwDub: megaplayDub, localSubAvail, localDubAvail } = megaplayResult;
    const mpSubAllowed = !(alId || malId) || localSubAvail;
    const mpSubEntries = mpSubAllowed && megaplaySub.ok && megaplaySub.data && verifyUpstreamPayload(megaplaySub.data, ctxCheck)
      ? collectNestedServerItems(megaplaySub.data, 'megaplay', 'sub')
      : [];
    mpSubEntries.forEach(({ raw }, idx) => {
      const rawName = String(raw.name || raw.serverName || 'MegaPlay').replace(/\s*Direct$/i, '').trim() || 'MegaPlay';
      const dls = extractDownloadsFromObject(raw);
      recordDownloads(dls);
      const idSlug = rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      pushUniqueCategorizedServer(sub, {
        id: idx === 0 ? 'megaplay-sub' : `megaplay-${idSlug}-sub-${idx}`,
        name: rawName,
        category: 'sub',
        provider: 'megaplay',
        railwaySource: 'megaplay',
        railwayServerName: raw.name || rawName,
        type: 'sub',
        lang: 'japanese',
        playbackType: raw.playbackMode === 'iframe' || raw.playbackType === 'iframe' ? 'iframe' : 'hls',
        isAv: true,
        status: 'ready',
        tag: 'HLS',
        embedUrl: extractSafeHttpUrl(raw.embedUrl),
        downloadUrl: dls[0]?.url || extractSafeHttpUrl(raw.downloadUrl),
        downloads: dls.length > 0 ? dls : undefined,
      });
    });
    if (mpSubEntries.length === 0 && localSubAvail) {
      pushUniqueCategorizedServer(sub, {
        id: 'megaplay-sub',
        name: 'MegaPlay',
        category: 'sub',
        provider: 'megaplay',
        railwaySource: 'megaplay',
        railwayServerName: 'MegaPlay',
        type: 'sub',
        lang: 'japanese',
        playbackType: 'hls',
        isAv: true,
        status: 'ready',
        tag: 'HLS',
      });
    }

    if (zokoResult.subData) {
      const zd = zokoResult.subData;
      const zokoDls = extractDownloadsFromObject(zd);
      const zokoDlUrl = zokoDls[0]?.url || extractSafeHttpUrl(zd.downloadUrl);
      const zokoEmbedUrl = extractSafeHttpUrl(zd.embedUrl);
      recordDownloads(zokoDls, { type: 'sub', lang: 'japanese', serverName: 'ZokoAnime' });
      if (zd.m3u8 || zd.hlsProxyUrl) {
        pushUniqueCategorizedServer(sub, {
          id: 'zokoanime-sub',
          name: 'ZokoAnime',
          category: 'sub',
          provider: 'zokoanime:japanese',
          railwaySource: 'zokoanime',
          railwayServerName: 'ZokoAnime',
          type: 'sub',
          lang: 'japanese',
          playbackType: 'hls',
          isAv: true,
          status: 'ready',
          tag: 'HLS',
          embedUrl: zokoEmbedUrl,
          downloadUrl: zokoDlUrl,
          downloads: zokoDls.length > 0 ? zokoDls : undefined,
        });
      }
      if (Array.isArray(zd.availableServers)) {
        zd.availableServers.forEach((srvEntry: any, idx: number) => {
          const sName = String(typeof srvEntry === 'string' ? srvEntry : (srvEntry?.name || srvEntry?.serverName || '')).trim();
          if (!sName || sName.toLowerCase() === 'zokoanime') return;
          const slug = sName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
          const itemEmbed = extractSafeHttpUrl(srvEntry?.embedUrl) || zokoEmbedUrl;
          const itemDls = typeof srvEntry === 'object' ? extractDownloadsFromObject(srvEntry) : zokoDls;
          pushUniqueCategorizedServer(sub, {
            id: `zokoanime-${slug}-sub-${idx}`,
            name: sName,
            category: 'sub',
            provider: `zokoanime:${sName}:japanese`,
            railwaySource: 'zokoanime',
            railwayServerName: sName,
            type: 'sub',
            lang: 'japanese',
            playbackType: 'hls',
            isAv: true,
            status: 'ready',
            tag: 'HLS',
            embedUrl: itemEmbed,
            downloadUrl: itemDls[0]?.url || zokoDlUrl,
            downloads: itemDls.length > 0 ? itemDls : undefined,
          });
        });
      }
      if (zokoEmbedUrl) {
        pushUniqueCategorizedServer(embed, {
          id: 'zokoanime-embed-sub',
          name: 'ZokoAnime Embed',
          category: 'embed',
          provider: 'zokoanime:embed:japanese',
          railwaySource: 'zokoanime',
          railwayServerName: 'ZokoAnime Embed',
          type: 'sub',
          lang: 'japanese',
          playbackType: 'iframe',
          isAv: false,
          status: 'ready',
          tag: 'Embed',
          embedUrl: zokoEmbedUrl,
          streamUrl: zokoEmbedUrl,
          downloadUrl: zokoDlUrl,
          downloads: zokoDls.length > 0 ? zokoDls : undefined,
        });
      }
    }

    if (wawSources?.masterM3u8Url && wawTracks.some((t) => t.lang === 'japanese')) {
      pushUniqueCategorizedServer(sub, {
        id: 'zephyrix-japanese',
        name: 'Zephyrix (Japanese)',
        category: 'sub',
        provider: 'zephyrix:japanese',
        railwaySource: 'watchanimeworld',
        railwayServerName: 'Zephyrix Japanese',
        type: 'sub',
        lang: 'japanese',
        playbackType: 'hls',
        isAv: true,
        status: 'ready',
        tag: '1080p HLS',
        embedUrl: extractSafeHttpUrl(wawSources.zephyrixEmbedUrl),
      });
    }

    // Partition Anikoto Railway + Local entries cleanly into SUB and DUB without dropping anything
    const anikotoCombined = [
      ...anikotoResult.rwRawItems.map(({ raw, category }) => ({
        raw,
        inferredType:
          String(raw.type || category || '').toLowerCase() === 'dub' ||
          String(raw.type || category || '').toLowerCase() === 'englishdub' ||
          /\(dub\)/i.test(String(raw.name || ''))
            ? 'dub'
            : String(raw.type || category || '').toLowerCase() === 'raw'
            ? 'raw'
            : 'sub',
      })),
      ...anikotoResult.localItems.map((s) => ({ raw: s as any, inferredType: s.type })),
    ];

    for (const { raw, inferredType } of anikotoCombined) {
      if (inferredType !== 'sub') continue;
      const cleanName = cleanAnikotoServerName(raw.name || raw.serverName || raw.server || '');
      if (!cleanName) continue;
      const dls = extractDownloadsFromObject(raw);
      recordDownloads(dls);
      const idSlug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      pushUniqueCategorizedServer(sub, {
        id: `anikoto-${idSlug}-sub`,
        name: cleanName,
        category: 'sub',
        provider: `anikoto:${cleanName}`,
        railwaySource: 'anikoto',
        railwayServerName: raw.name || cleanName,
        type: 'sub',
        lang: 'japanese',
        playbackType: 'hls',
        isAv: cleanName.toLowerCase() === 'hd-1' || cleanName.toLowerCase() === 'vidstream-2',
        status: 'ready',
        tag: 'HLS',
        downloadUrl: dls[0]?.url || extractSafeHttpUrl(raw.downloadUrl),
        downloads: dls.length > 0 ? dls : undefined,
      });
    }

    // AnimeHeaven SUB MP4 servers
    const ahSubEntries = animeheavenSub.ok && animeheavenSub.data && verifyUpstreamPayload(animeheavenSub.data, ctxCheck)
      ? collectNestedServerItems(animeheavenSub.data, 'animeheaven', 'sub')
      : [];
    for (const { raw } of ahSubEntries) {
      const rawName = String(raw.name || raw.serverName || 'AnimeHeaven').trim();
      if (!rawName) continue;
      const dls = extractDownloadsFromObject(raw);
      recordDownloads(dls);
      const idSlug = rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      pushUniqueCategorizedServer(sub, {
        id: `animeheaven-${idSlug}-sub`,
        name: rawName,
        category: 'sub',
        provider: `animeheaven:${rawName}`,
        railwaySource: 'animeheaven',
        railwayServerName: rawName,
        type: 'sub',
        lang: 'japanese',
        playbackType: 'mp4',
        isAv: false,
        status: 'ready',
        tag: 'MP4',
        downloadUrl: dls[0]?.url || extractSafeHttpUrl(raw.downloadUrl),
        downloads: dls.length > 0 ? dls : undefined,
      });
    }

    const abyssJpn = wawAbyss.find((a) => a.lang === 'japanese');
    if (abyssJpn) {
      const abyssSubItem: CategorizedServerItem = {
        id: 'abyss-japanese',
        name: 'Abyss (Japanese)',
        category: 'sub',
        provider: 'abyss:japanese',
        railwaySource: 'watchanimeworld',
        railwayServerName: 'Abyss Japanese',
        type: 'sub',
        lang: 'japanese',
        playbackType: 'iframe',
        isAv: false,
        status: 'ready',
        tag: 'Embed',
        embedUrl: extractSafeHttpUrl(abyssJpn.embedUrl),
        streamUrl: extractSafeHttpUrl(abyssJpn.embedUrl),
      };
      pushUniqueCategorizedServer(sub, abyssSubItem);
      pushUniqueCategorizedServer(embed, { ...abyssSubItem, id: 'embed-abyss-japanese', category: 'embed' });
    }

    // ------------------ 2. ENGLISH DUB SERVERS ------------------
    const mpDubAllowed = !(alId || malId) || localDubAvail;
    const mpDubEntries = mpDubAllowed && megaplayDub.ok && megaplayDub.data && verifyUpstreamPayload(megaplayDub.data, ctxCheck)
      ? collectNestedServerItems(megaplayDub.data, 'megaplay', 'englishDub')
      : [];
    mpDubEntries.forEach(({ raw }, idx) => {
      const rawName = String(raw.name || raw.serverName || 'MegaPlay').replace(/\s*Direct$/i, '').trim() || 'MegaPlay';
      const dls = extractDownloadsFromObject(raw);
      recordDownloads(dls);
      const idSlug = rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      pushUniqueCategorizedServer(englishDub, {
        id: idx === 0 ? 'megaplay-dub' : `megaplay-${idSlug}-dub-${idx}`,
        name: rawName,
        category: 'englishDub',
        provider: 'megaplay',
        railwaySource: 'megaplay',
        railwayServerName: raw.name || rawName,
        type: 'dub',
        lang: 'english',
        playbackType: raw.playbackMode === 'iframe' || raw.playbackType === 'iframe' ? 'iframe' : 'hls',
        isAv: true,
        status: 'ready',
        tag: 'HLS',
        embedUrl: extractSafeHttpUrl(raw.embedUrl),
        downloadUrl: dls[0]?.url || extractSafeHttpUrl(raw.downloadUrl),
        downloads: dls.length > 0 ? dls : undefined,
      });
    });
    if (mpDubEntries.length === 0 && localDubAvail) {
      pushUniqueCategorizedServer(englishDub, {
        id: 'megaplay-dub',
        name: 'MegaPlay',
        category: 'englishDub',
        provider: 'megaplay',
        railwaySource: 'megaplay',
        railwayServerName: 'MegaPlay',
        type: 'dub',
        lang: 'english',
        playbackType: 'hls',
        isAv: true,
        status: 'ready',
        tag: 'HLS',
      });
    }

    if (zokoResult.dubData) {
      const zd = zokoResult.dubData;
      const zokoDls = extractDownloadsFromObject(zd);
      const zokoDlUrl = zokoDls[0]?.url || extractSafeHttpUrl(zd.downloadUrl);
      const zokoEmbedUrl = extractSafeHttpUrl(zd.embedUrl);
      recordDownloads(zokoDls, { type: 'dub', lang: 'english', serverName: 'ZokoAnime' });
      if (zd.m3u8 || zd.hlsProxyUrl) {
        pushUniqueCategorizedServer(englishDub, {
          id: 'zokoanime-dub',
          name: 'ZokoAnime',
          category: 'englishDub',
          provider: 'zokoanime:english',
          railwaySource: 'zokoanime',
          railwayServerName: 'ZokoAnime',
          type: 'dub',
          lang: 'english',
          playbackType: 'hls',
          isAv: true,
          status: 'ready',
          tag: 'HLS',
          embedUrl: zokoEmbedUrl,
          downloadUrl: zokoDlUrl,
          downloads: zokoDls.length > 0 ? zokoDls : undefined,
        });
      }
      if (Array.isArray(zd.availableServers)) {
        zd.availableServers.forEach((srvEntry: any, idx: number) => {
          const sName = String(typeof srvEntry === 'string' ? srvEntry : (srvEntry?.name || srvEntry?.serverName || '')).trim();
          if (!sName || sName.toLowerCase() === 'zokoanime') return;
          const slug = sName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
          const itemEmbed = extractSafeHttpUrl(srvEntry?.embedUrl) || zokoEmbedUrl;
          const itemDls = typeof srvEntry === 'object' ? extractDownloadsFromObject(srvEntry) : zokoDls;
          pushUniqueCategorizedServer(englishDub, {
            id: `zokoanime-${slug}-dub-${idx}`,
            name: sName,
            category: 'englishDub',
            provider: `zokoanime:${sName}:english`,
            railwaySource: 'zokoanime',
            railwayServerName: sName,
            type: 'dub',
            lang: 'english',
            playbackType: 'hls',
            isAv: true,
            status: 'ready',
            tag: 'HLS',
            embedUrl: itemEmbed,
            downloadUrl: itemDls[0]?.url || zokoDlUrl,
            downloads: itemDls.length > 0 ? itemDls : undefined,
          });
        });
      }
      if (zokoEmbedUrl) {
        pushUniqueCategorizedServer(embed, {
          id: 'zokoanime-embed-dub',
          name: 'ZokoAnime Embed',
          category: 'embed',
          provider: 'zokoanime:embed:english',
          railwaySource: 'zokoanime',
          railwayServerName: 'ZokoAnime Embed',
          type: 'dub',
          lang: 'english',
          playbackType: 'iframe',
          isAv: false,
          status: 'ready',
          tag: 'Embed',
          embedUrl: zokoEmbedUrl,
          streamUrl: zokoEmbedUrl,
          downloadUrl: zokoDlUrl,
          downloads: zokoDls.length > 0 ? zokoDls : undefined,
        });
      }
    }

    if (wawSources?.masterM3u8Url && wawTracks.some((t) => t.lang === 'english')) {
      pushUniqueCategorizedServer(englishDub, {
        id: 'zephyrix-english',
        name: 'Zephyrix (English)',
        category: 'englishDub',
        provider: 'zephyrix:english',
        railwaySource: 'watchanimeworld',
        railwayServerName: 'Zephyrix English',
        type: 'dub',
        lang: 'english',
        playbackType: 'hls',
        isAv: true,
        status: 'ready',
        tag: '1080p HLS',
        embedUrl: extractSafeHttpUrl(wawSources.zephyrixEmbedUrl),
      });
    }

    // Extract ALL Anikoto DUB servers with ZERO dropping or slicing
    for (const { raw, inferredType } of anikotoCombined) {
      if (inferredType !== 'dub') continue;
      const cleanName = cleanAnikotoServerName(raw.name || raw.serverName || raw.server || '');
      if (!cleanName) continue;
      const dls = extractDownloadsFromObject(raw);
      recordDownloads(dls);
      const idSlug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      pushUniqueCategorizedServer(englishDub, {
        id: `anikoto-${idSlug}-dub`,
        name: cleanName,
        category: 'englishDub',
        provider: `anikoto:${cleanName}`,
        railwaySource: 'anikoto',
        railwayServerName: raw.name || cleanName,
        type: 'dub',
        lang: 'english',
        playbackType: 'hls',
        isAv: cleanName.toLowerCase() === 'hd-1' || cleanName.toLowerCase() === 'vidstream-2',
        status: 'ready',
        tag: 'HLS',
        downloadUrl: dls[0]?.url || extractSafeHttpUrl(raw.downloadUrl),
        downloads: dls.length > 0 ? dls : undefined,
      });
    }

    const abyssEng = wawAbyss.find((a) => a.lang === 'english');
    if (abyssEng) {
      const abyssEngItem: CategorizedServerItem = {
        id: 'abyss-english',
        name: 'Abyss (English)',
        category: 'englishDub',
        provider: 'abyss:english',
        railwaySource: 'watchanimeworld',
        railwayServerName: 'Abyss English',
        type: 'dub',
        lang: 'english',
        playbackType: 'iframe',
        isAv: false,
        status: 'ready',
        tag: 'Embed',
        embedUrl: extractSafeHttpUrl(abyssEng.embedUrl),
        streamUrl: extractSafeHttpUrl(abyssEng.embedUrl),
      };
      pushUniqueCategorizedServer(englishDub, abyssEngItem);
      pushUniqueCategorizedServer(embed, { ...abyssEngItem, id: 'embed-abyss-english', category: 'embed' });
    }

    // ------------------ 3. HINDI DUB SERVERS (Strict Hindi Only, Zero Artificial Caps) ------------------
    if (wawSources?.masterM3u8Url && wawTracks.some((t) => t.lang === 'hindi')) {
      pushUniqueCategorizedServer(hindiDub, {
        id: 'zephyrix-hindi',
        name: 'Hindi (Zephyrix)',
        category: 'hindiDub',
        provider: 'zephyrix:hindi',
        railwaySource: 'watchanimeworld',
        railwayServerName: 'Zephyrix Hindi',
        type: 'dub',
        lang: 'hindi',
        playbackType: 'hls',
        isAv: true,
        status: 'ready',
        tag: '1080p HLS',
        embedUrl: extractSafeHttpUrl(wawSources.zephyrixEmbedUrl),
      });
    }

    const abyssHindi = wawAbyss.find((a) => a.lang === 'hindi');
    if (abyssHindi) {
      const abyssHindiItem: CategorizedServerItem = {
        id: 'abyss-hindi',
        name: 'Abyss (Hindi)',
        category: 'hindiDub',
        provider: 'abyss:hindi',
        railwaySource: 'watchanimeworld',
        railwayServerName: 'Abyss Hindi',
        type: 'dub',
        lang: 'hindi',
        playbackType: 'iframe',
        isAv: false,
        status: 'ready',
        tag: 'Embed',
        embedUrl: extractSafeHttpUrl(abyssHindi.embedUrl),
        streamUrl: extractSafeHttpUrl(abyssHindi.embedUrl),
      };
      pushUniqueCategorizedServer(hindiDub, abyssHindiItem);
      pushUniqueCategorizedServer(embed, { ...abyssHindiItem, id: 'embed-abyss-hindi', category: 'embed' });
    }

    for (const { raw } of desidubEntries) {
      const sName = String(raw.name || raw.serverName || raw.server || '').trim();
      if (!sName) continue;
      const lowerName = sName.toLowerCase();
      // Skip regional non-Hindi languages (multi-audio rule), keep all Hindi & Hindi Muse/mirror/embed servers
      if (
        lowerName.includes('tamil') ||
        lowerName.includes('telugu') ||
        lowerName.includes('kannada') ||
        lowerName.includes('malayalam') ||
        lowerName.includes('bengali') ||
        lowerName.includes('marathi')
      ) {
        continue;
      }
      const rawType = String(raw.type || '').toLowerCase();
      if (rawType === 'sub') continue; // Do not mix Japanese Sub into Hindi Dub

      const dls = extractDownloadsFromObject(raw);
      recordDownloads(dls, { type: 'dub', lang: 'hindi', serverName: sName });
      const directUrl = extractSafeHttpUrl(raw.embedUrl || raw.streamUrl || (typeof raw.sourceId === 'string' && raw.sourceId.startsWith('http') ? raw.sourceId : null));
      const isEmbedHost =
        lowerName.includes('babastream') ||
        lowerName.includes('abyss') ||
        lowerName.includes('filemoon') ||
        lowerName.includes('playerx') ||
        lowerName.includes('cloud') ||
        raw.playbackType === 'iframe';

      const desidubItem: CategorizedServerItem = {
        id: `desidub-${lowerName.replace(/[^a-z0-9]+/g, '-')}`,
        name: sName,
        category: 'hindiDub',
        provider: `desidub:${sName}`,
        railwaySource: 'desidub',
        railwayServerName: sName,
        type: 'dub',
        lang: 'hindi',
        playbackType: isEmbedHost && !lowerName.includes('vmoly') && !lowerName.includes('ruby') && !lowerName.includes('mirror') ? 'iframe' : 'hls',
        isAv: true,
        status: 'ready',
        tag: isEmbedHost ? 'Embed' : 'DesiDub',
        embedUrl: directUrl,
        streamUrl: directUrl,
        downloadUrl: dls[0]?.url || extractSafeHttpUrl(raw.downloadUrl),
        downloads: dls.length > 0 ? dls : undefined,
      };
      pushUniqueCategorizedServer(hindiDub, desidubItem);

      if (lowerName.includes('babastream') || (isEmbedHost && directUrl)) {
        pushUniqueCategorizedServer(embed, {
          ...desidubItem,
          id: `embed-${desidubItem.id}`,
          category: 'embed',
          playbackType: 'iframe',
          tag: 'Embed',
        });
      }
    }

    // ------------------ 4. KOREAN DUB SERVERS (Strict Korean Only) ------------------
    if (wawSources?.masterM3u8Url && wawTracks.some((t) => t.lang === 'korean')) {
      pushUniqueCategorizedServer(koreanDub, {
        id: 'zephyrix-korean',
        name: 'Korean (Zephyrix)',
        category: 'koreanDub',
        provider: 'zephyrix:korean',
        railwaySource: 'watchanimeworld',
        railwayServerName: 'Zephyrix Korean',
        type: 'dub',
        lang: 'korean',
        playbackType: 'hls',
        isAv: true,
        status: 'ready',
        tag: '1080p HLS',
        embedUrl: extractSafeHttpUrl(wawSources.zephyrixEmbedUrl),
      });
    }

    const abyssKor = wawAbyss.find((a) => a.lang === 'korean');
    if (abyssKor) {
      const abyssKorItem: CategorizedServerItem = {
        id: 'abyss-korean',
        name: 'Abyss (Korean)',
        category: 'koreanDub',
        provider: 'abyss:korean',
        railwaySource: 'watchanimeworld',
        railwayServerName: 'Abyss Korean',
        type: 'dub',
        lang: 'korean',
        playbackType: 'iframe',
        isAv: false,
        status: 'ready',
        tag: 'Embed',
        embedUrl: extractSafeHttpUrl(abyssKor.embedUrl),
        streamUrl: extractSafeHttpUrl(abyssKor.embedUrl),
      };
      pushUniqueCategorizedServer(koreanDub, abyssKorItem);
      pushUniqueCategorizedServer(embed, { ...abyssKorItem, id: 'embed-abyss-korean', category: 'embed' });
    }

    // ------------------ 5. EXTENSIBLE EXTERNAL STREAM APIS (FULL RECURSIVE COLLECTION) ------------------
    const pushExtList = (items: typeof externalDiscovered.sub, target: CategorizedServerItem[]) => {
      for (const extItem of items) {
        if (extItem.downloads) recordDownloads(extItem.downloads);
        pushUniqueCategorizedServer(target, {
          id: extItem.id,
          name: extItem.name,
          category: extItem.category,
          provider: extItem.provider,
          railwaySource: 'external',
          type: extItem.type,
          lang: extItem.lang,
          playbackType: extItem.playbackType,
          isAv: true,
          status: 'ready',
          tag: extItem.tag,
          embedUrl: extItem.embedUrl || null,
          streamUrl: extItem.directStreamUrl || extItem.embedUrl || null,
          downloadUrl: extItem.downloadUrl || null,
          downloads: extItem.downloads,
        });
      }
    };
    pushExtList(externalDiscovered.sub, sub);
    pushExtList(externalDiscovered.englishDub, englishDub);
    pushExtList(externalDiscovered.hindiDub, hindiDub);
    pushExtList(externalDiscovered.koreanDub || [], koreanDub);
    pushExtList(externalDiscovered.embed, embed);

    // ------------------ 6. ANIVEXA ADDITIVE BACKUP SERVERS (NEVER OVERWRITES EXISTING) ------------------
    const pushAnivexaList = (items: typeof anivexaDiscovered.sub, target: CategorizedServerItem[]) => {
      for (const avxItem of items) {
        if (!avxItem || isPlaceholderAnivexaName(avxItem.name)) continue;
        if (avxItem.downloads) {
          recordDownloads(avxItem.downloads, { type: avxItem.type, lang: avxItem.lang, serverName: avxItem.name });
        }
        pushUniqueCategorizedServer(target, avxItem);
      }
    };
    pushAnivexaList(anivexaDiscovered.sub, sub);
    pushAnivexaList(anivexaDiscovered.englishDub, englishDub);
    pushAnivexaList(anivexaDiscovered.hindiDub, hindiDub);
    pushAnivexaList(anivexaDiscovered.koreanDub || [], koreanDub);
    pushAnivexaList(anivexaDiscovered.embed, embed);

    // Scan embed, englishDub, and sub for any Hindi-capable or Korean-capable servers so none are hidden
    const isHindiCapableServer = (srv: CategorizedServerItem): boolean => {
      const combined = `${srv.name} ${srv.provider} ${srv.railwaySource || ''} ${srv.tag || ''} ${srv.lang || ''}`.toLowerCase();
      if (/\b(tamil|telugu|kannada|malayalam|bengali|marathi)\b/.test(combined)) return false;
      if (srv.lang === 'hindi' || srv.category === 'hindiDub') return true;
      if (/\b(hindi|hin|desidub)\b|\(muse\)|\bbabastream\b/.test(combined)) {
        if (srv.lang === 'japanese' || srv.type === 'sub') return false;
        return true;
      }
      return false;
    };

    const isKoreanCapableServer = (srv: CategorizedServerItem): boolean => {
      const combined = `${srv.name} ${srv.provider} ${srv.railwaySource || ''} ${srv.tag || ''} ${srv.lang || ''}`.toLowerCase();
      if (srv.lang === 'korean' || srv.category === 'koreanDub') return true;
      if (/\b(korean|kor)\b/.test(combined)) {
        if (srv.lang === 'japanese' || srv.lang === 'hindi' || srv.type === 'sub') return false;
        return true;
      }
      return false;
    };

    for (const candidate of [...embed, ...englishDub, ...sub]) {
      if (isHindiCapableServer(candidate)) {
        pushUniqueCategorizedServer(hindiDub, {
          ...candidate,
          id: candidate.id.startsWith('embed-') ? candidate.id.replace(/^embed-/, '') : candidate.id,
          category: 'hindiDub',
          lang: 'hindi',
          type: 'dub',
        });
      } else if (isKoreanCapableServer(candidate)) {
        pushUniqueCategorizedServer(koreanDub, {
          ...candidate,
          id: candidate.id.startsWith('embed-') ? candidate.id.replace(/^embed-/, '') : candidate.id,
          category: 'koreanDub',
          lang: 'korean',
          type: 'dub',
        });
      }
    }

    const availableDubs: string[] = [];
    if (sub.length > 0) availableDubs.push('sub');
    if (englishDub.length > 0) availableDubs.push('englishDub');
    if (hindiDub.length > 0) availableDubs.push('hindiDub');
    if (koreanDub.length > 0) availableDubs.push('koreanDub');

    const basePayload = {
      animeTitle,
      anilistId: alId,
      malId,
      episode: ep,
      activeType,
      hasSub: sub.length > 0,
      hasEnglishDub: englishDub.length > 0,
      hasDub: englishDub.length > 0 || hindiDub.length > 0 || koreanDub.length > 0,
      hasHindiDub: hindiDub.length > 0,
      hasKoreanDub: koreanDub.length > 0,
      hasEmbed: embed.length > 0,
      availableDubs,
      hindiStatus: null,
      episodeDownloads,
      categories: {
        sub,
        englishDub,
        hindiDub,
        koreanDub,
        embed,
        hls: activeType === 'sub' ? sub.filter((s) => s.playbackType !== 'iframe') : englishDub.filter((s) => s.playbackType !== 'iframe'),
      },
    };

    setCache(catCacheKey, basePayload, 180);
    return basePayload;
  })().finally(() => {
    categorizedInFlight.delete(catCacheKey);
  });

  categorizedInFlight.set(catCacheKey, buildPromise);
  const res = await buildPromise;
  return applyActiveTypeToCategorizedPayload(res, activeType);
}

export async function aniVaultResolveServerStream(params: {
  id?: string;
  serverId?: string;
  provider?: string;
  category?: string;
  lang?: string;
  title?: string;
  malId?: number;
  anilistId?: number;
  ep: number;
  type: 'sub' | 'dub';
  embedUrl?: string;
  downloadUrl?: string;
}) {
  const ep = Math.max(1, Number(params.ep) || 1);
  const category = String(params.category || '').trim();

  // Enforce strict language matching based on category & lang
  const requestedLang = (
    params.lang ||
    (category === 'hindiDub'
      ? 'hindi'
      : category === 'koreanDub'
      ? 'korean'
      : category === 'englishDub'
      ? 'english'
      : category === 'sub'
      ? 'japanese'
      : '')
  ).toLowerCase();
  const type: 'sub' | 'dub' =
    category === 'sub' || requestedLang === 'japanese'
      ? 'sub'
      : (category === 'englishDub' ||
          category === 'hindiDub' ||
          category === 'koreanDub' ||
          requestedLang === 'hindi' ||
          requestedLang === 'korean' ||
          requestedLang === 'english' ||
          params.type === 'dub'
          ? 'dub'
          : 'sub');

  const resolved = await resolveAnimeIdentifiers({
    id: params.id,
    title: params.title,
    malId: params.malId,
    anilistId: params.anilistId,
  });

  const alId = resolved?.anilistId ?? params.anilistId ?? null;
  const malId = resolved?.malId ?? params.malId ?? null;
  const animeTitle = (resolved?.title && resolved.title !== 'Unknown' ? resolved.title : null) || params.title || '';
  const { titles: wawTitleCandidates, isMovie } = await fetchTitleAliasesAndFormat(alId, malId, animeTitle);

  const rawCallerTitle = String(params.title || '').trim();
  const hasExplicitCallerTitle =
    Boolean(rawCallerTitle) &&
    !/^(unknown|anime stream|loading\.{0,3})$/i.test(rawCallerTitle);
  if (hasExplicitCallerTitle && (alId || malId)) {
    const authoritativeTitles = Array.from(
      new Set(
        [
          resolved?.title,
          resolved?.romajiTitle,
          ...wawTitleCandidates,
        ]
          .filter((t): t is string => typeof t === 'string' && t.trim().length > 0 && !/^(unknown|anime stream)$/i.test(t.trim()))
          .map((t) => t.trim())
      )
    );
    if (authoritativeTitles.length > 0 && !authoritativeTitles.some((t) => titlesRoughlyMatch(rawCallerTitle, t))) {
      return {
        unavailable: true,
        error: `Requested anime "${rawCallerTitle}" does not match target AniList/MAL ID (${alId || malId}).`,
      };
    }
  }

  const wawInput = { titles: wawTitleCandidates, title: animeTitle, isMovie };
  const ctxCheck = { alId, malId, ep };
  const streamIdentity = { episode: ep, anilistId: alId, malId, animeTitle };

  const rawServerId = String(params.serverId || '').trim().toLowerCase();
  let provRaw = String(params.provider || '').trim();

  // Direct embed server shortcut when embedUrl is explicitly requested on an embed category server
  const passedEmbedUrl = extractSafeHttpUrl(params.embedUrl);
  const passedDownloadUrl = extractSafeHttpUrl(params.downloadUrl);
  if ((category === 'embed' || provRaw.includes(':embed:')) && passedEmbedUrl) {
    return {
      ...streamIdentity,
      streamUrl: passedEmbedUrl,
      embedUrl: passedEmbedUrl,
      downloadUrl: passedDownloadUrl,
      playbackMode: 'iframe' as const,
      serverName: rawServerId.includes('zoko') ? 'ZokoAnime Embed' : (rawServerId.includes('babastream') ? 'BabaStream' : 'Embed Server'),
      provider: provRaw || rawServerId || 'embed',
      subtitles: [],
      detectedLanguage: (requestedLang || (type === 'dub' ? 'english' : 'japanese')) as 'japanese' | 'english' | 'hindi' | 'korean',
    };
  }

  // 0. Pluggable External Stream APIs & Additive Anivexa Backup Provider
  if (provRaw.startsWith('anivexa:') || rawServerId.startsWith('anivexa-')) {
    const avxProv = provRaw.startsWith('anivexa:')
      ? provRaw
      : `anivexa:${rawServerId.replace(/^anivexa-/, '').split('-')[0]}:${type}:${ep}:${requestedLang}`;
    const avxRes = await resolveAnivexaServer({
      provider: avxProv,
      serverId: params.serverId,
      anilistId: alId,
      malId,
      title: animeTitle,
      titles: wawTitleCandidates,
      ep,
      type,
      lang: requestedLang,
    });
    if (avxRes) {
      return 'unavailable' in avxRes ? avxRes : { ...streamIdentity, ...avxRes };
    }
  }

  if (provRaw.startsWith('ext:')) {
    const extRes = await resolveExternalApiServer({
      provider: provRaw,
      serverId: params.serverId,
      category,
      lang: requestedLang,
      anilistId: alId,
      malId,
      title: animeTitle,
      ep,
    });
    if (extRes) {
      return 'unavailable' in extRes ? extRes : { ...streamIdentity, ...extRes };
    }
  }

  if (!provRaw && rawServerId) {
    if (rawServerId.startsWith('zephyrix-')) {
      provRaw = `zephyrix:${rawServerId.slice(9)}`;
    } else if (rawServerId.startsWith('abyss-') || rawServerId.startsWith('embed-abyss-')) {
      provRaw = `abyss:${rawServerId.replace(/^(embed-)?abyss-/, '')}`;
    } else if (rawServerId.startsWith('zokoanime-')) {
      const suffix = rawServerId.slice(10);
      provRaw = suffix === 'dub' ? 'zokoanime:english' : suffix === 'sub' ? 'zokoanime:japanese' : `zokoanime:${suffix}`;
    } else if (rawServerId.startsWith('desidub') || rawServerId.startsWith('embed-desidub')) {
      provRaw = 'desidub';
    } else if (rawServerId.startsWith('megaplay')) {
      provRaw = 'megaplay';
    } else if (rawServerId.startsWith('animeheaven-')) {
      provRaw = `animeheaven:${rawServerId.slice(12).replace(/-(sub|dub)$/, '')}`;
    } else if (rawServerId.startsWith('anikoto-')) {
      provRaw = `anikoto:${rawServerId.slice(8).replace(/-(sub|dub)$/, '')}`;
    }
  }

  // 1. Strict Hindi isolation — NEVER return SUB, English Dub, or Korean Dub under Hindi Dub
  if (category === 'hindiDub' || requestedLang === 'hindi' || provRaw === 'zephyrix:hindi' || provRaw === 'abyss:hindi' || provRaw.startsWith('desidub') || rawServerId.startsWith('desidub')) {
    if (provRaw.startsWith('abyss:')) {
      const waw = await getWatchAnimeWorldEpisodeSources(wawInput, ep);
      const abyssMatch = waw?.abyssEmbeds.find((a) => a.lang === 'hindi');
      if (abyssMatch?.embedUrl) {
        return {
          ...streamIdentity,
          streamUrl: abyssMatch.embedUrl,
          embedUrl: abyssMatch.embedUrl,
          downloadUrl: passedDownloadUrl,
          playbackMode: 'iframe',
          serverName: 'Abyss (Hindi)',
          provider: 'abyss:hindi',
          subtitles: [],
          detectedLanguage: 'hindi',
        };
      }
      return {
        unavailable: true,
        error: `Abyss (Hindi) embed is unavailable for "${animeTitle || 'this anime'}" Episode ${ep}.`,
      };
    }

    if (provRaw.startsWith('zephyrix:')) {
      const waw = await getWatchAnimeWorldEpisodeSources(wawInput, ep);
      if (waw?.masterM3u8Url && waw.audioTracks.some((t) => t.lang === 'hindi')) {
        return {
          ...streamIdentity,
          streamUrl: buildLocalHlsProxyUrl(waw.masterM3u8Url, 'https://play.zephyrix.org/', 'hindi'),
          m3u8: waw.masterM3u8Url,
          embedUrl: waw.zephyrixEmbedUrl,
          downloadUrl: passedDownloadUrl,
          playbackMode: 'hls',
          serverName: 'Hindi (Zephyrix)',
          provider: 'zephyrix:hindi',
          subtitles: [],
          detectedLanguage: 'hindi',
        };
      }
      return {
        unavailable: true,
        error: `Hindi (Zephyrix) track is unavailable for "${animeTitle || 'this anime'}" Episode ${ep}.`,
      };
    }

    if (provRaw.startsWith('desidub') || rawServerId.startsWith('desidub')) {
      const serverName = provRaw.includes(':') ? provRaw.split(':').slice(1).join(':') : '';
      if (alId || malId) {
        const idParam = alId ? `anilistId=${alId}` : `malId=${malId}`;
        const srvParam = serverName ? `&server=${encodeURIComponent(serverName)}` : '';
        const watchRes = await railwayFetchJson<any>(
          `/api/watch?${idParam}&ep=${ep}&type=dub&source=desidub${srvParam}`,
          { timeoutMs: 11000 }
        );
        if (
          watchRes.ok &&
          watchRes.data &&
          verifyUpstreamPayload(watchRes.data, ctxCheck) &&
          (watchRes.data.hlsProxyUrl || watchRes.data.mp4ProxyUrl || watchRes.data.m3u8 || watchRes.data.embedUrl)
        ) {
          const d = watchRes.data;
          const dls = extractDownloadsFromObject(d);
          const rawHls = d.hlsProxyUrl
            ? (d.hlsProxyUrl.startsWith('http')
                ? d.hlsProxyUrl
                : `${getAniVaultBaseUrl()}${d.hlsProxyUrl.startsWith('/') ? '' : '/'}${d.hlsProxyUrl}`)
            : (d.m3u8 || '');
          const mode = d.playbackMode || (rawHls ? 'hls' : d.mp4ProxyUrl ? 'mp4' : 'iframe');
          const streamUrl = mode === 'hls' && rawHls
            ? buildLocalHlsProxyUrl(rawHls, d.hlsProxyUrl ? '' : (d.embedUrl || ''), 'hindi')
            : (d.mp4ProxyUrl || d.streamUrl || d.embedUrl || rawHls);
          return {
            ...streamIdentity,
            streamUrl,
            m3u8: d.m3u8 || null,
            embedUrl: d.embedUrl || null,
            downloadUrl: dls[0]?.url || extractSafeHttpUrl(d.downloadUrl) || passedDownloadUrl,
            downloads: dls.length > 0 ? dls : undefined,
            playbackMode: mode,
            serverName: d.server || serverName || 'DesiDub',
            provider: `desidub:${d.server || serverName || 'Hindi'}`,
            subtitles: Array.isArray(d.subtitles) ? d.subtitles : [],
            detectedLanguage: 'hindi',
          };
        }
      }

      // Direct local DesiDub scraper fallback
      const localServers = await fetchLocalDesidubServersFallback(wawTitleCandidates, ep).catch(() => []);
      const targetSrv =
        (serverName
          ? localServers.find((s) => s.name.toLowerCase().includes(serverName.toLowerCase()))
          : undefined) || localServers.find((s) => s.type === 'dub') || localServers[0];
      if (targetSrv) {
        const resolvedDesi = await getDesidubStream(targetSrv.sourceId).catch(() => null);
        if (resolvedDesi && (resolvedDesi.m3u8 || resolvedDesi.mp4 || resolvedDesi.embedUrl)) {
          const isHls = Boolean(resolvedDesi.m3u8);
          const isMp4 = Boolean(resolvedDesi.mp4);
          return {
            ...streamIdentity,
            streamUrl: isHls
              ? buildLocalHlsProxyUrl(resolvedDesi.m3u8!, resolvedDesi.referer || resolvedDesi.embedUrl, 'hindi')
              : (resolvedDesi.mp4 || resolvedDesi.embedUrl),
            m3u8: resolvedDesi.m3u8 || null,
            mp4: resolvedDesi.mp4 || null,
            embedUrl: resolvedDesi.embedUrl || null,
            downloadUrl: passedDownloadUrl,
            playbackMode: isHls ? 'hls' : isMp4 ? 'mp4' : 'iframe',
            serverName: targetSrv.name || resolvedDesi.serverName || 'DesiDub',
            provider: `desidub:${targetSrv.name}`,
            subtitles: Array.isArray(resolvedDesi.subtitles) ? resolvedDesi.subtitles : [],
            detectedLanguage: 'hindi',
          };
        }
        if (extractSafeHttpUrl(targetSrv.sourceId)) {
          return {
            ...streamIdentity,
            streamUrl: targetSrv.sourceId,
            embedUrl: targetSrv.sourceId,
            downloadUrl: passedDownloadUrl,
            playbackMode: 'iframe',
            serverName: targetSrv.name,
            provider: `desidub:${targetSrv.name}`,
            subtitles: [],
            detectedLanguage: 'hindi',
          };
        }
      }

      return {
        unavailable: true,
        error: `Hindi Dub server is unavailable for "${animeTitle || 'this anime'}" Episode ${ep}.`,
      };
    }

    // Generic Hindi request fallback: try Zephyrix Hindi -> Abyss Hindi -> Configured External Hindi APIs
    const waw = await getWatchAnimeWorldEpisodeSources(wawInput, ep);
    if (waw?.masterM3u8Url && waw.audioTracks.some((t) => t.lang === 'hindi')) {
      return {
        ...streamIdentity,
        streamUrl: buildLocalHlsProxyUrl(waw.masterM3u8Url, 'https://play.zephyrix.org/', 'hindi'),
        m3u8: waw.masterM3u8Url,
        embedUrl: waw.zephyrixEmbedUrl,
        downloadUrl: passedDownloadUrl,
        playbackMode: 'hls',
        serverName: 'Hindi (Zephyrix)',
        provider: 'zephyrix:hindi',
        subtitles: [],
        detectedLanguage: 'hindi',
      };
    }
    const abyssMatch = waw?.abyssEmbeds.find((a) => a.lang === 'hindi');
    if (abyssMatch?.embedUrl) {
      return {
        ...streamIdentity,
        streamUrl: abyssMatch.embedUrl,
        embedUrl: abyssMatch.embedUrl,
        downloadUrl: passedDownloadUrl,
        playbackMode: 'iframe',
        serverName: 'Abyss (Hindi)',
        provider: 'abyss:hindi',
        subtitles: [],
        detectedLanguage: 'hindi',
      };
    }
    const extDisc = await discoverExternalApiServers({
      id: params.id,
      anilistId: alId,
      malId,
      title: animeTitle,
      titles: wawTitleCandidates,
      ep,
      isMovie,
    }).catch(() => ({ sub: [], englishDub: [], hindiDub: [], koreanDub: [], embed: [] }));
    for (const extHin of extDisc.hindiDub) {
      const extStream = await resolveExternalApiServer({
        provider: extHin.provider,
        serverId: extHin.id,
        category: 'hindiDub',
        lang: 'hindi',
        anilistId: alId,
        malId,
        title: animeTitle,
        ep,
      });
      if (extStream && !('unavailable' in extStream) && extStream.streamUrl) {
        return { ...streamIdentity, ...extStream };
      }
    }
    const avxHinFallback = await resolveAnivexaFallbackStream({
      anilistId: alId,
      malId,
      title: animeTitle,
      titles: wawTitleCandidates,
      ep,
      preferredLang: 'hindi',
    }).catch(() => null);
    if (avxHinFallback && avxHinFallback.streamUrl) {
      return { ...streamIdentity, ...avxHinFallback };
    }
    return {
      unavailable: true,
      error: `Hindi Dub is not available for "${animeTitle || 'this anime'}" Episode ${ep}.`,
    };
  }

  // 1b. Strict Korean Dub isolation — NEVER return SUB, English Dub, or Hindi Dub under Korean Dub
  if (category === 'koreanDub' || requestedLang === 'korean' || provRaw === 'zephyrix:korean' || provRaw === 'abyss:korean') {
    if (provRaw.startsWith('abyss:')) {
      const waw = await getWatchAnimeWorldEpisodeSources(wawInput, ep);
      const abyssMatch = waw?.abyssEmbeds.find((a) => a.lang === 'korean');
      if (abyssMatch?.embedUrl) {
        return {
          ...streamIdentity,
          streamUrl: abyssMatch.embedUrl,
          embedUrl: abyssMatch.embedUrl,
          downloadUrl: passedDownloadUrl,
          playbackMode: 'iframe',
          serverName: 'Abyss (Korean)',
          provider: 'abyss:korean',
          subtitles: [],
          detectedLanguage: 'korean',
        };
      }
      return {
        unavailable: true,
        error: `Abyss (Korean) embed is unavailable for "${animeTitle || 'this anime'}" Episode ${ep}.`,
      };
    }

    const waw = await getWatchAnimeWorldEpisodeSources(wawInput, ep);
    if (waw?.masterM3u8Url && waw.audioTracks.some((t) => t.lang === 'korean')) {
      return {
        ...streamIdentity,
        streamUrl: buildLocalHlsProxyUrl(waw.masterM3u8Url, 'https://play.zephyrix.org/', 'korean'),
        m3u8: waw.masterM3u8Url,
        embedUrl: waw.zephyrixEmbedUrl,
        downloadUrl: passedDownloadUrl,
        playbackMode: 'hls',
        serverName: 'Korean (Zephyrix)',
        provider: 'zephyrix:korean',
        subtitles: [],
        detectedLanguage: 'korean',
      };
    }
    const abyssKor = waw?.abyssEmbeds.find((a) => a.lang === 'korean');
    if (abyssKor?.embedUrl) {
      return {
        ...streamIdentity,
        streamUrl: abyssKor.embedUrl,
        embedUrl: abyssKor.embedUrl,
        downloadUrl: passedDownloadUrl,
        playbackMode: 'iframe',
        serverName: 'Abyss (Korean)',
        provider: 'abyss:korean',
        subtitles: [],
        detectedLanguage: 'korean',
      };
    }
    const extDisc = await discoverExternalApiServers({
      id: params.id,
      anilistId: alId,
      malId,
      title: animeTitle,
      titles: wawTitleCandidates,
      ep,
      isMovie,
    }).catch(() => ({ sub: [], englishDub: [], hindiDub: [], koreanDub: [], embed: [] }));
    for (const extKor of extDisc.koreanDub) {
      const extStream = await resolveExternalApiServer({
        provider: extKor.provider,
        serverId: extKor.id,
        category: 'koreanDub',
        lang: 'korean',
        anilistId: alId,
        malId,
        title: animeTitle,
        ep,
      });
      if (extStream && !('unavailable' in extStream) && extStream.streamUrl) {
        return { ...streamIdentity, ...extStream };
      }
    }
    return {
      unavailable: true,
      error: `Korean Dub is not available for "${animeTitle || 'this anime'}" Episode ${ep}.`,
    };
  }

  // 2. WatchAnimeWorld Zephyrix 1080p HLS (Japanese SUB or English DUB or Korean DUB)
  if (provRaw.startsWith('zephyrix:')) {
    const reqLang = (provRaw.split(':')[1] || (type === 'dub' ? 'english' : 'japanese')).toLowerCase();
    const waw = await getWatchAnimeWorldEpisodeSources(wawInput, ep);
    if (waw?.masterM3u8Url && waw.audioTracks.some((t) => t.lang === reqLang)) {
      return {
        ...streamIdentity,
        streamUrl: buildLocalHlsProxyUrl(waw.masterM3u8Url, 'https://play.zephyrix.org/', reqLang),
        m3u8: waw.masterM3u8Url,
        embedUrl: waw.zephyrixEmbedUrl,
        downloadUrl: passedDownloadUrl,
        playbackMode: 'hls',
        serverName: `Zephyrix (${reqLang.charAt(0).toUpperCase() + reqLang.slice(1)})`,
        provider: `zephyrix:${reqLang}`,
        subtitles: [],
        detectedLanguage: reqLang,
      };
    }
    return {
      unavailable: true,
      error: `Zephyrix (${reqLang}) stream unavailable for "${animeTitle || 'this anime'}" Episode ${ep}.`,
    };
  }

  // 3. WatchAnimeWorld Abyss Embed (Japanese SUB or English DUB or Korean DUB)
  if (provRaw.startsWith('abyss:')) {
    const reqLang = (provRaw.split(':')[1] || (type === 'dub' ? 'english' : 'japanese')).toLowerCase();
    const waw = await getWatchAnimeWorldEpisodeSources(wawInput, ep);
    const match = waw?.abyssEmbeds.find((a) => a.lang === reqLang);
    if (match?.embedUrl) {
      return {
        ...streamIdentity,
        streamUrl: match.embedUrl,
        embedUrl: match.embedUrl,
        downloadUrl: passedDownloadUrl,
        playbackMode: 'iframe',
        serverName: `Abyss (${match.name})`,
        provider: `abyss:${reqLang}`,
        subtitles: [],
        detectedLanguage: match.lang,
      };
    }
    return {
      unavailable: true,
      error: `Abyss (${reqLang}) embed is unavailable for "${animeTitle || 'this anime'}" Episode ${ep}.`,
    };
  }

  // 4. ZokoAnime HLS + Embed + Download (Railway + fast local fallback for Japanese SUB or English DUB)
  if (provRaw === 'zokoanime' || provRaw.startsWith('zokoanime:')) {
    if (!alId && !malId) {
      return { unavailable: true, error: 'Could not map anime ID for ZokoAnime.' };
    }
    const idParam = alId ? `anilistId=${alId}` : `malId=${malId}`;
    const preferLang = type === 'dub' ? 'english' : 'japanese';
    const wantEmbedOnly = provRaw.includes(':embed');
    const zokoRes = await railwayFetchJson<any>(
      `/api/watch?${idParam}&ep=${ep}&type=${type}&source=zokoanime`,
      { timeoutMs: 5500, ttlSec: 300 }
    );
    const rwValid =
      zokoRes.ok &&
      zokoRes.data &&
      verifyUpstreamPayload(zokoRes.data, ctxCheck) &&
      (zokoRes.data.hlsProxyUrl || zokoRes.data.m3u8 || zokoRes.data.embedUrl);
    const d = rwValid ? zokoRes.data : await fetchLocalZokoAnimeData(alId, malId, ep, type).catch(() => null);

    if (d && (d.hlsProxyUrl || d.m3u8 || d.embedUrl)) {
      const dls = extractDownloadsFromObject(d);
      const dlUrl = dls[0]?.url || extractSafeHttpUrl(d.downloadUrl) || passedDownloadUrl;
      if (wantEmbedOnly && d.embedUrl) {
        return {
          ...streamIdentity,
          streamUrl: d.embedUrl,
          m3u8: d.m3u8 || null,
          embedUrl: d.embedUrl,
          downloadUrl: dlUrl,
          downloads: dls.length > 0 ? dls : undefined,
          playbackMode: 'iframe',
          serverName: 'ZokoAnime Embed',
          provider: `zokoanime:embed:${preferLang}`,
          subtitles: Array.isArray(d.subtitles) ? d.subtitles : [],
          detectedLanguage: preferLang,
        };
      }
      const streamUrl = d.m3u8
        ? buildLocalHlsProxyUrl(d.m3u8, d.embedUrl || 'https://zokoanime.video/', preferLang)
        : (d.hlsProxyUrl || d.m3u8 || d.embedUrl);
      return {
        ...streamIdentity,
        streamUrl,
        m3u8: d.m3u8 || null,
        embedUrl: d.embedUrl || null,
        downloadUrl: dlUrl,
        downloads: dls.length > 0 ? dls : undefined,
        playbackMode: d.m3u8 || d.hlsProxyUrl ? 'hls' : 'iframe',
        serverName: 'ZokoAnime',
        provider: `zokoanime:${preferLang}`,
        subtitles: Array.isArray(d.subtitles) ? d.subtitles : [],
        intro: d.skip?.intro || d.intro || null,
        outro: d.skip?.outro || d.outro || null,
        detectedLanguage: preferLang,
      };
    }
    return {
      unavailable: true,
      error: zokoRes.error || `ZokoAnime (${type.toUpperCase()}) stream unavailable for Episode ${ep}.`,
    };
  }

  if (!alId && !malId) {
    return {
      unavailable: true,
      error: `Could not map "${animeTitle || params.id || 'anime'}" to AniList or MAL ID.`,
    };
  }

  const idParam = alId ? `anilistId=${alId}` : `malId=${malId}`;
  const isExplicitServerRequest = Boolean(params.serverId);

  let source: 'anikoto' | 'megaplay' | 'animeheaven' = 'megaplay';
  let serverName = '';

  if (!provRaw || provRaw === 'megaplay') {
    source = 'megaplay';
  } else if (provRaw.startsWith('animeheaven:')) {
    source = 'animeheaven';
    serverName = provRaw.split(':').slice(1).join(':');
  } else if (provRaw.startsWith('anikoto:')) {
    source = 'anikoto';
    serverName = provRaw.split(':').slice(1).join(':');
  } else {
    source = 'anikoto';
    serverName = provRaw;
  }

  const preferLang = type === 'dub' ? 'english' : 'japanese';
  const formatResolvedHlsUrl = (d: any): string => {
    const rawHls = d.hlsProxyUrl
      ? (d.hlsProxyUrl.startsWith('http')
          ? d.hlsProxyUrl
          : `${getAniVaultBaseUrl()}${d.hlsProxyUrl.startsWith('/') ? '' : '/'}${d.hlsProxyUrl}`)
      : (d.m3u8 || '');
    if (rawHls && (d.playbackMode === 'hls' || d.hlsProxyUrl || d.m3u8) && d.playbackMode !== 'mp4' && d.playbackMode !== 'iframe') {
      return buildLocalHlsProxyUrl(rawHls, d.hlsProxyUrl ? '' : (d.embedUrl || ''), preferLang);
    }
    return d.mp4ProxyUrl || d.streamUrl || d.embedUrl || rawHls;
  };

  const resolveLocalAnikotoStream = async (targetSrvName?: string) => {
    const idPart = `${alId || ''}:${malId || ''}`;
    let list = getCache<AnikotoServer[]>(`anikoto_list:${idPart}:${ep}:${type}`) || [];
    if (list.length === 0) {
      const allLocal = await fetchLocalAnikotoServersFallback(wawTitleCandidates, ep).catch(() => []);
      if (allLocal.length > 0) {
        storeLocalAnikotoServersMap(alId, malId, ep, allLocal);
        list = allLocal.filter((s) => s.type === type);
      }
    }
    if (list.length === 0) return null;

    let candidates = list;
    if (targetSrvName) {
      const targetClean = cleanAnikotoServerName(targetSrvName).toLowerCase();
      const exact = list.filter((s) => cleanAnikotoServerName(s.name).toLowerCase() === targetClean);
      if (exact.length > 0) {
        candidates = exact;
      } else if (isExplicitServerRequest) {
        const fuzzy = list.filter((s) => cleanAnikotoServerName(s.name).toLowerCase().includes(targetClean));
        if (fuzzy.length === 0) return null;
        candidates = fuzzy;
      }
    }

    for (const cand of candidates) {
      const stream = await getAnikotoEmbedUrl(cand.sourceId).catch(() => null);
      if (stream && (stream.m3u8 || stream.embedUrl)) {
        const cleanSrvName = cleanAnikotoServerName(cand.name || stream.serverName);
        return {
          ...streamIdentity,
          streamUrl: stream.m3u8
            ? buildLocalHlsProxyUrl(stream.m3u8, stream.referer || stream.embedUrl, preferLang)
            : stream.embedUrl,
          m3u8: stream.m3u8 || null,
          embedUrl: stream.embedUrl || null,
          downloadUrl: passedDownloadUrl,
          playbackMode: (stream.m3u8 ? 'hls' : 'iframe') as 'hls' | 'iframe',
          serverName: cleanSrvName,
          provider: `anikoto:${cleanSrvName}`,
          subtitles: Array.isArray(stream.subtitles) ? stream.subtitles : [],
          detectedLanguage: preferLang as 'english' | 'japanese',
        };
      }
      if (isExplicitServerRequest) break;
    }
    return null;
  };

  const resolveLocalMegaPlay = async () => {
    const mp = await getMegaPlayStream(malId, alId, ep, type).catch(() => null);
    if (!mp || (!mp.m3u8 && !mp.embedUrl)) return null;
    return {
      ...streamIdentity,
      streamUrl: mp.m3u8
        ? buildLocalHlsProxyUrl(mp.m3u8, mp.referer || mp.embedUrl, preferLang)
        : mp.embedUrl,
      m3u8: mp.m3u8 || null,
      embedUrl: mp.embedUrl || null,
      downloadUrl: passedDownloadUrl,
      playbackMode: (mp.m3u8 ? 'hls' : 'iframe') as 'hls' | 'iframe',
      serverName: 'MegaPlay',
      provider: 'megaplay',
      subtitles: Array.isArray(mp.subtitles) ? mp.subtitles : [],
      detectedLanguage: preferLang as 'english' | 'japanese',
    };
  };

  // Race/run MegaPlay directly when local cache hit or alongside fast Railway attempt
  const srvParam = serverName
    ? `&server=${encodeURIComponent(serverName)}${isExplicitServerRequest ? '&strict=1' : ''}`
    : '';
  const watchRes = await railwayFetchJson<any>(
    `/api/watch?${idParam}&ep=${ep}&type=${type}&source=${source}${srvParam}`,
    { timeoutMs: source === 'megaplay' ? 6000 : 8000 }
  );

  if (watchRes.ok && watchRes.data && verifyUpstreamPayload(watchRes.data, ctxCheck)) {
    const d = watchRes.data;
    const rawCandidate = d.hlsProxyUrl || d.mp4ProxyUrl || d.streamUrl || d.m3u8 || d.embedUrl;
    if (rawCandidate) {
      const streamUrl = formatResolvedHlsUrl(d);
      const dls = extractDownloadsFromObject(d);
      return {
        ...streamIdentity,
        streamUrl,
        m3u8: d.m3u8 || null,
        mp4: d.mp4ProxyUrl || d.mp4 || null,
        embedUrl: d.embedUrl || null,
        downloadUrl: dls[0]?.url || extractSafeHttpUrl(d.downloadUrl) || passedDownloadUrl,
        downloads: dls.length > 0 ? dls : undefined,
        playbackMode: d.playbackMode || (d.hlsProxyUrl || d.m3u8 ? 'hls' : d.mp4ProxyUrl || d.mp4 ? 'mp4' : 'iframe'),
        serverName: sanitizeAnivexaServerLabel(d.server || serverName || source, source),
        provider: source === 'anikoto' && (d.server || serverName) ? `anikoto:${d.server || serverName}` : source,
        availableServers: d.availableServers || [],
        subtitles: Array.isArray(d.subtitles) ? d.subtitles : [],
        intro: d.intro || null,
        outro: d.outro || null,
        detectedLanguage: preferLang,
      };
    }
  }

  // Direct local fallback for the requested provider when Railway fails/times out
  if (source === 'megaplay') {
    const localMp = await resolveLocalMegaPlay();
    if (localMp) return localMp;
  } else if (source === 'anikoto') {
    const localAni = await resolveLocalAnikotoStream(serverName);
    if (localAni) return localAni;
  }

  // Only perform automatic cross-source fallback if this was a generic auto-pick (NOT an explicit server button click!)
  if (!isExplicitServerRequest) {
    // 1. Try alternate primary source on Railway + locally (anikoto <-> megaplay)
    const fallbackSource = source === 'megaplay' ? 'anikoto' : 'megaplay';
    const fbRes = await railwayFetchJson<any>(
      `/api/watch?${idParam}&ep=${ep}&type=${type}&source=${fallbackSource}`,
      { timeoutMs: 6500 }
    );
    if (fbRes.ok && fbRes.data && verifyUpstreamPayload(fbRes.data, ctxCheck)) {
      const d = fbRes.data;
      const rawCandidate = d.hlsProxyUrl || d.mp4ProxyUrl || d.streamUrl || d.m3u8 || d.embedUrl;
      if (rawCandidate) {
        const streamUrl = formatResolvedHlsUrl(d);
        const dls = extractDownloadsFromObject(d);
        return {
          ...streamIdentity,
          streamUrl,
          m3u8: d.m3u8 || null,
          mp4: d.mp4ProxyUrl || d.mp4 || null,
          embedUrl: d.embedUrl || null,
          downloadUrl: dls[0]?.url || extractSafeHttpUrl(d.downloadUrl) || passedDownloadUrl,
          downloads: dls.length > 0 ? dls : undefined,
          playbackMode: d.playbackMode || (d.hlsProxyUrl || d.m3u8 ? 'hls' : d.mp4ProxyUrl || d.mp4 ? 'mp4' : 'iframe'),
          serverName: d.server || fallbackSource,
          provider: fallbackSource === 'anikoto' && d.server ? `anikoto:${d.server}` : fallbackSource,
          availableServers: d.availableServers || [],
          subtitles: Array.isArray(d.subtitles) ? d.subtitles : [],
          intro: d.intro || null,
          outro: d.outro || null,
          detectedLanguage: preferLang,
        };
      }
    }

    if (fallbackSource === 'anikoto') {
      const localAni = await resolveLocalAnikotoStream();
      if (localAni) return localAni;
    } else {
      const localMp = await resolveLocalMegaPlay();
      if (localMp) return localMp;
    }

    // 2. Fallback to ZokoAnime (Railway -> local)
    const zokoFb = await fetchLocalZokoAnimeData(alId, malId, ep, type).catch(() => null);
    if (zokoFb && zokoFb.m3u8) {
      return {
        ...streamIdentity,
        streamUrl: buildLocalHlsProxyUrl(zokoFb.m3u8, zokoFb.embedUrl || 'https://zokoanime.video/', preferLang),
        m3u8: zokoFb.m3u8,
        embedUrl: zokoFb.embedUrl || null,
        downloadUrl: extractSafeHttpUrl(zokoFb.downloadUrl) || passedDownloadUrl,
        playbackMode: 'hls' as const,
        serverName: 'ZokoAnime',
        provider: `zokoanime:${preferLang}`,
        subtitles: Array.isArray(zokoFb.subtitles) ? zokoFb.subtitles : [],
        intro: zokoFb.skip?.intro || null,
        outro: zokoFb.skip?.outro || null,
        detectedLanguage: preferLang,
      };
    }

    // 3. Fallback to WatchAnimeWorld Zephyrix / Abyss for English/Japanese
    const waw = await getWatchAnimeWorldEpisodeSources(wawInput, ep).catch(() => null);
    if (waw?.masterM3u8Url && waw.audioTracks.some((t) => t.lang === preferLang)) {
      return {
        ...streamIdentity,
        streamUrl: buildLocalHlsProxyUrl(waw.masterM3u8Url, 'https://play.zephyrix.org/', preferLang),
        m3u8: waw.masterM3u8Url,
        embedUrl: waw.zephyrixEmbedUrl,
        downloadUrl: passedDownloadUrl,
        playbackMode: 'hls' as const,
        serverName: `Zephyrix (${preferLang.charAt(0).toUpperCase() + preferLang.slice(1)})`,
        provider: `zephyrix:${preferLang}`,
        subtitles: [],
        detectedLanguage: preferLang,
      };
    }
    const abyssFb = waw?.abyssEmbeds.find((a) => a.lang === preferLang);
    if (abyssFb?.embedUrl) {
      return {
        ...streamIdentity,
        streamUrl: abyssFb.embedUrl,
        embedUrl: abyssFb.embedUrl,
        downloadUrl: passedDownloadUrl,
        playbackMode: 'iframe' as const,
        serverName: `Abyss (${abyssFb.name})`,
        provider: `abyss:${preferLang}`,
        subtitles: [],
        detectedLanguage: preferLang,
      };
    }

    // 4. Final backup failover via Anivexa API (only when all primary/local sources failed)
    const avxFallback = await resolveAnivexaFallbackStream({
      anilistId: alId,
      malId,
      title: animeTitle,
      titles: wawTitleCandidates,
      ep,
      preferredLang: preferLang,
    }).catch(() => null);
    if (avxFallback && avxFallback.streamUrl) {
      return { ...streamIdentity, ...avxFallback };
    }
  }

  return {
    unavailable: true,
    error: watchRes.error || `${sanitizeAnivexaServerLabel(serverName || source, source)} (${type === 'dub' ? 'English Dub' : 'Sub'}) failed to resolve a stream for Episode ${ep}.`,
  };
}
