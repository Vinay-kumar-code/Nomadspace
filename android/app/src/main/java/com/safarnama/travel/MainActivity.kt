package com.safarnama.travel

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.provider.MediaStore
import android.print.PrintManager
import android.webkit.GeolocationPermissions
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.core.content.ContextCompat
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.lifecycleScope
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File

class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    private var filesCallback: ValueCallback<Array<Uri>>? = null
    private var pendingCameraUri: Uri? = null
    private var pendingCameraFile: File? = null
    private var pendingExport: ExportRequest? = null
    private var pendingAuth: JSONObject? = null
    private var pendingLink: Uri? = null
    private var pendingLocation: Pair<String, GeolocationPermissions.Callback>? = null
    private var webReady = false
    private var backPending = false
    private val authOrigin by lazy {
        runCatching {
            assets.open("web/android-config.json").bufferedReader().use {
                Uri.parse(JSONObject(it.readText()).optString("authOrigin"))
            }
        }.getOrNull()
    }

    private data class ExportRequest(val text: String, val id: String, val reply: JavaScriptReplyProxy)

    private val locationPermissions = arrayOf(android.Manifest.permission.ACCESS_COARSE_LOCATION, android.Manifest.permission.ACCESS_FINE_LOCATION)
    private val askLocation = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { grants ->
        pendingLocation?.let { (origin, callback) -> callback.invoke(origin, grants.values.any { it }, false) }
        pendingLocation = null
    }

    private val chooseFiles = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val parsed = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
            ?.filter { it.scheme == "content" }
            ?.take(7)?.toTypedArray()
        val captured = if (parsed.isNullOrEmpty() && result.resultCode == RESULT_OK) {
            val file = pendingCameraFile
            val uri = pendingCameraUri
            if (file != null && uri != null && file.exists() && file.length() > 0L) arrayOf(uri) else null
        } else {
            pendingCameraFile?.delete()
            null
        }
        val files = parsed?.takeIf { it.isNotEmpty() } ?: captured
        filesCallback?.onReceiveValue(files)
        filesCallback = null
        pendingCameraUri = null
        pendingCameraFile = null
    }

    private fun createCameraCaptureIntent(video: Boolean): Intent? {
        val folder = File(cacheDir, "camera").apply { mkdirs() }
        val ext = if (video) ".mp4" else ".jpg"
        val file = runCatching { File.createTempFile("capture_", ext, folder) }.getOrNull() ?: return null
        val uri = runCatching { FileProvider.getUriForFile(this, "${applicationContext.packageName}.fileprovider", file) }.getOrNull()
        if (uri == null) {
            file.delete()
            return null
        }
        pendingCameraFile = file
        pendingCameraUri = uri
        return Intent(if (video) MediaStore.ACTION_VIDEO_CAPTURE else MediaStore.ACTION_IMAGE_CAPTURE).apply {
            putExtra(MediaStore.EXTRA_OUTPUT, uri)
            addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }

    private fun normalizeMimeTypes(acceptTypes: Array<String>): List<String> {
        val extMap = mapOf(
            ".jpg" to "image/jpeg", ".jpeg" to "image/jpeg", ".png" to "image/png",
            ".webp" to "image/webp", ".gif" to "image/gif", ".mp4" to "video/mp4", ".webm" to "video/webm"
        )
        return acceptTypes
            .flatMap { it.split(',') }
            .map { it.trim().lowercase() }
            .mapNotNull { token -> extMap[token] ?: token.takeIf { it.startsWith("image/") || it.startsWith("video/") } }
            .distinct()
    }

    private val saveItinerary = registerForActivityResult(ActivityResultContracts.CreateDocument("application/json"), ::finishExport)
    private val saveCalendar = registerForActivityResult(ActivityResultContracts.CreateDocument("text/calendar"), ::finishExport)

    private fun finishExport(uri: Uri?) {
        val request = pendingExport ?: return
        pendingExport = null
        if (uri == null) {
            reply(request.reply, request.id, false, "Export canceled")
        } else {
            lifecycleScope.launch {
                val saved = withContext(Dispatchers.IO) {
                    runCatching {
                        requireNotNull(contentResolver.openOutputStream(uri, "wt")).use {
                            it.write(request.text.toByteArray(Charsets.UTF_8))
                        }
                    }.isSuccess
                }
                reply(request.reply, request.id, saved, if (saved) null else "Could not save the itinerary")
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        super.onCreate(savedInstanceState)
        acceptAuthCallback(intent)
        acceptSharedLink(intent)
        File(cacheDir, "camera").listFiles()?.filter { it.isFile && it.lastModified() < System.currentTimeMillis() - 86_400_000L }?.forEach { it.delete() }
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)

        webView = WebView(this).apply {
            setBackgroundColor(Color.WHITE)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            settings.setSupportMultipleWindows(false)
            settings.mediaPlaybackRequiresUserGesture = false
            settings.setSupportZoom(true)
            settings.builtInZoomControls = true
            settings.displayZoomControls = false
            webViewClient = BundledWebClient(applicationContext, ::openExternal)
            webChromeClient = object : WebChromeClient() {
                override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) {
                    if (!isAppOrigin(Uri.parse(origin)) || !isAppOrigin(Uri.parse(webView.url.orEmpty())) || pendingLocation != null) {
                        callback.invoke(origin, false, false)
                        return
                    }
                    if (locationPermissions.any { ContextCompat.checkSelfPermission(this@MainActivity, it) == PackageManager.PERMISSION_GRANTED }) {
                        callback.invoke(origin, true, false)
                        return
                    }
                    pendingLocation = origin to callback
                    askLocation.launch(locationPermissions)
                }

                override fun onShowFileChooser(
                    view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams
                ): Boolean {
                    filesCallback?.onReceiveValue(null)
                    filesCallback = callback
                    pendingCameraFile?.delete()
                    pendingCameraFile = null
                    pendingCameraUri = null
                    val types = normalizeMimeTypes(params.acceptTypes)
                    val wantsImage = types.isEmpty() || types.any { it.startsWith("image/") }
                    val wantsVideo = types.isEmpty() || types.any { it.startsWith("video/") }
                    val launchIntent: Intent = if (params.isCaptureEnabled && (wantsImage || wantsVideo)) {
                        createCameraCaptureIntent(video = !wantsImage && wantsVideo) ?: Intent(Intent.ACTION_OPEN_DOCUMENT)
                    } else {
                        val picker = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            type = when {
                                wantsImage && wantsVideo -> "*/*"
                                wantsVideo -> "video/*"
                                wantsImage -> "image/*"
                                else -> "*/*"
                            }
                            if (types.isNotEmpty()) putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
                            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                        }
                        val extraIntents = buildList {
                            if (wantsImage && !wantsVideo) createCameraCaptureIntent(video = false)?.let { add(it) }
                            else if (wantsVideo && !wantsImage) createCameraCaptureIntent(video = true)?.let { add(it) }
                        }
                        if (extraIntents.isNotEmpty()) {
                            Intent.createChooser(picker, "Choose from Gallery or Camera").apply {
                                putExtra(Intent.EXTRA_INITIAL_INTENTS, extraIntents.toTypedArray())
                            }
                        } else {
                            picker
                        }
                    }
                    try {
                        chooseFiles.launch(launchIntent)
                    } catch (_: ActivityNotFoundException) {
                        filesCallback?.onReceiveValue(null)
                        filesCallback = null
                        pendingCameraFile?.delete()
                        pendingCameraFile = null
                        pendingCameraUri = null
                        Toast.makeText(this@MainActivity, "No file picker or camera is available", Toast.LENGTH_SHORT).show()
                    }
                    return true
                }
            }
        }
        registerBridge()
        val container = FrameLayout(this).apply {
            setBackgroundColor(Color.WHITE)
            addView(webView, FrameLayout.LayoutParams(-1, -1))
        }
        setContentView(container)
        ViewCompat.setOnApplyWindowInsetsListener(container) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, keyboard.bottom))
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(container)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (backPending) return
                if (!isAppOrigin(Uri.parse(webView.url.orEmpty()))) { finish(); return }
                backPending = true
                webView.evaluateJavascript("window.nomadspaceBack?.() === true") { consumed ->
                    backPending = false
                    if (consumed != "true" && !isFinishing) {
                        if (webView.canGoBack()) webView.goBack() else finish()
                    }
                }
            }
        })
        webView.loadUrl(APP_HOME)
    }

    private fun registerBridge() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        WebViewCompat.addWebMessageListener(webView, "nomadspaceNative", setOf(APP_ORIGIN)) { _, message, origin, mainFrame, proxy ->
            if (!mainFrame || !isAppOrigin(origin)) return@addWebMessageListener
            val data = message.data ?: return@addWebMessageListener
            if (data.length > 512_000) return@addWebMessageListener
            val request = runCatching { JSONObject(data) }.getOrNull() ?: return@addWebMessageListener
            val id = request.optString("id").takeIf { it.length in 1..80 } ?: return@addWebMessageListener
            try {
                when (request.optString("action")) {
                    "ready" -> {
                        webReady = true
                        deliverAuthCallback()
                        deliverSharedLink()
                        reply(proxy, id, true, authRedirect = "${BuildConfig.AUTH_CALLBACK_SCHEME}://auth-callback", includeVersion = true)
                    }
                    "share" -> {
                        val text = request.optString("text").take(40_000)
                        require(text.isNotBlank()) { "There is nothing to share" }
                        val share = Intent(Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(Intent.EXTRA_SUBJECT, request.optString("title").take(200))
                            putExtra(Intent.EXTRA_TEXT, text)
                        }
                        startActivity(Intent.createChooser(share, null))
                        reply(proxy, id, true)
                    }
                    "copy" -> {
                        val text = request.optString("text").take(2048)
                        require(text.isNotBlank()) { "There is nothing to copy" }
                        val clipboard = requireNotNull(getSystemService(ClipboardManager::class.java)) { "Clipboard is unavailable" }
                        clipboard.setPrimaryClip(ClipData.newPlainText("Nomadspace link", text))
                        reply(proxy, id, true)
                    }
                    "exportItinerary" -> {
                        require(pendingExport == null) { "An export is already open" }
                        val name = request.optString("filename").takeIf { it.matches(Regex("[a-zA-Z0-9_-]{1,100}\\.json")) }
                            ?: "Nomadspace-itinerary.json"
                        pendingExport = ExportRequest(request.getJSONObject("itinerary").toString(2), id, proxy)
                        try {
                            saveItinerary.launch(name)
                        } catch (error: Exception) {
                            pendingExport = null
                            throw error
                        }
                    }
                    "exportCalendar" -> {
                        require(pendingExport == null) { "An export is already open" }
                        val calendar = request.optString("text").takeIf { it.length <= 75_000 && it.startsWith("BEGIN:VCALENDAR\r\n") }
                            ?: throw IllegalArgumentException("Invalid calendar file")
                        pendingExport = ExportRequest(calendar, id, proxy)
                        try { saveCalendar.launch("Nomadspace-itinerary.ics") }
                        catch (error: Exception) { pendingExport = null; throw error }
                    }
                    "printJourney" -> {
                        val manager = requireNotNull(getSystemService(PrintManager::class.java)) { "Printing is unavailable" }
                        manager.print("Nomadspace itinerary", webView.createPrintDocumentAdapter("Nomadspace itinerary"), null)
                        reply(proxy, id, true)
                    }
                    "openAuth" -> {
                        val uri = Uri.parse(request.optString("url"))
                        val configured = authOrigin
                        require(configured?.host != null && uri.scheme == "https" && uri.host == configured.host && uri.port == configured.port &&
                            uri.userInfo == null && uri.path == "/auth/v1/authorize") { "This sign-in link is invalid" }
                        startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
                        reply(proxy, id, true)
                    }
                    else -> reply(proxy, id, false, "Unsupported action")
                }
            } catch (error: Exception) {
                val reason = if (error is IllegalArgumentException) error.message else "This action couldn’t be completed"
                reply(proxy, id, false, reason)
            }
        }
    }

    private fun reply(proxy: JavaScriptReplyProxy, id: String, ok: Boolean, error: String? = null, authRedirect: String? = null, includeVersion: Boolean = false) {
        val message = JSONObject().put("id", id).put("ok", ok)
        if (error != null) message.put("error", error)
        if (authRedirect != null) message.put("authRedirect", authRedirect)
        if (includeVersion) message.put("versionName", BuildConfig.VERSION_NAME).put("versionCode", BuildConfig.VERSION_CODE)
        runCatching { proxy.postMessage(message.toString()) }
    }

    private fun openExternal(uri: Uri) {
        if (uri.scheme !in setOf("https", "http", "tel", "mailto", "geo")) return
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, "No app is available to open this link", Toast.LENGTH_SHORT).show()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        acceptAuthCallback(intent)
        acceptSharedLink(intent)
        if (webReady) {
            deliverAuthCallback()
            deliverSharedLink()
        }
    }

    private fun acceptAuthCallback(intent: Intent) {
        val uri = intent.data ?: return
        if (intent.action != Intent.ACTION_VIEW || uri.scheme != BuildConfig.AUTH_CALLBACK_SCHEME || uri.host != "auth-callback") return
        val code = uri.getQueryParameter("code")?.takeIf { it.length in 1..8192 }
        val error = uri.getQueryParameter("error_description")?.take(240)
            ?: uri.getQueryParameter("error")?.take(240)
        val flow = uri.getQueryParameter("flow")?.takeIf { it in setOf("recovery", "signup") }
        val flowId = uri.getQueryParameter("flow_id")?.takeIf { it.matches(Regex("[A-Za-z0-9_-]{1,128}")) }
        if (code != null || error != null) pendingAuth = JSONObject().put("code", code).put("error", error).put("flow", flow).put("flowId", flowId)
    }

    private fun acceptSharedLink(intent: Intent) {
        val uri = intent.data ?: return
        if (intent.action != Intent.ACTION_VIEW || uri.scheme != "https" || uri.host != "travel.kairova.tech" ||
            uri.userInfo != null || uri.port != -1 && uri.port != 443) return
        if (uri.path?.matches(Regex("/(place|story|people)/[A-Za-z0-9_-]{1,80}/?")) == true) pendingLink = uri
    }

    private fun deliverSharedLink() {
        val uri = pendingLink ?: return
        if (!isAppOrigin(Uri.parse(webView.url.orEmpty()))) return
        pendingLink = null
        webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('nomadspace:link', {detail: ${JSONObject.quote(uri.path)}}))", null)
    }

    private fun deliverAuthCallback() {
        val callback = pendingAuth ?: return
        if (!isAppOrigin(Uri.parse(webView.url.orEmpty()))) return
        pendingAuth = null
        webView.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('nomadspace:auth-callback', {detail: JSON.parse(${JSONObject.quote(callback.toString())})}))",
            null
        )
    }

    override fun onPause() {
        webView.onPause()
        if (isAppOrigin(Uri.parse(webView.url.orEmpty()))) {
            webView.evaluateJavascript("window.dispatchEvent(new Event('nomadspace:pause'))", null)
        }
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
        if (isAppOrigin(Uri.parse(webView.url.orEmpty()))) {
            webView.evaluateJavascript("window.dispatchEvent(new Event('nomadspace:resume'))", null)
        }
    }

    override fun onDestroy() {
        pendingLocation?.let { (origin, callback) -> callback.invoke(origin, false, false) }
        pendingLocation = null
        filesCallback?.onReceiveValue(null)
        filesCallback = null
        webView.stopLoading()
        (webView.parent as? android.view.ViewGroup)?.removeView(webView)
        webView.destroy()
        super.onDestroy()
    }
}
