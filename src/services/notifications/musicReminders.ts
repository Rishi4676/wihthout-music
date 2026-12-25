import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import type { HistoryEntry, Song } from '@/types';

const REMINDER_KEY = 'without_daily_reminders_v1';
const COMEBACK_DELAY_KEY = 'without_comeback_delay_mins_v1';
const LAST_WEB_NOTIFY_KEY = 'without_last_web_reminder_slot';
const CHANNEL_ID = 'without-mood';
const UPDATE_CHANNEL_ID = 'without-updates';
const SMALL_ICON = 'ic_stat_without';
const ICON_COLOR = '#8B5CF6';

const DAILY_IDS = [9001, 9002, 9003, 9004, 9005];
const COMEBACK_ID = 9010;
const UPDATE_NOTIFY_ID = 9100;
const UPLOAD_DONE_NOTIFY_ID = 9102;
const TEST_INSTANT_ID = 9099;
const TEST_AFTER_CLOSE_ID = 9098;
const LAST_NOTIFIED_UPDATE_KEY = 'without_notified_update_version_v1';
const PERMISSION_ASKED_KEY = 'without_notif_permission_asked_v1';
const SYNC_THROTTLE_MS = 30 * 60_000;

let lastDailySyncAt = 0;

export const COMEBACK_DELAY_OPTIONS = [
  { label: 'Off', minutes: 0 },
  { label: '30 min', minutes: 30 },
  { label: '1 hr', minutes: 60 },
  { label: '2 hrs', minutes: 120 },
  { label: '4 hrs', minutes: 240 },
] as const;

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

export function getComebackDelayMinutes(): number {
  try {
    const raw = localStorage.getItem(COMEBACK_DELAY_KEY);
    if (raw === null) return 60; // Default: remind 1 hour after closing the app
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : 60;
  } catch {
    return 60;
  }
}

export function setComebackDelayMinutes(minutes: number): void {
  try {
    localStorage.setItem(COMEBACK_DELAY_KEY, String(Math.max(0, Math.round(minutes))));
  } catch {
    // Ignore
  }
}

export function predictPeakListeningHour(history: HistoryEntry[]): number | null {
  return analyzeUserMoodProfile(history, []).peakHour;
}

/**
 * Analyzes the user's REAL listening history + library to understand:
 * - What hour they usually press play (peakHour)
 * - Their favorite genre, artist, and most-played track
 * - Their inferred listening mood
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

  const comebackPool = [
    `Miss the vibe? Tap to continue listening to ${songHint}${artistHint}.`,
    `Time for a quick music break — your ${moodLabel} tracks are ready inside WITHOUT.`,
    `Put on your headphones and unwind with ${songHint}.`,
  ];

  return {
    morning: { title: 'Good Morning · WITHOUT', body: pickQuote(morningPool, daySeed) },
    afternoon: { title: 'Good Afternoon · WITHOUT', body: pickQuote(afternoonPool, daySeed + 1) },
    evening: { title: 'Good Evening · WITHOUT', body: pickQuote(eveningPool, daySeed + 2) },
    night: { title: 'Good Night · WITHOUT', body: pickQuote(nightPool, daySeed + 3) },
    peak: { title: `Time to Listen · ${moodLabel}`, body: pickQuote(peakPool, daySeed + 4) },
    comeback: { title: 'Come Back to Your Music · WITHOUT', body: pickQuote(comebackPool, daySeed + 5) },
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
      name: 'Music & Mood Reminders',
      description: 'Daily listening vibes and after-close reminders — fires even when WITHOUT is closed.',
      importance: 4,
      visibility: 1,
      vibration: true,
    });
  } catch {
    // Ignore if already created or unsupported
  }
}

async function ensureUpdateChannel() {
  try {
    await LocalNotifications.createChannel({
      id: UPDATE_CHANNEL_ID,
      name: 'App Updates',
      description: 'Alerts whenever a new WITHOUT update is released.',
      importance: 4,
      visibility: 1,
      vibration: true,
    });
  } catch {
    // Ignore if already created or unsupported
  }
}

/**
 * Requests Android 13+ POST_NOTIFICATIONS (or Web Notification) permission cleanly ONCE
 * after sign-in so background reminders & closed-app update alerts actually work.
 */
