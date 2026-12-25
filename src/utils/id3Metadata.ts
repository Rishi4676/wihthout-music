export interface ParsedTrackTags {
  title: string | null;
  album: string | null; // Movie / Album name
  artist: string | null; // Music artist / composer / singer
  genre: string | null;
  year: string | null;
}

const SITE_JUNK_RE =
  /\s*[-–—|•]?\s*\b(?:www\.)?(?:masstamilan|mass tamilan|starmusiq|tamilanda|tamilwire|isaimini|tamiltunes|kuttyweb|kuttywap|paglasongs|songspk|mp3mad|djpunjab|mr-jatt|pendujatt|jiosaavn|gaana|wynk|spotifydown|y2mate|ytmp3|savetube)\.(?:com|org|net|io|dev|fm|in|co|cc|se|info|xyz|biz|tv|me|site|link)\b\s*/gi;

const TRAILING_SITE_NAME_RE =
  /\s*[-–—|•]\s*(?:masstamilan|starmusiq|isaimini|tamiltunes|paglasongs|kuttyweb|tamilanda)\b.*$/gi;

const BITRATE_RE = /\s*[\[(]\s*(?:128|160|192|256|320)\s*k(?:bps)?\s*[\])]\s*/gi;
const ONLY_SITE_RE = /^(?:www\.)?(?:masstamilan|starmusiq|isaimini|tamiltunes|paglasongs|kuttyweb|unknown|single)/i;

export function cleanMusicTag(raw: string | null | undefined, maxLen = 200): string | null {
  if (!raw) return null;
  let s = raw
    .replace(/\0/g, '')
    .replace(SITE_JUNK_RE, ' ')
    .replace(TRAILING_SITE_NAME_RE, '')
    .replace(BITRATE_RE, ' ')
    .replace(/\b(?:lyric\s*video|official\s*(?:music\s*)?video|full\s*video\s*song|hq\s*audio)\b/gi, ' ')
    .replace(/^[-–—_\s]+|[-–—_\s]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!s || ONLY_SITE_RE.test(s)) return null;
  // Normalize common Tamil composer spacing
  s = s
    .replace(/\bA\.?R\.?\s*Rahman\b/gi, 'A.R. Rahman')
    .replace(/\bG\.?\s*V\.?\s*Prakash(?:\s*Kumar)?\b/gi, 'G.V. Prakash Kumar')
    .replace(/\bS\.?\s*P\.?\s*Balasubrahmanyam\b/gi, 'S.P. Balasubrahmanyam')
    .replace(/\bYuvan\s*Shankar\s*Raja\b/gi, 'Yuvan Shankar Raja')
    .replace(/\bAnirudh\s*Ravichander\b/gi, 'Anirudh Ravichander')
    .replace(/\bHarris\s*Jayaraj\b/gi, 'Harris Jayaraj')
    .replace(/\bSanthosh\s*Narayanan\b/gi, 'Santhosh Narayanan')
    .replace(/\bD\.?\s*Imman\b/gi, 'D. Imman')
    .replace(/\bDeva\b/g, 'Deva');

  if (s.length > maxLen) s = s.slice(0, maxLen).trim();
  return s || null;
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

export function parseId3v2Metadata(buffer: ArrayBuffer): ParsedTrackTags | null {
  const buf = new Uint8Array(buffer);
  if (buf.length < 10) return null;
  if (buf[0] !== 0x49 || buf[1] !== 0x44 || buf[2] !== 0x33) return null; // "ID3"

  const version = buf[3];
  if (version < 3 || version > 4) return null;

  const tagSize = readSynchsafe(buf, 6);
  const end = Math.min(buf.length, 10 + tagSize);
  let pos = 10;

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
    const frameSize = version === 4 ? readSynchsafe(buf, pos + 4) : readUint32BE(buf, pos + 4);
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
  const album = cleanMusicTag(talb, 200);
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

  if (!title && !album && !artist && !genre) return null;
  return {
    title,
    album,
    artist,
    genre,
    year: yearMatch ? yearMatch[0] : null,
  };
}

export async function extractAudioFileTags(file: File): Promise<ParsedTrackTags | null> {
  try {
    const slice = await file.slice(0, 131_072).arrayBuffer();
    return parseId3v2Metadata(slice);
  } catch {
    return null;
  }
}
