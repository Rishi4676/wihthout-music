package app.without.music

import android.os.Bundle
import app.without.music.audio.WithoutAudioPlugin
import com.getcapacitor.BridgeActivity

/**
 * Copy into android/app/src/main/java/app/without/music/MainActivity.kt
 * after running `npx cap add android` to register the native Media3 plugin.
 */
class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(WithoutAudioPlugin::class.java)
        super.onCreate(savedInstanceState)
    }
}
