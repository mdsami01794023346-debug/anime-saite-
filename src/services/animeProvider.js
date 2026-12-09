import { COMPREHENSIVE_ANIME_CATALOG } from '../data/animeDatabase';
import { getCustomAnimes } from '../lib/firebaseSync';
import { sanitizePosterUrl, sanitizeBannerUrl } from '../lib/api';

/**
 * Unified API Adapter Layer (`services/animeProvider.js`)
 *
 * Standardized Internal Schema:
 * {
 *   id: string,
 *   title: string,
 *   poster: string,
 *   banner?: string,
 *   type: 'movie' | 'series',
 *   network: 'disney-hotstar' | 'crunchyroll' | 'disney-channel' | 'hungama',
 *   language: string,
 *   episodes: [{ number: number, title: string, streamUrl: string, server: string, playbackType?: 'hls' | 'mp4' | 'iframe', language?: string }]
 * }
 */

export const NETWORKS = [
  {
    id: 'disney-hotstar',
    slug: 'disney-hotstar',
    name: 'Disney+ Hotstar',
    shortName: 'Disney+ hotstar',
    tagline: 'Exclusive anime streams, dark thrillers, and blockbuster theatrical films',
    accentColor: '#1f80e0',
    gradientFrom: '#04123b',
    gradientTo: '#09246b',
  },
  {
    id: 'crunchyroll',
    slug: 'crunchyroll',
    name: 'Crunchyroll',
    shortName: 'crunchyroll',
    tagline: 'Simulcasts, shounen hits, seasonal drops, and fan favorites',
    accentColor: '#F47521',
    gradientFrom: '#3d1904',
    gradientTo: '#1c0c04',
  },
  {
    id: 'disney-channel',
    slug: 'disney-channel',
    name: 'Disney Channel',
    shortName: 'Disney CHANNEL',
    tagline: 'Animated classics, family adventures, and Studio Ghibli wonders',
    accentColor: '#00A8E8',
    gradientFrom: '#03324d',
    gradientTo: '#051e30',
  },
  {
    id: 'hungama',
    slug: 'hungama',
    name: 'Hungama',
    shortName: 'hungama',
    tagline: 'Hindi dubbed legends, nostalgic action series, and all-time favorites',
    accentColor: '#FFB800',
    gradientFrom: '#3b2402',
    gradientTo: '#1e1202',
  },
  {
    id: 'netflix',
    slug: 'netflix',
    name: 'Netflix',
    shortName: 'NETFLIX',
    tagline: 'Original anime series, cyberpunk thrillers, and exclusive global premieres',
    accentColor: '#E50914',
    gradientFrom: '#3b0408',
    gradientTo: '#140204',
  },
  {
    id: 'prime-video',
    slug: 'prime-video',
    name: 'Prime Video',
    shortName: 'prime video',
    tagline: 'Acclaimed anime films, action sagas, and cult theatrical gems',
    accentColor: '#00A8E1',
    gradientFrom: '#04273b',
    gradientTo: '#071426',
  },
  {
    id: 'cartoon-network',
    slug: 'cartoon-network',
    name: 'Cartoon Network',
    shortName: 'CN',
    tagline: 'Iconic action cartoons, Dragon Ball battles, and classic TV favorites',
    accentColor: '#ffffff',
    gradientFrom: '#1f1f24',
    gradientTo: '#09090d',
  },
  {
    id: 'sony-yay',
    slug: 'sony-yay',
    name: 'Sony YAY!',
    shortName: 'Sony YAY!',
    tagline: 'Hindi & regional anime hits, Ninja adventures, and weekend marathons',
    accentColor: '#A855F7',
    gradientFrom: '#2d0b4f',
    gradientTo: '#130524',
  },
];

const NETWORK_ALIAS_MAP = {
  'disney-hotstar': 'disney-hotstar',
  'disney+ hotstar': 'disney-hotstar',
  'disney plus hotstar': 'disney-hotstar',
  hotstar: 'disney-hotstar',
  disneyplus: 'disney-hotstar',
  'disney+': 'disney-hotstar',
  crunchyroll: 'crunchyroll',
  cr: 'crunchyroll',
  funimation: 'crunchyroll',
  'disney-channel': 'disney-channel',
  'disney channel': 'disney-channel',
  disneychannel: 'disney-channel',
  'disney xd': 'disney-channel',
  disneyxd: 'disney-channel',
  cartoon: 'cartoon-network',
  cartoons: 'cartoon-network',
  'cartoon-network': 'cartoon-network',
  'cartoon network': 'cartoon-network',
  cartoonnetwork: 'cartoon-network',
  cn: 'cartoon-network',
  toonami: 'cartoon-network',
  hungama: 'hungama',
  'hungama tv': 'hungama',
  hungamatv: 'hungama',
  netflix: 'netflix',
  nf: 'netflix',
  'prime-video': 'prime-video',
  'prime video': 'prime-video',
  primevideo: 'prime-video',
  amazon: 'prime-video',
  'amazon prime': 'prime-video',
  'amazon prime video': 'prime-video',
  'sony-yay': 'sony-yay',
  'sony yay': 'sony-yay',
  'sony yay!': 'sony-yay',
  sonyyay: 'sony-yay',
  animax: 'sony-yay',
};

const NETWORK_KEYWORDS = {
  netflix: [
    'cyberpunk', 'edgerunners', 'castlevania', 'devilman', 'baki', 'kengan ashura',
    'seven deadly sins', 'nanatsu no taizai', 'beastars', 'pluto', 'delicious in dungeon',
    'dungeon meshi', 'sakamoto days', 'ranma', 'violet evergarden', 'great pretender',
    'komi can\'t communicate', 'blue box', 'dorohedoro', 'blue period', 'carole & tuesday',
    'aggregator', 'aggretsuko', 'neon genesis evangelion', 'a silent voice', 'bubble',
    'scott pilgrim', 'arcane', 'record of ragnarok', 'kakegurui', 'spriggan',
  ],
  'prime-video': [
    'chainsaw man', 'vinland saga', 'dororo', 'made in abyss', 'banana fish', 'look back',
    'wotakoi', 'kabaneri', 're:creators', 'psycho-pass', 'ghost in the shell', 'akira',
    'rebuild of evangelion', 'evangelion', 'blade of the immortal', 'inuyashiki',
    'grand blue', 'hello world', 'weathering with you', 'your name', 'suzume',
    'i want to eat your pancreas', 'jujutsu kaisen 0', 'the boy and the heron',
  ],
  'cartoon-network': [
    'dragon ball', 'dragon ball z', 'dragon ball super', 'broly', 'ben 10', 'teen titans',
    'adventure time', 'regular show', 'gumball', 'samurai jack', 'powerpuff girls', 'dexter',
    'johnny bravo', 'courage', 'scooby-doo', 'generator rex', 'transformers',
    'pokemon', 'pokémon', 'beyblade', 'bakugan', 'inazuma eleven', 'yu-gi-oh',
    'naruto', 'one piece', 'we bare bears', 'the loud house',
  ],
  'sony-yay': [
    'naruto', 'shippuden', 'boruto', 'shin-chan', 'shinchan', 'ninja hattori', 'kochikame',
    'perman', 'kiteretsu', 'jujutsu kaisen', 'demon slayer', 'one-punch man', 'one punch man',
    'my hero academia', 'haikyu', 'black clover', 'fairy tail', 'mob psycho', 'dr. stone',
  ],
  hungama: [
    'shin-chan', 'shinchan', 'crayon shin', 'doraemon', 'stand by me',
    'ninja hattori', 'perman', 'kiteretsu', 'kochikame', 'lucky man', 'ultra b',
    'beyblade', 'pokemon', 'pokémon', 'digimon', 'inazuma eleven', 'chhota bheem',
    'motu patlu', 'roll no 21', 'oggy', 'dragon ball z', 'dragon ball super',
    'dragon ball', 'broly', 'naruto', 'shippuden', 'boruto', 'one-punch man',
    'one punch man', 'death note', 'cowboy bebop', 'steins;gate', 'tokyo ghoul',
    'dr. stone', 'dr stone',
  ],
  'disney-channel': [
    'phineas and ferb', 'gravity falls', 'kim possible', 'ducktales', 'owl house',
    'amphibia', 'star vs', 'randy cunningham', 'kick buttowski', 'kid vs kat',
    'avatar: the last airbender', 'avatar the last airbender',
    'legend of korra', 'big hero 6', 'spirited away', 'howl\'s moving castle',
    'howls moving castle', 'princess mononoke', 'my neighbor totoro', 'ponyo',
    'kiki\'s delivery service', 'castle in the sky', 'nausicaa', 'konosuba',
    'your lie in april', 'bocchi the rock', 'horimiya', 'k-on', 'cardcaptor sakura',
    'kaguya-sama',
  ],
  'disney-hotstar': [
    'bleach', 'thousand-year blood war', 'tokyo revengers', 'summer time rendering',
    'heavenly delusion', 'undead unluck', 'sand land', 'go! go! loser ranger',
    'code geass', 'mission: yozakura', 'ishura', 'black rock shooter',
    'star wars visions', 'marvel', 'parasyte', 'erased', 'monster', 'another',
    'overlord', 'your name', 'suzume', 'weathering with you', 'a silent voice',
    'i want to eat your pancreas', '5 centimeters per second', 'the garden of words',
    'the boy and the heron',
  ],
  crunchyroll: [
    'solo leveling', 'jujutsu kaisen', 'demon slayer', 'kimetsu no yaiba',
    'mugen train', 'attack on titan', 'frieren', 'kaiju no. 8', 'kaiju no 8',
    'dandadan', 'dan da dan', 'blue lock', 'bluelock', 'chainsaw man',
    'reze arc', 'one piece', 'spy x family', 'wind breaker', 'black clover',
    'vinland saga', 'hunter x hunter', 'fullmetal alchemist', 'haikyu',
    'my hero academia', 'mob psycho', 'hell\'s paradise', 'hells paradise',
    'oshi no ko', 'apothecary diaries', 'shangri-la frontier', 're:zero',
    'sword art online', 'that time i got reincarnated as a slime', 'mashle',
    'mushoku tensei', 'black torch', 'heaven official', 'kuroko',
    'gantz', 'arifureta', 'thunder 3',
  ],
};

