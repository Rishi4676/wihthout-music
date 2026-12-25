package app.without.music

import android.os.Bundle
import app.without.music.audio.WithoutAudioPlugin
import app.without.music.drive.WithoutDrivePlugin
import app.without.music.notifications.WithoutMessagingService
import app.without.music.update.WithoutUpdateJobService
import app.without.music.update.WithoutUpdaterPlugin
import com.getcapacitor.BridgeActivity

/**
 * Copy into android/app/src/main/java/app/without/music/MainActivity.kt
 * after running `npx cap add android` to register native Media3, Drive, FCM & updater plugins.
 */
class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(WithoutAudioPlugin::class.java)
        registerPlugin(WithoutDrivePlugin::class.java)
        registerPlugin(WithoutUpdaterPlugin::class.java)
        super.onCreate(savedInstanceState)
        WithoutMessagingService.ensureUpdateChannel(this)
        WithoutMessagingService.subscribeAllUsers()
        WithoutUpdateJobService.schedule(this)
    }
}
