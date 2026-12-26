/**
 * Zero-dependency browser-side embedded cover art extractor & compressor.
 * Supports:
 * - MP3 (ID3v2.3 / ID3v2.4 APIC frames and ID3v2.2 PIC frames)
 * - M4A / MP4 / AAC (covr atom)
 * - FLAC (METADATA_BLOCK_PICTURE, block type 6)
 *
 * Also provides `compressArtworkToJpeg()` to resize/compress covers to 512x512 JPEG (~25-50 KB)
 * so cloud storage usage stays minimal and lock-screen notification images load instantly.
 */

function readSyncSafeUint32(view: DataView, offset: number): number {
  return (
    ((view.getUint8(offset) & 0x7f) << 21) |
    ((view.getUint8(offset + 1) & 0x7f) << 14) |
    ((view.getUint8(offset + 2) & 0x7f) << 7) |
    (view.getUint8(offset + 3) & 0x7f)
  );
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length && offset + i < bytes.length; i += 1) {
    out += String.fromCharCode(bytes[offset + i]);
  }
  return out;
}

function findNullTerminator(bytes: Uint8Array, start: number, encoding: number, end: number): number {
  if (encoding === 1 || encoding === 2) {
    // UTF-16 (two zero bytes aligned by 2 from start)
    for (let i = start; i + 1 < end; i += 2) {
      if (bytes[i] === 0 && bytes[i + 1] === 0) return i + 2;
    }
    return end;
  }
  for (let i = start; i < end; i += 1) {
    if (bytes[i] === 0) return i + 1;
  }
  return end;
}

function sliceByImageMagic(bytes: Uint8Array, start: number, end: number): File | null {
  // Scans directly for JPEG (FF D8 FF), PNG (89 50 4E 47), or WebP (RIFF...WEBP) headers
  // so UTF-16 descriptions, BOMs, or malformed ID3 tags never corrupt extracted cover art.
  const limit = Math.min(end, start + 256);
  for (let i = start; i < limit - 12; i += 1) {
    if (bytes[i] === 0xff && bytes[i + 1] === 0xd8 && bytes[i + 2] === 0xff) {
      const img = bytes.slice(i, end);
      if (img.byteLength > 200) {
        return new File([img], 'cover.jpg', { type: 'image/jpeg' });
      }
    }
    if (
      bytes[i] === 0x89 &&
      bytes[i + 1] === 0x50 &&
      bytes[i + 2] === 0x4e &&
      bytes[i + 3] === 0x47
    ) {
      const img = bytes.slice(i, end);
      if (img.byteLength > 200) {
        return new File([img], 'cover.png', { type: 'image/png' });
      }
    }
    if (
      bytes[i] === 0x52 &&
      bytes[i + 1] === 0x49 &&
      bytes[i + 2] === 0x46 &&
      bytes[i + 3] === 0x46 &&
      bytes[i + 8] === 0x57 &&
      bytes[i + 9] === 0x45 &&
      bytes[i + 10] === 0x42 &&
      bytes[i + 11] === 0x50
    ) {
      const img = bytes.slice(i, end);
      if (img.byteLength > 200) {
        return new File([img], 'cover.webp', { type: 'image/webp' });
      }
    }
  }
  return null;
}

