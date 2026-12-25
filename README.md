# WITHOUT

> **Your music. Your space. Everywhere.**

WITHOUT is a private, personal cloud music player for **Web** and **Android**. Users upload their own music files directly to a private **Cloudflare R2** bucket and stream them anywhere via short-lived signed URLs supporting HTTP Range (`206 Partial Content`) — without requiring permanent offline downloads.

---

## Architecture Overview

| Layer | Technology | Purpose |
| --- | --- | --- |
| **Web Frontend** | React 18, Vite 6, TypeScript, Tailwind CSS, Framer Motion, Lucide React | Responsive UI, upload manager, streaming player, playlists, storage dashboard |
| **Authentication** | Firebase Authentication (Spark free tier) | Email/Password, Email Verification, Google Sign-In, Password Reset |
| **Database** | Cloud Firestore (Spark free tier) | User profiles, song metadata, albums, playlists, favourites, listening history |
| **Audio Storage** | Cloudflare R2 (**Private Bucket**) | Zero-egress S3-compatible audio & cover artwork storage |
| **Backend API** | Cloudflare Workers (`jose` + `aws4fetch` + native R2 binding) | Cryptographic Firebase ID token verification, presigned PUT/GET URLs, multipart uploads, authoritative storage accounting via Firestore REST API |
| **Web Hosting** | Cloudflare Pages | Static SPA hosting (`public/_redirects` included) |
| **Android App** | Capacitor 7 + AndroidX Media3 (`ExoPlayer` + `MediaSessionService`) | Background audio playback, lock-screen & notification media controls, audio focus handling |

> **No Supabase** is used anywhere. **Firebase Storage** is not used for audio.

---

## Verified Free-Tier Limits (Important)

Always confirm current official provider pricing before going live:

- **Cloudflare R2 (Standard Storage only)**
  - **10 GB-month** Standard storage (account-wide, **not** per user)
  - **1,000,000** Class A operations/month (writes, lists, uploads)
  - **10,000,000** Class B operations/month (reads, gets, head)
  - **Zero egress fees**
  - *Note:* Exceeding the free tier bills pay-as-you-go (no hard cap). Infrequent Access storage has **no** free tier. Standard storage pricing updates to **$0.0185/GB-month** for new/re-subscribed pay-as-you-go accounts starting **Jan 1, 2027** (existing accounts keep $0.015 until **Mar 15, 2027**).
- **Cloudflare Workers (Free)**
  - **100,000 requests/day** (account-wide)
  - **10 ms CPU time/invocation** (network wait time does not count)
  - **128 MB memory** per isolate
- **Firebase Spark (Free)**
  - **Auth:** 50,000 MAUs free (Email/Password, Google, Anonymous). Daily email caps: 1,000 verification emails/day, 150 password reset emails/day. Phone/SMS Auth requires Blaze.
  - **Firestore:** 1 GiB stored data, 50,000 reads/day, 20,000 writes/day, 20,000 deletes/day, 10 GiB/month egress. Hard daily cutoffs on Spark (no surprise bills).

> **Local device storage transparency:** WITHOUT disables permanent offline downloads and never saves full audio files to `localStorage` or `IndexedDB`. However, small temporary browser or native RAM audio buffers are always required for smooth streaming and seeking.

---

## Repository Structure

```text
without/
├── src/
│   ├── components/
│   │   ├── common/          # WithoutLogo, ArtworkImage, ConfirmModal, EmptyState, ProtectedRoute
│   │   ├── layout/          # AppShell, DesktopSidebar, MobileBottomNav
│   │   ├── music/           # SongRow, SongCard, EditSongModal, AddToPlaylistModal
│   │   └── player/          # BottomPlayer, ExpandedPlayer, QueueDrawer
│   ├── contexts/            # AuthContext, LibraryContext, UploadContext, PlayerContext, ToastContext
│   ├── pages/               # Home, Library/Songs/Search, Albums, Playlists, Favorites, History, Upload, Storage, Settings, Profile, Auth
│   ├── services/
│   │   ├── firebase/        # Firebase config & error mapping
│   │   ├── firestore/       # Typed Firestore CRUD & real-time subscriptions
│   │   ├── music/           # Shared CloudAudioEngine + Capacitor WithoutAudio plugin bridge
│   │   └── storage/         # Worker API client, upload service (single + multipart), in-memory artwork cache
│   ├── styles/              # Tailwind + design system CSS
│   ├── types/
│   └── utils/
├── functions/worker/        # Cloudflare Worker + R2 signing + Firebase JWT verification + Firestore REST
│   ├── src/
│   │   ├── auth/verifyFirebaseToken.ts
│   │   ├── firebase/firestoreRest.ts
│   │   ├── middleware/security.ts
│   │   ├── r2/signing.ts
│   │   ├── index.ts
│   │   └── types.ts
│   ├── r2-cors.json
│   └── wrangler.toml
├── android-native/          # Ready-to-copy Kotlin Media3 foreground playback service & Capacitor plugin
├── public/
│   ├── favicon.svg
│   └── _redirects           # Cloudflare Pages SPA fallback
├── firebase.json
├── firestore.rules
├── firestore.indexes.json
├── capacitor.config.ts
├── .env.example
└── README.md
```

