import Foundation
import UIKit
import AVFoundation
import AmazonIVSPlayer

// Shared Amazon IVS playback helpers used by Kick and Twitch.
protocol IVSPlaybackHost: AnyObject {
  var ivsPlayer: IVSPlayer? { get set }
  var ivsPlayerLayer: IVSPlayerLayer? { get set }
  var ivsBufferingRecoveryWork: DispatchWorkItem? { get set }
  var usingIvsPlayback: Bool { get set }
  var playerLayer: AVPlayerLayer { get }
  var settings: AppSettings { get }
  var playbackVolume: Float { get }
}

private var ivsQualityCapKey: UInt8 = 0

extension IVSPlaybackHost where Self: UIView {
  func layoutIvsLayer() {
    ivsPlayerLayer?.frame = bounds
    applyIvsQualityCap()
  }

  /// タイルの実ピクセルより大きい画質を IVS の自動画質に選ばせない(AVPlayer はレイヤーの大きさを
  /// 考慮するが、IVS は高画質だと上限が無く、小さなタイルでも 1080p60 をデコードして発熱していた)。
  /// 小さなタイル(長辺 1280px 未満)では、同じ高さに 30fps があればそれを上限にする。
  /// 画質の一覧が届いた時(.ready)とタイルの大きさが変わった時に呼ぶ。
  func applyIvsQualityCap() {
    guard let ivsPlayer, usingIvsPlayback, bounds.width > 0, bounds.height > 0 else { return }
    let scale = max(1, traitCollection.displayScale)
    // 16:9 の映像を縦横比を保って収めた時の映像の高さ(px)。
    let videoHeight = Int((min(bounds.height, bounds.width * 9 / 16) * scale).rounded(.up))
    let smallTile = max(bounds.width, bounds.height) * scale < 1280
    let qualities = Array(ivsPlayer.qualities)
    guard !qualities.isEmpty else { return }
    // タイル以上の高さのうち一番低いもの(それより上は画面で縮めて見るだけ)。無ければ上限なし。
    let targetHeight = qualities.map { $0.height }.filter { $0 >= videoHeight }.min()
    var cap: IVSQuality?
    if let targetHeight {
      let sameHeight = qualities.filter { $0.height == targetHeight }
      let lowFrameRate = sameHeight.filter { $0.framerate <= 31 }
      let pool = smallTile && !lowFrameRate.isEmpty ? lowFrameRate : sameHeight
      cap = pool.max { $0.bitrate < $1.bitrate }
    }
    let key = cap.map { "\($0.name):\($0.bitrate)" } ?? "none"
    if (objc_getAssociatedObject(self, &ivsQualityCapKey) as? String) == key { return }
    objc_setAssociatedObject(self, &ivsQualityCapKey, key, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    ivsPlayer.setAutoMaxQuality(cap)
  }

  func resumeIvsPlaybackIfActive() -> Bool {
    guard let ivsPlayer, usingIvsPlayback else { return false }
    applyIvsAudio()
    ivsPlayer.play()
    return true
  }

  func pauseIvsPlayback() {
    ivsPlayer?.pause()
  }

  func attachIvsPlayer(_ ivs: IVSPlayer) {
    teardownIvsPlayback(removeLayer: false)
    objc_setAssociatedObject(self, &ivsQualityCapKey, nil, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    ivsPlayer = ivs
    usingIvsPlayback = true
    applyIvsAudio()

    let layer = ivsPlayerLayer ?? IVSPlayerLayer(player: nil)
    layer.player = ivs
    layer.videoGravity = .resizeAspect
    layer.frame = bounds
    layer.isHidden = false
    if layer.superlayer == nil {
      self.layer.insertSublayer(layer, above: playerLayer)
    }
    ivsPlayerLayer = layer
    playerLayer.isHidden = true
  }

  func teardownIvsPlayback(removeLayer: Bool) {
    ivsBufferingRecoveryWork?.cancel()
    ivsBufferingRecoveryWork = nil
    usingIvsPlayback = false
    if let ivsPlayer {
      ivsPlayer.delegate = nil
      ivsPlayer.pause()
      ivsPlayer.load(nil as URL?)
    }
    ivsPlayer = nil
    ivsPlayerLayer?.player = nil
    ivsPlayerLayer?.isHidden = true
    if removeLayer {
      ivsPlayerLayer?.removeFromSuperlayer()
      ivsPlayerLayer = nil
    }
    playerLayer.isHidden = false
  }

  func applyIvsAudio() {
    guard let ivsPlayer else { return }
    let effectiveVolume = settings.playAudio ? playbackVolume : 0
    ivsPlayer.volume = effectiveVolume
    ivsPlayer.muted = effectiveVolume <= 0
  }

  func ownsIvsPlayer(_ player: IVSPlayer) -> Bool {
    guard let ivsPlayer else { return false }
    return player === ivsPlayer && usingIvsPlayback
  }
}