function extractId3Artwork(bytes: Uint8Array): File | null {
  if (bytes.length < 10 || readAscii(bytes, 0, 3) !== 'ID3') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = bytes[3];
  const flags = bytes[5];
  const tagSize = Math.min(bytes.length - 10, readSyncSafeUint32(view, 6));
  const tagEnd = 10 + tagSize;
  let offset = 10;

  // Skip extended header if present
  if ((flags & 0x40) !== 0 && offset + 4 <= tagEnd) {
    const extSize =
      version === 4 ? readSyncSafeUint32(view, offset) : view.getUint32(offset, false);
    offset += version === 4 ? extSize : extSize + 4;
  }

  while (offset < tagEnd - 6) {
    if (version === 2) {
      const frameId = readAscii(bytes, offset, 3);
      if (frameId === '\0\0\0') break;
      const frameSize =
        (bytes[offset + 3] << 16) | (bytes[offset + 4] << 8) | bytes[offset + 5];
      const frameStart = offset + 6;
      const frameEnd = frameStart + frameSize;
      if (frameSize <= 0 || frameEnd > tagEnd) break;

      if (frameId === 'PIC' && frameSize > 6) {
        const byMagic = sliceByImageMagic(bytes, frameStart + 4, frameEnd);
        if (byMagic) return byMagic;
      }
      offset = frameEnd;
    } else {
      if (offset + 10 > tagEnd) break;
      const frameId = readAscii(bytes, offset, 4);
      if (!/^[A-Z0-9]{4}$/.test(frameId)) break;
      let frameSize =
        version === 4 ? readSyncSafeUint32(view, offset + 4) : view.getUint32(offset + 4, false);
      // Fallback for non-syncsafe ID3v2.4 sizes written by older taggers
      if (version === 4 && offset + 10 + frameSize > tagEnd) {
        const alt = view.getUint32(offset + 4, false);
        if (alt > 0 && offset + 10 + alt <= tagEnd) frameSize = alt;
      }
      const frameStart = offset + 10;
      const frameEnd = frameStart + frameSize;
      if (frameSize <= 0 || frameEnd > tagEnd) break;

      if (frameId === 'APIC' && frameSize > 4) {
        const byMagic = sliceByImageMagic(bytes, frameStart + 1, frameEnd);
        if (byMagic) return byMagic;
        const encoding = bytes[frameStart];
        const mimeEnd = findNullTerminator(bytes, frameStart + 1, 0, frameEnd);
        const rawMime = readAscii(bytes, frameStart + 1, Math.max(0, mimeEnd - frameStart - 2)).toLowerCase();
        const mime = rawMime.includes('png')
          ? 'image/png'
          : rawMime.includes('webp')
            ? 'image/webp'
            : 'image/jpeg';
        const dataStart = findNullTerminator(bytes, mimeEnd + 1, encoding, frameEnd);
        const imgBytes = bytes.slice(dataStart, frameEnd);
        if (imgBytes.byteLength > 200) {
          const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
          return new File([imgBytes], `cover.${ext}`, { type: mime });
        }
      }
      offset = frameEnd;
    }
  }
  return null;
}

function extractFlacArtwork(bytes: Uint8Array): File | null {
  if (bytes.length < 8 || readAscii(bytes, 0, 4) !== 'fLaC') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 4;

  while (offset + 4 <= bytes.length) {
    const header = bytes[offset];
    const isLast = (header & 0x80) !== 0;
    const blockType = header & 0x7f;
    const blockLen =
      (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3];
    const start = offset + 4;
    const end = start + blockLen;
    if (end > bytes.length) break;

    if (blockType === 6 && blockLen > 32) {
      let p = start + 4; // skip picture type
      const mimeLen = view.getUint32(p, false);
      p += 4;
      if (p + mimeLen > end) break;
      const rawMime = readAscii(bytes, p, mimeLen).toLowerCase();
      p += mimeLen;
      if (p + 4 > end) break;
      const descLen = view.getUint32(p, false);
      p += 4 + descLen + 16; // skip description + width/height/depth/colors
      if (p + 4 > end) break;
      const dataLen = view.getUint32(p, false);
      p += 4;
      if (dataLen > 100 && p + dataLen <= end) {
        const mime = rawMime.includes('png')
          ? 'image/png'
          : rawMime.includes('webp')
            ? 'image/webp'
            : 'image/jpeg';
        const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
        return new File([bytes.slice(p, p + dataLen)], `cover.${ext}`, { type: mime });
      }
    }

    if (isLast) break;
    offset = end;
  }
  return null;
}

