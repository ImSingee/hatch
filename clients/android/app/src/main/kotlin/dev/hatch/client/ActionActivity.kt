package dev.hatch.client

import android.app.DatePickerDialog
import android.app.Dialog
import android.app.TimePickerDialog
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.text.InputType
import android.text.format.DateFormat
import android.text.method.DigitsKeyListener
import android.view.ContextThemeWrapper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.accessibility.AccessibilityManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.widget.doAfterTextChanged
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.lifecycleScope
import dev.hatch.app.core.AppAction
import dev.hatch.shell.ActionId
import dev.hatch.shell.ActionPress
import dev.hatch.shell.NumberText
import java.time.ZoneId
import java.time.ZonedDateTime
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

/**
 * What a press on an action's shortcut shows, over the home screen: the
 * questions for what is missing, then that it runs, then what came of it.
 * Only the launcher, for a shortcut of this app, and this app start it; what
 * it carries is looked up and checked all the same ([dev.hatch.shell.AppActionCenter.run]).
 */
class ActionActivity : ComponentActivity() {
    /** The press, through a rotation; not in another process, where nothing of it runs. */
    class Held : ViewModel() {
        var press: ActionPress? = null
    }

    internal lateinit var press: ActionPress
        private set
    private val actions: Actions
        get() = (application as HatchApplication).shell.actions

