export interface ParsedTrackTags {
  title: string | null;
  album: string | null; // Movie / Album name
  artist: string | null; // Music artist / composer / singer
  genre: string | null;
  year: string | null;
}

const SITE_JUNK_RE =
  /\s*[-–—|•]?\s*\b(?:www\.)?(?:masstamilan|mass\s*tamilan|starmusiq|tamilanda|tamilwire|isaimini|tamiltunes|kuttyweb|kuttywap|paglasongs|songspk|mp3mad|djpunjab|mr-jatt|pendujatt|jiosaavn|gaana|wynk|spotifydown|y2mate|ytmp3|savetube|sen\s*songs|naa\s*songs|pendu\s*jatt|downloadming|djmaza|wapking|pagalworld)\.(?:com|org|net|io|dev|fm|in|co|cc|se|info|xyz|biz|tv|me|site|link|live|pro|vip)\b\s*/gi;

const TRAILING_SITE_NAME_RE =
  /\s*[-–—|•]\s*(?:masstamilan|mass\s*tamilan|starmusiq|isaimini|tamiltunes|paglasongs|kuttyweb|tamilanda|pagalworld|naasongs|sensongs)\b.*$/gi;

const BITRATE_RE = /\s*[\[(]\s*(?:128|160|192|256|320)\s*k(?:bps)?\s*[\])]\s*/gi;
const LEADING_TRACK_NUM_RE = /^\d{1,3}\s*[.\-_]\s+/;
const ONLY_SITE_RE =
  /^(?:www\.)?(?:masstamilan|mass\s*tamilan|starmusiq|isaimini|tamiltunes|paglasongs|kuttyweb|tamilanda|pagalworld|naasongs|sensongs|unknown|<unknown>|unknown\s*artist|unknown\s*album|single|various\s*artists|none|n\/a)\b/i;

const ALBUM_NOISE_RE =
  /\s*[\[(]\s*(?:original\s+motion\s+picture\s+soundtrack|motion\s+picture\s+soundtrack|soundtrack|ost|original\s+soundtrack|deluxe(?:\s+edition)?|expanded(?:\s+edition)?|special\s+edition|bonus\s+track(?:\s+version)?|single|ep|tamil|hindi|telugu|malayalam|kannada|english|bgms?|instrumental|karaoke|unplugged|full\s+album|audio|flac|mp3|320\s*kbps|128\s*kbps|(?:19|20)\d{2})\s*[\])]\s*/gi;

const ALBUM_TRAILING_NOISE_RE =
  /\s*[-–—:]\s*(?:original\s+motion\s+picture\s+soundtrack|original\s+soundtrack|ost|single|ep|tamil|hindi|telugu|malayalam|kannada)\b.*$/i;

const COMPOSER_NORMALIZATIONS: Array<[RegExp, string]> = [
  [/\bA\.?\s*R\.?\s*Rahman\b/gi, 'A.R. Rahman'],
  [/\bG\.?\s*V\.?\s*Prakash(?:\s*Kumar)?\b/gi, 'G.V. Prakash Kumar'],
  [/\bS\.?\s*P\.?\s*Balasubrahmanyam\b|\bSPB\b/gi, 'S.P. Balasubrahmanyam'],
  [/\bYuvan\s*Shankar\s*Raja\b/gi, 'Yuvan Shankar Raja'],
  [/\bAnirudh\s*Ravichander\b/gi, 'Anirudh Ravichander'],
  [/\bHarris\s*Jayaraj\b/gi, 'Harris Jayaraj'],
  [/\bSanthosh\s*Narayanan\b/gi, 'Santhosh Narayanan'],
  [/\bD\.?\s*Imman\b/gi, 'D. Imman'],
  [/\bIl+ai?yaraja\b|\bIlayaraja\b|\bIlaiyaraaja\b/gi, 'Ilaiyaraaja'],
  [/\bDevi\s*Sri\s*Prasad\b/gi, 'Devi Sri Prasad'],
  [/\bM\.?\s*S\.?\s*Viswanathan\b/gi, 'M.S. Viswanathan'],
  [/\bK\.?\s*S\.?\s*Chithra\b/gi, 'K.S. Chithra'],
  [/\bS\.?\s*Janaki\b/gi, 'S. Janaki'],
  [/\bHip\s*hop\s*Tamizha\b/gi, 'Hiphop Tamizha'],
  [/\bGovind\s*Vasantha\b/gi, 'Govind Vasantha'],
  [/\bSean\s*Roldan\b/gi, 'Sean Roldan'],
  [/\bS\.?\s*Thaman\b|\bThaman\s*S\.?\b/gi, 'Thaman S'],
  [/\bDeva\b/g, 'Deva'],
];

