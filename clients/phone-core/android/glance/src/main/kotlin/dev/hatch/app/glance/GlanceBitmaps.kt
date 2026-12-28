package dev.hatch.app.glance

import android.content.res.Resources
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import androidx.core.graphics.PathParser
import androidx.glance.ImageProvider
import dev.hatch.app.core.glance.GlanceIcons
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * The images a glance draws as bitmaps: icons from their SVG path data and
 * the gauge's ring (Glance has no determinate circular indicator). Drawn at
 * the screen's density in the asked color.
 */
object GlanceBitmaps {
    /** The icon grid and its stroke (Tabler outline). */
    private const val GRID = 24f
    private const val STROKE = 2f

    /** The ring's stroke, as a share of its size; its track's opacity. */
    private const val RING_STROKE = 0.1f
    private const val TRACK_ALPHA = 0.2f

    private fun pixels(sizeDp: Int): Int = max(1, (sizeDp * Resources.getSystem().displayMetrics.density).roundToInt())

    /** `name`'s path stroked in `argb` on a square of `sizeDp`; null for an icon this interpreter does not carry. */
    fun icon(name: String, argb: Int, sizeDp: Int): ImageProvider? = iconBitmap(name, argb, sizeDp)?.let(::ImageProvider)

    /** [icon] as a bitmap, for a surface that is not Glance's (a notification). */
    fun iconBitmap(name: String, argb: Int, sizeDp: Int): Bitmap? {
        val data = GlanceIcons.paths[name] ?: return null
        val size = pixels(sizeDp)
        val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.scale(size / GRID, size / GRID)
        val paint =
            Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = STROKE
                strokeCap = Paint.Cap.ROUND
                strokeJoin = Paint.Join.ROUND
                color = argb
            }
        canvas.drawPath(PathParser.createPathFromPathData(data), paint)
        return bitmap
    }

    /** A ring `fraction` full (clockwise from the top) in `argb` over a faint track, on a square of `sizeDp`. */
    fun ring(fraction: Float, argb: Int, sizeDp: Int): ImageProvider {
        val size = pixels(sizeDp)
        val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val stroke = size * RING_STROKE
        val bounds = RectF(stroke / 2, stroke / 2, size - stroke / 2, size - stroke / 2)
        val paint =
            Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = stroke
                strokeCap = Paint.Cap.ROUND
                color = withAlpha(argb, TRACK_ALPHA)
            }
        canvas.drawArc(bounds, 0f, 360f, false, paint)
        val sweep = 360f * fraction.coerceIn(0f, 1f)
        if (sweep > 0f) {
            paint.color = argb
            canvas.drawArc(bounds, -90f, sweep, false, paint)
        }
        return ImageProvider(bitmap)
    }

    /** `argb` with its alpha scaled by `alpha`. */
    internal fun withAlpha(argb: Int, alpha: Float): Int {
        val scaled = ((argb ushr 24) * alpha).roundToInt().coerceIn(0, 255)
        return (scaled shl 24) or (argb and 0xFFFFFF)
    }
}
