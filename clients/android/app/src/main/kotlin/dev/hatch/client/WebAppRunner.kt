package dev.hatch.client

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Message
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.KeyEvent
import android.view.View
import android.webkit.GeolocationPermissions
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.MimeTypeMap
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import androidx.annotation.RequiresApi
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import dev.hatch.shell.AcceptedFiles
import dev.hatch.shell.AppOpenFailure
import dev.hatch.shell.AppSessions
import dev.hatch.shell.DownloadFile
import dev.hatch.shell.FileFetch
import dev.hatch.shell.InstancePages
import dev.hatch.shell.NativeTheme
import dev.hatch.shell.WebHandoff
import dev.hatch.shell.WebProfileDirectories
import dev.hatch.shell.WebSurface
import dev.hatch.shell.WebSurface.Decision
import dev.hatch.shell.WebSurface.NavigationType
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.util.UUID
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The WebView profiles of web App sessions: one each, named
 * `hatch-web-<random>`, so no two views and no other WebView of the app
 * share cookies or storage. A session's cookies and storage go when it
 * ends, its profile at the next launch. Use on the main thread.
 */
object WebProfiles {
    private const val PREFIX = "hatch-web-"
    private val sweeping = Mutex()
    @Volatile private var swept = false

    /** Whether this device's WebView keeps profiles apart; without it no web App opens. */
    val supported: Boolean
        get() = WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)

    /** A new profile for a session; only once [ready] answered true. */
    fun create(): String {
        check(swept) { "What web Apps left is not deleted yet." }
        val name = PREFIX + UUID.randomUUID()
        ProfileStore.getInstance().getOrCreateProfile(name)
        return name
    }

    /**
     * Ends the browser session of [name], whose view is gone: its cookies
     * and storage go now, the cookies from disk too (WebView keeps cookies
     * on disk, its session cookie among them, until it writes them out). The
     * profile itself is deleted by the next launch's sweep, as WebView
     * holds on to a profile a view used until the process ends.
     */
    fun end(name: String) {
        val profile = ProfileStore.getInstance().getProfile(name) ?: return
        val cookies = profile.cookieManager
        cookies.removeAllCookies { cookies.flush() }
        profile.webStorage.deleteAllData()
    }

    /**
     * Deletes what web App sessions of an earlier launch left (the app
     * stopped while they ran, or WebView still held their profiles), before
     * this launch's first profile: the app does it as soon as its first
     * screen is idle, and a web App open waits for it. Their directories
     * go, in the data and the cache, whether WebView recorded them or not
     * ([WebProfileDirectories]), off the main thread; WebView starts only
     * when there were some, to forget their names. A WebView that cannot
     * start (missing, being updated) keeps the names, which point at
     * nothing. False while some directory is still there: no web App opens
     * then, and the next open tries again.
     */
    suspend fun ready(context: Context): Boolean =
        sweeping.withLock {
            if (swept) return@withLock true
            val cleared =
                withContext(Dispatchers.IO) {
                    WebProfileDirectories.clear(File(context.applicationInfo.dataDir, "app_webview"), File(context.cacheDir, "WebView"))
                }
            if (cleared.left.isNotEmpty()) {
                Log.w(TAG, "could not delete what web Apps left: ${cleared.left}")
                return@withLock false
            }
            if (cleared.found) withContext(Dispatchers.Main) { forget() }
            swept = true
            true
        }

    private fun forget() {
        try {
            if (!supported) return
            for (name in ProfileStore.getInstance().allProfileNames) {
                if (name.startsWith(PREFIX)) delete(name)
            }
        } catch (error: RuntimeException) {
            Log.w(TAG, "could not forget the profiles of web Apps", error)
        }
    }

    private fun delete(name: String) {
        try {
            ProfileStore.getInstance().deleteProfile(name)
        } catch (_: IllegalStateException) {
            Log.i(TAG, "a web App's profile is still in use; the next launch deletes it")
        } catch (_: IllegalArgumentException) {}
    }

    private const val TAG = "HatchApps"
}

