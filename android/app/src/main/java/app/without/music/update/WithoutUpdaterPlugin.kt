package app.without.music.update

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.BufferedInputStream
import java.io.BufferedReader
import java.io.File
import java.io.FileOutputStream
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL

@CapacitorPlugin(name = "WithoutUpdater")
class WithoutUpdaterPlugin : Plugin() {

    private fun openWithRedirect(rawUrl: String): HttpURLConnection {
        var currentUrl = rawUrl
        var redirects = 0
        while (redirects < 8) {
            val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 15_000
                readTimeout = 30_000
                setRequestProperty("User-Agent", "WITHOUT-Android-Updater/1.0")
            }
            val code = conn.responseCode
            if (code == HttpURLConnection.HTTP_MOVED_PERM ||
                code == HttpURLConnection.HTTP_MOVED_TEMP ||
                code == 303 || code == 307 || code == 308
            ) {
                val location = conn.getHeaderField("Location")
                conn.disconnect()
                if (location.isNullOrBlank()) {
                    throw IllegalStateException("Redirect missing Location header.")
                }
                currentUrl = URL(URL(currentUrl), location).toString()
                redirects += 1
                continue
            }
            return conn
        }
        throw IllegalStateException("Too many redirects while downloading update.")
    }

    /**
     * Fetches the latest finished release version.json natively (bypasses WebView CORS completely).
     */
    @PluginMethod
    fun checkLatestVersion(call: PluginCall) {
        val urls = listOf(
            "https://github.com/Rishi4676/wihthout-music/releases/download/latest/version.json",
            "https://raw.githubusercontent.com/Rishi4676/wihthout-music/main/public/version.json",
            "https://without-music.pages.dev/version.json"
        )
        Thread {
            for (rawUrl in urls) {
                var conn: HttpURLConnection? = null
                try {
                    conn = openWithRedirect("$rawUrl?t=${System.currentTimeMillis()}")
                    if (conn.responseCode in 200..299) {
                        val body = BufferedReader(InputStreamReader(conn.inputStream)).use { it.readText() }
                        val res = JSObject(body)
                        call.resolve(res)
                        return@Thread
                    }
                } catch (_: Exception) {
                    // Try next endpoint
                } finally {
                    conn?.disconnect()
                }
            }
            call.reject("Could not fetch latest version info.")
        }.start()
    }

    @PluginMethod
    fun downloadAndInstall(call: PluginCall) {
        val apkUrl = call.getString("url")
        if (apkUrl.isNullOrBlank()) {
            call.reject("Missing APK URL.")
            return
        }

        // On Android 8+, ensure user has allowed WITHOUT to install its own in-app updates
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !context.packageManager.canRequestPackageInstalls()
        ) {
            try {
                val settingsIntent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${context.packageName}")
                ).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(settingsIntent)
            } catch (_: Exception) {
                // Ignore if OEM blocks direct settings deep-link
            }
            val res = JSObject().apply {
                put("status", "permission_required")
            }
            call.resolve(res)
            return
        }

        Thread {
            var conn: HttpURLConnection? = null
            try {
                val updatesDir = File(context.cacheDir, "updates").apply { mkdirs() }
                val apkFile = File(updatesDir, "WITHOUT-update.apk")
                if (apkFile.exists()) apkFile.delete()

                conn = openWithRedirect(apkUrl)
                if (conn.responseCode !in 200..299) {
                    call.reject("Download failed (HTTP ${conn.responseCode}).")
                    return@Thread
                }

                val totalBytes = (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    conn.contentLengthLong
                } else {
                    conn.contentLength.toLong()
                }).coerceAtLeast(0L)
                var downloaded = 0L
                var lastEmit = 0L

                BufferedInputStream(conn.inputStream).use { input ->
                    FileOutputStream(apkFile).use { output ->
                        val buffer = ByteArray(16 * 1024)
                        while (true) {
                            val read = input.read(buffer)
                            if (read == -1) break
                            output.write(buffer, 0, read)
                            downloaded += read

                            val now = System.currentTimeMillis()
                            if (now - lastEmit >= 120 || (totalBytes > 0 && downloaded >= totalBytes)) {
                                lastEmit = now
                                val pct = if (totalBytes > 0) {
                                    ((downloaded * 100L) / totalBytes).toInt().coerceIn(0, 100)
                                } else {
                                    0
                                }
                                val ev = JSObject().apply {
                                    put("percent", pct)
                                    put("loaded", downloaded)
                                    put("total", totalBytes)
                                }
                                notifyListeners("downloadProgress", ev)
                            }
                        }
                        output.flush()
                    }
                }

                val contentUri = FileProvider.getUriForFile(
                    context,
                    "${context.packageName}.fileprovider",
                    apkFile
                )
                val installIntent = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(contentUri, "application/vnd.android.package-archive")
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(installIntent)

                val res = JSObject().apply {
                    put("status", "installer_launched")
                }
                call.resolve(res)
            } catch (e: Exception) {
                call.reject(e.message ?: "Failed to download or launch update.")
            } finally {
                conn?.disconnect()
            }
        }.start()
    }
}
