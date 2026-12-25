import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import type { HistoryEntry, Song } from '@/types';

const REMINDER_KEY = 'without_daily_reminders_v1';
const LAST_WEB_NOTIFY_KEY = 'without_last_web_reminder_slot';
const CHANNEL_ID = 'without-mood';

export interface UserMoodProfile {
  peakHour: number | null;
  topGenre: string | null;
  topArtist: string | null;
  topSongTitle: string | null;
  moodLabel: string;
  daysSinceLastPlay: number;
}

function pickQuote(list: string[], seed: number): string {
  return list[Math.abs(seed) % list.length];
}

export function areRemindersEnabled(): boolean {
  try {
    return localStorage.getItem(REMINDER_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setRemindersEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(REMINDER_KEY, String(enabled));
  } catch {
    // Ignore
  }
}

/**
 * Backward-compatible helper returning only the predicted peak hour.
 */
export function predictPeakListeningHour(history: HistoryEntry[]): number | null {
  return analyzeUserMoodProfile(history, []).peakHour;
}

/**
 * Analyzes the user's REAL listening history + library to understand:
 * - What hour they usually press play (peakHour)
 * - Their favorite genre, artist, and most-played track
 * - Their inferred listening mood (Calm / Energetic / Night Owl / Reflective / Balanced)
 * - How many days since their last listening session
 */
export function analyzeUserMoodProfile(
  history: HistoryEntry[],
  songs: Song[]
): UserMoodProfile {
  const songMap = new Map<string, Song>();
  songs.forEach((s) => songMap.set(s.songId, s));

  const hourBuckets = new Array<number>(24).fill(0);
  const genreWeights = new Map<string, number>();
  const artistWeights = new Map<string, number>();

  let latestPlay = 0;
  let topSongTitle: string | null = null;
  let topSongScore = 0;

  for (const entry of history) {
    if (!entry.playedAt) continue;
    if (entry.playedAt > latestPlay) latestPlay = entry.playedAt;
    const weight = Math.max(1, Math.min(20, Number(entry.playCount || 1)));
    const h = new Date(entry.playedAt).getHours();
    hourBuckets[h] += weight;

    const song = songMap.get(entry.songId);
    if (song) {
      if (song.genre && song.genre !== 'Other') {
        genreWeights.set(song.genre, (genreWeights.get(song.genre) || 0) + weight);
      }
      if (song.artist && song.artist !== 'Unknown Artist') {
        artistWeights.set(song.artist, (artistWeights.get(song.artist) || 0) + weight);
      }
      if (weight > topSongScore) {
        topSongScore = weight;
        topSongTitle = song.title;
      }
    }
  }

  // Fallback to library composition if history is still small
  if (genreWeights.size === 0 && songs.length > 0) {
    for (const s of songs) {
      if (s.genre && s.genre !== 'Other') {
        genreWeights.set(s.genre, (genreWeights.get(s.genre) || 0) + 1);
      }
    }
  }

  let peakHour: number | null = null;
  let peakScore = 0;
  for (let h = 0; h < 24; h++) {
    if (hourBuckets[h] > peakScore) {
      peakScore = hourBuckets[h];
      peakHour = h;
    }
  }

  const pickTop = (map: Map<string, number>): string | null => {
    let bestKey: string | null = null;
    let bestVal = 0;
    for (const [k, v] of map.entries()) {
      if (v > bestVal) {
        bestVal = v;
        bestKey = k;
      }
    }
    return bestKey;
  };

  const topGenre = pickTop(genreWeights);
  const topArtist = pickTop(artistWeights);
  const daysSinceLastPlay =
    latestPlay > 0 ? Math.floor((Date.now() - latestPlay) / (24 * 60 * 60 * 1000)) : 0;

  const g = (topGenre || '').toLowerCase();
  let moodLabel = 'Balanced';
  if (/ambient|classical|lo-?fi|instrumental|acoustic|chill|sleep/.test(g)) {
    moodLabel = 'Calm & Reflective';
  } else if (/hip-?hop|rock|electronic|edm|metal|dance|pop|rap/.test(g)) {
    moodLabel = 'High Energy';
  } else if (/r&b|soul|jazz|indie|soundtrack/.test(g)) {
    moodLabel = 'Soulful & Deep';
  } else if (peakHour !== null && (peakHour >= 21 || peakHour < 5)) {
    moodLabel = 'Late-Night Listener';
  } else if (peakHour !== null && peakHour >= 5 && peakHour < 11) {
    moodLabel = 'Morning Groover';
  }

  return {
    peakHour,
    topGenre,
    topArtist,
    topSongTitle,
    moodLabel,
    daysSinceLastPlay,
  };
}

function buildPersonalizedMessages(profile: UserMoodProfile, daySeed: number) {
  const { topGenre, topArtist, topSongTitle, moodLabel, daysSinceLastPlay } = profile;

  const genreHint = topGenre ? `${topGenre} ` : '';
  const artistHint = topArtist ? ` by ${topArtist}` : '';
  const songHint = topSongTitle ? `"${topSongTitle}"` : 'your favorite song';

  const missedYou =
    daysSinceLastPlay >= 2
      ? `It’s been ${daysSinceLastPlay} days of quiet — feel free, press play on ${songHint}.`
      : null;

  const morningPool = [
    `Good morning! Your ${moodLabel} vibe is ready — feel free, start your day with ${genreHint}music.`,
    `Good morning. Press play on ${songHint}${artistHint} and feel the sound.`,
    `New day, fresh rhythm — understand the silence, then let music wake your mind.`,
  ];

  const afternoonPool = [
    `Good afternoon! Time for a ${genreHint}break — feel free, let the beat reset your focus.`,
    `Midday pause: understand the silence, then play ${songHint}.`,
    missedYou || `Good afternoon. ${topArtist ? `${topArtist} is` : 'Your playlist is'} waiting whenever you need a breather.`,
  ];

  const eveningPool = [
    `Good evening! Switch into your ${moodLabel} mood — feel the sound and unwind.`,
    missedYou || `Evening glow: put on ${songHint}${artistHint} and feel free in your own space.`,
    `Let the noise fade — your ${genreHint}tracks are ready for the evening.`,
  ];

  const nightPool = [
    `Good night. Understand the silence, drift softly with ${genreHint}melodies.`,
    `Quiet hours suit a ${moodLabel} soul — one calm track before rest.`,
    `Good night. Feel free, slow down, and let ${songHint} close your day gently.`,
  ];

  const peakPool = [
    `It’s your usual music hour! Your ${moodLabel} mood is calling — press play.`,
    `Right on time for ${songHint}${artistHint}. Feel free, feel the sound.`,
    `Your daily ${genreHint}window is here — step into WITHOUT and enjoy.`,
  ];

  return {
    morning: {
      title: 'Good Morning · WITHOUT',
      body: pickQuote(morningPool, daySeed),
    },
    afternoon: {
      title: 'Good Afternoon · WITHOUT',
      body: pickQuote(afternoonPool, daySeed + 1),
    },
    evening: {
      title: 'Good Evening · WITHOUT',
      body: pickQuote(eveningPool, daySeed + 2),
    },
    night: {
      title: 'Good Night · WITHOUT',
      body: pickQuote(nightPool, daySeed + 3),
    },
    peak: {
      title: `Time to Listen · ${moodLabel}`,
      body: pickQuote(peakPool, daySeed + 4),
    },
  };
}

export function getGreetingForHour(
  hour: number,
  history: HistoryEntry[] = [],
  songs: Song[] = []
): { title: string; body: string } {
  const profile = analyzeUserMoodProfile(history, songs);
  const msgs = buildPersonalizedMessages(profile, new Date().getDate());
  if (hour >= 5 && hour < 12) return msgs.morning;
  if (hour >= 12 && hour < 17) return msgs.afternoon;
  if (hour >= 17 && hour < 21) return msgs.evening;
  return msgs.night;
}

async function ensureAndroidChannel() {
  try {
    await LocalNotifications.createChannel({
      id: CHANNEL_ID,
      name: 'Daily Music Mood Reminders',
      description: 'Personalized morning, afternoon, evening, and night music vibes based on your listening habits.',
      importance: 4,
      visibility: 1,
      vibration: true,
    });
  } catch {
    // Ignore if already created or unsupported
  }
}

/**
 * Sends ONE immediate personalized test notification so users can preview their mood alert right away.
 */
export async function sendTestMoodNotification(
  history: HistoryEntry[],
  songs: Song[]
): Promise<{ sent: boolean; title: string; body: string }> {
  const msg = getGreetingForHour(new Date().getHours(), history, songs);

  if (Capacitor.isNativePlatform()) {
    try {
      await ensureAndroidChannel();
      let perm = await LocalNotifications.checkPermissions();
      if (perm.display !== 'granted') {
        perm = await LocalNotifications.requestPermissions();
      }
      if (perm.display !== 'granted') {
        return { sent: false, ...msg };
      }
      await LocalNotifications.schedule({
        notifications: [
          {
            id: 9099,
            title: msg.title,
            body: msg.body,
            channelId: CHANNEL_ID,
            smallIcon: 'ic_launcher',
            schedule: { at: new Date(Date.now() + 1000) },
          },
        ],
      });
      return { sent: true, ...msg };
    } catch {
      return { sent: false, ...msg };
    }
  }

  if (typeof Notification !== 'undefined') {
    if (Notification.permission === 'default') {
      await Notification.requestPermission().catch(() => 'denied');
    }
    if (Notification.permission === 'granted') {
      new Notification(msg.title, { body: msg.body, icon: '/icon-192.png' });
      return { sent: true, ...msg };
    }
  }
  return { sent: false, ...msg };
}

/**
 * Schedules daily mood-aware Good Morning, Good Afternoon, Good Evening, Good Night,
 * and predicted Peak-Hour reminders tailored to the user's real listening habits.
 */
export async function syncDailyMusicReminders(
  history: HistoryEntry[],
  songs: Song[] = [],
  askPermission = false
): Promise<boolean> {
  const enabled = areRemindersEnabled();
  const profile = analyzeUserMoodProfile(history, songs);
  const msgs = buildPersonalizedMessages(profile, new Date().getDate());

  if (Capacitor.isNativePlatform()) {
    try {
      await ensureAndroidChannel();
      const existing = await LocalNotifications.getPending();
      if (existing.notifications.length > 0) {
        await LocalNotifications.cancel({
          notifications: existing.notifications.map((n) => ({ id: n.id })),
        });
      }
      if (!enabled) return false;

      let perm = await LocalNotifications.checkPermissions();
      if (perm.display !== 'granted' && askPermission) {
        perm = await LocalNotifications.requestPermissions();
      }
      if (perm.display !== 'granted') return false;

      const schedules = [
        {
          id: 9001,
          ...msgs.morning,
          channelId: CHANNEL_ID,
          smallIcon: 'ic_launcher',
          schedule: { on: { hour: 8, minute: 0 }, allowWhileIdle: true },
        },
        {
          id: 9002,
          ...msgs.afternoon,
          channelId: CHANNEL_ID,
          smallIcon: 'ic_launcher',
          schedule: { on: { hour: 13, minute: 30 }, allowWhileIdle: true },
        },
        {
          id: 9003,
          ...msgs.evening,
          channelId: CHANNEL_ID,
          smallIcon: 'ic_launcher',
          schedule: { on: { hour: 18, minute: 30 }, allowWhileIdle: true },
        },
        {
          id: 9004,
          ...msgs.night,
          channelId: CHANNEL_ID,
          smallIcon: 'ic_launcher',
          schedule: { on: { hour: 22, minute: 0 }, allowWhileIdle: true },
        },
      ];

      if (profile.peakHour !== null && ![8, 13, 18, 22].includes(profile.peakHour)) {
        schedules.push({
          id: 9005,
          ...msgs.peak,
          channelId: CHANNEL_ID,
          smallIcon: 'ic_launcher',
          schedule: { on: { hour: profile.peakHour, minute: 0 }, allowWhileIdle: true },
        });
      }

      await LocalNotifications.schedule({ notifications: schedules });
      return true;
    } catch {
      return false;
    }
  }

  // Web / PWA: show a gentle mood-aware notification once per time slot if permitted
  if (!enabled || typeof Notification === 'undefined') return false;
  if (Notification.permission === 'default' && askPermission) {
    await Notification.requestPermission().catch(() => 'denied');
  }
  if (Notification.permission !== 'granted') return false;

  const now = new Date();
  const hour = now.getHours();
  const slot =
    hour >= 5 && hour < 12
      ? 'morning'
      : hour >= 12 && hour < 17
        ? 'afternoon'
        : hour >= 17 && hour < 21
          ? 'evening'
          : 'night';
  const slotKey = `${now.toDateString()}-${slot}`;
  try {
    if (localStorage.getItem(LAST_WEB_NOTIFY_KEY) === slotKey) return true;
    localStorage.setItem(LAST_WEB_NOTIFY_KEY, slotKey);
  } catch {
    return true;
  }
  const msg = getGreetingForHour(hour, history, songs);
  try {
    new Notification(msg.title, { body: msg.body, icon: '/icon-192.png' });
  } catch {
    // Ignore browser notification restrictions
  }
  return true;
}