export async function requestNotificationPermissionOnce(): Promise<boolean> {
  try {
    if (localStorage.getItem(PERMISSION_ASKED_KEY) === 'true') {
      if (Capacitor.isNativePlatform()) {
        const perm = await LocalNotifications.checkPermissions();
        return perm.display === 'granted';
      }
      return typeof Notification !== 'undefined' && Notification.permission === 'granted';
    }
    localStorage.setItem(PERMISSION_ASKED_KEY, 'true');
  } catch {
    // Ignore storage quota errors
  }

  if (Capacitor.isNativePlatform()) {
    try {
      await ensureAndroidChannel();
      await ensureUpdateChannel();
      let perm = await LocalNotifications.checkPermissions();
      if (perm.display !== 'granted') {
        perm = await LocalNotifications.requestPermissions();
      }
      return perm.display === 'granted';
    } catch {
      return false;
    }
  }

  if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
    const res = await Notification.requestPermission().catch(() => 'denied');
    return res === 'granted';
  }
  return typeof Notification !== 'undefined' && Notification.permission === 'granted';
}

export async function getExactAlarmGranted(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return true;
  try {
    const res = await LocalNotifications.checkExactNotificationSetting();
    return res.exact_alarm === 'granted';
  } catch {
    return true;
  }
}

export async function openExactAlarmSettings(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return true;
  try {
    const res = await LocalNotifications.changeExactNotificationSetting();
    return res.exact_alarm === 'granted';
  } catch {
    return false;
  }
}

/**
 * Sends a real system notification (once per version) when a new app or web update is pushed.
 * Only marks the version as notified AFTER permission is confirmed and scheduling succeeds!
 */
export async function notifyUpdateAvailable(params: {
  versionKey: string;
  title: string;
  body: string;
}): Promise<boolean> {
  try {
    if (localStorage.getItem(LAST_NOTIFIED_UPDATE_KEY) === params.versionKey) {
      return false;
    }
  } catch {
    // Continue even if localStorage is unavailable
  }

  let delivered = false;
  if (Capacitor.isNativePlatform()) {
    try {
      await ensureUpdateChannel();
      const perm = await LocalNotifications.checkPermissions();
      if (perm.display !== 'granted') return false;
      await LocalNotifications.schedule({
        notifications: [
          {
            id: UPDATE_NOTIFY_ID,
            title: params.title,
            body: params.body,
            largeBody: params.body,
            channelId: UPDATE_CHANNEL_ID,
            smallIcon: SMALL_ICON,
            iconColor: ICON_COLOR,
            autoCancel: true,
            schedule: { at: new Date(Date.now() + 500), allowWhileIdle: true },
          },
        ],
      });
      delivered = true;
    } catch {
      return false;
    }
  } else {
    delivered = await showWebNotification(params.title, params.body);
  }

  if (delivered) {
    try {
      localStorage.setItem(LAST_NOTIFIED_UPDATE_KEY, params.versionKey);
    } catch {
      // Ignore
    }
  }
  return delivered;
}

/**
 * Notifies the user when a large batch upload finishes (especially useful when minimized).
 */
export async function notifyBatchUploadComplete(okCount: number, failCount: number): Promise<void> {
  const title =
    failCount === 0
      ? `Upload Complete · ${okCount} Songs Ready`
      : `Upload Finished · ${okCount} Done, ${failCount} Failed`;
  const body =
    failCount === 0
      ? 'Your music batch is safely in the cloud and ready to stream.'
      : 'Open WITHOUT Upload tab to retry any skipped tracks.';

  if (Capacitor.isNativePlatform()) {
    try {
      await ensureAndroidChannel();
      const perm = await LocalNotifications.checkPermissions();
      if (perm.display !== 'granted') return;
      await LocalNotifications.schedule({
        notifications: [
          {
            id: UPLOAD_DONE_NOTIFY_ID,
            title,
            body,
            channelId: CHANNEL_ID,
            smallIcon: SMALL_ICON,
            iconColor: ICON_COLOR,
            autoCancel: true,
            schedule: { at: new Date(Date.now() + 300), allowWhileIdle: true },
          },
        ],
      });
    } catch {
      // Ignore
    }
    return;
  }

  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    await showWebNotification(title, body);
  }
}

