import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import type { HistoryEntry } from '@/types';

const REMINDER_KEY = 'without_daily_reminders_v1';
const LAST_WEB_NOTIFY_KEY = 'without_last_web_reminder_slot';

const MORNING_QUOTES = [
  'Good morning! It’s time to listen to music — feel free, let the first beat guide your day.',
  'Good morning. Feel the sound, breathe easy, and start your morning right.',
  'Rise softly — your favorite tracks are waiting in WITHOUT.',
];

const AFTERNOON_QUOTES = [
  'Good afternoon! Take a quick break — understand the silence, then let music fill it.',
  'Midday reset: put your headphones on and feel free for a song or two.',
  'Good afternoon. A single track can change your whole mood — press play.',
];

const EVENING_QUOTES = [
  'Good evening! Slow down, feel the sound, and unwind in your own space.',
  'Evening vibe check — close the noise outside and feel free inside WITHOUT.',
  'The day is fading. Let your evening playlist take over.',
];

const NIGHT_QUOTES = [
  'Good night. Understand the silence, drift softly with calm sounds.',
  'Night falls — time for quiet melodies and peaceful listening.',
  'Good night. One gentle track before sleep — feel free and rest easy.',
];

function pickQuote(list: string[], seed: number): string {
  return list[Math.abs(seed) % list.length];
}

export function areRemindersEnabled(): boolean {
  try {
    const val = localStorage.getItem(REMINDER_KEY);
    return val !== 'false'; // Enabled by default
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
 * Predicts the user's favorite listening hour from their real Firestore playback history
 * (falls back to 20:00 if there isn't enough history yet).
 */
export function predictPeakListeningHour(history: HistoryEntry[]): number | null {
  if (!history || history.length < 3) return null;
  const buckets = new Array<number>(24).fill(0);
  for (const entry of history) {
    if (!entry.playedAt) continue;
    const h = new Date(entry.playedAt).getHours();
    const weight = Math.max(1, Math.min(10, Number(entry.playCount || 1)));
    buckets[h] += weight;
  }
  let bestHour = -1;
  let bestScore = 0;
  for (let h = 0; h < 24; h++) {
    if (buckets[h] > bestScore) {
      bestScore = buckets[h];
      bestHour = h;
    }
  }
  return bestHour >= 0 ? bestHour : null;
}

export function getGreetingForHour(hour: number): { title: string; body: string } {
  const daySeed = new Date().getDate();
  if (hour >= 5 && hour < 12) {
    return { title: 'Good Morning · WITHOUT', body: pickQuote(MORNING_QUOTES, daySeed) };
  }
  if (hour >= 12 && hour < 17) {
    return { title: 'Good Afternoon · WITHOUT', body: pickQuote(AFTERNOON_QUOTES, daySeed) };
  }
  if (hour >= 17 && hour < 21) {
    return { title: 'Good Evening · WITHOUT', body: pickQuote(EVENING_QUOTES, daySeed) };
  }
  return { title: 'Good Night · WITHOUT', body: pickQuote(NIGHT_QUOTES, daySeed) };
}

/**
 * Schedules daily Good Morning, Good Afternoon, Good Night, and personalized Peak-Hour
 * music reminders on Android using native LocalNotifications (free, works even when app is closed!).
 */
export async function syncDailyMusicReminders(
  history: HistoryEntry[],
  askPermission = false
): Promise<boolean> {
  const enabled = areRemindersEnabled();

  if (Capacitor.isNativePlatform()) {
    try {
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

      const daySeed = new Date().getDate();
      const peakHour = predictPeakListeningHour(history);

      const schedules = [
        {
          id: 9001,
          title: 'Good Morning · WITHOUT',
          body: pickQuote(MORNING_QUOTES, daySeed),
          schedule: { on: { hour: 8, minute: 0 }, allowWhileIdle: true },
        },
        {
          id: 9002,
          title: 'Good Afternoon · WITHOUT',
          body: pickQuote(AFTERNOON_QUOTES, daySeed + 1),
          schedule: { on: { hour: 13, minute: 30 }, allowWhileIdle: true },
        },
        {
          id: 9003,
          title: 'Good Evening · WITHOUT',
          body: pickQuote(EVENING_QUOTES, daySeed + 2),
          schedule: { on: { hour: 18, minute: 30 }, allowWhileIdle: true },
        },
        {
          id: 9004,
          title: 'Good Night · WITHOUT',
          body: pickQuote(NIGHT_QUOTES, daySeed + 3),
          schedule: { on: { hour: 22, minute: 0 }, allowWhileIdle: true },
        },
      ];

      // Add a smart personalized reminder at the user's predicted peak hour (if not colliding)
      if (peakHour !== null && ![8, 13, 18, 22].includes(peakHour)) {
        schedules.push({
          id: 9005,
          title: 'Your Usual Vibe Time · WITHOUT',
          body: 'It’s usually when you press play — feel free, feel the sound, and enjoy your music.',
          schedule: { on: { hour: peakHour, minute: 0 }, allowWhileIdle: true },
        });
      }

      await LocalNotifications.schedule({
        notifications: schedules.map((n) => ({
          ...n,
          smallIcon: 'ic_launcher',
        })),
      });
      return true;
    } catch {
      return false;
    }
  }

  // Web / PWA: show a gentle greeting notification once per time slot if permitted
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
  const { title, body } = getGreetingForHour(hour);
  try {
    new Notification(title, { body, icon: '/icon-192.png' });
  } catch {
    // Ignore browser notification restrictions
  }
  return true;
}
