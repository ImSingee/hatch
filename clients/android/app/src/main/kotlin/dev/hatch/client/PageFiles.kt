package dev.hatch.client

import android.net.Uri
import android.util.Base64
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONException
import org.json.JSONObject

/**
 * What only a page knows of the files it downloads: the bytes behind a
 * `blob:` address, which the WebView gives no one, and the name a link gives
 * its file (`<a download="…">`), which the WebView does not tell. A script in
 * every frame of [webView] answers for the frame's own. What a frame says is
 * what its page could save anyway; the user picks where it goes. Runs on the
 * main thread.
 */
class PageFiles(webView: WebView) {
    /** A frame that can be asked: the origin the WebView gives it, and the name its script picked. */
    private class Frame(val origin: String, val id: String, val port: JavaScriptReplyProxy) {
        /** The `blob:` addresses it made, when it has no origin to tell them by. */
        val made = ArrayDeque<String>()
    }

    /** The page's own, always there; the frames in it say when they go. */
    private var main: Frame? = null
    private val frames = ArrayDeque<Frame>()
    private val everyone get() = listOfNotNull(main) + frames

    /** The names links gave their files, by address. */
    private val names = LinkedHashMap<String, String>()

    /**
     * Reads under way: the frames asked, and what came. The WebView has one
     * port per frame: no other frame's answer counts.
     */
    private val reads = mutableMapOf<Int, Pair<List<JavaScriptReplyProxy>, Channel<JSONObject>>>()
    private var lastRead = 0

    init {
        // An older WebView saves the instance's files only.
        if (
            WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
                WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
        ) {
            WebViewCompat.addWebMessageListener(webView, PORT, setOf("*")) { _, message, from, isMain, port ->
                message.data?.let { heard(it, from, isMain, port) }
            }
            WebViewCompat.addDocumentStartJavaScript(webView, SCRIPT, setOf("*"))
        }
    }

    private fun heard(text: String, from: Uri, isMain: Boolean, port: JavaScriptReplyProxy) {
        val message =
            try {
                JSONObject(text)
            } catch (_: JSONException) {
                return
            }
        val origin = from.toString()
        when {
            message.has("id") -> reads[message.optInt("id")]?.takeIf { port in it.first }?.second?.trySend(message)
            message.has("name") -> {
                names[message.optString("url")] = message.optString("name").take(1024)
                if (names.size > MOST) names.remove(names.keys.first())
            }
            message.has("made") -> {
                // The one that made it says so first: no other knows the address yet.
                val url = message.optString("made")
                if (everyone.none { url in it.made }) {
                    everyone.findLast { it.port == port }?.made?.let {
                        it.addLast(url)
                        if (it.size > MOST_MADE) it.removeFirst()
                    }
                }
            }
            message.has("gone") -> frames.removeAll { it.origin == origin && it.id == message.optString("gone") }
            else -> {
                val frame = Frame(origin, message.optString("here"), port)
                if (isMain) {
                    // Another page: the frames of the one before are gone.
                    main = frame
                    frames.clear()
                } else {
                    frames.addLast(frame)
                    if (frames.size > MOST) frames.removeFirst()
                }
            }
        }
    }

    /** The page goes: what it has not handed over by now does not come. */
    fun close() {
        main = null
        frames.clear()
        for ((_, answers) in reads.values) answers.close(IOException("The page is gone."))
    }

    /** The name a link gave the file at [url], if one did. */
    fun nameOf(url: String): String? = names[url.take(LONGEST_KEY)]

    /** Writes the file behind the `blob:` address [url] to [file], and answers its type. */
    suspend fun read(url: String, file: File): String {
        val inner = url.removePrefix("blob:")
        val origin = if (inner.startsWith("null/")) "null" else inner.split('/').take(3).joinToString("/")
        val asked =
            if (origin == "null") listOfNotNull(maker(url))
            else everyone.filter { it.origin == origin }.map { it.port }
        if (asked.isEmpty()) throw IOException("No frame can hand over the file.")
        val id = ++lastRead
        val answers = Channel<JSONObject>(Channel.UNLIMITED)
        reads[id] = asked to answers
        try {
            var written = 0L
            while (true) {
                val question = JSONObject().put("id", id).put("url", url).put("from", written).toString()
                // Only the one that made it has it; frames of one origin trust each other.
                for (frame in asked) frame.postMessage(question)
                val answer =
                    withTimeoutOrNull(if (written == 0L) FIRST_MILLIS else NEXT_MILLIS) { answers.receive() }
                        ?: throw IOException("The page did not hand over its file.")
                val part = answer.optString("data")
                val size = answer.optLong("size", -1)
                val count =
                    withContext(Dispatchers.IO) {
                        val bytes = Base64.decode(part, Base64.DEFAULT)
                        java.io.FileOutputStream(file, written > 0).use { it.write(bytes) }
                        bytes.size
                    }
                written += count
                if (written == size) return answer.optString("type")
                if (count == 0 || written > size) throw IOException("The page's file ended early.")
            }
        } finally {
            reads.remove(id)
        }
    }