function applyComposerNames(text: string): string {
  let out = text;
  for (const [pattern, canonical] of COMPOSER_NORMALIZATIONS) {
    out = out.replace(pattern, canonical);
  }
  return out;
}

export function isJunkTag(raw: string | null | undefined): boolean {
  if (!raw) return true;
  const trimmed = raw.replace(/\0/g, '').trim();
  if (!trimmed) return true;
  if (/^<.*>$/.test(trimmed)) return true;
  if (ONLY_SITE_RE.test(trimmed)) return true;
  if (/masstamilan|starmusiq|isaimini|tamiltunes|paglasongs|kuttyweb|pagalworld|naasongs|sensongs|128k|320k|https?:\/\/|www\./i.test(trimmed)) {
    return true;
  }
  return false;
}

export function cleanMusicTag(raw: string | null | undefined, maxLen = 200): string | null {
  if (!raw) return null;
  let s = raw
    .replace(/\0/g, '')
    .replace(/\.(mp3|wav|flac|m4a|aac|ogg|opus)$/i, '')
    .replace(/__\d{10,14}$/, '')
    .replace(SITE_JUNK_RE, ' ')
    .replace(TRAILING_SITE_NAME_RE, '')
    .replace(BITRATE_RE, ' ')
    .replace(/\b(?:lyric\s*video|official\s*(?:music\s*)?video|full\s*video\s*song|hq\s*audio)\b/gi, ' ')
    .replace(/^<unknown>$/i, '')
    .replace(/^[-–—_\s]+|[-–—_\s]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!s || ONLY_SITE_RE.test(s)) return null;
  s = applyComposerNames(s);

  if (s.length > maxLen) s = s.slice(0, maxLen).trim();
  return s || null;
}

/**
 * Extracts the real Movie name from soundtrack labels like:
 * `Arabu Naade (From "Thottal Poo Malarum") - Single` -> `Thottal Poo Malarum`
 */
export function extractMovieFromParens(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const match = raw.match(/[\[(]\s*from\s+["'“”]?([^"'“”)\]]+)["'“”]?\s*[\])]/i);
  if (!match || !match[1]) return null;
  const cleaned = cleanMusicTag(match[1], 140);
  if (!cleaned || isJunkTag(cleaned) || cleaned.length < 2) return null;
  return cleaned;
}

/**
 * Normalizes a Movie / Album name so variants like:
 * "Leo (2023)", "Leo [Tamil]", "Leo (Original Motion Picture Soundtrack)", "Leo - MassTamilan.com",
 * `Arabu Naade (From "Thottal Poo Malarum") - Single`
 * all collapse cleanly into the exact movie name.
 */
export function normalizeAlbumName(raw: string | null | undefined): string {
  const fromMovie = extractMovieFromParens(raw);
  if (fromMovie) return fromMovie;

  const base = cleanMusicTag(raw, 200);
  if (!base) return 'Single';

  let s = base
    .replace(ALBUM_NOISE_RE, ' ')
    .replace(ALBUM_TRAILING_NOISE_RE, '')
    .replace(/\s*\(\s*\)\s*/g, ' ')
    .replace(/\s*\[\s*\]\s*/g, ' ')
    .replace(/^[-–—_:\s]+|[-–—_:\s]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!s || isJunkTag(s) || s.length < 2) {
    return 'Single';
  }
  return s;
}

/**
 * Generates a strict grouping key for Movie / Album names so minor spacing,
 * hyphenation, punctuation, or trailing "songs/movie/audio" variants ALL merge
 * into one single movie album card.
 */
