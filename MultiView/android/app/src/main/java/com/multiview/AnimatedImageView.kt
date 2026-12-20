package com.multiview

import android.content.Context
import android.net.Uri
import com.facebook.drawee.backends.pipeline.Fresco
import com.facebook.drawee.drawable.ScalingUtils
import com.facebook.drawee.generic.GenericDraweeHierarchyBuilder
import com.facebook.drawee.view.SimpleDraweeView
import com.facebook.imagepipeline.common.ResizeOptions
import com.facebook.imagepipeline.request.ImageRequestBuilder
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp

class AnimatedImageView(context: Context) : SimpleDraweeView(context) {
  init {
    hierarchy = GenericDraweeHierarchyBuilder(resources)
      .setActualImageScaleType(ScalingUtils.ScaleType.FIT_CENTER)
      .build()
  }

  private var sourceUrl: String? = null
  private var requestedSide = 0

  // 弾幕の絵文字は 20〜60px 程度で表示するので、元画像(スタンプは数百px)のまま全フレームを
  // デコードしない。表示の大きさに合わせて縮めて読む(静止画。アニメーションは Fresco が間引く)。
  fun setSourceUrl(url: String?) {
    if (url.isNullOrBlank()) {
      sourceUrl = null
      requestedSide = 0
      controller = null
      return
    }
    if (url == sourceUrl && controller != null) {
      return
    }
    sourceUrl = url
    requestedSide = 0
    if (width > 0 && height > 0) {
      load()
    }
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    val side = maxOf(w, h)
    // 大きくなった時だけ読み直す(小さくなった時は今の画像を縮めて表示すればよい)。
    if (sourceUrl != null && side > requestedSide) {
      load()
    }
  }

  private fun load() {
    val url = sourceUrl ?: return
    val side = maxOf(width, height)
    requestedSide = side
    val builder = ImageRequestBuilder.newBuilderWithSource(Uri.parse(url))
    if (side > 0) {
      builder.setResizeOptions(ResizeOptions(side, side))
    }
    controller = Fresco.newDraweeControllerBuilder()
      .setImageRequest(builder.build())
      .setAutoPlayAnimations(true)
      .setOldController(controller)
      .build()
  }
}

class AnimatedImageManager : SimpleViewManager<AnimatedImageView>() {
  override fun getName(): String = "MVAnimatedImage"

  override fun createViewInstance(reactContext: ThemedReactContext): AnimatedImageView =
    AnimatedImageView(reactContext)

  @ReactProp(name = "sourceUrl")
  fun setSourceUrl(view: AnimatedImageView, sourceUrl: String?) {
    view.setSourceUrl(sourceUrl)
  }
}
