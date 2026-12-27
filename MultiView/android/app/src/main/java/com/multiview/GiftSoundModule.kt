package com.multiview

import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class GiftSoundModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  private val mainHandler = Handler(Looper.getMainLooper())

  override fun getName(): String = "GiftSound"

  // ToneGenerator を 1 つだけ使い回す。以前はギフトごとに作っており、大量ギフトの連続で
  // 音声トラックの枠を使い切ることがあった。鳴っている間に来た分はまとめて 1 回にする。
  private var tone: ToneGenerator? = null
  private var lastPlayedAtMs = 0L
  private val releaseTone = Runnable {
    tone?.release()
    tone = null
  }

  @ReactMethod
  fun play() {
    mainHandler.post {
      val now = android.os.SystemClock.elapsedRealtime()
      if (now - lastPlayedAtMs < MIN_INTERVAL_MS) {
        return@post
      }
      lastPlayedAtMs = now
      try {
        val generator = tone ?: ToneGenerator(AudioManager.STREAM_NOTIFICATION, 65).also { tone = it }
        generator.startTone(ToneGenerator.TONE_PROP_ACK, 180)
        mainHandler.removeCallbacks(releaseTone)
        mainHandler.postDelayed(releaseTone, RELEASE_AFTER_MS)
      } catch (_: Throwable) {
        // Audio focus or device policy may suppress notification tones.
        releaseTone.run()
      }
    }
  }

  override fun invalidate() {
    mainHandler.removeCallbacks(releaseTone)
    releaseTone.run()
    super.invalidate()
  }

  private companion object {
    const val MIN_INTERVAL_MS = 250L
    const val RELEASE_AFTER_MS = 5_000L
  }
}
