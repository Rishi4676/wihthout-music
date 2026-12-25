package app.without.music.notifications

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import app.without.music.R
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * Receives instant Firebase Cloud Messaging (FCM) push notifications whenever a new
 * WITHOUT update or announcement is released — wakes up the phone even when the app
 * has been closed or force-stopped.
 */
class WithoutMessagingService : FirebaseMessagingService() {

    companion object {
        const val UPDATE_CHANNEL_ID = "without-updates"
        const val ALL_USERS_TOPIC = "all-users"
        private const val NOTIFY_ID = 9200

        fun ensureUpdateChannel(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                ?: return
            val channel = NotificationChannel(
                UPDATE_CHANNEL_ID,
                "App Updates",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Instant alerts whenever a new WITHOUT update is released."
                enableVibration(true)
            }
            manager.createNotificationChannel(channel)
        }

        fun subscribeAllUsers() {
            try {
                FirebaseMessaging.getInstance().subscribeToTopic(ALL_USERS_TOPIC)
            } catch (_: Exception) {
                // Ignore if Play Services / Firebase Messaging is unavailable
            }
        }
    }

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        subscribeAllUsers()
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        val title = message.notification?.title
            ?: message.data["title"]
            ?: "New Update · WITHOUT"
        val body = message.notification?.body
            ?: message.data["body"]
            ?: "Tap to open WITHOUT and enjoy the latest update."
        showNotification(title, body)
    }

    private fun showNotification(title: String, body: String) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }

        ensureUpdateChannel(this)
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            ?: return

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

        val notification = NotificationCompat.Builder(this, UPDATE_CHANNEL_ID)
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
    }
}
