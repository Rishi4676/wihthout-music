package app.without.music.audio

import android.content.ComponentName
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Base64
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.datasource.HttpDataSource
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.MoreExecutors

@CapacitorPlugin(name = "WithoutAudio")
class WithoutAudioPlugin : Plugin() {
    private var controllerFuture: ListenableFuture<MediaController>? = null
    private var controller: MediaController? = null
    private var listenerAttached = false
    private val mainHandler = Handler(Looper.getMainLooper())
    private var currentSongId: String? = null
    private var lastKnownVolume: Float = 0.85f

    private val progressTicker = object : Runnable {
        override fun run() {
            emitPlaybackState()
            mainHandler.postDelayed(this, 500)
        }
    }

    override fun load() {
        super.load()
        val sessionToken = SessionToken(
            context,
            ComponentName(context, WithoutPlaybackService::class.java)
        )
        val future = MediaController.Builder(context, sessionToken).buildAsync()
        controllerFuture = future
        future.addListener(
            {
                mainHandler.post {
                    try {
                        val ready = controller ?: future.get().also { controller = it }
                        if (!listenerAttached) {
                            attachPlayerListener(ready)
                            listenerAttached = true
                            mainHandler.post(progressTicker)
                        }
                    } catch (e: Exception) {
                        notifyPlaybackError(e.message ?: "Failed to connect to playback service.", -1)
                    }
                }
            },
            MoreExecutors.directExecutor()
        )
    }