export function normalizeAlbumGroupKey(raw: string | null | undefined): string {
  const clean = normalizeAlbumName(raw);
  if (!clean || clean === 'Single') return '';
  return clean
    .toLowerCase()
    .replace(/\b(?:movie|film|songs?|audio|mp3|bgm|original|soundtrack|motion|picture|tamil|hindi|telugu|malayalam|kannada)\b/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .trim();
}

/**
 * Splits multi-artist strings (e.g. "A.R. Rahman, Jonita Gandhi & Shreya Ghoshal")
 * into clean, canonical individual artist names while keeping "A.R. Rahman" intact.
 */
export function splitArtistNames(raw: string | null | undefined): string[] {
  if (!raw) return ['Unknown Artist'];
  const cleanedRaw = raw
    .replace(/\0/g, '')
    .replace(SITE_JUNK_RE, ' ')
    .replace(TRAILING_SITE_NAME_RE, '')
    .replace(BITRATE_RE, ' ')
    .replace(/^<unknown>$/i, '')
    .trim();

  if (!cleanedRaw || ONLY_SITE_RE.test(cleanedRaw)) {
    return ['Unknown Artist'];
  }

  // Split on common multi-artist delimiters without breaking initials like "A.R." or "G.V."
  const parts = cleanedRaw
    .split(/(?:\s*(?:,|;|&|\/)\s*|\s+(?:feat\.?|ft\.?|featuring|with|x)\s+)/i)
    .map((p) => cleanMusicTag(p, 120))
    .filter((p): p is string => Boolean(p) && !isJunkTag(p));

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const name of parts) {
    const key = name.toLowerCase().replace(/[^a-z0-9\p{L}\p{N}]+/gu, '');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(name);
  }

  return unique.length > 0 ? unique : ['Unknown Artist'];
}

export function cleanTrackTitleForSearch(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const withoutTrackNum = raw.replace(LEADING_TRACK_NUM_RE, '');
  const stripped = withoutTrackNum
    .replace(/\.(mp3|wav|flac|m4a|aac|ogg|opus)$/i, '')
    .replace(/__\d{10,14}$/, '')
    .replace(/\(from\s+["']?([^"')]+)["']?\)/gi, ' $1 ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:remix|official|lyric|audio|video|hd|hq|tamil|hindi|telugu|malayalam|kannada|ost)[^)]*\)/gi, ' ')
    .replace(/[_-]+/g, ' ')
    .trim();
  return cleanMusicTag(stripped, 140);
}

function decodeId3String(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  const enc = bytes[0];
  const data = bytes.subarray(1);
  try {
    if (enc === 1 || enc === 2) {
      if (data.length >= 2 && data[0] === 0xff && data[1] === 0xfe) {
        return new TextDecoder('utf-16le').decode(data.subarray(2));
      }
      if (data.length >= 2 && data[0] === 0xfe && data[1] === 0xff) {
        return new TextDecoder('utf-16be').decode(data.subarray(2));
      }
      return new TextDecoder(enc === 2 ? 'utf-16be' : 'utf-16le').decode(data);
    }
    if (enc === 3) {
      return new TextDecoder('utf-8').decode(data);
    }
    return new TextDecoder('iso-8859-1').decode(data);
  } catch {
    return '';
  }
}

function readUint32BE(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset] << 24) >>> 0) +
    ((buf[offset + 1] << 16) >>> 0) +
    ((buf[offset + 2] << 8) >>> 0) +
    (buf[offset + 3] >>> 0)
  );
}

function readSynchsafe(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset] & 0x7f) << 21) |
    ((buf[offset + 1] & 0x7f) << 14) |
    ((buf[offset + 2] & 0x7f) << 7) |
    (buf[offset + 3] & 0x7f)
  );
}

/**
 * Returns the full ID3v2 header byte length (including the 10-byte prefix) so callers
 * can fetch past large embedded cover art frames (APIC) to reach movie/artist text tags.
 */
