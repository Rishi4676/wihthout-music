import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';
import { getFileExtension } from '@/utils/audioValidation';

export type OptimizationPreset = 'opus-112' | 'opus-80' | 'aac-128' | 'original';

export interface OptimizationPresetInfo {
  id: OptimizationPreset;
  label: string;
  shortLabel: string;
  description: string;
  approxPer4Min: string;
  outputExt: string;
  outputMime: string;
}

export const OPTIMIZATION_PRESETS: OptimizationPresetInfo[] = [
  {
    id: 'original',
    label: 'Fast Upload — Original File (Recommended)',
    shortLabel: 'Original',
    description: 'Uploads straight to cloud in seconds with zero conversion wait. Best for MP3/M4A files.',
    approxPer4Min: 'Instant · Source size',
    outputExt: '',
    outputMime: '',
  },
  {
    id: 'aac-128',
    label: 'Compress — AAC / M4A 128 kbps (All Phones)',
    shortLabel: 'AAC 128k',
    description: 'Works on EVERY device including iPhone, Safari, Android & desktop. Slower first upload while shrinking.',
    approxPer4Min: '~3.8 MB / song',
    outputExt: 'm4a',
    outputMime: 'audio/mp4',
  },
  {
    id: 'opus-112',
    label: 'Compress — OPUS 112 kbps (Balanced)',
    shortLabel: 'OPUS 112k',
    description: 'Shrinks large MP3/WAV/FLAC by ~60–75% for Chrome, Edge, Firefox & Android (extra browser encoding time).',
    approxPer4Min: '~3.4 MB / song',
    outputExt: 'ogg',
    outputMime: 'audio/ogg',
  },
  {
    id: 'opus-80',
    label: 'Compress — OPUS 80 kbps (Smallest Size)',
    shortLabel: 'OPUS 80k',
    description: 'Fits ~4,000+ songs into 10 GB free storage (extra browser encoding time).',
    approxPer4Min: '~2.4 MB / song',
    outputExt: 'ogg',
    outputMime: 'audio/ogg',
  },
];

// Single-threaded ffmpeg.wasm core — does NOT require COOP/COEP headers,
// keeping Firebase Google Sign-In popup and cross-origin artwork working smoothly.
const FFMPEG_CORE_BASE_URL = 'https://unpkg.com/@ffmpeg/core@0.12.6/dist/esm';

let ffmpegInstance: FFmpeg | null = null;
let loadPromise: Promise<FFmpeg> | null = null;

async function getFFmpeg(): Promise<FFmpeg> {
  if (ffmpegInstance && ffmpegInstance.loaded) return ffmpegInstance;
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    const ffmpeg = new FFmpeg();
    const coreURL = await toBlobURL(`${FFMPEG_CORE_BASE_URL}/ffmpeg-core.js`, 'text/javascript');
    const wasmURL = await toBlobURL(`${FFMPEG_CORE_BASE_URL}/ffmpeg-core.wasm`, 'application/wasm');
    await ffmpeg.load({ coreURL, wasmURL });
    ffmpegInstance = ffmpeg;
    return ffmpeg;
  })().catch((err) => {
    loadPromise = null;
    throw err;
  });

  return loadPromise;
}

export interface OptimizeResult {
  file: File;
  optimized: boolean;
  originalBytes: number;
  finalBytes: number;
  savedPercent: number;
  note?: string;
}

export async function optimizeAudioFile(
  file: File,
  preset: OptimizationPreset,
  onProgress?: (percent: number) => void
): Promise<OptimizeResult> {
  const originalBytes = file.size;

  if (preset === 'original') {
    return { file, optimized: false, originalBytes, finalBytes: originalBytes, savedPercent: 0 };
  }

  // Skip already-tiny files (< 1.5 MB) — unlikely to gain meaningful savings
  if (file.size < 1.5 * 1024 * 1024) {
    return {
      file,
      optimized: false,
      originalBytes,
      finalBytes: originalBytes,
      savedPercent: 0,
      note: 'Already compact — kept original file.',
    };
  }

  const info = OPTIMIZATION_PRESETS.find((p) => p.id === preset);
  if (!info) {
    return { file, optimized: false, originalBytes, finalBytes: originalBytes, savedPercent: 0 };
  }

  const inputExt = getFileExtension(file.name) || 'audio';
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const inputName = `in-${id}.${inputExt}`;
  const outputName = `out-${id}.${info.outputExt}`;

  const ffmpeg = await getFFmpeg();

  const progressHandler = ({ progress }: { progress: number }) => {
    if (onProgress && Number.isFinite(progress)) {
      onProgress(Math.min(99, Math.max(0, Math.round(progress * 100))));
    }
  };
  ffmpeg.on('progress', progressHandler);

  try {
    await ffmpeg.writeFile(inputName, await fetchFile(file));

    const args =
      preset === 'opus-112'
        ? ['-i', inputName, '-vn', '-c:a', 'libopus', '-b:a', '112k', '-vbr', 'on', '-application', 'audio', outputName]
        : preset === 'opus-80'
          ? ['-i', inputName, '-vn', '-c:a', 'libopus', '-b:a', '80k', '-vbr', 'on', '-application', 'audio', outputName]
          : ['-i', inputName, '-vn', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', outputName];

    const exitCode = await ffmpeg.exec(args);
    if (exitCode !== 0) {
      throw new Error(`Encoder exited with code ${exitCode}`);
    }

    const rawData = await ffmpeg.readFile(outputName);
    const bytes = rawData instanceof Uint8Array ? new Uint8Array(rawData) : new TextEncoder().encode(String(rawData));

    // Only keep optimized file if it saves at least 5%
    if (bytes.byteLength === 0 || bytes.byteLength >= originalBytes * 0.95) {
      return {
        file,
        optimized: false,
        originalBytes,
        finalBytes: originalBytes,
        savedPercent: 0,
        note: 'Original was already compact — kept original quality.',
      };
    }

    const baseName = file.name.replace(/\.[^/.]+$/, '');
    const optimizedFile = new File([bytes], `${baseName}.${info.outputExt}`, {
      type: info.outputMime,
      lastModified: file.lastModified,
    });
    const savedPercent = Math.round(((originalBytes - optimizedFile.size) / originalBytes) * 100);

    onProgress?.(100);
    return {
      file: optimizedFile,
      optimized: true,
      originalBytes,
      finalBytes: optimizedFile.size,
      savedPercent,
      note: `Saved ${savedPercent}% (${info.shortLabel})`,
    };
  } finally {
    ffmpeg.off('progress', progressHandler);
    await ffmpeg.deleteFile(inputName).catch(() => undefined);
    await ffmpeg.deleteFile(outputName).catch(() => undefined);
  }
}
