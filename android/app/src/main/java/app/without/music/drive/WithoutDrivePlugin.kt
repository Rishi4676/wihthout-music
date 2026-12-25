package app.without.music.drive

import android.accounts.Account
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.google.android.gms.auth.GoogleAuthException
import com.google.android.gms.auth.GoogleAuthUtil
import com.google.android.gms.auth.UserRecoverableAuthException
import com.google.android.gms.auth.api.signin.GoogleSignIn
import com.google.android.gms.auth.api.signin.GoogleSignInOptions
import com.google.android.gms.common.api.Scope
import java.io.IOException

/**
 * Provides silent Google Drive OAuth access token refresh using the already-connected
 * Google account so users never have to log in again to play, upload, or delete songs.
 */
@CapacitorPlugin(name = "WithoutDrive")
class WithoutDrivePlugin : Plugin() {

    @PluginMethod
    fun getSilentAccessToken(call: PluginCall) {
        val scope = call.getString("scope")
            ?: "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.readonly"
        val hintEmail = call.getString("email")?.trim()?.takeIf { it.isNotEmpty() }
        val clearFirst = call.getBoolean("clearToken") ?: false
        val appContext = context.applicationContext

        Thread {
            try {
                val lastAccount = GoogleSignIn.getLastSignedInAccount(appContext)
                val targetAccount: Account? = lastAccount?.account
                    ?: hintEmail?.let { Account(it, "com.google") }

                if (targetAccount == null) {
                    val empty = JSObject().apply {
                        put("accessToken", JSObject.NULL)
                        put("email", JSObject.NULL)
                        put("needsConsent", true)
                    }
                    call.resolve(empty)
                    return@Thread
                }

                val oauthScope = "oauth2:$scope"
                var token = GoogleAuthUtil.getToken(appContext, targetAccount, oauthScope)

                if (clearFirst && !token.isNullOrBlank()) {
                    try {
                        GoogleAuthUtil.clearToken(appContext, token)
                    } catch (_: Exception) {
                        // Continue and attempt fresh fetch
                    }
                    token = GoogleAuthUtil.getToken(appContext, targetAccount, oauthScope)
                }

                val res = JSObject().apply {
                    put("accessToken", token)
                    put("email", targetAccount.name)
                    put("needsConsent", false)
                }
                call.resolve(res)
            } catch (_: UserRecoverableAuthException) {
                // Permission was revoked or not yet granted — signal JS cleanly without popping UI
                val res = JSObject().apply {
                    put("accessToken", JSObject.NULL)
                    put("email", hintEmail ?: JSObject.NULL)
                    put("needsConsent", true)
                }
                call.resolve(res)
            } catch (_: GoogleAuthException) {
                val res = JSObject().apply {
                    put("accessToken", JSObject.NULL)
                    put("email", hintEmail ?: JSObject.NULL)
                    put("needsConsent", true)
                }
                call.resolve(res)
            } catch (e: IOException) {
                // Transient network error — do NOT mark consent revoked
                call.reject(e.message ?: "Network error refreshing Google Drive token.")
            } catch (e: Exception) {
                call.reject(e.message ?: "Could not refresh Google Drive token.")
            }
        }.start()
    }

    @PluginMethod
    fun disconnect(call: PluginCall) {
        val revoke = call.getBoolean("revoke") ?: false
        try {
            val gso = GoogleSignInOptions.Builder(GoogleSignInOptions.DEFAULT_SIGN_IN)
                .requestEmail()
                .requestScopes(
                    Scope("https://www.googleapis.com/auth/drive.file"),
                    Scope("https://www.googleapis.com/auth/drive.readonly")
                )
                .build()
            val client = GoogleSignIn.getClient(context, gso)
            if (revoke) {
                client.revokeAccess().addOnCompleteListener {
                    client.signOut().addOnCompleteListener {
                        call.resolve()
                    }
                }
            } else {
                client.signOut().addOnCompleteListener {
                    call.resolve()
                }
            }
        } catch (_: Exception) {
            call.resolve()
        }
    }
}