    private fun attachPlayerListener(player: MediaController) {
        player.addListener(object : Player.Listener {
            override fun onIsPlayingChanged(isPlaying: Boolean) {
                emitPlaybackState()
            }

            override fun onPlaybackStateChanged(playbackState: Int) {
                if (playbackState == Player.STATE_ENDED) {
                    val event = JSObject().apply { put("songId", currentSongId) }
                    notifyListeners("trackEnded", event)
                }
                emitPlaybackState()
            }

            override fun onPlayerError(error: PlaybackException) {
                var cause: Throwable? = error.cause
                var statusCode: Int? = null
                var depth = 0
                while (cause != null && depth < 4) {
                    if (cause is HttpDataSource.InvalidResponseCodeException) {
                        statusCode = cause.responseCode
                        break
                    }
                    cause = cause.cause
                    depth++
                }
                val detail = if (statusCode != null) {
                    if (statusCode == 401 || statusCode == 403 || statusCode == 404) {
                        "Google Drive access needed (HTTP $statusCode). Reconnect Google Drive and tick read access."
                    } else {
                        "Stream error (HTTP $statusCode). Tap Play to retry."
                    }
                } else {
                    val causeMsg = error.cause?.message
                    if (!causeMsg.isNullOrBlank()) "${error.message ?: "Stream error"} ($causeMsg)"
                    else error.message ?: "Stream playback interrupted."
                }
                if (statusCode == 401 || statusCode == 403 || statusCode == 404) {
                    WithoutPlaybackService.driveAuthToken = null
                }
                notifyPlaybackError(detail, statusCode ?: error.errorCode)
            }

            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_SEEK) {
                    val ev = JSObject().apply { put("action", "next") }
                    notifyListeners("remoteAction", ev)
                }
            }
        })
    }

    private fun emitPlaybackState() {
        val player = controller ?: return
        val obj = JSObject().apply {
            put("isPlaying", player.isPlaying)
            put("isBuffering", player.playbackState == Player.STATE_BUFFERING)
            put("positionMs", player.currentPosition.coerceAtLeast(0L))
            put("durationMs", player.duration.coerceAtLeast(0L))
            put("songId", currentSongId)
        }
        notifyListeners("playbackState", obj)
    }

    private fun notifyPlaybackError(message: String, code: Int) {
        val obj = JSObject().apply {
            put("message", message)
            put("code", code)
            put("songId", currentSongId)
        }
        notifyListeners("playbackError", obj)
    }

    private fun PluginCall.getLongCompat(key: String, default: Long = 0L): Long {
        return getLong(key)
            ?: getInt(key)?.toLong()
            ?: getDouble(key)?.toLong()
            ?: default
    }

    private fun buildMediaItem(
        songId: String,
        title: String,
        artist: String,
        album: String,
        streamUrl: String,
        artworkUrl: String?
    ): MediaItem {
        val metaBuilder = MediaMetadata.Builder()
            .setTitle(title)
            .setArtist(artist)
            .setAlbumTitle(album)

        if (!artworkUrl.isNullOrBlank()) {
            metaBuilder.setArtworkUri(Uri.parse(artworkUrl))
        }

        return MediaItem.Builder()
            .setMediaId(songId)
            .setUri(streamUrl)
            .setMediaMetadata(metaBuilder.build())
            .build()
    }

    private fun withController(call: PluginCall, action: (MediaController) -> Unit) {
        mainHandler.post {
            val existing = controller
            if (existing != null) {
                action(existing)
                return@post
            }
            val future = controllerFuture
            if (future == null) {
                call.reject("Playback service not ready yet.")
                return@post
            }
            future.addListener(
                {
                    mainHandler.post {
                        try {
                            val ready = controller ?: future.get().also { controller = it }
                            if (!listenerAttached) {
                                attachPlayerListener(ready)
                                listenerAttached = true
                                mainHandler.post(progressTicker)
                            }
                            action(ready)
                        } catch (e: Exception) {
                            call.reject(e.message ?: "Playback service unavailable.")
                        }
                    }
                },
                MoreExecutors.directExecutor()
            )
        }
    }

    @PluginMethod
    fun playTrack(call: PluginCall) {
        val songId = call.getString("songId") ?: return call.reject("Missing songId")
        val streamUrl = call.getString("streamUrl") ?: return call.reject("Missing streamUrl")
        val title = call.getString("title") ?: "Untitled"
        val artist = call.getString("artist") ?: "Unknown Artist"
        val album = call.getString("album") ?: "Single"
        val artworkUrl = call.getString("artworkUrl")
        val authToken = call.getString("authToken")
        val startMs = call.getLongCompat("startPositionMs", 0L)
        val vol = call.getFloat("volume") ?: lastKnownVolume
        lastKnownVolume = vol.coerceIn(0f, 1f)
        currentSongId = songId
        WithoutPlaybackService.driveAuthToken = authToken

        withController(call) { player ->
            val item = buildMediaItem(songId, title, artist, album, streamUrl, artworkUrl)
            player.volume = lastKnownVolume
            player.setMediaItem(item, startMs.coerceAtLeast(0L))
            player.prepare()
            player.play()
            call.resolve()
        }
    }

    @PluginMethod
    fun updateStreamUrl(call: PluginCall) {
        val songId = call.getString("songId") ?: return call.reject("Missing songId")
        val streamUrl = call.getString("streamUrl") ?: return call.reject("Missing streamUrl")
        val positionMs = call.getLongCompat("positionMs", 0L)
        val autoPlay = call.getBoolean("autoPlay") ?: true
        if (call.hasOption("authToken")) {
            WithoutPlaybackService.driveAuthToken = call.getString("authToken")
        }

        withController(call) { player ->
            val oldMeta = player.currentMediaItem?.mediaMetadata ?: MediaMetadata.EMPTY
            val updated = MediaItem.Builder()
                .setMediaId(songId)
                .setUri(streamUrl)
                .setMediaMetadata(oldMeta)
                .build()
            player.setMediaItem(updated, positionMs.coerceAtLeast(0L))
            player.prepare()
            if (autoPlay) player.play()
            call.resolve()
        }
    }

    @PluginMethod
    fun updateArtwork(call: PluginCall) {
        val songId = call.getString("songId") ?: return call.resolve()
        val artworkUrl = call.getString("artworkUrl")?.trim()?.takeIf { it.isNotEmpty() }
        val artworkBase64 = call.getString("artworkBase64")?.trim()?.takeIf { it.isNotEmpty() }
        if (artworkUrl == null && artworkBase64 == null) {
            call.resolve()
            return
        }

        val imageBytes: ByteArray? = if (artworkBase64 != null) {
            try {
                val pure = artworkBase64.substringAfter("base64,", artworkBase64)
                Base64.decode(pure, Base64.DEFAULT)
            } catch (_: Exception) {
                null
            }
        } else null

        mainHandler.post {
            val player = controller
            val currentItem = player?.currentMediaItem
            if (player == null || currentItem == null || currentSongId != songId || currentItem.mediaId != songId) {
                call.resolve()
                return@post
            }
            try {
                val metaBuilder = currentItem.mediaMetadata.buildUpon()
                if (imageBytes != null && imageBytes.isNotEmpty()) {
                    metaBuilder
                        .setArtworkUri(null)
                        .setArtworkData(imageBytes, MediaMetadata.PICTURE_TYPE_FRONT_COVER)
                } else if (artworkUrl != null) {
                    metaBuilder
                        .setArtworkData(null, null)
                        .setArtworkUri(Uri.parse(artworkUrl))
                }
                val updated = currentItem.buildUpon()
                    .setMediaMetadata(metaBuilder.build())
                    .build()
                val idx = player.currentMediaItemIndex
                if (idx >= 0 && idx < player.mediaItemCount) {
                    player.replaceMediaItem(idx, updated)
                }
            } catch (_: Exception) {
                // Never disrupt audio playback if artwork metadata update fails
            }
            call.resolve()
        }
    }

    @PluginMethod
    fun pause(call: PluginCall) {
        mainHandler.post {
            controller?.pause()
            call.resolve()
        }
    }

    @PluginMethod
    fun resume(call: PluginCall) {
        mainHandler.post {
            controller?.play()
            call.resolve()
        }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        currentSongId = null
        WithoutPlaybackService.driveAuthToken = null
        mainHandler.post {
            controller?.stop()
            controller?.clearMediaItems()
            call.resolve()
        }
    }

    @PluginMethod
    fun seekTo(call: PluginCall) {
        val pos = call.getLongCompat("positionMs", 0L)
        mainHandler.post {
            controller?.seekTo(pos.coerceAtLeast(0L))
            call.resolve()
        }
    }

    @PluginMethod
    fun setVolume(call: PluginCall) {
        val vol = (call.getFloat("volume") ?: 1f).coerceIn(0f, 1f)
        lastKnownVolume = vol
        mainHandler.post {
            controller?.volume = vol
            call.resolve()
        }
    }

    @PluginMethod
    fun setPlaybackSpeed(call: PluginCall) {
        val speed = (call.getFloat("speed") ?: 1f).coerceIn(0.5f, 2.0f)
        mainHandler.post {
            controller?.setPlaybackSpeed(speed)
            call.resolve()
        }
    }

    @PluginMethod
    fun setEqualizer(call: PluginCall) {
        val enabled = call.getBoolean("enabled") ?: false
        val arr = call.getArray("bands")
        val bands = FloatArray(5) { idx ->
            try {
                if (arr != null && idx < arr.length()) {
                    arr.getDouble(idx).toFloat().coerceIn(-12f, 12f)
                } else 0f
            } catch (_: Exception) {
                0f
            }
        }
        WithoutPlaybackService.applyEqualizerSettings(enabled, bands)
        call.resolve()
    }

    @PluginMethod
    fun getPosition(call: PluginCall) {
        mainHandler.post {
            val player = controller
            val obj = JSObject().apply {
                put("positionMs", player?.currentPosition?.coerceAtLeast(0L) ?: 0L)
                put("durationMs", player?.duration?.coerceAtLeast(0L) ?: 0L)
                put("isPlaying", player?.isPlaying ?: false)
            }
            call.resolve(obj)
        }
    }

    override fun handleOnDestroy() {
        WithoutPlaybackService.driveAuthToken = null
        mainHandler.removeCallbacks(progressTicker)
        controller?.run {
            pause()
            stop()
            clearMediaItems()
        }
        controllerFuture?.let { MediaController.releaseFuture(it) }
        controller = null
        controllerFuture = null
        listenerAttached = false
        super.handleOnDestroy()
    }
}
