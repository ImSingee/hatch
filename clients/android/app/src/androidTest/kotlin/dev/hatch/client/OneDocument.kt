package dev.hatch.client

import android.content.ContentProvider
import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.ProviderInfo
import android.net.Uri
import android.os.Bundle
import android.os.ParcelFileDescriptor
import java.io.File
import java.io.FileNotFoundException

/** The device's one document, [file], as the system's picker gives it: at [uri], to who resolves with [context]. */
class OneDocument(private val file: File) : ContentProvider() {
    val uri: Uri = Uri.parse("content://$AUTHORITY/document/document")

    /** The document takes no writing. */
    var full = false

    /** [base], where [uri] leads here. */
    fun context(base: Context): Context {
        attachInfo(base, ProviderInfo().apply { authority = AUTHORITY })
        val resolver = ContentResolver.wrap(this)
        return object : ContextWrapper(base) {
            override fun getContentResolver() = resolver
        }
    }

    override fun onCreate() = true

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        if (full && 'w' in mode) throw FileNotFoundException("full")
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.parseMode(mode))
    }

    override fun call(authority: String, method: String, arg: String?, extras: Bundle?): Bundle {
        if (method == "android:deleteDocument") file.delete()
        return Bundle()
    }

    override fun getType(uri: Uri) = "text/plain"

    override fun query(uri: Uri, projection: Array<String>?, selection: String?, arguments: Array<String>?, order: String?) = null

    override fun insert(uri: Uri, values: ContentValues?) = null

    override fun update(uri: Uri, values: ContentValues?, selection: String?, arguments: Array<String>?) = 0

    override fun delete(uri: Uri, selection: String?, arguments: Array<String>?) = 0

    private companion object {
        const val AUTHORITY = "dev.hatch.test.documents"
    }
}