export function getId3v2HeaderSize(buffer: ArrayBuffer): number | null {
  const buf = new Uint8Array(buffer);
  if (buf.length < 10) return null;
  if (buf[0] !== 0x49 || buf[1] !== 0x44 || buf[2] !== 0x33) return null;
  const tagSize = readSynchsafe(buf, 6);
  if (tagSize <= 0) return null;
  return 10 + tagSize;
}

export function parseId3v2Metadata(buffer: ArrayBuffer): ParsedTrackTags | null {
  const buf = new Uint8Array(buffer);
  if (buf.length < 10) return null;
  if (buf[0] !== 0x49 || buf[1] !== 0x44 || buf[2] !== 0x33) return null; // "ID3"

  const version = buf[3];
  if (version < 3 || version > 4) return null;

  const flags = buf[5];
  const tagSize = readSynchsafe(buf, 6);
  const end = Math.min(buf.length, 10 + tagSize);
  let pos = 10;

  // Skip extended header if present
  if ((flags & 0x40) !== 0 && pos + 4 <= end) {
    const extSize =
      version === 4 ? readSynchsafe(buf, pos) : readUint32BE(buf, pos);
    pos += version === 4 ? extSize : extSize + 4;
  }

  let tit2: string | null = null;
  let talb: string | null = null;
  let tpe1: string | null = null;
  let tpe2: string | null = null;
  let tcom: string | null = null;
  let tcon: string | null = null;
  let tyer: string | null = null;

  while (pos + 10 <= end) {
    const id = String.fromCharCode(buf[pos], buf[pos + 1], buf[pos + 2], buf[pos + 3]);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    let frameSize = version === 4 ? readSynchsafe(buf, pos + 4) : readUint32BE(buf, pos + 4);
    // Fallback for non-syncsafe ID3v2.4 sizes written by older taggers
    if (version === 4 && pos + 10 + frameSize > buf.length) {
      const alt = readUint32BE(buf, pos + 4);
      if (alt > 0 && pos + 10 + alt <= buf.length) frameSize = alt;
    }
    if (frameSize <= 0 || pos + 10 + frameSize > buf.length) break;

    if (
      id === 'TIT2' ||
      id === 'TALB' ||
      id === 'TPE1' ||
      id === 'TPE2' ||
      id === 'TCOM' ||
      id === 'TCON' ||
      id === 'TYER' ||
      id === 'TDRC'
    ) {
      const value = decodeId3String(buf.subarray(pos + 10, pos + 10 + frameSize));
      if (id === 'TIT2') tit2 = value;
      else if (id === 'TALB') talb = value;
      else if (id === 'TPE1') tpe1 = value;
      else if (id === 'TPE2') tpe2 = value;
      else if (id === 'TCOM') tcom = value;
      else if (id === 'TCON') tcon = value;
      else if (id === 'TYER' || id === 'TDRC') tyer = value;
    }

    pos += 10 + frameSize;
  }

  const title = cleanMusicTag(tit2, 200);
  const rawAlbum = cleanMusicTag(talb, 200);
  const album = rawAlbum ? normalizeAlbumName(rawAlbum) : null;
  // Prefer Music Director / Album Artist (TCOM / TPE2) for Tamil/film soundtracks, else Singers (TPE1)
  const composer = cleanMusicTag(tcom, 200) || cleanMusicTag(tpe2, 200);
  const singer = cleanMusicTag(tpe1, 200);
  const artist = composer || singer;
  const rawGenre = cleanMusicTag(tcon, 80);
  const genre =
    rawGenre && !/^\(\d+\)$/.test(rawGenre) && rawGenre.toLowerCase() !== 'music'
      ? rawGenre
      : null;
  const yearMatch = (tyer || '').match(/(19|20)\d{2}/);

  if (!title && (!album || album === 'Single') && !artist && !genre) return null;
  return {
    title,
    album: album && album !== 'Single' ? album : null,
    artist,
    genre,
    year: yearMatch ? yearMatch[0] : null,
  };
}

export async function extractAudioFileTags(file: File): Promise<ParsedTrackTags | null> {
  try {
    const slice = await file.slice(0, 512 * 1024).arrayBuffer();
    return parseId3v2Metadata(slice);
  } catch {
    return null;
  }
}
