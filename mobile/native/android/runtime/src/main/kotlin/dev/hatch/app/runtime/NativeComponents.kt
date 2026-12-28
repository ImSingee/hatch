package dev.hatch.app.runtime

import android.content.Context
import android.view.View
import com.longbridge.nsh.NshComponent
import com.longbridge.nsh.NshView
import dev.hatch.app.core.NativeComponentGate
import dev.hatch.app.core.NativeGrants

/**
 * Registers `name`, a native component of `capability`, on this view
 * through [NativeComponentGate]: each instance is made by `factory` only
 * when the App holds the capability (`grants`, read when the instance is
 * created: the engine's current grants) and this shell offers it; otherwise
 * it renders an empty view.
 */
fun NshView.registerNativeComponent(
    name: String,
    capability: String,
    grants: () -> NativeGrants,
    offered: Set<String>,
    factory: NshComponent.Factory,
) {
    registerComponent(name) { context ->
        NativeComponentGate.make(
            capability,
            grants(),
            offered,
            make = { factory.create(context) },
            placeholder = { EmptyComponent(context.context) },
        )
    }
}

/** What a component renders without its capability: nothing. */
private class EmptyComponent(context: Context) : NshComponent {
    private val view = View(context)

    override fun view(): View = view

    override fun setProp(name: String, value: Any?) {}
}