    private lateinit var content: LinearLayout
    private var dialog: Dialog? = null
    private var closing: Job? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val id = intent.getStringExtra(ID)?.let(ActionId::parse) ?: return finish()
        // An App acts as its user: for nobody who only holds the phone.
        if (Glances.locked(this)) return finish()
        val held = ViewModelProvider(this)[Held::class.java]
        press =
            held.press
                ?: run {
                    // Its process ended while the action ran: it may have been done, and is not done again.
                    if (savedInstanceState != null && !savedInstanceState.getBoolean(ASKING)) return finish()
                    actions.press(id).also {
                        held.press = it
                        savedInstanceState?.let { saved -> it.fields = fields(saved) }
                        it.run()
                    }
                }
        content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(20), dp(24), dp(12))
            // A tap on it is not one beside it.
            isClickable = true
        }
        val card = ScrollView(this).apply {
            addView(content, ViewGroup.LayoutParams(MATCH, WRAP))
            // Says that there is more, above a keyboard.
            isScrollbarFadingEnabled = false
        }
        setContentView(frame(card))
        lifecycleScope.launch { press.state.collect(::show) }
        ActionNotices.showKept(this, actions.ends)
    }

    override fun onStart() {
        super.onStart()
        if (::press.isInitialized) press.watched = true
    }

    override fun onStop() {
        super.onStop()
        if (!::press.isInitialized || isChangingConfigurations) return
        press.watched = false
        // The questions stay for as long as the task does: the screen may only have gone dark.
        if (press.state.value !is ActionPress.State.Asking) finish()
    }

    override fun onDestroy() {
        dialog?.dismiss()
        super.onDestroy()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (!::press.isInitialized) return
        outState.putBoolean(ASKING, press.state.value is ActionPress.State.Asking)
        with(press.fields) {
            outState.putString("text", text)
            number?.let { outState.putDouble("number", it) }
            outState.putString("date", date)
            outState.putString("choice", choice)
        }
    }

    private fun fields(saved: Bundle) =
        AppAction.Fields(saved.getString("text"), if (saved.containsKey("number")) saved.getDouble("number") else null, saved.getString("date"), saved.getString("choice"))

    /**
     * [card] in the middle of what the keyboard and the system's bars leave
     * free. Not a dialog's own window: the system does not always lay that out
     * again for a keyboard that is up already, and then covers its buttons.
     */
    private fun frame(card: View): View {
        // The rounded plate of the device's dialogs, with the space around it.
        val style = ContextThemeWrapper(this, R.style.Theme_Hatch_Action_Card).obtainStyledAttributes(intArrayOf(android.R.attr.windowBackground))
        card.background = style.getDrawable(0)
        style.recycle()
        card.clipToOutline = true
        WindowCompat.setDecorFitsSystemWindows(window, false)
        return FrameLayout(this).apply {
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            // What was typed is not lost to a tap beside it.
            setOnClickListener { if (press.state.value !is ActionPress.State.Asking) finish() }
            ViewCompat.setOnApplyWindowInsetsListener(this) { view, insets ->
                val taken = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
                val sides = maxOf(0, (resources.displayMetrics.widthPixels - taken.left - taken.right - dp(MOST_WIDTH_DP)) / 2)
                view.setPadding(taken.left + sides, taken.top, taken.right + sides, taken.bottom)
                WindowInsetsCompat.CONSUMED
            }
            addView(card, FrameLayout.LayoutParams(MATCH, WRAP, Gravity.CENTER))
        }
    }

    private fun show(state: ActionPress.State) {
        closing?.cancel()
        dialog?.dismiss()
        if (state !is ActionPress.State.Asking) getSystemService(InputMethodManager::class.java).hideSoftInputFromWindow(content.windowToken, 0)
        content.removeAllViews()
        title = listOfNotNull(state.title, state.app).joinToString(" · ").ifEmpty { HostText.appName(this) }
        state.title?.let { content.addView(text(it, 20f, android.R.attr.textColorPrimary).also { view -> ViewCompat.setAccessibilityHeading(view, true) }) }
        state.app?.let { content.addView(text(it, 14f, android.R.attr.textColorSecondary)) }
        when (state) {
            is ActionPress.State.Running -> showRunning()
            is ActionPress.State.Asking -> ask(state)
            is ActionPress.State.Ended -> showEnd(state)
        }
    }

    private fun showRunning() {
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN)
        content.addView(
            ProgressBar(this).apply { contentDescription = HostText.get(this@ActionActivity, R.string.action_running) },
            LinearLayout.LayoutParams(WRAP, WRAP).apply { gravity = Gravity.CENTER_HORIZONTAL; topMargin = dp(16); bottomMargin = dp(16) },
        )
    }

    private fun showEnd(state: ActionPress.State.Ended) {
        val words = text(state.text, 16f, android.R.attr.textColorPrimary, top = 12)
        // Read aloud as it appears.
        words.accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        content.addView(words)
        buttons(button(R.string.ok, ::finish))
        val shown = state.shownMillis ?: return
        val recommended =
            if (android.os.Build.VERSION.SDK_INT < 29) shown
            else getSystemService(AccessibilityManager::class.java).getRecommendedTimeoutMillis(shown, AccessibilityManager.FLAG_CONTENT_TEXT or AccessibilityManager.FLAG_CONTENT_CONTROLS)
        closing = lifecycleScope.launch {
            // The time counts while nothing covers it: what another run left comes first ([ActionNotices.showKept]).
            actions.ends.kept.collectLatest { kept ->
                if (kept.isNotEmpty()) return@collectLatest
                delay(recommended.toLong())
                finish()
            }
        }
    }

    // The questions

    private fun ask(state: ActionPress.State.Asking) {
        val run = button(R.string.action_run) { press.run() }
        // Each has to be answered: a value that is missing would only be asked for again.
        fun entered(fields: AppAction.Fields) {
            press.fields = fields
            val complete = state.inputs.all { it.kind != AppAction.Kind.CHOICE && fields.value(it.kind) != null || fields.choice in it.options }
            run.isEnabled = complete
            // The device's own style may not show it.
            run.alpha = if (complete) 1f else DISABLED
        }
        for (input in state.inputs) {
            val label = text(input.question, 16f, android.R.attr.textColorPrimary, top = 16)
            content.addView(label)
            val field: View =
                when (input.kind) {
                    AppAction.Kind.TEXT -> textField(::entered)
                    AppAction.Kind.NUMBER -> numberField(::entered)
                    AppAction.Kind.DATE -> dateField(::entered)
                    AppAction.Kind.CHOICE -> choiceField(input.options, ::entered)
                }
            if (field.id == View.NO_ID) field.id = View.generateViewId()
            label.labelFor = field.id
            content.addView(field, LinearLayout.LayoutParams(MATCH, WRAP))
        }
        entered(press.fields)
        buttons(button(R.string.cancel, ::finish), run)
        val first = content.findFocusableText()
        // The keyboard's Done runs it too, once it is complete.
        first?.takeIf { state.inputs.size == 1 }?.setOnEditorActionListener { _, action, _ -> action == EditorInfo.IME_ACTION_DONE && run.performClickIfEnabled() }
        window.setSoftInputMode(
            (if (first != null) WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE else 0) or WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
        )
        first?.requestFocus()
    }

    private fun View.performClickIfEnabled() = isEnabled && performClick()

    private fun ViewGroup.findFocusableText(): EditText? = (0 until childCount).firstNotNullOfOrNull { getChildAt(it) as? EditText }

    private fun textField(entered: (AppAction.Fields) -> Unit) =
        EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
            maxLines = 6
            setText(press.fields.text)
            setSelection(text.length)
            doAfterTextChanged { entered(press.fields.copy(text = it.toString())) }
        }

    private fun numberField(entered: (AppAction.Fields) -> Unit) =
        EditText(this).apply {
            val locale = resources.configuration.locales[0] ?: Locale.getDefault()
            // The separator of the user's language, too.
            keyListener = DigitsKeyListener.getInstance(locale, true, true)
            setText(press.fields.number?.let { NumberText.write(it, locale) })
            setSelection(text.length)
            doAfterTextChanged { entered(press.fields.copy(number = NumberText.read(it.toString(), locale))) }
            isSingleLine = true
            imeOptions = EditorInfo.IME_ACTION_DONE
        }

    private fun choiceField(options: List<String>, entered: (AppAction.Fields) -> Unit) =
        RadioGroup(this).apply {
            for (option in options) {
                val button = RadioButton(context).apply {
                    id = View.generateViewId()
                    text = option
                    textSize = 16f
                    minHeight = dp(48)
                }
                addView(button, RadioGroup.LayoutParams(MATCH, WRAP))
                if (option == press.fields.choice) check(button.id)
            }
            setOnCheckedChangeListener { group, id -> entered(press.fields.copy(choice = group.findViewById<RadioButton>(id)?.text?.toString())) }
        }

    /** A day and a time, now until the user picks others: they see what the App gets. */
    private fun dateField(entered: (AppAction.Fields) -> Unit): View {
        var time = ActionPress.moment(press.fields.date, ZoneId.systemDefault()) ?: ZonedDateTime.now(ZoneId.systemDefault()).withSecond(0).withNano(0)
        lateinit var day: Button
        lateinit var clock: Button
        fun picked(next: ZonedDateTime) {
            time = next
            val date = Date.from(next.toInstant())
            day.text = DateFormat.getMediumDateFormat(this).format(date)
            clock.text = DateFormat.getTimeFormat(this).format(date)
            entered(press.fields.copy(date = AppAction.stamp(next)))
        }
        fun pick(dialog: Dialog) {
            this.dialog = dialog
            dialog.show()
        }
        day = Button(this).apply {
            setOnClickListener { pick(DatePickerDialog(this@ActionActivity, { _, year, month, date -> picked(time.withDayOfMonth(1).withYear(year).withMonth(month + 1).withDayOfMonth(date)) }, time.year, time.monthValue - 1, time.dayOfMonth)) }
        }
        clock = Button(this).apply {
            setOnClickListener { pick(TimePickerDialog(this@ActionActivity, { _, hour, minute -> picked(time.withHour(hour).withMinute(minute)) }, time.hour, time.minute, DateFormat.is24HourFormat(context))) }
        }
        picked(time)
        return LinearLayout(this).apply {
            addView(day, LinearLayout.LayoutParams(0, WRAP, 3f))
            addView(clock, LinearLayout.LayoutParams(0, WRAP, 2f))
        }
    }

    // Views

    private fun buttons(vararg buttons: Button) {
        val row = LinearLayout(this).apply { gravity = Gravity.END }
        for (button in buttons) row.addView(button)
        content.addView(row, LinearLayout.LayoutParams(MATCH, WRAP).apply { topMargin = dp(12) })
    }

    private fun button(label: Int, action: () -> Unit) =
        Button(this, null, android.R.attr.borderlessButtonStyle).apply {
            text = HostText.get(context, label)
            setOnClickListener { action() }
        }

    private fun text(value: String, size: Float, color: Int, top: Int = 0) =
        TextView(this).apply {
            text = value
            textSize = size
            setTextColor(getColorStateList(android.util.TypedValue().also { theme.resolveAttribute(color, it, true) }.resourceId))
            setPadding(0, dp(top), 0, 0)
        }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    companion object {
        private const val ID = "id"
        private const val ASKING = "asking"
        private const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT
        private const val WRAP = ViewGroup.LayoutParams.WRAP_CONTENT

        private const val MOST_WIDTH_DP = 480
        private const val DISABLED = 0.38f

        /** A second press starts anew: what the first one shows goes, and what it began goes on. */
        fun intent(context: Context, id: ActionId): Intent =
            Intent(context, ActionActivity::class.java)
                .setAction(Intent.ACTION_VIEW)
                .setData(Uri.fromParts("hatch-action", id.toString(), null))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                .putExtra(ID, id.toString())
    }
}