/**
 * A web App's session, or that of a page of the instance: one WebView
 * of its own, signed in with a handoff of its own
 * (`AuthService.CreateHandoff`) and kept on the App's page, or on the
 * instance's pages (`WebSurface`). Its cookies and storage live in a WebView profile no
 * other view shares and go when the session ends, so the browser session
 * ends with it. Runs on the main thread.
 */
@SuppressLint("SetJavaScriptEnabled")
class WebAppRunner(
    private val activity: Activity,
    private val origin: String,
    private val handoff: WebHandoff,
    scope: WebSurface.Scope,
    private val page: String,
    private val end: (String) -> Unit,
    private val openOutside: (String) -> Unit,
    /** Opens a `hatch:` link in the app. */
    private val openLink: (String) -> Unit,
    /** Asks the user for files with the system's picker; the answer comes once, null for none. False when no picker opened. */
    private val pickFiles: (Intent, (List<Uri>?) -> Unit) -> Boolean,
    private val downloads: Downloads,
    override val userCloses: () -> Unit,
) : ShownRunner, Downloads.Page {
    /** It shows the instance's own pages, not an App's. */
    private val pages = scope == WebSurface.Scope.Pages

    private val profile = WebProfiles.create()
    private val webView = WebView(activity)
    override val view: View
        get() = webView

    private val policy = WebSurface(origin, scope, handoff.ticket, handoff.completionUrl)
    private val main = Handler(Looper.getMainLooper())
    private var started: CancellableContinuation<Unit>? = null
    private var running = false
    private var stopped = false

    /** The page's `alert`, `confirm` or `prompt` on show, and how it ends unanswered. */
    private var dialog: Pair<AlertDialog, () -> Unit>? = null

    /** The system's back inside a page, where the window asks for it (Android 13 and later); held while it can go back. */
    private var back: PageBack? = null

    private val files: PageFiles

    /**
     * Whose page asked for each of the instance's own `/api/` addresses last:
     * the `Referer` the WebView sent, which no page can make up. The WebView
     * hands requests over off the main thread, and a download without it.
     */
    private val askers =
        object : LinkedHashMap<String, String?>() {
            override fun removeEldestEntry(eldest: Map.Entry<String, String?>) = size > ASKERS
        }

    init {
        // Before anything else touches the view: its cookies and storage are the profile's.
        WebViewCompat.setProfile(webView, profile)
        files = PageFiles(webView)
        webView.setDownloadListener { url, _, _, _, _ ->
            if (!stopped) {
                val decision = policy.decideDownload(url)
                if (decision == Decision.Download) save(url) else follow(decision, url)
            }
        }
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            // A new window is asked for ([Chrome.onCreateWindow]), so `window.open`
            // never answers the page's own.
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = false
            allowFileAccess = false
            allowContentAccess = false
        }
        webView.webViewClient = Client()
        webView.webChromeClient = Chrome()
        if (pages) {
            webView.settings.userAgentString += " ${InstancePages.USER_AGENT_TOKEN}"
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                back = PageBack(webView)
            } else {
                webView.setOnKeyListener { _, key, event ->
                    val goes = key == KeyEvent.KEYCODE_BACK && webView.canGoBack()
                    if (goes && event.action == KeyEvent.ACTION_UP) webView.goBack()
                    goes
                }
            }
        }
    }

    /** Signs the view in and loads the App's page; throws [AppOpenFailure] when it does not get there in time. */
    suspend fun start() {
        val done =
            withTimeoutOrNull(START_LIMIT_MILLIS) {
                suspendCancellableCoroutine { continuation ->
                    started = continuation
                    continuation.invokeOnCancellation { main.post { if (started === continuation) started = null } }
                    webView.postUrl(handoff.consumeUrl, handoff.body)
                }
            }
        if (done == null) {
            started = null
            throw AppOpenFailure(AppOpenFailure.PACKAGE_UNAVAILABLE, "The App's page did not load in time.")
        }
    }

    private fun failStart(message: String, code: String = AppOpenFailure.PACKAGE_UNAVAILABLE) {
        val started = started ?: return
        this.started = null
        Log.i(TAG, "web App did not open: $message")
        started.resumeWithException(AppOpenFailure(code, message))
    }

    /** The rules refused a load the App's page could not come without. */
    private fun refusedStart() = failStart("The instance led to a page the App may not show.", AppOpenFailure.PAGE_REFUSED)

    /**
     * [decision] on a load of the view's own page, which ends the open when
     * the App's page cannot come any more ([WebSurface.refusalEndsOpen]). A
     * load that was sent on ([redirected]), or any before the view is signed
     * in, ends it at once. One a page asked for by itself is judged a moment
     * later: the App's page may be the one that asked, and the WebView may
     * report that before it reports the page ([Client.onPageStarted]).
     */
    private fun judgeStart(decision: Decision, redirected: Boolean) {
        if (!policy.refusalEndsOpen(decision, isTopFrame = true, isRedirect = redirected)) return
        if (redirected || !policy.signedIn) return refusedStart()
        main.postDelayed(
            { if (policy.refusalEndsOpen(decision, isTopFrame = true, isRedirect = false)) refusedStart() },
            PAGE_REPORT_MILLIS,
        )
    }

    private fun finishStart() {
        val started = started ?: return
        this.started = null
        running = true
        started.resume(Unit)
    }

    /** The session's browser session ended or its page broke for good. */
    private fun ended(reason: String) {
        if (running) end(reason) else failStart("The App's page could not sign in.")
    }

    override fun stop() {
        if (stopped) return
        stopped = true
        downloads.left(this)
        files.close()
        failStart("Stopped.")
        cancelDialog()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) back?.end()
        webView.stopLoading()
        webView.webViewClient = WebViewClient()
        webView.webChromeClient = null
        release(webView)
        endLeaving()
        webView.destroy()
        WebProfiles.end(profile)
    }

    // The App's web player takes the instance's theme itself.
    override fun theme(theme: NativeTheme) {}

    /** A dialog the App showed goes, answered as cancelled, once the App leaves the screen. */
    override fun visibilityChanged(visible: Boolean) {
        if (!visible) cancelDialog()
    }

    private fun cancelDialog() {
        val (alert, cancel) = dialog ?: return
        dialog = null
        alert.dismiss()
        cancel()
    }

    override val isOnScreen: Boolean
        get() = webView.isOnScreen

    override var isPicking = false
        private set

    // Navigation

    /** Follows [decision] on [url]: true when the view loads it itself. */
    private fun follow(decision: Decision, url: String): Boolean =
        when (decision) {
            Decision.Load -> true
            Decision.Block -> false
            Decision.Expired -> {
                ended(AppSessions.Reason.CLOSED)
                false
            }
            is Decision.External -> {
                if (policy.leadsAway(isOnScreen)) openOutside(decision.url)
                false
            }
            is Decision.Link -> {
                if (policy.leadsAway(isOnScreen)) openLink(decision.url)
                false
            }
            Decision.Download -> {
                fetch(url) { DownloadFile.isFile(it.disposition, it.type) }
                false
            }
        }

    /**
     * Loads the App's page. A load, not the page's own script: the sign-in
     * pages forbid every script. They leave the history once the page is
     * there ([finishStart]).
     */
    private fun loadPage() {
        webView.loadUrl(page)
    }

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (stopped) return true
            val type = if (request.hasGesture()) NavigationType.Click else NavigationType.Other
            val decision = policy.decideLoad(request.url.toString(), request.isForMainFrame, type)
            if (request.isForMainFrame) judgeStart(decision, request.isRedirect)
            // The request itself comes next and says whose page asks; not after a redirect.
            if (decision == Decision.Download && !request.isRedirect) return false
            return !follow(decision, request.url.toString())
        }

        /**
         * Every request the main frame loads, off the main thread: a load the
         * rules above never saw (a form's POST, a navigation the WebView does
         * not report) leaves the page where it is unless the rules load it.
         */
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val url = request.url.toString()
            if (policy.ownPath(url)?.startsWith("/api/") == true) {
                synchronized(askers) { askers[url] = request.requestHeaders["Referer"] }
            }
            if (!request.isForMainFrame) return if (policy.runsApp(url)) nothing() else null
            val decision = policy.decideLoad(url, true, NavigationType.Other)
            if (!stopped && decision == Decision.Load) return null
            main.post {
                // The host has no body to send on: a form that answers a file saves none.
                if (decision == Decision.Download && request.method == "GET") {
                    if (!stopped) follow(decision, url)
                } else {
                    judgeStart(decision, redirected = false)
                }
            }
            return nothing()
        }

        override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
            policy.committed(url)
            // A POST sent on to another page (307) is reported only here, once that page is in the view.
            judgeStart(policy.decideLoad(url, true, NavigationType.Other), redirected = true)
            landed(url)
        }

        override fun onPageFinished(view: WebView, url: String) {
            if (stopped) return
            if (!policy.signedIn) {
                // Only the exact completion page proves the cookie was stored.
                if (url != handoff.completionUrl) return
                policy.signedIn = true
                loadPage()
                return
            }
            if (policy.isOwnPage(url) && !policy.ready) {
                policy.ready = true
                // The sign-in pages never stay in the history.
                webView.clearHistory()
                backChanged()
                finishStart()
            }
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
            landed(url)
            backChanged()
        }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
            if (!request.isForMainFrame || running || response.statusCode < 400) return
            if (!policy.signedIn) return failStart("The view could not sign in.")
            failStart(
                "The instance answered ${response.statusCode}.",
                // An App without its page is still there.
                if (pages && response.statusCode == 404) AppOpenFailure.NOT_FOUND else AppOpenFailure.PACKAGE_UNAVAILABLE,
            )
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame && !running) failStart(error.description?.toString() ?: "The page did not load.")
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            // The page is blank for good: opening the App again signs in afresh.
            if (!stopped) ended(AppSessions.Reason.CRASHED)
            return true
        }
    }

    /**
     * The view is on [url] (a load began, or the page's own routing moved
     * it): it stays on the view's pages, one the platform UI has a screen
     * for opens there, and the sign-in page means the session ended.
     */
    private fun landed(url: String) {
        if (stopped || !policy.signedIn) return
        when (val decision = policy.decideLanded(url)) {
            Decision.Load, is Decision.External, Decision.Download -> Unit
            Decision.Expired -> ended(AppSessions.Reason.CLOSED)
            is Decision.Link -> {
                follow(decision, url)
                leave()
            }
            Decision.Block -> leave()
        }
    }

    /**
     * Leaves a page the view may not show: back to the one before it. An
     * App's page loads again when there is none; a page of the instance would
     * only lead on again, so its session ends.
     */
    private fun leave() {
        webView.stopLoading()
        when {
            // Before the page is ready the history still holds the sign-in pages.
            webView.canGoBack() && (!pages || policy.ready) -> webView.goBack()
            pages -> ended(AppSessions.Reason.CLOSED)
            else -> loadPage()
        }
    }

    /** An App's window on its way out of the app: it shows nothing, and only says where it was to go. */
    private var leaving: WebView? = null

    private fun leaveIn(window: WebView.WebViewTransport): Boolean {
        endLeaving()
        val view = WebView(activity)
        leaving = view
        WebViewCompat.setProfile(view, profile)
        view.webViewClient =
            object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    if (leaving === view && !stopped) follow(policy.decideNewWindow(request.url.toString()), request.url.toString())
                    // Not from its own call.
                    main.post { if (leaving === view) endLeaving() }
                    return true
                }

                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest) = nothing()
            }
        window.webView = view
        return true
    }

    private fun endLeaving() {
        leaving?.destroy()
        leaving = null
    }

    /** A navigation with no content leaves the page as it was. */
    private fun nothing() =
        WebResourceResponse("text/plain", "utf-8", 204, "No Content", emptyMap(), ByteArrayInputStream(ByteArray(0)))

    private fun followInNewWindow(url: String) {
        when (val decision = policy.decideNewWindow(url)) {
            Decision.Load -> webView.loadUrl(url)
            else -> follow(decision, url)
        }
    }

    private fun backChanged() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) back?.refresh()
    }

    // Downloads

    /** Saves the file at [url], which the page made or the instance serves. */
    private fun save(url: String) {
        when {
            url.startsWith("blob:") ->
                downloads.start(origin, this) { directory ->
                    val file = File(directory, Downloads.PARTIAL)
                    val type = files.read(url, file)
                    downloads.finish(file, files.nameOf(url), type)
                }
            url.startsWith("data:") ->
                downloads.start(origin, this) { directory ->
                    val file = File(directory, Downloads.PARTIAL)
                    val type =
                        withContext(Dispatchers.IO) {
                            val (type, bytes) = DownloadFile.data(url) ?: throw IOException("Not a file.")
                            file.writeBytes(bytes)
                            type
                        }
                    downloads.finish(file, files.nameOf(url), type)
                }
            else -> fetch(url) { true }
        }
    }

    /**
     * Fetches what the view was to load or download at [url], as the view
     * would: with its browser session's cookies, each address on the way with
     * its own. The WebView hands no answer over, so the instance is asked
     * here. It takes a cookie only from its own pages (`Sec-Fetch-Site`), and
     * is told so only when one of them asked: a frame of another origin, or
     * one without an origin, gets what the browser would get for it. Once a
     * redirect left the instance, nothing says so any more.
     */
    private fun fetch(url: String, wanted: (FileFetch.Answer) -> Boolean) {
        val cookies = ProfileStore.getInstance().getProfile(profile)?.cookieManager ?: return
        val agent = webView.settings.userAgentString
        val asker = synchronized(askers) { askers.remove(url) }?.takeIf { policy.ownPath(it) != null }
        var within = asker != null
        downloads.start(origin, this) { directory ->
            downloads.get(
                url,
                directory,
                headers = { address ->
                    within = within && policy.ownPath(address) != null
                    buildMap {
                        put("User-Agent", agent)
                        cookies.getCookie(address)?.let { put("Cookie", it) }
                        if (within) {
                            put("Referer", asker!!)
                            put("Sec-Fetch-Site", "same-origin")
                        }
                    }
                },
                named = { files.nameOf(url) },
                wanted = wanted,
            )
        }
    }

    // The page's dialogs, permissions and files

    private inner class Chrome : WebChromeClient() {
        override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult): Boolean {
            present(message, url, field = null, confirm = false, done = { _, _ -> result.confirm() })
            return true
        }

        override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult): Boolean {
            present(message, url, field = null, confirm = true) { ok, _ -> if (ok) result.confirm() else result.cancel() }
            return true
        }

        override fun onJsPrompt(view: WebView, url: String, message: String, defaultValue: String?, result: JsPromptResult): Boolean {
            present(message, url, field = defaultValue ?: "", confirm = true) { ok, text ->
                if (ok) result.confirm(text ?: "") else result.cancel()
            }
            return true
        }

        // Leaving is the user's own doing (the App closed); the page is not asked.
        override fun onJsBeforeUnload(view: WebView, url: String, message: String, result: JsResult): Boolean {
            result.confirm()
            return true
        }

        /**
         * An App's new window always leaves the app. A page of the instance
         * has one window: the link the user followed to a new one goes by the
         * rules in place, and a script's window (a sign-in's popup) does not
         * open.
         */
        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
            if (stopped || !isUserGesture) return false
            if (!pages) return leaveIn(resultMsg.obj as WebView.WebViewTransport).also { resultMsg.sendToTarget() }
            view.requestFocusNodeHref(
                Handler(Looper.getMainLooper()) { link ->
                    link.data.getString("url")?.takeIf { it.isNotEmpty() && !stopped }?.let(::followInNewWindow)
                    true
                }.obtainMessage(),
            )
            return false
        }

        /** A page takes the files the user picks, and only those. */
        override fun onShowFileChooser(view: WebView, picked: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            if (stopped || !isOnScreen) return false
            val intent = params.createIntent()
            val types = AcceptedFiles.types(params.acceptTypes.orEmpty().toList(), MimeTypeMap.getSingleton()::getMimeTypeFromExtension, MimeTypeMap.getSingleton()::hasMimeType)
            intent.type = types.singleOrNull() ?: "*/*"
            if (types.size > 1) intent.putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
            if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            isPicking =
                pickFiles(intent) { files ->
                    isPicking = false
                    if (!stopped) picked.onReceiveValue(files?.toTypedArray())
                }
            return isPicking
        }

        override fun onPermissionRequest(request: PermissionRequest) {
            request.deny()
        }

        override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) {
            callback.invoke(origin, false, false)
        }
    }

    /**
     * Shows the App's own dialog over the app, one at a time, while the App
     * is on screen; a frame of another site, a dialog while one is on show or
     * one from an App the user does not see (its surface hidden in the
     * platform UI) gets the answer of one dismissed.
     */
    private fun present(message: String, url: String, field: String?, confirm: Boolean, done: (Boolean, String?) -> Unit) {
        if (!policy.isOwnPage(url)) return done(false, null)
        if (stopped || dialog != null || !isOnScreen || activity.isFinishing || activity.isDestroyed) {
            return done(false, null)
        }
        val input = field?.let { EditText(activity).apply { setText(it) } }
        var answered = false
        val finish = { ok: Boolean ->
            if (!answered) {
                answered = true
                dialog = null
                done(ok, input?.text?.toString())
            }
        }
        val builder =
            AlertDialog.Builder(activity)
                .setMessage(message.take(2000))
                .setPositiveButton(HostText.get(activity, R.string.ok)) { _, _ -> finish(true) }
                .setOnCancelListener { finish(false) }
        if (confirm) builder.setNegativeButton(HostText.get(activity, R.string.cancel)) { _, _ -> finish(false) }
        if (input != null) builder.setView(input)
        val alert = builder.create()
        dialog = alert to { finish(false) }
        alert.show()
        checkLater(alert)
    }

    /**
     * Takes [alert] away once its App left the UI, which says nothing (a
     * surface hidden for a link). The checks end with the dialog: one that
     * follows it has its own.
     */
    private fun checkLater(alert: AlertDialog) {
        main.postDelayed(
            {
                if (dialog?.first === alert) {
                    if (isOnScreen) checkLater(alert) else cancelDialog()
                }
            },
            DIALOG_CHECK_MILLIS,
        )
    }

    companion object {
        /** How long signing in and loading the App's page may take. */
        const val START_LIMIT_MILLIS = 60_000L

        /** How long after a page's own load the WebView may take to report that page. */
        private const val PAGE_REPORT_MILLIS = 1_000L

        /** How often a waiting dialog checks that its App is still in the UI. */
        private const val DIALOG_CHECK_MILLIS = 500L

        /** How many addresses are remembered with who asked. */
        private const val ASKERS = 200
        private const val TAG = "HatchApps"

        fun openOutside(activity: Activity, url: String) {
            try {
                activity.startActivity(
                    Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE)
                )
            } catch (_: android.content.ActivityNotFoundException) {}
        }
    }
}

/**
 * The system's back in a page of the instance: the page before it in its
 * own history, before the platform UI's back leaves the page. It asks the
 * window only while there is one, and [ShellRoot] only while the page is on
 * screen.
 */
@RequiresApi(Build.VERSION_CODES.TIRAMISU)
private class PageBack(private val webView: WebView) {
    private val callback = OnBackInvokedCallback { if (webView.canGoBack()) webView.goBack() }
    private var asked: OnBackInvokedDispatcher? = null

    /** The page's history changed. */
    fun refresh() {
        if (!webView.canGoBack()) return end()
        if (asked != null) return
        asked = webView.findOnBackInvokedDispatcher()?.also { it.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback) }
    }

    fun end() {
        asked?.unregisterOnBackInvokedCallback(callback)
        asked = null
    }
}