async function showWebNotification(title: string, body: string): Promise<boolean> {
  if (typeof Notification === 'undefined') return false;
  if (Notification.permission === 'default') {
    await Notification.requestPermission().catch(() => 'denied');
  }
  if (Notification.permission !== 'granted') return false;

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.ready.catch(() => null);
      if (reg && 'showNotification' in reg) {
        await reg.showNotification(title, {
          body,
          icon: '/icon-192.png',
          badge: '/icon-192.png',
          tag: 'without-music-reminder',
        });
        return true;
      }
    }
    new Notification(title, { body, icon: '/icon-192.png' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Schedules a "come back and listen to music" notification to fire after the user closes
 * or leaves the app. Fires via Android AlarmManager even when the app is completely killed!
 */
export async function scheduleComebackReminder(
  history: HistoryEntry[],
  songs: Song[],
  delayMinutesOverride?: number
): Promise<boolean> {
  const enabled = areRemindersEnabled();
  const delayMins =
    delayMinutesOverride !== undefined ? delayMinutesOverride : getComebackDelayMinutes();
  if (!enabled || delayMins <= 0) return false;

  const profile = analyzeUserMoodProfile(history, songs);
  const msg = buildPersonalizedMessages(profile, new Date().getDate()).comeback;
  const fireAt = new Date(Date.now() + delayMins * 60_000);

  if (Capacitor.isNativePlatform()) {
    try {
      await ensureAndroidChannel();
      const perm = await LocalNotifications.checkPermissions();
      if (perm.display !== 'granted') return false;

      await LocalNotifications.cancel({ notifications: [{ id: COMEBACK_ID }] }).catch(() => undefined);
      await LocalNotifications.schedule({
        notifications: [
          {
            id: COMEBACK_ID,
            title: msg.title,
            body: msg.body,
            channelId: CHANNEL_ID,
            smallIcon: SMALL_ICON,
            iconColor: ICON_COLOR,
            autoCancel: true,
            schedule: { at: fireAt, allowWhileIdle: true },
          },
        ],
      });
      return true;
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * Cancels the pending comeback reminder when the user returns to the app.
 */
export async function cancelComebackReminder(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await LocalNotifications.cancel({ notifications: [{ id: COMEBACK_ID }] });
  } catch {
    // Ignore
  }
}

/**
 * Sends ONE immediate personalized test notification.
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
            id: TEST_INSTANT_ID,
            title: msg.title,
            body: msg.body,
            channelId: CHANNEL_ID,
            smallIcon: SMALL_ICON,
            iconColor: ICON_COLOR,
            autoCancel: true,
            schedule: { at: new Date(Date.now() + 1000), allowWhileIdle: true },
          },
        ],
      });
      return { sent: true, ...msg };
    } catch {
      return { sent: false, ...msg };
    }
  }

  const sent = await showWebNotification(msg.title, msg.body);
  return { sent, ...msg };
}

/**
 * Schedules a test notification 10 seconds in the future so users can immediately close
 * the app and confirm notifications still arrive when WITHOUT is completely closed.
 */
export async function sendTestAfterCloseNotification(
  history: HistoryEntry[],
  songs: Song[]
): Promise<{ sent: boolean; title: string; body: string }> {
  const profile = analyzeUserMoodProfile(history, songs);
  const msg = buildPersonalizedMessages(profile, new Date().getDate()).comeback;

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
      await LocalNotifications.cancel({ notifications: [{ id: TEST_AFTER_CLOSE_ID }] }).catch(() => undefined);
      await LocalNotifications.schedule({
        notifications: [
          {
            id: TEST_AFTER_CLOSE_ID,
            title: msg.title,
            body: msg.body,
            channelId: CHANNEL_ID,
            smallIcon: SMALL_ICON,
            iconColor: ICON_COLOR,
            autoCancel: true,
            schedule: { at: new Date(Date.now() + 10_000), allowWhileIdle: true },
          },
        ],
      });
      return { sent: true, ...msg };
    } catch {
      return { sent: false, ...msg };
    }
  }

  // Web/PWA fallback: schedule via setTimeout (works if tab stays open or minimized)
  if (typeof Notification !== 'undefined') {
    if (Notification.permission === 'default') {
      await Notification.requestPermission().catch(() => 'denied');
    }
    if (Notification.permission === 'granted') {
      window.setTimeout(() => {
        void showWebNotification(msg.title, msg.body);
      }, 10_000);
      return { sent: true, ...msg };
    }
  }
  return { sent: false, ...msg };
}

/**
 * Schedules repeating daily mood-aware Good Morning, Good Afternoon, Good Evening,
 * Good Night, and predicted Peak-Hour reminders (even when the app is completely closed!).
 * Throttled so frequent playback history writes never churn or cancel comeback alarms.
 */
export async function syncDailyMusicReminders(
  history: HistoryEntry[],
  songs: Song[] = [],
  askPermission = false,
  force = false
): Promise<boolean> {
  const nowMs = Date.now();
  if (!force && nowMs - lastDailySyncAt < SYNC_THROTTLE_MS) {
    return true;
  }
  lastDailySyncAt = nowMs;

  const enabled = areRemindersEnabled();
  const profile = analyzeUserMoodProfile(history, songs);
  const msgs = buildPersonalizedMessages(profile, new Date().getDate());

  if (Capacitor.isNativePlatform()) {
    try {
      await ensureAndroidChannel();
      // Cancel ONLY daily IDs (9001–9005), NEVER wipe comeback (9010) or test alerts!
      await LocalNotifications.cancel({
        notifications: DAILY_IDS.map((id) => ({ id })),
      }).catch(() => undefined);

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
          smallIcon: SMALL_ICON,
          iconColor: ICON_COLOR,
          autoCancel: true,
          schedule: { on: { hour: 8, minute: 0 }, repeats: true, allowWhileIdle: true },
        },
        {
          id: 9002,
          ...msgs.afternoon,
          channelId: CHANNEL_ID,
          smallIcon: SMALL_ICON,
          iconColor: ICON_COLOR,
          autoCancel: true,
          schedule: { on: { hour: 13, minute: 30 }, repeats: true, allowWhileIdle: true },
        },
        {
          id: 9003,
          ...msgs.evening,
          channelId: CHANNEL_ID,
          smallIcon: SMALL_ICON,
          iconColor: ICON_COLOR,
          autoCancel: true,
          schedule: { on: { hour: 18, minute: 30 }, repeats: true, allowWhileIdle: true },
        },
        {
          id: 9004,
          ...msgs.night,
          channelId: CHANNEL_ID,
          smallIcon: SMALL_ICON,
          iconColor: ICON_COLOR,
          autoCancel: true,
          schedule: { on: { hour: 22, minute: 0 }, repeats: true, allowWhileIdle: true },
        },
      ];

      if (profile.peakHour !== null && ![8, 13, 18, 22].includes(profile.peakHour)) {
        schedules.push({
          id: 9005,
          ...msgs.peak,
          channelId: CHANNEL_ID,
          smallIcon: SMALL_ICON,
          iconColor: ICON_COLOR,
          autoCancel: true,
          schedule: { on: { hour: profile.peakHour, minute: 0 }, repeats: true, allowWhileIdle: true },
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
  await showWebNotification(msg.title, msg.body);
  return true;
}