---

## 1. Prerequisites

- **Node.js 20+ LTS** and **npm**
- A **Firebase** project (Spark free plan)
- A **Cloudflare** account with **R2** and **Workers/Pages** enabled
- **Android Studio** (for building the Android APK)

---

## 2. Firebase Setup (Spark Free Plan)

1. Create a project in [Firebase Console](https://console.firebase.google.com/).
2. **Authentication → Sign-in method**:
   - Enable **Email/Password**.
   - Enable **Google**.
   - Add your local (`localhost`) and production Cloudflare Pages domains to **Authorized domains**.
3. **Firestore Database**:
   - Create database in production mode (pick a region close to your users).
   - Deploy the included rules and indexes:
     ```bash
     npx firebase-tools login
     npx firebase-tools deploy --only firestore:rules,firestore:indexes
     ```
4. **Web App Config**:
   - Go to **Project Settings → General → Your apps → Web app**.
   - Copy `.env.example` to `.env` and fill in `VITE_FIREBASE_*`.
5. **Service Account (for Worker server-controlled storage accounting)**:
   - Go to **Project Settings → Service accounts → Generate new private key**.
   - Keep this JSON file **secret** and **never** commit it or put it in `.env`.
   - Extract `client_email` and `private_key` for Cloudflare Worker secrets in Step 3.

---

## 3. Cloudflare R2 & Worker Setup

1. Create a **private** R2 bucket (do **not** enable public access or `r2.dev` subdomain):
   ```bash
   cd functions/worker
   npm install
   npx wrangler r2 bucket create without-private-audio
   ```
2. Apply CORS rules so browsers can upload via presigned `PUT`, read `ETag` (for multipart uploads), and stream via `Range` (`206 Partial Content`). Edit `functions/worker/r2-cors.json` to include your real Cloudflare Pages domain, then run:
   ```bash
   npx wrangler r2 bucket cors set without-private-audio --file r2-cors.json
   ```
3. Create an **R2 API Token** (Cloudflare Dashboard → R2 → Manage R2 API Tokens):
   - Permissions: **Object Read & Write** scoped **only** to `without-private-audio`.
   - Record the **Access Key ID**, **Secret Access Key**, and your **Cloudflare Account ID**.
4. Update `functions/worker/wrangler.toml`:
   - Set `FIREBASE_PROJECT_ID` to your Firebase project ID.
   - Add your Cloudflare Pages URL to `ALLOWED_ORIGINS`.
5. Set Worker secrets (encrypted by Cloudflare, never committed):
   ```bash
   npx wrangler secret put CLOUDFLARE_ACCOUNT_ID
   npx wrangler secret put R2_ACCESS_KEY_ID
   npx wrangler secret put R2_SECRET_ACCESS_KEY
   npx wrangler secret put FIREBASE_CLIENT_EMAIL
   npx wrangler secret put FIREBASE_PRIVATE_KEY
   ```
   *(When pasting `FIREBASE_PRIVATE_KEY`, paste the PEM value including `-----BEGIN PRIVATE KEY-----` and `-----END PRIVATE KEY-----`.)*
6. Verify TypeScript and deploy the Worker:
   ```bash
   npm run typecheck
   npx wrangler deploy
   ```
7. Copy the deployed Worker URL (e.g., `https://without-api.your-subdomain.workers.dev`) into your frontend `.env` as `VITE_API_BASE_URL`.

---

## 4. Local Web Development & Cloudflare Pages Deployment

From the project root (`without/`):

```bash
npm install
npm run dev
```

For production verification and **Cloudflare Pages**:

```bash
npm run typecheck
npm run build
```

In Cloudflare Pages:
- Connect your Git repository (or deploy `dist/` directly via `npx wrangler pages deploy dist --project-name without`).
- Build command: `npm run build`
- Output directory: `dist`
- Add environment variables (`VITE_FIREBASE_*`, `VITE_API_BASE_URL`, etc.) in **Settings → Environment variables**.

---

## 5. Android Build (Capacitor + Media3 Background Audio)

1. Build web assets and generate the Capacitor Android project:
   ```bash
   npm run build
   npx cap add android
   ```
2. Copy the included native Media3 background playback files into `android/`:
   - `android-native/app/src/main/java/app/without/music/audio/WithoutPlaybackService.kt` → `android/app/src/main/java/app/without/music/audio/`
   - `android-native/app/src/main/java/app/without/music/audio/WithoutAudioPlugin.kt` → `android/app/src/main/java/app/without/music/audio/`
   - `android-native/app/src/main/java/app/without/music/MainActivity.kt` → `android/app/src/main/java/app/without/music/MainActivity.kt`
3. Merge `android-native/build.gradle.snippet` into `android/app/build.gradle` (ensure the Kotlin Android plugin is applied).
4. Merge permissions and `<service>` from `android-native/AndroidManifest.snippet.xml` into `android/app/src/main/AndroidManifest.xml`.
5. Add your Android app origin (`https://localhost`) to Firebase Auth Authorized Domains, Worker `ALLOWED_ORIGINS`, and R2 `r2-cors.json`.
6. Sync and open in Android Studio:
   ```bash
   npx cap sync android
   npx cap open android
   ```
7. In Android Studio, sync Gradle, run on an emulator/device, or build a signed APK via **Build → Build Bundle(s) / APK(s) → Build APK(s)**.

---

## Security Checklist

- [x] Firebase ID tokens cryptographically verified on every `/v1/*` Worker endpoint (`RS256`, Google JWKS, `iss`, `aud`, `exp`, `auth_time`, `sub`, `email_verified`).
- [x] Private R2 bucket only — no public object listing, randomized object keys under `users/{uid}/audio/` and `users/{uid}/artwork/`.
- [x] Ownership verified server-side on every upload, multipart part, artwork sign, playback URL, and delete request.
- [x] Short-lived presigned PUT (15 min) and GET (10 min) URLs; zero R2 credentials in Vite client bundle.
- [x] Firestore Security Rules isolate user data strictly by `request.auth.uid` and block client writes to `storageUsed`, `storageQuota`, `fileSize`, `r2ObjectKey`, `songs` create/delete.
- [x] Large files (>= 50 MB) use server-authorized multipart upload directly to R2.
- [x] Per-user best-effort rate limiting in Worker (pair with Cloudflare WAF Rate Limiting rules for global multi-edge enforcement).

---

## Environment & Testing Status Report

This repository was created in a Windows environment where **Node.js, npm, git, Java, and Android Studio were not pre-installed** on PATH, and no Firebase or Cloudflare account credentials were provided.

**Completed in source:**
- Full React + Vite + TypeScript + Tailwind + Framer Motion + Lucide React application
- Firebase Auth (Signup, Login, Google Sign-In, Password Reset, Email Verification, Protected Routes)
- Cloud Firestore real-time subscriptions, playlists, albums, favourites, listening history, and strict Security Rules + Indexes
- Complete Cloudflare Worker backend (`jose`, `aws4fetch`, native R2 binding, Firestore REST service account writes, multipart uploads, storage reconciliation)
- Direct browser-to-R2 upload manager with progress, cancel, retry, validation, duplicate detection, and cover art upload
- Shared streaming engine (`CloudAudioEngine`) with HTTP Range streaming, auto URL refresh before expiry, Media Session API, queue, shuffle, repeat, mini player, and expanded player
- Ready-to-integrate Capacitor 7 + AndroidX Media3 Kotlin background playback plugin & foreground service

**Requires your local environment & external accounts to execute and verify:**
1. Install Node.js 20+ LTS and run `npm install && npm run typecheck && npm run build` (both root and `functions/worker`).
2. Create Firebase project + deploy `firestore.rules` & `firestore.indexes.json`.
3. Create private Cloudflare R2 bucket + apply `r2-cors.json` + configure Worker secrets + deploy Worker.
4. Populate `.env` with real public Firebase config and Worker URL.
5. Run end-to-end tests: signup/verification/Google sign-in, single & multipart (>50 MB) uploads, failed upload retry, HTTP 206 seeking, signed URL expiry refresh, delete & R2 storage reconciliation, unauthorized cross-user access rejection.
6. Run `npx cap add android`, copy `android-native/` files, build & test background playback + lock-screen controls in Android Studio.
