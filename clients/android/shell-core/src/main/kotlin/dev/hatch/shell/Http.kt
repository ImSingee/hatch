package dev.hatch.shell

import dev.hatch.app.core.HttpCancellation
import dev.hatch.app.core.HttpRequest
import dev.hatch.app.core.HttpResponse
import dev.hatch.app.core.HttpTransport
import java.net.SocketTimeoutException
import java.util.concurrent.Executor
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.ThreadContextElement
import kotlinx.coroutines.asContextElement
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.CoroutineContext

/**
 * How the host reaches an instance. A request suspends, never blocks the
 * thread the host runs on; cancelling the coroutine gives the request up.
 */
fun interface Http {
    suspend fun send(request: HttpRequest): HttpResponse
}

/**
 * [transport]'s blocking requests run on [executor]; a cancelled coroutine
 * cuts off its request in flight (`HttpCancellation`).
 */
class BlockingHttp(private val transport: HttpTransport, private val executor: Executor) : Http {
    /** Fails with [SocketTimeoutException] once the request's whole timeout passed, however the instance trickles its answer. */
    override suspend fun send(request: HttpRequest): HttpResponse =
        blocking(executor, request.timeoutMillis) { cancellation -> transport.send(request.copy(cancellation = cancellation)) }
}

/**
 * Runs [call], which blocks, on [executor]: the coroutine suspends meanwhile.
 * Cancelling it, or [timeoutMillis] passing, gives up the requests [call]
 * makes with the [HttpCancellation] it is handed (the connection is closed);
 * a timeout fails with [SocketTimeoutException].
 */
suspend fun <T> blocking(executor: Executor, timeoutMillis: Long, call: (HttpCancellation) -> T): T =
    withTimeoutOrNull(timeoutMillis) {
        suspendCancellableCoroutine { continuation: CancellableContinuation<T> ->
            val cancellation = HttpCancellation()
            continuation.invokeOnCancellation { cancellation.cancel() }
            executor.execute {
                // A cancelled continuation ignores what comes back.
                continuation.resumeWith(runCatching { call(cancellation) })
            }
        }
    } ?: throw SocketTimeoutException("No answer within $timeoutMillis ms.")

/**
 * Runs [call], which blocks and writes files once its answer came (a
 * package download), on [executor]. Like [blocking], cancelling the
 * coroutine or [timeoutMillis] passing cuts off the requests [call] makes;
 * unlike it, the coroutine returns only once [call] itself ended, so
 * nothing it writes comes after its caller gave up (and, say, deleted the
 * directory it writes in). A cancel cannot cut off a connection still being
 * made, so its requests wait to connect only until [connectMillis] passed:
 * giving up waits no longer than that.
 */
suspend fun <T> blockingToEnd(
    executor: Executor,
    timeoutMillis: Long,
    connectMillis: Long = timeoutMillis,
    call: (HttpCancellation) -> T,
): T {
    val cancellation = HttpCancellation(System.nanoTime() + connectMillis * 1_000_000)
    val done = CompletableDeferred<Result<T>>()
    executor.execute { done.complete(runCatching { call(cancellation) }) }
    val answer =
        try {
            withTimeoutOrNull(timeoutMillis) { done.await() }
        } finally {
            if (!done.isCompleted) {
                cancellation.cancel()
                withContext(NonCancellable) { done.join() }
            }
        }
    return (answer ?: throw SocketTimeoutException("No answer within $timeoutMillis ms.")).getOrThrow()
}

/** Time for the sign-in's polling, replaceable in tests. Milliseconds since the epoch. */
interface HostClock {
    fun now(): Long

    suspend fun sleep(millis: Long)
}

object SystemClock : HostClock {
    override fun now(): Long = System.currentTimeMillis()

    override suspend fun sleep(millis: Long) = delay(millis.coerceAtLeast(0))
}

/**
 * The engine call a coroutine is answering, if any: the host's work that
 * must wait for the answer runs after it ([afterReply]).
 *
 * All host state lives on one thread; the scope follows the coroutine that
 * answers the call across its suspensions (a [ThreadContextElement]), and
 * work the host starts on its own runs with [none].
 */
class CallScope internal constructor() {
    private val after = mutableListOf<() -> Unit>()
    private var answered = false

    internal fun finish() {
        answered = true
        val actions = after.toList()
        after.clear()
        for (action in actions) action()
    }

    companion object {
        private val current = ThreadLocal<CallScope?>()

        internal fun element(scope: CallScope?): CoroutineContext = current.asContextElement(scope)

        /** The context of work that answers no call. */
        val none: CoroutineContext = element(null)

        /**
         * Runs [action] once the call being answered has its answer, or now
         * when no call is being answered.
         */
        fun afterReply(action: () -> Unit) {
            val scope = current.get()
            if (scope == null || scope.answered) return action()
            scope.after.add(action)
        }
    }
}
