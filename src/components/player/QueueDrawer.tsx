import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Trash2, X } from 'lucide-react';
import { usePlayer } from '@/contexts/PlayerContext';
import { ArtworkImage } from '@/components/common/ArtworkImage';
import { formatTrackDuration } from '@/utils/format';
import { cn } from '@/utils/cn';

const QUEUE_WINDOW_SIZE = 60;

export function QueueDrawer() {
  const {
    queue,
    queueIndex,
    isQueueOpen,
    setQueueOpen,
    playSong,
    removeFromQueue,
    clearQueue,
  } = usePlayer();
  const [windowExtra, setWindowExtra] = useState(0);

  useEffect(() => {
    setWindowExtra(0);
  }, [isQueueOpen, queueIndex]);

  // Show a smooth window around the active track instead of mounting 1,079 DOM rows at once
  const { windowStart, visibleQueue, remainingAfter } = useMemo(() => {
    if (!isQueueOpen || queue.length === 0) {
      return { windowStart: 0, visibleQueue: [] as typeof queue, remainingAfter: 0 };
    }
    const start = Math.max(0, queueIndex >= 0 ? queueIndex - 5 : 0);
    const end = Math.min(queue.length, start + QUEUE_WINDOW_SIZE + windowExtra);
    return {
      windowStart: start,
      visibleQueue: queue.slice(start, end),
      remainingAfter: Math.max(0, queue.length - end),
    };
  }, [isQueueOpen, queue, queueIndex, windowExtra]);

  return (
    <AnimatePresence>
      {isQueueOpen && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setQueueOpen(false)}
            className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px]"
          />
          <motion.aside
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="fixed bottom-0 right-0 top-0 z-[60] flex w-full max-w-sm flex-col border-l border-white/10 bg-obsidian/95 backdrop-blur-2xl shadow-surface"
          >
            <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-4">
              <div>
                <h2 className="font-display text-base font-semibold text-white">Playback Queue</h2>
                <p className="text-xs text-zinc-500">{queue.length} track{queue.length === 1 ? '' : 's'}</p>
              </div>
              <div className="flex items-center gap-1">
                {queue.length > 1 && (
                  <button type="button" onClick={clearQueue} className="btn-ghost text-xs">
                    Clear
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setQueueOpen(false)}
                  className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/5 hover:text-white"
                  aria-label="Close queue"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-1">
              {queue.length === 0 ? (
                <p className="p-8 text-center text-sm text-zinc-500">Your queue is empty.</p>
              ) : (
                <>
                  {windowStart > 0 && (
                    <p className="px-3 py-1 text-[11px] text-zinc-500">
                      Showing from track #{windowStart + 1} of {queue.length}
                    </p>
                  )}
                  {visibleQueue.map((song, offset) => {
                    const idx = windowStart + offset;
                    const isCurrent = idx === queueIndex;
                    return (
                      <div
                        key={`${song.songId}-${idx}`}
                        className={cn(
                          'cv-row group flex items-center gap-3 rounded-xl px-2.5 py-2 transition',
                          isCurrent ? 'bg-violet-500/15 border border-violet-500/25' : 'border border-transparent hover:bg-white/5'
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => void playSong(song, queue)}
                          className="flex min-w-0 flex-1 items-center gap-3 text-left"
                        >
                          <ArtworkImage
                            objectKey={song.artworkObjectKey}
                            song={song}
                            alt={song.title}
                            fallbackText={song.title}
                            className="h-10 w-10 shrink-0 rounded-lg"
                          />
                          <div className="min-w-0 flex-1">
                            <p
                              className={cn(
                                'truncate text-sm font-medium',
                                isCurrent ? 'text-violet-300' : 'text-white'
                              )}
                            >
                              {song.title}
                            </p>
                            <p className="truncate text-xs text-zinc-500">{song.artist}</p>
                          </div>
                        </button>
                        <span className="text-[11px] tabular-nums text-zinc-500">
                          {formatTrackDuration(song.duration)}
                        </span>
                        {!isCurrent && (
                          <button
                            type="button"
                            onClick={() => removeFromQueue(idx)}
                            className="rounded-lg p-1 text-zinc-500 opacity-0 transition hover:bg-white/10 hover:text-rose-400 group-hover:opacity-100"
                            aria-label="Remove from queue"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {remainingAfter > 0 && (
                    <button
                      type="button"
                      onClick={() => setWindowExtra((prev) => prev + QUEUE_WINDOW_SIZE)}
                      className="btn-secondary mt-2 w-full py-2 text-xs"
                    >
                      Show {Math.min(QUEUE_WINDOW_SIZE, remainingAfter)} More ({remainingAfter} remaining)
                    </button>
                  )}
                </>
              )}
            </div>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}
