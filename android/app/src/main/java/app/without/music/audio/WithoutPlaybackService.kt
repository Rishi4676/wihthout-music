package app.without.music.audio

import android.app.PendingIntent
import android.content.Intent
import android.media.audiofx.Equalizer
import android.os.Build
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.TransferListener
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService

/**
 * Foreground Media3 playback service for WITHOUT.
 * Streams audio directly from short-lived signed cloud URLs over HTTPS Range requests.
 * Stops playback and removes the notification automatically when the app is swiped/closed.
 */
class WithoutPlaybackService : MediaSessionService() {
    companion object {
        @Volatile
        var driveAuthToken: String? = null

        @Volatile
        var eqEnabled: Boolean = false

        @Volatile
        var eqBandsDb: FloatArray = floatArrayOf(0f, 0f, 0f, 0f, 0f)

        @Volatile
        private var activeEqualizer: Equalizer? = null

        fun applyEqualizerSettings(enabled: Boolean, bandsDb: FloatArray) {
            eqEnabled = enabled
            eqBandsDb = bandsDb
            val eq = activeEqualizer ?: return
            try {
                eq.enabled = enabled
                if (!enabled) return
                val numBands = eq.numberOfBands.toInt()
                val range = eq.bandLevelRange
                val minLevel = range[0].toInt()
                val maxLevel = range[1].toInt()
                for (i in 0 until numBands) {
                    val srcIdx = if (numBands == 1) 0 else Math.round(i.toFloat() * (bandsDb.size - 1) / (numBands - 1))
                    val db = bandsDb.getOrElse(srcIdx) { 0f }
                    val millibels = (db * 100f).toInt().coerceIn(minLevel, maxLevel)
                    eq.setBandLevel(i.toShort(), millibels.toShort())
                }
            } catch (_: Exception) {
                // Ignore unsupported device audio effect quirks
            }
        }
    }

    private var mediaSession: MediaSession? = null
    private var player: ExoPlayer? = null

    private fun attachEqualizerForSession(audioSessionId: Int) {
        if (audioSessionId == C.AUDIO_SESSION_ID_UNSET || audioSessionId <= 0) return
        try {
            activeEqualizer?.release()
            val eq = Equalizer(0, audioSessionId)
            activeEqualizer = eq
            applyEqualizerSettings(eqEnabled, eqBandsDb)
        } catch (_: Exception) {
            activeEqualizer = null
        }
    }

    @OptIn(UnstableApi::class)
    override fun onCreate() {
        super.onCreate()

        val httpFactory = DefaultHttpDataSource.Factory()
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(10_000)
            .setReadTimeoutMs(25_000)
            .setUserAgent("WITHOUT-Android/1.16")

        // Attaches Google Drive Bearer token ONLY for Google Drive API requests (never leaks to Backblaze B2).
        val scopedDataSourceFactory = DataSource.Factory {
            val delegate = httpFactory.createDataSource()
            object : DataSource {
                override fun addTransferListener(transferListener: TransferListener) {
                    delegate.addTransferListener(transferListener)
                }

                override fun open(dataSpec: DataSpec): Long {
                    val host = dataSpec.uri.host?.lowercase() ?: ""
                    val token = driveAuthToken
                    if (host.endsWith("googleapis.com") && !token.isNullOrBlank()) {
                        delegate.setRequestProperty("Authorization", "Bearer $token")
                    } else {
                        delegate.clearRequestProperty("Authorization")
                    }
                    return delegate.open(dataSpec)
                }

                override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
                    return delegate.read(buffer, offset, length)
                }

                override fun getUri() = delegate.uri

                override fun getResponseHeaders() = delegate.responseHeaders

                override fun close() {
                    delegate.close()
                }
            }
        }

        // Fast start (500ms) + generous buffer (12s–45s) for stutter-free streaming on mobile data
        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(12_000, 45_000, 500, 1_500)
            .setPrioritizeTimeOverSizeThresholds(true)
            .build()

        val audioAttributes = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build()

        val exoPlayer = ExoPlayer.Builder(this)
            .setMediaSourceFactory(DefaultMediaSourceFactory(scopedDataSourceFactory))
            .setLoadControl(loadControl)
            .setAudioAttributes(audioAttributes, true)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build()

        exoPlayer.addAnalyticsListener(object : AnalyticsListener {
            override fun onAudioSessionIdChanged(
                eventTime: AnalyticsListener.EventTime,
                audioSessionId: Int
            ) {
                attachEqualizerForSession(audioSessionId)
            }
        })
        attachEqualizerForSession(exoPlayer.audioSessionId)

        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
            ?.apply { flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP }
        val sessionActivity = launchIntent?.let {
            PendingIntent.getActivity(
                this,
                0,
                it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }

        val sessionBuilder = MediaSession.Builder(this, exoPlayer)
        if (sessionActivity != null) {
            sessionBuilder.setSessionActivity(sessionActivity)
        }

        player = exoPlayer
        mediaSession = sessionBuilder.build()
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? {
        return mediaSession
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        mediaSession?.player?.run {
            pause()
            stop()
            clearMediaItems()
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
        stopSelf()
    }

    override fun onDestroy() {
        driveAuthToken = null
        try {
            activeEqualizer?.release()
        } catch (_: Exception) {
        }
        activeEqualizer = null
        mediaSession?.run {
            player.release()
            release()
        }
        mediaSession = null
        player = null
        super.onDestroy()
    }
}
