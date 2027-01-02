package expo.modules.orcamobilewebshell

import android.app.Activity
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import expo.modules.kotlin.exception.CodedException

/** Takes a FileProvider content:// URI; the clip and flag let the chooser preview and the chosen app read it. */
internal fun presentImageShareSheet(activity: Activity, uri: Uri, mime: String) {
  val send = Intent(Intent.ACTION_SEND).apply {
    type = mime
    putExtra(Intent.EXTRA_STREAM, uri)
    clipData = ClipData.newRawUri(null, uri)
    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
  }
  activity.startActivity(Intent.createChooser(send, null))
}

/** Copies the image into Pictures/Orca, or a video into Movies/Orca. MediaStore needs no permission for this from Android 10; older versions would need storage access Orca does not ask for. */
internal fun saveImageToGallery(context: Context, uri: Uri, mime: String) {
  if (mime.startsWith("video/")) {
    saveVideoToGallery(context, uri, mime, null)
    return
  }
  saveToMediaStore(
    context = context,
    uri = uri,
    mime = mime,
    displayName = null,
    collection = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY),
    relativePath = "${Environment.DIRECTORY_PICTURES}/Orca",
    noun = "image"
  )
}

/** Copies the video into Movies/Orca via MediaStore (no runtime storage permission on Android 10+). */
internal fun saveVideoToGallery(context: Context, uri: Uri, mime: String, fileName: String?) {
  saveToMediaStore(
    context = context,
    uri = uri,
    mime = mime,
    displayName = fileName,
    collection = MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY),
    relativePath = "${Environment.DIRECTORY_MOVIES}/Orca",
    noun = "video"
  )
}

/** Copies any attachment into Download/Orca via MediaStore (no runtime storage permission on Android 10+). */
internal fun saveFileToDownloads(context: Context, uri: Uri, mime: String, fileName: String) {
  if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
    throw CodedException("native_verb_failed", "Saving files needs Android 10 or later", null)
  }
  saveToMediaStore(
    context = context,
    uri = uri,
    mime = mime,
    displayName = fileName,
    collection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY),
    relativePath = "${Environment.DIRECTORY_DOWNLOADS}/Orca",
    noun = "file"
  )
}

private fun saveToMediaStore(
  context: Context,
  uri: Uri,
  mime: String,
  displayName: String?,
  collection: Uri,
  relativePath: String,
  noun: String
) {
  if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
    throw CodedException("native_verb_failed", "Saving ${noun}s needs Android 10 or later", null)
  }
  val extension = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime)
  val sanitized = displayName?.trim()?.takeIf { it.isNotEmpty() && !it.contains('/') && !it.contains('\\') }
  val name = sanitized ?: ("Orca ${System.currentTimeMillis()}" + (extension?.let { ".$it" } ?: ""))
  val resolver = context.contentResolver
  val pending = ContentValues().apply {
    put(MediaStore.MediaColumns.DISPLAY_NAME, name)
    put(MediaStore.MediaColumns.MIME_TYPE, mime)
    put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath)
    put(MediaStore.MediaColumns.IS_PENDING, 1)
  }
  val target = resolver.insert(collection, pending)
    ?: throw CodedException("native_verb_failed", "Storage refused the $noun", null)
  try {
    val input = resolver.openInputStream(uri) ?: throw IllegalStateException("the $noun file is gone")
    input.use { source ->
      val output = resolver.openOutputStream(target) ?: throw IllegalStateException("the storage entry is not writable")
      output.use { source.copyTo(it) }
    }
    val published = resolver.update(
      target,
      ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) },
      null,
      null
    )
    check(published == 1) { "the gallery entry was not published" }
  } catch (error: Exception) {
    resolver.delete(target, null, null)
    throw CodedException("native_verb_failed", "Could not save the $noun", error)
  }
}