function extractMp4Artwork(bytes: Uint8Array): File | null {
  if (bytes.length < 16 || readAscii(bytes, 4, 4) !== 'ftyp') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const containers = new Set(['moov', 'udta', 'meta', 'ilst']);

  const scan = (start: number, end: number): File | null => {
    let offset = start;
    while (offset + 8 <= end) {
      let size = view.getUint32(offset, false);
      const type = readAscii(bytes, offset + 4, 4);
      let headerSize = 8;
      if (size === 0) size = end - offset;
      else if (size === 1 && offset + 16 <= end) {
        size = Number(view.getBigUint64(offset + 8, false));
        headerSize = 16;
      }
      if (size < headerSize || offset + size > end) break;

      if (type === 'covr') {
        const innerStart = offset + headerSize;
        if (innerStart + 16 <= offset + size) {
          const dataSize = view.getUint32(innerStart, false);
          const dataType = readAscii(bytes, innerStart + 4, 4);
          if (dataType === 'data' && dataSize > 16 && innerStart + dataSize <= offset + size) {
            const flag = view.getUint32(innerStart + 8, false);
            const mime = flag === 14 ? 'image/png' : 'image/jpeg';
            const ext = flag === 14 ? 'png' : 'jpg';
            const img = bytes.slice(innerStart + 16, innerStart + dataSize);
            if (img.byteLength > 100) {
              return new File([img], `cover.${ext}`, { type: mime });
            }
          }
        }
      } else if (containers.has(type)) {
        const childStart = offset + headerSize + (type === 'meta' ? 4 : 0);
        const found = scan(childStart, offset + size);
        if (found) return found;
      }
      offset += size;
    }
    return null;
  };

  return scan(0, bytes.length);
}

/**
 * Returns the full ID3v2 header byte length (including the 10-byte prefix) when
 * `bytes` starts with an ID3v2 tag, or null if not an ID3v2 stream.
 */
export function getRequiredId3HeaderBytes(bytes: Uint8Array): number | null {
  if (bytes.length < 10 || readAscii(bytes, 0, 3) !== 'ID3') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tagSize = readSyncSafeUint32(view, 6);
  if (tagSize <= 0) return null;
  return 10 + tagSize;
}

/**
 * Extracts raw embedded cover art bytes from an audio header chunk (MP3, FLAC, M4A)
 * without canvas re-compression. Fast for in-memory blob display.
 */
export function extractRawEmbeddedArtwork(bytes: Uint8Array): File | null {
  try {
    return extractId3Artwork(bytes) || extractFlacArtwork(bytes) || extractMp4Artwork(bytes);
  } catch {
    return null;
  }
}

/**
 * Extracts embedded album artwork from an audio file (MP3, FLAC, M4A) without external dependencies.
 * Reads only the leading portion (up to 8 MB) for speed and low memory usage.
 */
export async function extractEmbeddedArtwork(file: File): Promise<File | null> {
  try {
    const sliceSize = Math.min(file.size, 8 * 1024 * 1024);
    const buffer = await file.slice(0, sliceSize).arrayBuffer();
    const bytes = new Uint8Array(buffer);

    const extracted = extractRawEmbeddedArtwork(bytes);

    if (!extracted) return null;
    return await compressArtworkToJpeg(extracted, 512, 0.84);
  } catch {
    return null;
  }
}

/**
 * Resizes and compresses any artwork image to a crisp square-bounded JPEG (default max 512px)
 * so cover images stay around ~25-50 KB in cloud storage and load fast in notifications.
 */
export async function compressArtworkToJpeg(
  file: File,
  maxSize = 512,
  quality = 0.84
): Promise<File> {
  if (typeof document === 'undefined' || !file.type.startsWith('image/')) {
    return file;
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = url;
    });

    const ratio = Math.min(1, maxSize / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const width = Math.max(1, Math.round(img.naturalWidth * ratio));
    const height = Math.max(1, Math.round(img.naturalHeight * ratio));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;

    ctx.drawImage(img, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', quality)
    );
    if (!blob || blob.size === 0) return file;

    // Keep original if it was already smaller JPEG/PNG/WebP and within maxSize
    if (ratio === 1 && blob.size >= file.size && file.size <= 150 * 1024) {
      return file;
    }

    const baseName = file.name.replace(/\.[^/.]+$/, '') || 'cover';
    return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' });
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function detectArtworkMimeType(objectKeyOrUrl: string | null | undefined): string {
  const clean = (objectKeyOrUrl || '').split('?')[0].toLowerCase();
  if (clean.endsWith('.png')) return 'image/png';
  if (clean.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}