    /**
     * The frame that made [url]. Frames without an origin look the same, and
     * none may answer for another: so each says what it made as it makes it,
     * when no other knows the address yet. That may still be on its way.
     */
    private suspend fun maker(url: String): JavaScriptReplyProxy? =
        withTimeoutOrNull(SAID_MILLIS) {
            while (true) {
                everyone.find { url in it.made }?.let { return@withTimeoutOrNull it.port }
                delay(20)
            }
            null
        }

    private companion object {
        const val PORT = "hatchFiles"

        /** How many frames of a page, and names, are remembered. */
        const val MOST = 50

        /** How many of the files a frame made are remembered. */
        const val MOST_MADE = 1000
        const val SAID_MILLIS = 1_000L

        /** How much of an address names a file: a `data:` one holds it all. */
        const val LONGEST_KEY = 2048
        const val FIRST_MILLIS = 10_000L
        const val NEXT_MILLIS = 30_000L

        /**
         * Keeps each file a page gives a `blob:` address for as long as the
         * address, a while after (pages take it back as soon as they
         * clicked), and until a read that began by then ends. A link that is
         * not in the page is clicked without an event the document sees.
         */
        val SCRIPT =
            """
            (() => {
              const port = window.$PORT;
              if (!port) return;
              const me = Math.random().toString(36).slice(2);
              const kept = new Map(), reading = new Map();
              const say = (what) => port.postMessage(JSON.stringify(what));
              const made = (url) => { if (self.origin === 'null') say({ made: url }); };
              const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
              URL.createObjectURL = function (file) {
                const url = create.call(URL, file);
                // One of another frame is no Blob of this one's.
                if (/^\[object (Blob|File)\]${'$'}/.test(Object.prototype.toString.call(file))) {
                  kept.set(url, file);
                  made(url);
                }
                return url;
              };
              URL.revokeObjectURL = function (url) {
                revoke.call(URL, url);
                setTimeout(() => kept.delete(String(url)), 30000);
              };
              const named = (link) => {
                if (!link || !link.download || !link.href) return;
                port.postMessage(JSON.stringify({ url: link.href.slice(0, $LONGEST_KEY), name: link.download }));
              };
              addEventListener('click', (event) => {
                const at = event.composedPath()[0];
                if (at instanceof Element) named(at.closest('a[download]'));
              }, true);
              const link = HTMLAnchorElement.prototype, click = link.click, dispatch = link.dispatchEvent;
              link.click = function () { named(this); return click.call(this); };
              link.dispatchEvent = function (event) {
                if (event instanceof Event && event.type === 'click') named(this);
                return dispatch.call(this, event);
              };
              port.onmessage = (message) => {
                const { id, url, from } = JSON.parse(message.data);
                const read = reading.get(id) || { file: kept.get(url) };
                const file = read.file;
                if (!file) return;
                clearTimeout(read.over);
                read.over = setTimeout(() => reading.delete(id), $NEXT_MILLIS * 2);
                reading.set(id, read);
                const answer = (data) =>
                  port.postMessage(JSON.stringify({ id, type: file.type, size: file.size, data }));
                const reader = new FileReader();
                reader.onload = () => answer(reader.result.split(',')[1] || '');
                reader.onerror = () => answer('');
                reader.readAsDataURL(file.slice(from, from + ${384 * 1024}));
              };
              addEventListener('pagehide', () => say({ gone: me }));
              addEventListener('pageshow', (event) => {
                if (!event.persisted) return;
                say({ here: me });
                for (const url of kept.keys()) made(url);
              });
              say({ here: me });
            })();
            """
                .trimIndent()
    }
}
