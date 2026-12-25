package app.without.music.update

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import app.without.music.R
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL

/**
 * Lightweight background JobService (built-in Android SDK — zero extra dependencies)
 * that periodically checks for newly pushed WITHOUT updates even when the app is closed,
 * and posts a high-priority system notification ONCE per new version.
 */
class WithoutUpdateJobService : JobService() {

    companion object {
        private const val JOB_ID = 9101
        private const val CHANNEL_ID = "without-updates"
        private const val NOTIFY_ID = 9100
        private const val PREFS_NAME = "without_update_prefs"
        private const val KEY_LAST_NOTIFIED = "last_notified_version_code"
        private const val CHECK_INTERVAL_MS = 15L * 60L * 1000L // Every 15 min (Android minimum periodic interval)

        private val VERSION_URLS = listOf(
            "https://github.com/Rishi4676/wihthout-music/releases/download/latest/version.json",
            "https://without-music.pages.dev/version.json"
        )

        fun schedule(context: Context) {
            val scheduler = context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as? JobScheduler
                ?: return
            val existing = scheduler.allPendingJobs.firstOrNull { it.id == JOB_ID }
            if (existing != null && existing.intervalMillis == CHECK_INTERVAL_MS) return
            if (existing != null) {
                scheduler.cancel(JOB_ID)
            }

            val component = ComponentName(context, WithoutUpdateJobService::class.java)
            val info = JobInfo.Builder(JOB_ID, component)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPeriodic(CHECK_INTERVAL_MS)
                .setPersisted(true)
                .build()
            try {
                scheduler.schedule(info)
            } catch (_: Exception) {
                // Ignore OEM scheduler restrictions
            }
        }
    }

    @Volatile
    private var cancelled = false

    override fun onStartJob(params: JobParameters?): Boolean {
        cancelled = false
        Thread {
            try {
                checkAndNotify()
            } finally {
                if (!cancelled) {
                    jobFinished(params, false)
                }
            }
        }.start()
        return true
    }

    override fun onStopJob(params: JobParameters?): Boolean {
        cancelled = true
        return false
    }

    private fun checkAndNotify() {
        val pkgInfo = try {
            packageManager.getPackageInfo(packageName, 0)
        } catch (_: Exception) {
            return
        }
        val installedCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            pkgInfo.longVersionCode
        } else {
            @Suppress("DEPRECATION")
            pkgInfo.versionCode.toLong()
        }

        val remote = fetchVersionJson() ?: return
        val remoteCode = remote.optLong("versionCode", 0L)
        if (remoteCode <= installedCode) return

        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val lastNotified = prefs.getLong(KEY_LAST_NOTIFIED, 0L)
        if (lastNotified >= remoteCode) return

        val versionName = remote.optString("versionName", "")
        val title = remote.optString("title", "Update and enjoy the music!")
        val notes = remote.optString(
            "notes",
            "Tap to update right inside WITHOUT — no browser, no uninstall needed."
        )
        val headline = if (versionName.isNotBlank()) {
            "New Update · v$versionName"
        } else {
            "New Update Available"
        }

        if (showUpdateNotification(headline, "$title $notes".trim())) {
            prefs.edit().putLong(KEY_LAST_NOTIFIED, remoteCode).apply()
        }
    }

    private fun fetchVersionJson(): JSONObject? {
        for (rawUrl in VERSION_URLS) {
            var conn: HttpURLConnection? = null
            try {
                conn = (URL("$rawUrl?t=${System.currentTimeMillis()}").openConnection() as HttpURLConnection).apply {
                    connectTimeout = 10_000
                    readTimeout = 10_000
                    useCaches = false
                    setRequestProperty("User-Agent", "WITHOUT-Android-UpdateCheck/1.0")
                }
                if (conn.responseCode in 200..299) {
                    val body = BufferedReader(InputStreamReader(conn.inputStream)).use { it.readText() }
                    return JSONObject(body)
                }
            } catch (_: Exception) {
                // Try fallback URL
            } finally {
                conn?.disconnect()
            }
        }
        return null
    }

    private fun showUpdateNotification(title: String, body: String): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return false
        }

        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            ?: return false

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "App Updates",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Alerts whenever a new WITHOUT update is released."
                enableVibration(true)
            }
            manager.createNotificationChannel(channel)
        }

        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = launchIntent?.let {
            PendingIntent.getActivity(
                this,
                NOTIFY_ID,
                it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }

        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_without)
            .setColor(0xFF8B5CF6.toInt())
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()

        manager.notify(NOTIFY_ID, notification)
        return true
    }
}