function stableHash(input) {
  const str = String(input || '');
  let h = 0;
  for (let i = 0; i < str.length; i += 1) {
    h = (h * 31 + str.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

/**
 * Resolve any network slug/alias into a canonical network ID.
 */
export function resolveNetworkId(rawNetwork) {
  if (!rawNetwork) return null;
  const key = String(rawNetwork).trim().toLowerCase();
  if (NETWORK_ALIAS_MAP[key]) return NETWORK_ALIAS_MAP[key];
  const slug = key.replace(/[^a-z0-9+]+/g, '-').replace(/^-+|-+$/g, '');
  if (NETWORK_ALIAS_MAP[slug]) return NETWORK_ALIAS_MAP[slug];
  if (slug.includes('hotstar')) return 'disney-hotstar';
  if (slug.includes('crunchy')) return 'crunchyroll';
  if (slug.includes('disney') && slug.includes('channel')) return 'disney-channel';
  if (slug.includes('hungama')) return 'hungama';
  if (slug.includes('netflix')) return 'netflix';
  if (slug.includes('prime') || slug.includes('amazon')) return 'prime-video';
  if (slug.includes('cartoon-network') || slug === 'cn') return 'cartoon-network';
  if (slug.includes('sony') || slug.includes('yay')) return 'sony-yay';
  return null;
}

export function getNetworks() {
  return NETWORKS;
}

export function getNetworkById(networkId) {
  const resolved = resolveNetworkId(networkId) || 'crunchyroll';
  return NETWORKS.find((n) => n.id === resolved) || NETWORKS[1];
}

/**
 * Infer normalized media type ('movie' | 'series') from any API response.
 */
export function normalizeMediaType(raw) {
  if (!raw) return 'series';
  const rawType = String(raw.type || raw.format || raw.mediaType || '').trim().toLowerCase();
  if (rawType === 'movie' || rawType === 'film' || rawType === 'theatrical') {
    return 'movie';
  }
  if (raw.categories && (raw.categories.movies === true || raw.categories.movie === true)) {
    return 'movie';
  }
  const genres = Array.isArray(raw.genres)
    ? raw.genres.map((g) => String(g).toLowerCase())
    : typeof raw.genres === 'string'
    ? raw.genres.toLowerCase().split(/[,/|;]+/).map((s) => s.trim())
    : [];
  if (genres.some((g) => g === 'movie' || g === 'film')) {
    return 'movie';
  }
  return 'series';
}

/**
 * Automatic Network-Detection Helper
 * Maps shows to Disney+ Hotstar, Crunchyroll, Disney Channel, or Hungama using
 * explicit metadata, tags, studio/franchise keywords, and graceful deterministic fallback.
 */
export function detectNetwork(rawShow) {
  if (!rawShow || typeof rawShow !== 'object') return 'crunchyroll';

  // 1. Check explicit network / platform / streaming tags
  const explicitCandidates = [
    rawShow.network,
    rawShow.platform,
    rawShow.channel,
    rawShow.streamingOn,
    ...(Array.isArray(rawShow.networks) ? rawShow.networks : []),
    ...(Array.isArray(rawShow.tags) ? rawShow.tags : []),
  ];
  for (const cand of explicitCandidates) {
    const resolved = resolveNetworkId(cand);
    if (resolved) return resolved;
  }

  // 2. Check categories object
  if (rawShow.categories && typeof rawShow.categories === 'object') {
    for (const [k, v] of Object.entries(rawShow.categories)) {
      if (v === true) {
        const resolved = resolveNetworkId(k);
        if (resolved) return resolved;
      }
    }
    if (rawShow.categories.cartoon || rawShow.categories.cartoons || rawShow.categories['just-in-cartoons']) {
      return 'disney-channel';
    }
  }

  // 3. Keyword matching across title, alt titles, studio, genres, description
  const haystack = [
    rawShow.title,
    rawShow.titleEnglish,
    rawShow.titles?.english,
    rawShow.titles?.romaji,
    rawShow.name,
    rawShow.studio,
    Array.isArray(rawShow.studios) ? rawShow.studios.map((s) => s?.name || s).join(' ') : '',
    Array.isArray(rawShow.genres) ? rawShow.genres.join(' ') : rawShow.genres,
    rawShow.isCartoon ? 'cartoon' : '',
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  for (const netId of [
    'netflix',
    'prime-video',
    'cartoon-network',
    'sony-yay',
    'hungama',
    'disney-channel',
    'disney-hotstar',
    'crunchyroll',
  ]) {
    const kws = NETWORK_KEYWORDS[netId] || [];
    if (kws.some((kw) => haystack.includes(kw))) {
      return netId;
    }
  }

  // 4. Studio & Genre heuristics
  const mediaType = normalizeMediaType(rawShow);
  const studioStr = String(rawShow.studio || rawShow.studios?.[0]?.name || '').toLowerCase();
  if (studioStr.includes('ghibli') || studioStr.includes('disney') || studioStr.includes('pixar')) {
    return 'disney-channel';
  }
  if (studioStr.includes('trigger') || studioStr.includes('wit') || studioStr.includes('science saru')) {
    return 'netflix';
  }
  if (studioStr.includes('mappa') || studioStr.includes('khara') || studioStr.includes('kinema')) {
    return 'prime-video';
  }
  if (studioStr.includes('comix wave') || studioStr.includes('kyoto animation') || studioStr.includes('lidenfilms')) {
    return 'disney-hotstar';
  }
  if (haystack.includes('kids') || haystack.includes('family') || haystack.includes('western animation') || haystack.includes('cartoon')) {
    return stableHash(rawShow.title || rawShow.id) % 2 === 0 ? 'cartoon-network' : 'disney-channel';
  }
  if (mediaType === 'movie') {
    const bucket = stableHash(rawShow.title || rawShow.id) % 4;
    if (bucket === 0) return 'disney-hotstar';
    if (bucket === 1) return 'prime-video';
    if (bucket === 2) return 'netflix';
    return 'crunchyroll';
  }
  if (rawShow.hindiAvailable === true || String(rawShow.language || '').toLowerCase().includes('hindi')) {
    const bucket = stableHash(rawShow.title || rawShow.id) % 4;
    if (bucket === 0) return 'hungama';
    if (bucket === 1) return 'sony-yay';
    if (bucket === 2) return 'crunchyroll';
    return 'disney-hotstar';
  }

  // 5. Graceful fallback so every unknown show from any future API distributes cleanly across networks
  const genresStr = Array.isArray(rawShow.genres) ? rawShow.genres.join(' ').toLowerCase() : String(rawShow.genres || '').toLowerCase();
  if (genresStr.includes('slice of life') || genresStr.includes('music')) {
    return 'disney-channel';
  }
  if (genresStr.includes('sci-fi') || genresStr.includes('mecha') || genresStr.includes('cyberpunk')) {
    return 'netflix';
  }
  if (genresStr.includes('thriller') || genresStr.includes('mystery') || genresStr.includes('psychological')) {
    return stableHash(rawShow.title || rawShow.id) % 2 === 0 ? 'disney-hotstar' : 'prime-video';
  }
  return 'crunchyroll';
}

/**
 * Determine secondary affiliated networks for richer cross-network discovery while keeping
 * a single strict primary `show.network` string.
 */
function detectAffiliatedNetworks(rawShow, primaryNetwork) {
  const set = new Set([primaryNetwork]);
  const haystack = [
    rawShow?.title,
    rawShow?.titleEnglish,
    rawShow?.titles?.english,
    rawShow?.studio,
    Array.isArray(rawShow?.genres) ? rawShow.genres.join(' ') : rawShow?.genres,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (Array.isArray(rawShow?.networks)) {
    for (const n of rawShow.networks) {
      const r = resolveNetworkId(n);
      if (r) set.add(r);
    }
  }

  for (const netId of Object.keys(NETWORK_KEYWORDS)) {
    if (netId !== primaryNetwork && NETWORK_KEYWORDS[netId].some((kw) => haystack.includes(kw))) {
      set.add(netId);
    }
  }

  if (rawShow?.hindiAvailable || String(rawShow?.language || '').toLowerCase().includes('hindi')) {
    const bucket = stableHash(haystack || rawShow?.id) % 3;
    if (bucket === 0) set.add('hungama');
    if (bucket === 1) set.add('sony-yay');
  }
  if (normalizeMediaType(rawShow) === 'movie') {
    if (primaryNetwork === 'disney-hotstar' && (haystack.includes('jujutsu') || haystack.includes('demon slayer') || haystack.includes('one piece'))) {
      set.add('crunchyroll');
    }
    if (primaryNetwork === 'prime-video' && (haystack.includes('your name') || haystack.includes('suzume') || haystack.includes('weathering'))) {
      set.add('netflix');
    }
    if (primaryNetwork === 'disney-channel' && (haystack.includes('ghibli') || haystack.includes('spirited away') || haystack.includes('howl'))) {
      set.add('netflix');
    }
  }
  return Array.from(set);
}

const PRIMARY_ANIVAULT_URL =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_ANIVAULT_API_URL) ||
  'https://anivault-api-production-00a3056a.up.railway.app';
const BACKUP_ANIVAULT_URL =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_ANIVAULT_BACKUP_URL) ||
  'https://anivaulanime.vercel.app';
const ANIVEXA_BACKUP_URL =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_ANIVEXA_API_URL) ||
  'https://anivexaapi2endbekap.vercel.app';

const ANIVEXA_BLOCKED_PROVIDERS = new Set([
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

export function isPlaceholderServerLabel(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return true;
  return /^(?:anivexa(?:\s+api)?\s+unknown|api\s+unknown|unknown(?:\s+(?:server|api|source|provider))?|undefined|null|none|n\/a)$/i.test(s);
}

export function sanitizeServerLabel(rawOrObj, fallback = 'Server') {
  const obj = rawOrObj && typeof rawOrObj === 'object' ? rawOrObj : { name: rawOrObj };
  const candidates = [
    obj.name,
    obj.serverName,
    obj.server,
    obj.label,
    obj.provider,
    obj.source,
    obj.sourceApiName,
  ];
  for (const cand of candidates) {
    if (typeof cand !== 'string') continue;
    const stripped = cand
      .replace(/anivexa\s*api\s*unknown/gi, '')
      .replace(/\bunknown\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (stripped && !isPlaceholderServerLabel(stripped)) {
      if (/^anivexa:/i.test(stripped)) {
        const tok = stripped.split(':')[1] || '';
        const cleanTok = formatProviderToken(tok);
        if (cleanTok) return cleanTok;
      }
      return stripped;
    }
  }
  const token = formatProviderToken(obj.provider || obj.source || obj.railwaySource || '');
  if (token) return token;
  if (fallback && !isPlaceholderServerLabel(fallback)) return fallback;
  return '';
}

function formatProviderToken(rawTok) {
  const clean = String(rawTok || '').trim().replace(/^ext:[^:]+:/i, '').replace(/^anivexa:/i, '').split(':')[0];
  if (!clean || isPlaceholderServerLabel(clean)) return '';
  const low = clean.toLowerCase();
  if (low === 'reanime') return 'ReAnime';
  if (low === 'animesalt') return 'AnimeSalt';
  if (low === 'kaa' || low === 'kickassanime') return 'KAA Stream';
  if (low === 'mmani') return 'MMani HD';
  if (low === 'animegg') return 'AnimeGG';
  if (low === 'animedunya') return 'AnimeDunya';
  if (low === 'megaplay') return 'MegaPlay';
  if (low === 'zokoanime') return 'ZokoAnime';
  if (low === 'desidub') return 'DesiDub';
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function toSafeHttpUrl(val) {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/api/')) {
    if (trimmed.includes('/api/anivault/proxy/') && !trimmed.includes('url=')) return '';
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {}
  return '';
}

function isBrokenUpstreamServerOrUrl(url, name = '', provider = '') {
  const lowUrl = String(url || '').trim().toLowerCase();
  const lowName = String(name || '').trim().toLowerCase();
  const lowProv = String(provider || '').trim().toLowerCase();
  if (
    lowUrl.includes('error=224003') ||
    lowUrl.includes('gdmirror') ||
    lowUrl.includes('gd_mirror') ||
    lowUrl.includes('gd-mirror') ||
    lowUrl.includes('drive.google') ||
    lowUrl.includes('docs.google') ||
    lowUrl.includes('cloudy') ||
    lowUrl.includes('upns') ||
    lowUrl.includes('anikoto') ||
    lowUrl.includes('animeheaven') ||
    (lowUrl.includes('/api/anivault/proxy/') && !lowUrl.includes('url='))
  ) {
    return true;
  }
  const combined = `${lowName} ${lowProv}`;
  if (/\b(anihq|aniwaves|anizone|pahenime|animenosub|animeonsen|anipm|anikoto|animeheaven|gdmirror|gd_mirror|gd-mirror|upns|cloudy)\b/i.test(combined)) {
    return true;
  }
  return false;
}

function titlesMatchStrictly(expectedTitle, actualTitle) {
  if (!expectedTitle || !actualTitle) return true;
  const norm = (s) =>
    String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const a = norm(expectedTitle);
  const b = norm(actualTitle);
  if (!a && !b) {
    const rawA = String(expectedTitle).trim().toLowerCase();
    const rawB = String(actualTitle).trim().toLowerCase();
    return rawA === rawB || rawA.includes(rawB) || rawB.includes(rawA);
  }
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length < 3 || b.length < 3) return a === b;
  if (a.includes(b) || b.includes(a)) return true;
  const stopWords = new Set(['the', 'and', 'no', 'wa', 'ni', 'to', 'of', 'in', 'season', 'part', 'dub', 'sub']);
  const aWords = a.split(' ').filter((w) => w.length >= 2 && !stopWords.has(w));
  const bWords = b.split(' ').filter((w) => w.length >= 2 && !stopWords.has(w));
  if (aWords.length === 0 || bWords.length === 0) return false;
  const bSet = new Set(bWords);
  const overlap = aWords.filter((w) => bSet.has(w)).length;
  return overlap > 0;
}

function matchesRequestedAnimeAndEp({ anilistId, malId, title, ep, payload }) {
  if (!payload || typeof payload !== 'object') return false;
  const pEp = payload.episode ?? payload.ep;
  if (pEp !== undefined && pEp !== null && pEp !== '') {
    const numEp = Number(pEp);
    if (Number.isFinite(numEp) && numEp > 0 && numEp !== ep) return false;
  }
  const pAl = payload.anilistId ?? payload.al_id;
  if (anilistId && pAl && Number(pAl) > 0 && Number(pAl) !== Number(anilistId)) return false;
  const pMal = payload.malId ?? payload.mal_id;
  if (malId && pMal && Number(pMal) > 0 && Number(pMal) !== Number(malId)) return false;
  const pTitle = payload.title || payload.animeTitle;
  if (title && typeof pTitle === 'string' && !titlesMatchStrictly(title, pTitle)) return false;
  return true;
}

function collectDownloadEntries(rawPayload, fallbackLabel = 'Download') {
  const results = [];
  const seen = new Set();
  const pushDl = (label, rawUrl, quality, serverName) => {
    const url = toSafeHttpUrl(rawUrl);
    if (!url || seen.has(url.toLowerCase())) return;
    seen.add(url.toLowerCase());
    results.push({
      label: String(label || fallbackLabel || 'Download').trim() || 'Download',
      url,
      quality: quality ? String(quality) : undefined,
      serverName: serverName ? String(serverName) : undefined,
    });
  };

  const walkDl = (node, keyHint = '', parentName = '', depth = 0) => {
    if (!node || depth > 6) return;
    if (typeof node === 'string') {
      if (keyHint.toLowerCase().includes('download') || keyHint.toLowerCase().includes('link')) {
        pushDl(parentName || fallbackLabel, node, undefined, parentName);
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walkDl(item, keyHint, parentName, depth + 1);
      return;
    }
    if (typeof node !== 'object') return;

    const curName = node.serverName || node.name || node.server || parentName;
    if (typeof node.downloadUrl === 'string') pushDl(node.downloadLabel || node.label || curName || fallbackLabel, node.downloadUrl, node.quality, curName);
    if (typeof node.download_url === 'string') pushDl(node.downloadLabel || node.label || curName || fallbackLabel, node.download_url, node.quality, curName);
    if (typeof node.download === 'string') pushDl(node.label || curName || fallbackLabel, node.download, node.quality, curName);
    if (typeof node.url === 'string' && keyHint.toLowerCase().includes('download')) {
      pushDl(node.label || node.quality || curName || fallbackLabel, node.url, node.quality, curName);
    }

    for (const [k, v] of Object.entries(node)) {
      const kLow = k.toLowerCase();
      if (kLow === 'download' || kLow === 'downloads' || kLow === 'downloadlinks' || kLow === 'links') {
        walkDl(v, 'download', curName, depth + 1);
      } else if (v && typeof v === 'object' && depth < 3) {
        walkDl(v, keyHint, curName, depth + 1);
      }
    }
  };

  walkDl(rawPayload);
  return results;
}

const REGIONAL_MULTI_AUDIO_RE = /\b(tamil|tam|telugu|tel|kannada|kan|malayalam|mal|bengali|ben|marathi|mar|multi-audio|multiaudio)\b/i;

/**
 * Recursively collect EVERY server, dub option, embed server, and download link from nested API responses
 * without slicing or dropping valid entries, deduplicating only true exact duplicates.
 */
export function extractNormalizedServers(payload, options = {}) {
  const defaultType = options.type === 'sub' ? 'sub' : 'dub';
  const collected = [];
  const allDownloads = collectDownloadEntries(payload);
  const seenExactKeys = new Set();

  const classifyEntry = (raw, hintCategory) => {
    const cleanedName = sanitizeServerLabel(raw, '');
    const rawLang = String(raw.lang || raw.language || '').trim().toLowerCase();
    const rawCat = String(raw.category || hintCategory || '').trim().toLowerCase();
    const rawType = String(raw.type || '').trim().toLowerCase();
    const rawProvCheck = String(raw.provider || raw.railwaySource || raw.source || '').trim();
    const combined = `${cleanedName} ${rawLang} ${rawCat} ${rawType} ${rawProvCheck}`;

    if (REGIONAL_MULTI_AUDIO_RE.test(combined)) {
      return null;
    }

    const embedUrl = toSafeHttpUrl(raw.embedUrl || raw.embed_url || (rawCat === 'embed' ? raw.url : ''));
    const hlsOrDirect = toSafeHttpUrl(raw.hlsProxyUrl || raw.streamUrl || raw.m3u8 || raw.mp4ProxyUrl || raw.mp4 || raw.url);
    const streamUrl = hlsOrDirect || embedUrl || '';

    if (isBrokenUpstreamServerOrUrl(streamUrl, cleanedName, rawProvCheck)) {
      return null;
    }

    const hasResolvableBackendId = Boolean(
      raw.isAv ||
      (!isPlaceholderServerLabel(raw.provider) && raw.provider) ||
      (!isPlaceholderServerLabel(raw.railwaySource) && raw.railwaySource)
    );
    if (!streamUrl && !hasResolvableBackendId) {
      return null;
    }

    const explicitPlayback = String(raw.playbackType || raw.playbackMode || '').trim().toLowerCase();
    const playbackType =
      rawCat === 'embed' ||
      rawCat === 'embeds' ||
      rawCat === 'iframe' ||
      cleanedName.toLowerCase().includes('babastream') ||
      explicitPlayback === 'iframe'
        ? 'iframe'
        : explicitPlayback === 'mp4'
        ? 'mp4'
        : explicitPlayback === 'hls'
        ? 'hls'
        : !raw.m3u8 && !raw.hlsProxyUrl && !raw.mp4 && !raw.mp4ProxyUrl && !raw.streamUrl && Boolean(embedUrl)
        ? 'iframe'
        : hlsOrDirect && hlsOrDirect.toLowerCase().includes('.mp4')
        ? 'mp4'
        : 'hls';

    let category = 'englishDub';
    let lang = 'english';
    let type = 'dub';

    if (rawCat === 'embed' || rawCat === 'embeds' || rawCat === 'iframe' || cleanedName.toLowerCase().includes('babastream')) {
      category = 'embed';
      lang = rawLang.includes('hin') || cleanedName.toLowerCase().includes('hindi')
        ? 'hindi'
        : /\b(korean|kor|ko)\b/i.test(rawLang) || /\b(korean|kor)\b/i.test(cleanedName)
        ? 'korean'
        : rawLang.includes('jp') || rawType === 'sub'
        ? 'japanese'
        : 'english';
      type = lang === 'japanese' ? 'sub' : 'dub';
    } else if (
      rawCat === 'hindidub' ||
      rawCat === 'hindi' ||
      rawCat === 'desidub' ||
      /\b(hindi|hin|hi|desidub)\b/i.test(rawLang) ||
      /\bhindi\b/i.test(cleanedName) ||
      rawProvCheck.toLowerCase().includes('desidub')
    ) {
      category = 'hindiDub';
      lang = 'hindi';
      type = 'dub';
    } else if (
      rawCat === 'koreandub' ||
      rawCat === 'korean' ||
      rawCat === 'kor' ||
      /\b(korean|kor|ko)\b/i.test(rawLang) ||
      /\b(korean|kor)\b/i.test(cleanedName)
    ) {
      category = 'koreanDub';
      lang = 'korean';
      type = 'dub';
    } else if (
      rawCat === 'sub' ||
      /\b(japanese|jpn|ja|jp|sub)\b/i.test(rawLang) ||
      rawType === 'sub'
    ) {
      category = 'sub';
      lang = 'japanese';
      type = 'sub';
    } else if (
      rawCat === 'englishdub' ||
      rawCat === 'engdub' ||
      rawCat === 'dub' ||
      /\b(english|eng|en)\b/i.test(rawLang) ||
      rawType === 'dub'
    ) {
      category = 'englishDub';
      lang = 'english';
      type = 'dub';
    } else if (defaultType === 'sub') {
      category = 'sub';
      lang = 'japanese';
      type = 'sub';
    }

    const displayName =
      cleanedName ||
      (category === 'embed'
        ? 'Embed Server'
        : category === 'hindiDub'
        ? 'Hindi Stream'
        : category === 'koreanDub'
        ? 'Korean Stream'
        : 'Stream Server');
    if (isPlaceholderServerLabel(displayName)) {
      return null;
    }

    const dls = collectDownloadEntries(raw, displayName || 'Download');
    const primaryDownload = dls[0]?.url || toSafeHttpUrl(raw.downloadUrl || raw.download_url || raw.download) || null;
    const provider = !isPlaceholderServerLabel(rawProvCheck) ? rawProvCheck : displayName;
    const id = String(raw.id || `${category}-${displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${collected.length}`);

    return {
      ...raw,
      id,
      name: displayName,
      category,
      lang,
      type,
      provider,
      playbackType,
      streamUrl,
      embedUrl: embedUrl || (playbackType === 'iframe' ? streamUrl : null),
      downloadUrl: primaryDownload,
      downloads: dls.length > 0 ? dls : primaryDownload ? [{ label: 'Download', url: primaryDownload }] : [],
      status: raw.status || 'ready',
    };
  };

  const pushUnique = (item) => {
    if (!item || !item.name || isPlaceholderServerLabel(item.name)) return;
    const dedupKey = [
      item.category,
      item.playbackType,
      item.name.trim().toLowerCase(),
      item.provider.trim().toLowerCase(),
      String(item.streamUrl || item.embedUrl || '').trim().toLowerCase(),
    ].join('::');

    if (seenExactKeys.has(dedupKey)) return;
    seenExactKeys.add(dedupKey);
    collected.push(item);
  };

  const walk = (node, hintCategory = '', depth = 0) => {
    if (!node || depth > 7) return;
    if (Array.isArray(node)) {
      for (const item of node) {
        if (typeof item === 'string') {
          const safeUrl = toSafeHttpUrl(item);
          if (safeUrl) {
            pushUnique(classifyEntry({ name: hintCategory === 'embed' ? 'Embed Server' : 'Stream Server', url: safeUrl }, hintCategory));
          } else if (item.trim() && !isPlaceholderServerLabel(item.trim())) {
            pushUnique(classifyEntry({ name: item.trim() }, hintCategory));
          }
        } else {
          walk(item, hintCategory, depth + 1);
        }
      }
      return;
    }
    if (typeof node !== 'object') return;

    const looksLikeServer =
      typeof node.name === 'string' ||
      typeof node.serverName === 'string' ||
      typeof node.server === 'string' ||
      typeof node.sourceId === 'string' ||
      typeof node.streamUrl === 'string' ||
      typeof node.hlsProxyUrl === 'string' ||
      typeof node.m3u8 === 'string' ||
      typeof node.embedUrl === 'string';

    if (looksLikeServer) {
      pushUnique(classifyEntry(node, hintCategory));
    }

    for (const [k, v] of Object.entries(node)) {
      if (!v || typeof v !== 'object') continue;
      const kLow = k.toLowerCase();
      if (/^(sub|japanese|jpn)$/i.test(kLow)) walk(v, 'sub', depth + 1);
      else if (/^(englishdub|engdub|english|dub)$/i.test(kLow)) walk(v, 'englishDub', depth + 1);
      else if (/^(hindidub|hindi|hin|desidub)$/i.test(kLow)) walk(v, 'hindiDub', depth + 1);
      else if (/^(koreandub|korean|kor|ko)$/i.test(kLow)) walk(v, 'koreanDub', depth + 1);
      else if (/^(embed|embeds|iframe|iframes)$/i.test(kLow)) walk(v, 'embed', depth + 1);
      else if (/^(hls|servers|sources|streams|availableservers|links|data|categories|results|mirrors|videosources|backupservers)$/i.test(kLow)) {
        walk(v, hintCategory, depth + 1);
      }
    }
  };

  walk(payload);

  const isHindiCapableEntry = (entry) => {
    const combined = `${entry.name || ''} ${entry.provider || ''} ${entry.tag || ''} ${entry.lang || ''} ${entry.railwaySource || ''}`.toLowerCase();
    if (REGIONAL_MULTI_AUDIO_RE.test(combined)) return false;
    if (entry.category === 'hindiDub' || entry.lang === 'hindi') return true;
    if (/\b(hindi|hin|desidub)\b|\(muse\)|\bbabastream\b/i.test(combined)) {
      if (entry.lang === 'japanese' || entry.lang === 'korean' || entry.type === 'sub') return false;
      return true;
    }
    return false;
  };

  const isKoreanCapableEntry = (entry) => {
    const combined = `${entry.name || ''} ${entry.provider || ''} ${entry.tag || ''} ${entry.lang || ''} ${entry.railwaySource || ''}`.toLowerCase();
    if (REGIONAL_MULTI_AUDIO_RE.test(combined)) return false;
    if (entry.category === 'koreanDub' || entry.lang === 'korean') return true;
    if (/\b(korean|kor)\b/i.test(combined)) {
      if (entry.lang === 'japanese' || entry.lang === 'hindi' || entry.type === 'sub') return false;
      return true;
    }
    return false;
  };

  // Scan ALL collected entries for Hindi-capable and Korean-capable servers without losing embedUrl or downloadUrl
  const sub = collected.filter((s) => s.category === 'sub');
  const englishDub = collected.filter((s) => s.category === 'englishDub');
  const hindiDubBase = collected.filter((s) => s.category === 'hindiDub');
  const hindiDub = [...hindiDubBase];
  const hindiSeen = new Set(
    hindiDub.map((h) => `${h.name.trim().toLowerCase()}::${String(h.provider || '').trim().toLowerCase()}::${String(h.embedUrl || h.streamUrl || '').trim().toLowerCase()}`)
  );

  for (const entry of collected) {
    if (entry.category !== 'hindiDub' && isHindiCapableEntry(entry)) {
      const hk = `${entry.name.trim().toLowerCase()}::${String(entry.provider || '').trim().toLowerCase()}::${String(entry.embedUrl || entry.streamUrl || '').trim().toLowerCase()}`;
      if (!hindiSeen.has(hk)) {
        hindiSeen.add(hk);
        hindiDub.push({
          ...entry,
          category: 'hindiDub',
          lang: 'hindi',
          type: 'dub',
        });
      }
    }
  }

  const koreanDubBase = collected.filter((s) => s.category === 'koreanDub');
  const koreanDub = [...koreanDubBase];
  const koreanSeen = new Set(
    koreanDub.map((k) => `${k.name.trim().toLowerCase()}::${String(k.provider || '').trim().toLowerCase()}::${String(k.embedUrl || k.streamUrl || '').trim().toLowerCase()}`)
  );

  for (const entry of collected) {
    if (entry.category !== 'koreanDub' && isKoreanCapableEntry(entry)) {
      const kk = `${entry.name.trim().toLowerCase()}::${String(entry.provider || '').trim().toLowerCase()}::${String(entry.embedUrl || entry.streamUrl || '').trim().toLowerCase()}`;
      if (!koreanSeen.has(kk)) {
        koreanSeen.add(kk);
        koreanDub.push({
          ...entry,
          category: 'koreanDub',
          lang: 'korean',
          type: 'dub',
        });
      }
    }
  }

  const embedRaw = collected.filter((s) => s.category === 'embed' || s.playbackType === 'iframe' || (Boolean(s.embedUrl) && !s.streamUrl));
  const hls = collected.filter((s) => s.category !== 'embed' && s.playbackType !== 'iframe');

  // Re-deduplicate embed bucket without dropping legitimate distinct servers
  const embedUnique = [];
  const embedKeys = new Set();
  for (const eItem of embedRaw) {
    const ek = `${eItem.name.trim().toLowerCase()}::${String(eItem.embedUrl || eItem.streamUrl || '').trim().toLowerCase()}`;
    if (!embedKeys.has(ek)) {
      embedKeys.add(ek);
      embedUnique.push(eItem);
    }
  }

  const availableDubs = [];
  if (sub.length > 0) availableDubs.push('sub');
  if (englishDub.length > 0) availableDubs.push('english');
  if (hindiDub.length > 0) availableDubs.push('hindi');
  if (koreanDub.length > 0) availableDubs.push('korean');

  return {
    all: collected,
    sub,
    englishDub,
    hindiDub,
    koreanDub,
    hls,
    embed: embedUnique,
    downloads: allDownloads,
    hasSub: sub.length > 0,
    hasEnglishDub: englishDub.length > 0,
    hasHindiDub: hindiDub.length > 0,
    hasKoreanDub: koreanDub.length > 0,
    hasEmbed: embedUnique.length > 0,
    availableDubs,
  };
}

/**
 * Accurate multi-signal Hindi Dub availability detector across metadata, tracks, servers, and episodes.
 */
export function detectHindiAvailability(rawShow, extractedServers = null) {
  if (!rawShow || typeof rawShow !== 'object') return Boolean(extractedServers?.hasHindiDub);
  if (rawShow.hindiAvailable === true || rawShow.hasHindiDub === true || rawShow.categories?.['hindi-dubbed'] === true) {
    return true;
  }
  if (extractedServers?.hasHindiDub) return true;
  if (/\bhindi\b/i.test(String(rawShow.language || ''))) return true;

  const tracks = Array.isArray(rawShow.audioTracks) ? rawShow.audioTracks : Array.isArray(rawShow.availableLanguages) ? rawShow.availableLanguages : [];
  if (tracks.some((t) => /\b(hi|hin|hindi)\b/i.test(String(typeof t === 'string' ? t : t?.lang || t?.code || t?.name || '')))) {
    return true;
  }

  if (Array.isArray(rawShow.episodes)) {
    for (const ep of rawShow.episodes) {
      if (ep?.hindiAvailable === true || ep?.hasHindiDub === true) return true;
      if (ep?.videoSources?.hindi_dub?.url || ep?.videoSources?.hindi?.url) return true;
      const epServers = extractNormalizedServers(ep);
      if (epServers.hasHindiDub) return true;
    }
  }

  const rootServers = extractNormalizedServers(rawShow);
  return rootServers.hasHindiDub;
}

/**
 * Normalize an external episode entry preserving ALL servers, dubs, embeds, and download links.
 */
export function normalizeEpisode(rawEp, index = 0, fallbackServer = 'AniVault') {
  if (!rawEp || typeof rawEp !== 'object') {
    const num = index + 1;
    return {
      number: num,
      title: `Episode ${num}`,
      streamUrl: '',
      server: fallbackServer,
      playbackType: 'hls',
      servers: [],
      downloads: [],
    };
  }
  const num = Number(rawEp.number ?? rawEp.episodeNumber ?? rawEp.ep ?? index + 1) || index + 1;
  const extracted = extractNormalizedServers(rawEp);
  const streamUrl = String(
    rawEp.streamUrl ||
      rawEp.hlsProxyUrl ||
      rawEp.m3u8 ||
      rawEp.mp4ProxyUrl ||
      rawEp.mp4 ||
      rawEp.embedUrl ||
      rawEp.url ||
      rawEp.videoSources?.hindi_dub?.url ||
      rawEp.videoSources?.eng_dub?.url ||
      rawEp.videoSources?.sub?.url ||
      extracted.all[0]?.streamUrl ||
      ''
  ).trim();

  let playbackType = rawEp.playbackType || rawEp.playbackMode || '';
  if (!playbackType && streamUrl) {
    const lower = streamUrl.toLowerCase();
    if (lower.includes('.m3u8') || lower.includes('/proxy/hls')) playbackType = 'hls';
    else if (lower.includes('.mp4') || lower.includes('/proxy/video')) playbackType = 'mp4';
    else playbackType = 'iframe';
  }

  const downloads = extracted.downloads;
  const primaryDownload = downloads[0]?.url || toSafeHttpUrl(rawEp.downloadUrl || rawEp.download) || null;

  return {
    ...rawEp,
    number: num,
    episodeNumber: num,
    title: String(rawEp.title || `Episode ${num}`),
    streamUrl,
    server: sanitizeServerLabel(rawEp, extracted.all[0]?.name || fallbackServer) || fallbackServer,
    playbackType: playbackType || 'hls',
    language: rawEp.language ? String(rawEp.language) : undefined,
    subtitles: Array.isArray(rawEp.subtitles) ? rawEp.subtitles : [],
    servers: extracted.all,
    serverCategories: {
      sub: extracted.sub,
      englishDub: extracted.englishDub,
      hindiDub: extracted.hindiDub,
      koreanDub: extracted.koreanDub,
      embed: extracted.embed,
      hls: extracted.hls,
    },
    hindiAvailable: extracted.hasHindiDub || Boolean(rawEp.hindiAvailable || /\bhindi\b/i.test(String(rawEp.language || ''))),
    koreanAvailable: extracted.hasKoreanDub || Boolean(rawEp.koreanAvailable || /\b(korean|kor)\b/i.test(String(rawEp.language || ''))),
    downloadUrl: primaryDownload,
    downloads,
  };
}

function buildLanguageLabel(rawShow) {
  if (rawShow?.language && typeof rawShow.language === 'string' && rawShow.language.trim()) {
    return rawShow.language.trim();
  }
  const parts = [];
  if (rawShow?.subAvailable !== false) parts.push('Sub');
  if (rawShow?.dubAvailable === true) parts.push('English Dub');
  if (detectHindiAvailability(rawShow)) parts.push('Hindi Dub');
  if (rawShow?.koreanAvailable === true) parts.push('Korean Dub');
  return parts.length > 0 ? parts.join(' / ') : 'Sub';
}

/**
 * Standardize any external API show response into the exact internal schema:
 * { id, title, poster, type ('movie' | 'series'), network, language, episodes: [{ number, title, streamUrl, server }] }
 */
export function normalizeShow(rawShow, providerId = 'anivault', providerName = 'AniVault Railway API') {
  if (!rawShow || typeof rawShow !== 'object') return null;

  const id = String(rawShow.id || rawShow.anilistId || rawShow.al_id || rawShow.malId || rawShow.mal_id || '').trim();
  const title = String(
    rawShow.titleEnglish ||
      rawShow.titles?.english ||
      rawShow.title ||
      rawShow.titles?.romaji ||
      rawShow.name ||
      ''
  ).trim();
  if (!id || !title || title === 'Unknown Title' || title.startsWith('Image ')) {
    return null;
  }

  const rawPoster = rawShow.images?.poster || rawShow.poster || rawShow.coverImage?.extraLarge || rawShow.coverImage?.large || rawShow.image || '';
  const rawBanner = rawShow.images?.banner || rawShow.banner || rawShow.bannerImage || rawPoster;
  const poster = sanitizePosterUrl(rawPoster, title, id);
  const banner = sanitizeBannerUrl(rawBanner, poster, title, id);
  const type = normalizeMediaType(rawShow);
  const network = detectNetwork(rawShow);
  const networks = detectAffiliatedNetworks(rawShow, network);
  const language = buildLanguageLabel(rawShow);

  const rawEpisodes = Array.isArray(rawShow.episodes)
    ? rawShow.episodes
    : Array.isArray(rawShow.episodeList)
    ? rawShow.episodeList
    : [];
  const episodes = rawEpisodes.map((ep, idx) => normalizeEpisode(ep, idx, providerName));
  const episodesCount =
    typeof rawShow.episodes === 'number'
      ? rawShow.episodes
      : Number(rawShow.episodesCount || rawShow.episodes_count || episodes.length || (type === 'movie' ? 1 : 12));

  return {
    id,
    title,
    poster,
    banner,
    type,
    format: type === 'movie' ? 'MOVIE' : 'TV',
    network,
    networks,
    language,
    episodes,
    episodesCount,
    rating: rawShow.rating ? String(rawShow.rating) : undefined,
    year: rawShow.year || rawShow.seasonYear || rawShow.season_year,
    season_year: rawShow.season_year || rawShow.seasonYear || rawShow.year,
    genres: Array.isArray(rawShow.genres) ? rawShow.genres : [],
    studio: rawShow.studios?.[0]?.name || rawShow.studio || undefined,
    status: rawShow.status || (type === 'movie' ? 'Completed' : 'Streaming'),
    description: rawShow.description || rawShow.synopsis || '',
    anilistId: rawShow.anilistId || rawShow.al_id,
    al_id: rawShow.al_id || rawShow.anilistId,
    malId: rawShow.malId || rawShow.mal_id,
    mal_id: rawShow.mal_id || rawShow.malId,
    subAvailable: rawShow.subAvailable !== undefined ? Boolean(rawShow.subAvailable) : true,
    dubAvailable: rawShow.dubAvailable !== undefined ? Boolean(rawShow.dubAvailable) : undefined,
    hindiAvailable: detectHindiAvailability({ ...rawShow, episodes }),
    koreanAvailable: Boolean(rawShow.koreanAvailable || /\b(korean|kor)\b/i.test(String(rawShow.language || ''))),
    categories: rawShow.categories || {},
    providerId: rawShow.providerId || providerId,
    providerName: rawShow.providerName || providerName,
    source: rawShow.source || providerId,
  };
}

// =============================================================================
// PLUGGABLE PROVIDER ADAPTERS
// =============================================================================

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) return null;
    return await res.json().catch(() => null);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Default Active Provider: AniVault Railway API Adapter
 * Combines live AniVault endpoints (/api/anivault/*, /api/emnex/*) with custom Firebase DB & curated metadata.
 */
export const aniVaultProviderAdapter = {
  id: 'anivault',
  name: 'AniVault Railway API',
  baseUrl: PRIMARY_ANIVAULT_URL,
  priority: 1,

  async fetchCatalog({ query = '', type = 'ALL', network = '', page = 1, perPage = 50 } = {}) {
    const pool = [];
    let hasMore = false;
    let totalCount = 0;

    // 1. Live AniVault / Emnex feeds
    if (query && query.trim().length >= 2) {
      const [dirSearch, avSearch, emSearch] = await Promise.all([
        fetchJsonWithTimeout(`/api/anivault/directory?q=${encodeURIComponent(query.trim())}&page=${page}&perPage=${perPage}`),
        page === 1 ? fetchJsonWithTimeout(`/api/anivault/search?q=${encodeURIComponent(query.trim())}&limit=30`) : Promise.resolve(null),
        page === 1 ? fetchJsonWithTimeout(`/api/emnex/search?q=${encodeURIComponent(query.trim())}`) : Promise.resolve(null),
      ]);
      if (Array.isArray(dirSearch?.data)) {
        pool.push(...dirSearch.data);
        hasMore = Boolean(dirSearch?.pageInfo?.hasNextPage);
        totalCount = Number(dirSearch?.pageInfo?.total || 0);
      }
      if (Array.isArray(avSearch?.data)) pool.push(...avSearch.data);
      if (Array.isArray(emSearch?.data)) pool.push(...emSearch.data);
    } else if (page > 1) {
      const dirParams = new URLSearchParams({
        page: String(page + 4),
        perPage: String(perPage),
        sort: 'popular',
      });
      if (type === 'MOVIES' || type === 'movie') {
        dirParams.set('type', 'MOVIE');
      }
      const dirPage = await fetchJsonWithTimeout(`/api/anivault/directory?${dirParams.toString()}`);
      if (Array.isArray(dirPage?.data)) {
        pool.push(...dirPage.data);
        hasMore = Boolean(dirPage?.pageInfo?.hasNextPage);
        totalCount = Number(dirPage?.pageInfo?.total || 0);
      }
    } else {
      const [avCat, homeJson, movieGenreJson] = await Promise.all([
        fetchJsonWithTimeout('/api/anivault/catalogue'),
        fetchJsonWithTimeout('/api/emnex/home'),
        fetchJsonWithTimeout('/api/emnex/genre/Movie?page=1'),
      ]);

      if (Array.isArray(avCat?.data?.bulk)) {
        pool.push(...avCat.data.bulk);
        hasMore = true;
      }
      if (Array.isArray(avCat?.data?.seasonal)) pool.push(...avCat.data.seasonal);
      if (Array.isArray(avCat?.data?.trending)) pool.push(...avCat.data.trending);
      if (homeJson?.data) {
        const d = homeJson.data;
        pool.push(
          ...(d.trending || []),
          ...(d.mostPopular || []),
          ...(d.newAdded || []),
          ...(d.completedAnimes || []),
          ...(d.mostFavoriteAnimes || []),
          ...(d.movies || [])
        );
      }
      if (Array.isArray(movieGenreJson?.data)) {
        pool.push(...movieGenreJson.data);
      }
    }

    // 2. Custom Firebase DB shows + Curated catalog enrichment (page 1 only)
    if (page === 1) {
      try {
        const customMap = await getCustomAnimes().catch(() => ({}));
        if (customMap && typeof customMap === 'object') {
          for (const item of Object.values(customMap)) {
            if (item && item.visibility !== 'draft') {
              pool.push(item);
            }
          }
        }
      } catch (_) {}

      pool.push(...COMPREHENSIVE_ANIME_CATALOG);
    }

    // Normalize every record into the unified schema
    const normalizedMap = new Map();
    const seenTitleKeys = new Set();
    for (const raw of pool) {
      const norm = normalizeShow(raw, this.id, this.name);
      if (!norm) continue;
      const idKey = norm.id.toLowerCase();
      const titleKey = norm.title.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (normalizedMap.has(idKey) || (titleKey.length >= 4 && seenTitleKeys.has(titleKey))) {
        continue;
      }
      normalizedMap.set(idKey, norm);
      if (titleKey.length >= 4) seenTitleKeys.add(titleKey);
    }

    let items = Array.from(normalizedMap.values());

    if (network) {
      const targetNet = resolveNetworkId(network);
      if (targetNet) {
        items = items.filter((item) => item.network === targetNet || (Array.isArray(item.networks) && item.networks.includes(targetNet)));
      }
    }

    if (type && type !== 'ALL') {
      const targetType = type === 'MOVIES' || type === 'movie' ? 'movie' : 'series';
      items = items.filter((item) => item.type === targetType);
    }

    if (query && query.trim()) {
      const qLower = query.trim().toLowerCase();
      items = items.filter(
        (item) =>
          item.title.toLowerCase().includes(qLower) ||
          (item.genres || []).some((g) => String(g).toLowerCase().includes(qLower))
      );
    }

    const result = items;
    result.hasMore = hasMore || (!query && page < 40);
    result.totalCount = totalCount || result.length;
    return result;
  },

  async fetchAnimeById(id, titleHint = '') {
    const cleanId = String(id || '').trim();
    if (!cleanId) return null;

    const titleParam = titleHint ? `?title=${encodeURIComponent(titleHint)}` : '';
    const [detailRes, epRes] = await Promise.all([
      fetchJsonWithTimeout(`/api/anivault/anime/${encodeURIComponent(cleanId)}${titleParam}`),
      fetchJsonWithTimeout(`/api/anivault/anime/${encodeURIComponent(cleanId)}/episodes${titleParam}`),
    ]);

    const rawDetail =
      detailRes?.data ||
      COMPREHENSIVE_ANIME_CATALOG.find((a) => String(a.id) === cleanId) ||
      (titleHint ? { id: cleanId, title: titleHint } : null);

    if (!rawDetail) return null;

    const merged = {
      ...rawDetail,
      id: cleanId,
      episodes: Array.isArray(epRes?.data) && epRes.data.length > 0 ? epRes.data : rawDetail.episodes,
    };
    return normalizeShow(merged, this.id, this.name);
  },

  async fetchEpisodeServers(showOrId, epNumber = 1, preferredLang = 'dub') {
    const id = typeof showOrId === 'string' ? showOrId : showOrId?.id;
    const title = typeof showOrId === 'object' ? showOrId?.title : '';
    const anilistId = typeof showOrId === 'object' ? (showOrId?.anilistId || showOrId?.al_id) : undefined;
    const malId = typeof showOrId === 'object' ? (showOrId?.malId || showOrId?.mal_id) : undefined;
    const ep = Math.max(1, Number(epNumber) || 1);

    const params = new URLSearchParams();
    if (id) params.set('id', String(id));
    if (anilistId) params.set('anilistId', String(anilistId));
    if (malId) params.set('malId', String(malId));
    if (title) params.set('title', title);
    params.set('ep', String(ep));
    params.set('type', preferredLang === 'sub' ? 'sub' : 'dub');

    const catRes = await fetchJsonWithTimeout(`/api/anivault/categorized-servers?${params.toString()}`, {}, 11000);
    if (!catRes?.success) return null;
    if (!matchesRequestedAnimeAndEp({ anilistId, malId, title, ep, payload: catRes })) return null;

    const extracted = extractNormalizedServers(catRes, { type: preferredLang === 'sub' ? 'sub' : 'dub' });
    const mergeServerLists = (primary = [], secondary = []) => {
      const merged = [];
      const seen = new Set();
      for (const srv of [...(Array.isArray(primary) ? primary : []), ...(Array.isArray(secondary) ? secondary : [])]) {
        if (!srv) continue;
        const cleanName = sanitizeServerLabel(srv, '');
        if (!cleanName || isPlaceholderServerLabel(cleanName)) continue;
        const checkUrl = String(srv.embedUrl || srv.streamUrl || srv.url || '').trim();
        if (isBrokenUpstreamServerOrUrl(checkUrl, cleanName, srv.provider || '')) continue;
        const sanitizedSrv = cleanName !== srv.name ? { ...srv, name: cleanName } : srv;
        const key = `${String(sanitizedSrv.provider || '').trim().toLowerCase()}::${cleanName.toLowerCase()}::${String(sanitizedSrv.playbackType || '').toLowerCase()}::${checkUrl.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(sanitizedSrv);
      }
      return merged;
    };

    const mergedSub = mergeServerLists(catRes.categories?.sub, extracted.sub);
    const mergedEnglishDub = mergeServerLists(catRes.categories?.englishDub, extracted.englishDub);
    const mergedHindiDub = mergeServerLists(catRes.categories?.hindiDub, extracted.hindiDub);
    const mergedKoreanDub = mergeServerLists(catRes.categories?.koreanDub, extracted.koreanDub);
    const mergedEmbed = mergeServerLists(catRes.categories?.embed, extracted.embed);
    const mergedHls = mergeServerLists(catRes.categories?.hls, extracted.hls);
    const mergedDownloads = Array.isArray(catRes.episodeDownloads) && catRes.episodeDownloads.length > 0
      ? catRes.episodeDownloads
      : extracted.downloads;

    const availableDubs = [];
    if (mergedSub.length > 0) availableDubs.push('sub');
    if (mergedEnglishDub.length > 0) availableDubs.push('english');
    if (mergedHindiDub.length > 0) availableDubs.push('hindi');
    if (mergedKoreanDub.length > 0) availableDubs.push('korean');

    return {
      ...catRes,
      categories: {
        sub: mergedSub,
        englishDub: mergedEnglishDub,
        hindiDub: mergedHindiDub,
        koreanDub: mergedKoreanDub,
        embed: mergedEmbed,
        hls: mergedHls,
      },
      episodeDownloads: mergedDownloads,
      hasSub: mergedSub.length > 0,
      hasEnglishDub: mergedEnglishDub.length > 0,
      hasHindiDub: Boolean(catRes.hasHindiDub || extracted.hasHindiDub || mergedHindiDub.length > 0),
      hasKoreanDub: Boolean(catRes.hasKoreanDub || extracted.hasKoreanDub || mergedKoreanDub.length > 0),
      hasEmbed: Boolean(catRes.hasEmbed || extracted.hasEmbed || mergedEmbed.length > 0),
      availableDubs: Array.isArray(catRes.availableDubs) && catRes.availableDubs.length > 0 ? catRes.availableDubs : availableDubs,
    };
  },

  async resolveEpisodeStream(showOrId, epNumber = 1, preferredLang = 'dub') {
    const id = typeof showOrId === 'string' ? showOrId : showOrId?.id;
    const title = typeof showOrId === 'object' ? showOrId?.title : '';
    const anilistId = typeof showOrId === 'object' ? (showOrId?.anilistId || showOrId?.al_id) : undefined;
    const malId = typeof showOrId === 'object' ? (showOrId?.malId || showOrId?.mal_id) : undefined;
    const ep = Math.max(1, Number(epNumber) || 1);

    // 1. If show already carries explicit episode servers or streamUrl, extract ALL servers & downloads first
    if (typeof showOrId === 'object' && Array.isArray(showOrId?.episodes)) {
      const epMatch = showOrId.episodes.find((e) => Number(e.number) === ep);
      if (epMatch?.streamUrl) {
        const extracted = extractNormalizedServers(epMatch, { type: preferredLang === 'sub' ? 'sub' : 'dub' });
        return {
          streamUrl: epMatch.streamUrl,
          embedUrl: epMatch.embedUrl || null,
          downloadUrl: epMatch.downloadUrl || extracted.downloads[0]?.url || null,
          downloads: extracted.downloads,
          playbackMode: epMatch.playbackType || 'hls',
          server: epMatch.server || showOrId.providerName || 'External API',
          language: epMatch.language || showOrId.language || 'Dub',
          subtitles: epMatch.subtitles || [],
          categories: {
            sub: extracted.sub,
            englishDub: extracted.englishDub,
            hindiDub: extracted.hindiDub,
            koreanDub: extracted.koreanDub,
            embed: extracted.embed,
            hls: extracted.hls,
          },
        };
      }
    }

    // 2. Otherwise query live AniVault categorized servers & resolve stream strictly within the requested language
    const catRes = await this.fetchEpisodeServers(showOrId, ep, preferredLang);
    if (!catRes?.categories) return null;

    const cats = catRes.categories;
    const prefLower = String(preferredLang || '').toLowerCase();
    const candidates =
      prefLower === 'hindi'
        ? [...(cats.hindiDub || []), ...(cats.embed || []).filter((s) => s.lang === 'hindi')]
        : prefLower === 'korean' || prefLower === 'kor' || prefLower === 'ko'
        ? [...(cats.koreanDub || []), ...(cats.embed || []).filter((s) => s.lang === 'korean')]
        : prefLower === 'sub' || prefLower === 'japanese'
        ? [...(cats.sub || []), ...(cats.embed || []).filter((s) => s.type === 'sub' || s.lang === 'japanese')]
        : [...(cats.englishDub || []), ...(cats.embed || []).filter((s) => s.type === 'dub' && s.lang === 'english')];

    for (const srv of candidates) {
      const res = await fetchJsonWithTimeout(
        '/api/anivault/resolve-server',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id,
            anilistId,
            malId,
            serverId: srv.id,
            provider: srv.provider,
            category: srv.category,
            lang: srv.lang,
            title,
            ep,
            type: srv.type === 'sub' ? 'sub' : 'dub',
            embedUrl: srv.embedUrl,
            downloadUrl: srv.downloadUrl,
          }),
        },
        11000
      );
      if (res?.success && res?.data?.streamUrl) {
        if (!matchesRequestedAnimeAndEp({ anilistId, malId, title, ep, payload: res.data })) continue;
        const resolvedName = sanitizeServerLabel(
          { name: res.data.serverName || res.data.server, provider: srv.provider },
          srv.name
        );
        if (!resolvedName || isBrokenUpstreamServerOrUrl(res.data.streamUrl, resolvedName, srv.provider)) continue;
        return {
          streamUrl: res.data.streamUrl,
          embedUrl: res.data.embedUrl || srv.embedUrl || null,
          downloadUrl: res.data.downloadUrl || srv.downloadUrl || catRes.episodeDownloads?.[0]?.url || null,
          downloads: res.data.downloads || srv.downloads || catRes.episodeDownloads || [],
          playbackMode: res.data.playbackMode || srv.playbackType || 'hls',
          server: resolvedName,
          language: res.data.detectedLanguage || srv.lang,
          subtitles: res.data.subtitles || [],
          categories: cats,
          episodeDownloads: catRes.episodeDownloads || [],
        };
      }
    }

    return null;
  },
};

/**
 * Backup Provider 1: Vercel AniVault Mirror (`https://anivaulanime.vercel.app`)
 * Additive backup/failover ONLY — preserves full catalog/pagination/dubs if primary fails or returns empty.
 */
export const aniVaultBackupAdapter = {
  id: 'anivault-backup',
  name: 'AniVault Vercel Backup',
  baseUrl: BACKUP_ANIVAULT_URL,
  priority: 20,

  async fetchCatalog({ query = '', type = 'ALL', network = '', page = 1 } = {}) {
    const cleanBase = BACKUP_ANIVAULT_URL.replace(/\/+$/, '');
    const pool = [];
    let hasMore = false;
    let totalCount = 0;

    if (query && query.trim().length >= 2) {
      const avSearch = await fetchJsonWithTimeout(`${cleanBase}/api/search?q=${encodeURIComponent(query.trim())}&limit=30`, {}, 6500);
      if (Array.isArray(avSearch?.data)) pool.push(...avSearch.data);
      else if (Array.isArray(avSearch?.results)) pool.push(...avSearch.results);
      else if (Array.isArray(avSearch)) pool.push(...avSearch);
    } else {
      const seasonRes = await fetchJsonWithTimeout(`${cleanBase}/api/anilist/season?page=${page}`, {}, 6500);
      const list = Array.isArray(seasonRes?.data)
        ? seasonRes.data
        : Array.isArray(seasonRes?.media)
        ? seasonRes.media
        : Array.isArray(seasonRes)
        ? seasonRes
        : [];
      pool.push(...list);
      hasMore = list.length >= 10 && page < 20;
      totalCount = Number(seasonRes?.pageInfo?.total || list.length);
    }

    const normalizedMap = new Map();
    for (const raw of pool) {
      const norm = normalizeShow(raw, this.id, this.name);
      if (norm && !normalizedMap.has(norm.id.toLowerCase())) {
        normalizedMap.set(norm.id.toLowerCase(), norm);
      }
    }
    let items = Array.from(normalizedMap.values());
    if (network) {
      const targetNet = resolveNetworkId(network);
      if (targetNet) items = items.filter((item) => item.network === targetNet || item.networks?.includes(targetNet));
    }
    if (type && type !== 'ALL') {
      const targetType = type === 'MOVIES' || type === 'movie' ? 'movie' : 'series';
      items = items.filter((item) => item.type === targetType);
    }
    const result = items;
    result.hasMore = hasMore || (!query && page < 20 && items.length > 0);
    result.totalCount = totalCount || result.length;
    return result;
  },

  async fetchAnimeById(id, titleHint = '') {
    const cleanBase = BACKUP_ANIVAULT_URL.replace(/\/+$/, '');
    const cleanId = String(id || '').trim();
    if (!cleanId) return null;
    const idParam = /^\d+$/.test(cleanId) ? `anilistId=${cleanId}` : `id=${encodeURIComponent(cleanId)}`;
    const json = await fetchJsonWithTimeout(`${cleanBase}/api/anilist/anime?${idParam}`, {}, 6500);
    const raw = json?.data || json?.anime || (json?.id || json?.title ? json : null);
    if (!raw && !titleHint) return null;
    return normalizeShow({ ...(raw || { id: cleanId, title: titleHint }), id: cleanId }, this.id, this.name);
  },

  async fetchEpisodeServers(showOrId, epNumber = 1, _preferredLang = 'dub') {
    const cleanBase = BACKUP_ANIVAULT_URL.replace(/\/+$/, '');
    const anilistId = typeof showOrId === 'object' ? (showOrId?.anilistId || showOrId?.al_id) : (/^\d+$/.test(String(showOrId)) ? Number(showOrId) : undefined);
    const malId = typeof showOrId === 'object' ? (showOrId?.malId || showOrId?.mal_id) : undefined;
    const title = typeof showOrId === 'object' ? showOrId?.title : '';
    const ep = Math.max(1, Number(epNumber) || 1);
    if (!anilistId && !malId) return null;

    const idQ = anilistId ? `anilistId=${anilistId}` : `malId=${malId}`;
    const [subRes, dubRes, desiRes] = await Promise.all([
      fetchJsonWithTimeout(`${cleanBase}/api/servers?${idQ}&ep=${ep}&type=sub`, {}, 6500),
      fetchJsonWithTimeout(`${cleanBase}/api/servers?${idQ}&ep=${ep}&type=dub`, {}, 6500),
      fetchJsonWithTimeout(`${cleanBase}/api/servers?${idQ}&ep=${ep}&type=dub&source=desidub`, {}, 6500),
    ]);

    const collect = (res, forcedCat) => {
      if (!res || !matchesRequestedAnimeAndEp({ anilistId, malId, title, ep, payload: res })) return [];
      const ext = extractNormalizedServers(res, { type: forcedCat === 'sub' ? 'sub' : 'dub' });
      const bucket = forcedCat === 'hindiDub' ? ext.hindiDub : forcedCat === 'sub' ? ext.sub : ext.englishDub;
      return bucket.map((s) => ({ ...s, category: forcedCat, isAv: true }));
    };

    const sub = collect(subRes, 'sub');
    const englishDub = collect(dubRes, 'englishDub');
    const hindiDub = collect(desiRes, 'hindiDub');

    if (sub.length === 0 && englishDub.length === 0 && hindiDub.length === 0) return null;

    const availableDubs = [];
    if (sub.length > 0) availableDubs.push('sub');
    if (englishDub.length > 0) availableDubs.push('english');
    if (hindiDub.length > 0) availableDubs.push('hindi');

    return {
      success: true,
      episode: ep,
      anilistId,
      malId,
      categories: {
        sub,
        englishDub,
        hindiDub,
        koreanDub: [],
        embed: [],
        hls: [...sub, ...englishDub, ...hindiDub],
      },
      episodeDownloads: [],
      hasSub: sub.length > 0,
      hasEnglishDub: englishDub.length > 0,
      hasHindiDub: hindiDub.length > 0,
      hasKoreanDub: false,
      hasEmbed: false,
      availableDubs,
    };
  },

  async resolveEpisodeStream(showOrId, epNumber = 1, preferredLang = 'dub') {
    const cleanBase = BACKUP_ANIVAULT_URL.replace(/\/+$/, '');
    const anilistId = typeof showOrId === 'object' ? (showOrId?.anilistId || showOrId?.al_id) : (/^\d+$/.test(String(showOrId)) ? Number(showOrId) : undefined);
    const malId = typeof showOrId === 'object' ? (showOrId?.malId || showOrId?.mal_id) : undefined;
    const title = typeof showOrId === 'object' ? showOrId?.title : '';
    const ep = Math.max(1, Number(epNumber) || 1);
    const prefLower = String(preferredLang || '').toLowerCase();
    const typeMode = prefLower === 'sub' || prefLower === 'japanese' ? 'sub' : 'dub';
    const sourcesToTry = prefLower === 'hindi' ? ['desidub'] : ['megaplay', 'zokoanime'];

    for (const source of sourcesToTry) {
      if (!anilistId && !malId) break;
      const idQ = anilistId ? `anilistId=${anilistId}` : `malId=${malId}`;
      const json = await fetchJsonWithTimeout(`${cleanBase}/api/watch?${idQ}&ep=${ep}&type=${typeMode}&source=${source}`, {}, 7500);
      if (!json || !matchesRequestedAnimeAndEp({ anilistId, malId, title, ep, payload: json })) continue;
      const rawUrl = json.hlsProxyUrl || json.streamUrl || json.m3u8 || json.mp4ProxyUrl || json.embedUrl;
      if (!rawUrl) continue;
      const absUrl = String(rawUrl).startsWith('/') ? `${cleanBase}${rawUrl}` : String(rawUrl);
      const srvName = sanitizeServerLabel({ name: json.server || json.serverName, provider: source }, formatProviderToken(source));
      if (!srvName || isBrokenUpstreamServerOrUrl(absUrl, srvName, source)) continue;
      const playbackMode = json.playbackMode || (absUrl.includes('.mp4') ? 'mp4' : absUrl.includes('.m3u8') || absUrl.includes('/proxy/hls') ? 'hls' : 'iframe');
      return {
        streamUrl: playbackMode === 'hls' && !absUrl.includes('/api/anivault/proxy/hls')
          ? `/api/anivault/proxy/hls?url=${encodeURIComponent(absUrl)}&preferLang=${encodeURIComponent(prefLower || 'english')}`
          : absUrl,
        embedUrl: json.embedUrl || null,
        downloadUrl: toSafeHttpUrl(json.downloadUrl) || null,
        downloads: collectDownloadEntries(json, srvName),
        playbackMode,
        server: srvName,
        language: prefLower === 'hindi' ? 'hindi' : typeMode === 'sub' ? 'japanese' : 'english',
        subtitles: Array.isArray(json.subtitles) ? json.subtitles : [],
      };
    }
    return null;
  },
};

/**
 * Backup Provider 2: Anivexa Backup API (`https://anivexaapi2endbekap.vercel.app`)
 * Additive backup/supplement ONLY — never overwrites primary or Vercel AniVault results.
 * Uses clean provider names (never "Anivexa API unknown") and strict show/episode checks.
 */
const ANIVEXA_FAST_SUBSET = ['reanime', 'animesalt', 'kaa', 'mmani', 'animedunya'];

export const anivexaBackupAdapter = {
  id: 'anivexa-backup',
  name: 'Anivexa Backup API',
  baseUrl: ANIVEXA_BACKUP_URL,
  priority: 30,

  async fetchCatalog({ query = '', type = 'ALL', network = '', page = 1 } = {}) {
    const cleanBase = ANIVEXA_BACKUP_URL.replace(/\/+$/, '');
    const endpoint = query && query.trim().length >= 2
      ? `${cleanBase}/search?q=${encodeURIComponent(query.trim())}&page=${page}`
      : `${cleanBase}/trending?page=${page}`;
    const json = await fetchJsonWithTimeout(endpoint, {}, 6000);
    if (!json) return [];
    const rawList = Array.isArray(json.results)
      ? json.results
      : Array.isArray(json.data)
      ? json.data
      : Array.isArray(json)
      ? json
      : [];
    let items = rawList.map((raw) => normalizeShow(raw, this.id, this.name)).filter(Boolean);
    if (network) {
      const targetNet = resolveNetworkId(network);
      if (targetNet) items = items.filter((s) => s.network === targetNet || s.networks?.includes(targetNet));
    }
    if (type && type !== 'ALL') {
      const targetType = type === 'MOVIES' || type === 'movie' ? 'movie' : 'series';
      items = items.filter((s) => s.type === targetType);
    }
    items.hasMore = Boolean(json.hasNextPage || (items.length >= 10 && page < 20));
    items.totalCount = Number(json.total || items.length);
    return items;
  },

  async fetchAnimeById(id, titleHint = '') {
    const cleanBase = ANIVEXA_BACKUP_URL.replace(/\/+$/, '');
    const cleanId = String(id || '').trim();
    if (!cleanId) return null;
    if (/^\d+$/.test(cleanId)) {
      const info = await fetchJsonWithTimeout(`${cleanBase}/episodes/reanime/${cleanId}`, {}, 5500);
      const m = info?.mappings;
      if (m && (m.title || m.romaji)) {
        return normalizeShow({ ...m, id: cleanId, anilistId: Number(cleanId) }, this.id, this.name);
      }
    }
    if (titleHint) {
      const searchJson = await fetchJsonWithTimeout(`${cleanBase}/search?q=${encodeURIComponent(titleHint)}`, {}, 5500);
      const list = Array.isArray(searchJson?.results) ? searchJson.results : Array.isArray(searchJson?.data) ? searchJson.data : [];
      const matched = list.find((it) => titlesMatchStrictly(titleHint, it.title || it.name));
      if (matched) return normalizeShow({ ...matched, id: cleanId }, this.id, this.name);
    }
    return null;
  },

  async fetchEpisodeServers(showOrId, epNumber = 1) {
    const anilistId = typeof showOrId === 'object' ? (showOrId?.anilistId || showOrId?.al_id) : (/^\d+$/.test(String(showOrId)) ? Number(showOrId) : undefined);
    const title = typeof showOrId === 'object' ? showOrId?.title : '';
    const ep = Math.max(1, Number(epNumber) || 1);
    if (!anilistId) return null;

    const cleanBase = ANIVEXA_BACKUP_URL.replace(/\/+$/, '');
    const res = await fetchJsonWithTimeout(
      `${cleanBase}/episodes/${ANIVEXA_FAST_SUBSET.join('/')}/${anilistId}`,
      {},
      5500
    );
    if (!res || typeof res !== 'object') return null;

    const mappingId = res.mappings?.id ?? res.mappings?.aniId;
    if (mappingId && Number(mappingId) !== Number(anilistId)) return null;
    if (title && res.mappings?.title && !titlesMatchStrictly(title, res.mappings.title)) return null;

    const sub = [];
    const englishDub = [];
    const hindiDub = [];
    const embed = [];

    for (const prov of ANIVEXA_FAST_SUBSET) {
      if (ANIVEXA_BLOCKED_PROVIDERS.has(prov)) continue;
      const block = res[prov];
      if (!block || typeof block !== 'object' || block.error) continue;
      const meta = block.meta || {};
      const matchedById = String(meta.matchedBy || '').toLowerCase() === 'anilist-id' && Number(mappingId) === Number(anilistId);
      if (!matchedById && title && meta.title && !titlesMatchStrictly(title, meta.title)) continue;

      const label = formatProviderToken(prov);
      if (!label) continue;

      const epsObj = block.episodes || {};
      for (const audioType of ['sub', 'dub']) {
        const epArr = Array.isArray(epsObj[audioType]) ? epsObj[audioType] : [];
        const matchEp = epArr.find((e) => Number(e?.number ?? e?.ep) === ep && typeof e?.id === 'string' && e.id.trim());
        if (!matchEp) continue;

        const baseEntry = {
          id: `anivexa-${prov}-${audioType}`,
          name: audioType === 'dub' ? `${label} (Dub)` : label,
          provider: `anivexa:${prov}:${audioType}:${ep}`,
          type: audioType,
          lang: audioType === 'sub' ? 'japanese' : 'english',
          category: audioType === 'sub' ? 'sub' : 'englishDub',
          playbackType: 'hls',
          watchPath: matchEp.id.startsWith('/') ? matchEp.id : `/${matchEp.id}`,
          isAv: true,
          status: 'ready',
        };
        if (audioType === 'sub') sub.push(baseEntry);
        else englishDub.push(baseEntry);
      }
    }

    if (sub.length === 0 && englishDub.length === 0 && hindiDub.length === 0 && embed.length === 0) {
      return null;
    }

    const availableDubs = [];
    if (sub.length > 0) availableDubs.push('sub');
    if (englishDub.length > 0) availableDubs.push('english');
    if (hindiDub.length > 0) availableDubs.push('hindi');

    return {
      success: true,
      episode: ep,
      anilistId,
      categories: { sub, englishDub, hindiDub, koreanDub: [], embed, hls: [...sub, ...englishDub, ...hindiDub] },
      episodeDownloads: [],
      hasSub: sub.length > 0,
      hasEnglishDub: englishDub.length > 0,
      hasHindiDub: hindiDub.length > 0,
      hasKoreanDub: false,
      hasEmbed: embed.length > 0,
      availableDubs,
    };
  },

  async resolveEpisodeStream(showOrId, epNumber = 1, preferredLang = 'dub') {
    const anilistId = typeof showOrId === 'object' ? (showOrId?.anilistId || showOrId?.al_id) : (/^\d+$/.test(String(showOrId)) ? Number(showOrId) : undefined);
    const malId = typeof showOrId === 'object' ? (showOrId?.malId || showOrId?.mal_id) : undefined;
    const title = typeof showOrId === 'object' ? showOrId?.title : '';
    const ep = Math.max(1, Number(epNumber) || 1);
    if (!anilistId) return null;

    const cleanBase = ANIVEXA_BACKUP_URL.replace(/\/+$/, '');
    const prefLower = String(preferredLang || '').toLowerCase();
    const wantSub = prefLower === 'sub' || prefLower === 'japanese';
    const wantHindi = prefLower === 'hindi';

    const disc = await this.fetchEpisodeServers(showOrId, ep, preferredLang);
    if (!disc?.categories) return null;

    const candidates = wantHindi
      ? disc.categories.hindiDub
      : wantSub
      ? disc.categories.sub
      : disc.categories.englishDub;

    for (const srv of candidates || []) {
      const res = await fetchJsonWithTimeout(
        '/api/anivault/resolve-server',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            anilistId,
            malId,
            serverId: srv.id,
            provider: srv.provider,
            category: srv.category,
            lang: srv.lang,
            title,
            ep,
            type: srv.type,
          }),
        },
        8500
      );
      if (res?.success && res?.data?.streamUrl && matchesRequestedAnimeAndEp({ anilistId, malId, title, ep, payload: res.data })) {
        const cleanName = sanitizeServerLabel({ name: res.data.serverName, provider: srv.provider }, srv.name);
        if (!cleanName || isBrokenUpstreamServerOrUrl(res.data.streamUrl, cleanName, srv.provider)) continue;
        return {
          streamUrl: res.data.streamUrl,
          embedUrl: res.data.embedUrl || null,
          downloadUrl: res.data.downloadUrl || null,
          downloads: res.data.downloads || [],
          playbackMode: res.data.playbackMode || 'hls',
          server: cleanName,
          language: res.data.detectedLanguage || srv.lang,
          subtitles: res.data.subtitles || [],
        };
      }

      // Direct Anivexa /watch probe fallback using real watchPath
      if (srv.watchPath) {
        const watchJson = await fetchJsonWithTimeout(`${cleanBase}${srv.watchPath}`, {}, 6500);
        if (!watchJson || !matchesRequestedAnimeAndEp({ anilistId, malId, title, ep, payload: watchJson })) continue;
        const streams = Array.isArray(watchJson.streams) ? watchJson.streams : [];
        if (streams.length === 0 && watchJson.stream_url) {
          streams.push({ url: watchJson.stream_url, type: 'hls', server: watchJson.server });
        }
        for (const s of streams) {
          const rawUrl = toSafeHttpUrl(s?.url || '');
          if (!rawUrl || isBrokenUpstreamServerOrUrl(rawUrl, s?.server || '', srv.provider)) continue;
          const sLang = String(s?.language || s?.lang || '').toLowerCase();
          if (REGIONAL_MULTI_AUDIO_RE.test(sLang)) continue;
          if (wantHindi && !sLang.includes('hindi')) continue;
          if (!wantHindi && sLang.includes('hindi')) continue;
          const isIframe = String(s?.type || '').toLowerCase() === 'embed' || (!rawUrl.includes('.m3u8') && !rawUrl.includes('/stream/') && !rawUrl.includes('.mp4'));
          const srvName = sanitizeServerLabel({ name: s?.server, provider: srv.provider }, srv.name);
          if (!srvName) continue;
          const ref = toSafeHttpUrl(s?.referer || '');
          const hlsParams = new URLSearchParams({ url: rawUrl, preferLang: prefLower || 'english' });
          if (ref) hlsParams.set('ref', ref);
          return {
            streamUrl: isIframe
              ? rawUrl
              : rawUrl.includes('.m3u8') || rawUrl.includes('/stream/')
              ? `/api/anivault/proxy/hls?${hlsParams.toString()}`
              : rawUrl,
            embedUrl: isIframe ? rawUrl : toSafeHttpUrl(s?.embed || '') || null,
            downloadUrl: null,
            downloads: [],
            playbackMode: isIframe ? 'iframe' : rawUrl.includes('.mp4') ? 'mp4' : 'hls',
            server: srvName,
            language: wantHindi ? 'hindi' : wantSub ? 'japanese' : 'english',
            subtitles: Array.isArray(watchJson?.subtitles) ? watchJson.subtitles : [],
          };
        }
      }
    }
    return null;
  },
};

/**
 * Factory helper to wrap ANY future REST JSON API into a compatible provider adapter.
 * Expected JSON shapes supported automatically: array, { data: [...] }, { items: [...] }, { results: [...] }, { animes: [...] }.
 */
export function createRestJsonProviderAdapter({
  id,
  name,
  baseUrl,
  catalogPath = '/anime',
  searchPath = '/search?q={query}',
  detailPath = '/anime/{id}',
  headers = {},
  priority = 10,
}) {
  const cleanBase = String(baseUrl || '').replace(/\/+$/, '');
  return {
    id,
    name,
    baseUrl: cleanBase,
    priority,

    async fetchCatalog({ query = '', type = 'ALL', network = '' } = {}) {
      const endpoint = query
        ? `${cleanBase}${searchPath.replace('{query}', encodeURIComponent(query))}`
        : `${cleanBase}${catalogPath}`;
      const json = await fetchJsonWithTimeout(endpoint, { headers }, 7000);
      if (!json) return [];
      const rawList = Array.isArray(json)
        ? json
        : Array.isArray(json.data)
        ? json.data
        : Array.isArray(json.items)
        ? json.items
        : Array.isArray(json.results)
        ? json.results
        : Array.isArray(json.animes)
        ? json.animes
        : [];

      let normalized = rawList.map((item) => normalizeShow(item, id, name)).filter(Boolean);

      if (network) {
        const targetNet = resolveNetworkId(network);
        if (targetNet) {
          normalized = normalized.filter((s) => s.network === targetNet || s.networks?.includes(targetNet));
        }
      }
      if (type && type !== 'ALL') {
        const targetType = type === 'MOVIES' || type === 'movie' ? 'movie' : 'series';
        normalized = normalized.filter((s) => s.type === targetType);
      }
      return normalized;
    },

    async fetchAnimeById(showId) {
      const endpoint = `${cleanBase}${detailPath.replace('{id}', encodeURIComponent(String(showId)))}`;
      const json = await fetchJsonWithTimeout(endpoint, { headers }, 7000);
      const raw = json?.data || json?.anime || json;
      return normalizeShow(raw, id, name);
    },

    async resolveEpisodeStream(showOrId, epNumber = 1) {
      if (typeof showOrId === 'object' && Array.isArray(showOrId?.episodes)) {
        const epMatch = showOrId.episodes.find((e) => Number(e.number) === Number(epNumber));
        if (epMatch?.streamUrl) {
          return {
            streamUrl: epMatch.streamUrl,
            playbackMode: epMatch.playbackType || 'hls',
            server: epMatch.server || name,
            language: epMatch.language || showOrId.language || 'Dub',
            subtitles: epMatch.subtitles || [],
          };
        }
      }
      const detail = await this.fetchAnimeById(typeof showOrId === 'string' ? showOrId : showOrId?.id);
      const epMatch = detail?.episodes?.find((e) => Number(e.number) === Number(epNumber));
      if (epMatch?.streamUrl) {
        return {
          streamUrl: epMatch.streamUrl,
          playbackMode: epMatch.playbackType || 'hls',
          server: epMatch.server || name,
          language: epMatch.language || detail.language || 'Dub',
          subtitles: epMatch.subtitles || [],
        };
      }
      return null;
    },
  };
}

// =============================================================================
// UNIFIED PROVIDER MANAGER & CACHE
// =============================================================================

const providersMap = new Map([
  [aniVaultProviderAdapter.id, aniVaultProviderAdapter],
  [aniVaultBackupAdapter.id, aniVaultBackupAdapter],
  [anivexaBackupAdapter.id, anivexaBackupAdapter],
]);
let activeProviderId = aniVaultProviderAdapter.id;

const catalogCache = new Map();
const CATALOG_CACHE_TTL_MS = 120 * 1000;

export function registerAnimeProvider(adapter) {
  if (!adapter || !adapter.id || typeof adapter.fetchCatalog !== 'function') {
    throw new Error('Provider adapter must define an id and fetchCatalog() method.');
  }
  providersMap.set(adapter.id, adapter);
  catalogCache.clear();
  return adapter;
}

export function unregisterAnimeProvider(providerId) {
  if (providerId === 'anivault') return false;
  const removed = providersMap.delete(providerId);
  if (activeProviderId === providerId) {
    activeProviderId = 'anivault';
  }
  catalogCache.clear();
  return removed;
}

export function getRegisteredProviders() {
  return Array.from(providersMap.values()).sort((a, b) => Number(a.priority || 10) - Number(b.priority || 10));
}

export function setActiveProvider(providerId) {
  if (!providersMap.has(providerId)) {
    throw new Error(`Provider "${providerId}" is not registered.`);
  }
  activeProviderId = providerId;
  catalogCache.clear();
}

export function getActiveProviderId() {
  return activeProviderId;
}

export function getActiveProvider() {
  return providersMap.get(activeProviderId) || aniVaultProviderAdapter;
}

/**
 * Sync any external stream APIs registered dynamically via /api/anivault/external-apis.
 */
export async function syncExternalApiProviders() {
  const json = await fetchJsonWithTimeout('/api/anivault/external-apis', {}, 4500);
  if (json?.success && Array.isArray(json.data)) {
    for (const ext of json.data) {
      if (ext?.enabled && ext?.id && ext?.baseUrl && !providersMap.has(`ext-catalog:${ext.id}`)) {
        registerAnimeProvider(
          createRestJsonProviderAdapter({
            id: `ext-catalog:${ext.id}`,
            name: ext.name || ext.id,
            baseUrl: ext.baseUrl,
            priority: Number(ext.priority || 15),
          })
        );
      }
    }
  }
  return getRegisteredProviders();
}

/**
 * Fetch normalized catalog items from active provider (with automatic fallback across registered providers).
 */
export async function fetchCatalog({ network = '', type = 'ALL', query = '', page = 1, perPage = 50 } = {}) {
  const cacheKey = `${activeProviderId}::${network}::${type}::${query}::${page}`;
  const cached = catalogCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.payload;
  }

  const orderedProviders = [
    getActiveProvider(),
    ...getRegisteredProviders().filter((p) => p.id !== activeProviderId),
  ];

  const mergedByKey = new Map();
  let usedProvider = getActiveProvider();
  let hasMore = false;
  let totalCount = 0;

  for (const provider of orderedProviders) {
    try {
      const items = await provider.fetchCatalog({ network, type, query, page, perPage });
      if (Array.isArray(items) && items.length > 0) {
        if (mergedByKey.size === 0) usedProvider = provider;
        if (items.hasMore) hasMore = true;
        if (items.totalCount) totalCount = Math.max(totalCount, items.totalCount);
        for (const item of items) {
          const key = `${item.id.toLowerCase()}::${item.title.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
          if (!mergedByKey.has(key)) {
            mergedByKey.set(key, item);
          }
        }
        // When active primary provider already delivered results and no secondary query aggregation is needed, stop fast
        if (provider.id === activeProviderId && mergedByKey.size > 0) {
          break;
        }
      }
    } catch (_) {}
  }

  const finalItems = Array.from(mergedByKey.values());
  const payload = {
    items: finalItems,
    providerId: usedProvider.id,
    providerName: usedProvider.name,
    hasMore,
    page,
    total: totalCount || finalItems.length,
  };
  catalogCache.set(cacheKey, { payload, expiresAt: Date.now() + CATALOG_CACHE_TTL_MS });
  return payload;
}

/**
 * Fetch and filter shows for a dedicated Network page (`ALL`, `MOVIES`, `SERIES`).
 */
export async function fetchByNetwork(networkId, filterType = 'ALL', page = 1) {
  const canonicalNetwork = resolveNetworkId(networkId) || 'crunchyroll';
  const { items, providerId, providerName, hasMore, total } = await fetchCatalog({
    network: canonicalNetwork,
    type: filterType,
    page,
  });

  return {
    network: getNetworkById(canonicalNetwork),
    items,
    providerId,
    providerName,
    hasMore: Boolean(hasMore),
    page,
    total,
  };
}

/**
 * Fetch a single normalized anime show from the active provider (or fallback providers).
 */
export async function fetchAnimeById(id, titleHint = '') {
  const orderedProviders = [
    getActiveProvider(),
    ...getRegisteredProviders().filter((p) => p.id !== activeProviderId),
  ];
  for (const provider of orderedProviders) {
    if (typeof provider.fetchAnimeById === 'function') {
      try {
        const show = await provider.fetchAnimeById(id, titleHint);
        if (show) return show;
      } catch (_) {}
    }
  }
  return null;
}

/**
 * Universal episode stream resolution across active & fallback providers.
 */
export async function resolveEpisodeStream(showOrId, epNumber = 1, preferredLang = 'dub') {
  const providerId = typeof showOrId === 'object' ? showOrId?.providerId : activeProviderId;
  const preferredProvider = providersMap.get(providerId) || getActiveProvider();

  if (typeof preferredProvider.resolveEpisodeStream === 'function') {
    const res = await preferredProvider.resolveEpisodeStream(showOrId, epNumber, preferredLang);
    if (res?.streamUrl) return res;
  }

  for (const provider of getRegisteredProviders()) {
    if (provider.id === preferredProvider.id || typeof provider.resolveEpisodeStream !== 'function') continue;
    try {
      const res = await provider.resolveEpisodeStream(showOrId, epNumber, preferredLang);
      if (res?.streamUrl) return res;
    } catch (_) {}
  }

  return null;
}

function mergeServerCategoriesAdditively(primaryRes, backupRes) {
  if (!primaryRes) return backupRes;
  if (!backupRes) return primaryRes;

  const mergeLists = (prim = [], bkp = []) => {
    const out = [];
    const seen = new Set();
    for (const s of [...(Array.isArray(prim) ? prim : []), ...(Array.isArray(bkp) ? bkp : [])]) {
      if (!s) continue;
      const cleanName = sanitizeServerLabel(s, '');
      if (!cleanName || isPlaceholderServerLabel(cleanName)) continue;
      const urlKey = String(s.embedUrl || s.streamUrl || s.url || '').trim().toLowerCase();
      if (isBrokenUpstreamServerOrUrl(urlKey, cleanName, s.provider || '')) continue;
      const key = `${cleanName.toLowerCase()}::${String(s.playbackType || '').toLowerCase()}::${urlKey}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cleanName !== s.name ? { ...s, name: cleanName } : s);
    }
    return out;
  };

  const pCats = primaryRes.categories || {};
  const bCats = backupRes.categories || {};
  const sub = mergeLists(pCats.sub, bCats.sub);
  const englishDub = mergeLists(pCats.englishDub, bCats.englishDub);
  const hindiDub = mergeLists(pCats.hindiDub, bCats.hindiDub);
  const koreanDub = mergeLists(pCats.koreanDub, bCats.koreanDub);
  const embed = mergeLists(pCats.embed, bCats.embed);
  const hls = mergeLists(pCats.hls, bCats.hls);

  const availableDubs = [];
  if (sub.length > 0) availableDubs.push('sub');
  if (englishDub.length > 0) availableDubs.push('english');
  if (hindiDub.length > 0) availableDubs.push('hindi');
  if (koreanDub.length > 0) availableDubs.push('korean');

  return {
    ...primaryRes,
    categories: { sub, englishDub, hindiDub, koreanDub, embed, hls },
    episodeDownloads:
      Array.isArray(primaryRes.episodeDownloads) && primaryRes.episodeDownloads.length > 0
        ? primaryRes.episodeDownloads
        : (backupRes.episodeDownloads || []),
    hasSub: sub.length > 0,
    hasEnglishDub: englishDub.length > 0,
    hasHindiDub: hindiDub.length > 0,
    hasKoreanDub: koreanDub.length > 0,
    hasEmbed: embed.length > 0,
    availableDubs,
  };
}

export async function fetchEpisodeServers(showOrId, epNumber = 1, preferredLang = 'dub') {
  const orderedProviders = [
    getActiveProvider(),
    ...getRegisteredProviders().filter((p) => p.id !== activeProviderId),
  ];

  let combinedResult = null;
  for (const provider of orderedProviders) {
    if (typeof provider.fetchEpisodeServers !== 'function') continue;
    try {
      const res = await provider.fetchEpisodeServers(showOrId, epNumber, preferredLang);
      if (res) {
        combinedResult = combinedResult ? mergeServerCategoriesAdditively(combinedResult, res) : res;
        // Stop early once primary already has both sub and englishDub populated (backend already includes AniVault+Vercel+Anivexa)
        if (
          provider.id === activeProviderId &&
          (combinedResult.categories?.sub?.length || 0) > 0 &&
          (combinedResult.categories?.englishDub?.length || 0) > 0
        ) {
          break;
        }
      }
    } catch (_) {}
  }

  return combinedResult;
}

const animeProvider = {
  NETWORKS,
  getNetworks,
  getNetworkById,
  resolveNetworkId,
  detectNetwork,
  detectHindiAvailability,
  extractNormalizedServers,
  normalizeMediaType,
  normalizeEpisode,
  normalizeShow,
  registerAnimeProvider,
  unregisterAnimeProvider,
  getRegisteredProviders,
  setActiveProvider,
  getActiveProviderId,
  getActiveProvider,
  createRestJsonProviderAdapter,
  syncExternalApiProviders,
  fetchCatalog,
  fetchByNetwork,
  fetchAnimeById,
  fetchEpisodeServers,
  resolveEpisodeStream,
};

export default animeProvider;
