import UIKit
import WebKit
import AVFoundation
import AmazonIVSPlayer

// Kick=Amazon IVS の標準HLSは実セグメント2秒なのに TARGETDURATION=6 で、AVPlayer は
// 3×TARGETDURATION≒18秒ライブ端から後ろに居座る(=体感10秒超の遅延)。コンテンツ自体は実時間に
// 来ている(実測: 端の遅延 ≒0秒)。そこでプレイリストを横取りし、メディアプレイリストの
// TARGETDURATION を 2 へ書き換えて AVPlayer を端の約6秒手前まで寄らせる(IVS低遅延モード相当)。
// マスターは子(メディア)プレイリストURLを自スキームへ向けて横取り対象にするだけ。セグメント(.ts)は
// httpsのまま直接取得させる(無駄な横取りを避ける)。取得失敗時は item が .failed → installFallback。
final class KickLowLatencyLoader: NSObject, AVAssetResourceLoaderDelegate {
  static let scheme = "mvkickll"
  private let headers: [String: String]
  private let session = URLSession(configuration: .ephemeral)

  init(headers: [String: String]) {
    self.headers = headers
    super.init()
  }

  private func realURL(from url: URL) -> URL? {
    var comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
    comps?.scheme = "https"
    return comps?.url
  }

  func resourceLoader(_ resourceLoader: AVAssetResourceLoader,
                      shouldWaitForLoadingOfRequestedResource loadingRequest: AVAssetResourceLoadingRequest) -> Bool {
    guard let requestURL = loadingRequest.request.url,
          requestURL.scheme == Self.scheme,
          let real = realURL(from: requestURL) else { return false }
    var req = URLRequest(url: real)
    headers.forEach { req.setValue($0.value, forHTTPHeaderField: $0.key) }
    session.dataTask(with: req) { data, response, error in
      if let error {
        loadingRequest.finishLoading(with: error)
        return
      }
      // このローダーへの要求は必ずプレイリスト(マスター/メディア)。セグメント(.ts)はhttps直取得。
      // 非2xx(トークン失効の403等)やプレイリスト以外(HTMLエラー本文)を有効データとして
      // AVPlayerへ渡すと不正データで詰まる(=「開けません」)ため、ここで明示的に失敗させ、
      // 上位の再取得リトライ(handleNativeFailure)へ繋ぐ。
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      guard (200..<300).contains(status), let data,
            let text = String(data: data, encoding: .utf8), text.hasPrefix("#EXTM3U") else {
        loadingRequest.finishLoading(with: NSError(
          domain: "KickLL", code: status == 0 ? -1 : status,
          userInfo: [NSLocalizedDescriptionKey: "Kickプレイリスト取得失敗(HTTP \(status))"]))
        return
      }
      let outData = Data(Self.rewritePlaylist(text).utf8)
      loadingRequest.contentInformationRequest?.contentType = "application/vnd.apple.mpegurl"
      loadingRequest.contentInformationRequest?.contentLength = Int64(outData.count)
      loadingRequest.contentInformationRequest?.isByteRangeAccessSupported = false
      loadingRequest.dataRequest?.respond(with: outData)
      loadingRequest.finishLoading()
    }.resume()
    return true
  }

  private static func rewritePlaylist(_ text: String) -> String {
    if text.contains("#EXT-X-STREAM-INF") {
      // マスター: 子(メディア)プレイリストの https:// を自スキームへ向けて横取り対象にする。
      // (EXT-X-START 注入は AVPlayer が尊重せず無効だったため撤去。TARGETDURATION 書換のみ有効。)
      return text.replacingOccurrences(of: "https://", with: "\(scheme)://")
    }
    // メディア: TARGETDURATION を 2 に下げてライブ端へ寄せる。セグメントURL(https)は触らない。
    return text.replacingOccurrences(
      of: "#EXT-X-TARGETDURATION:[0-9]+",
      with: "#EXT-X-TARGETDURATION:2",
      options: .regularExpression)
  }
}

final class KickNativePlayerView: UIView, PlaybackResumable, PlaybackStoppable, AudioControllable, CommentPostable, CommentEchoDisplay, IVSPlayer.Delegate, IVSPlaybackHost, PlaybackRecoverable {
  private let stream: StreamItem
  let settings: AppSettings
  private let player = AVPlayer()
  let playerLayer = AVPlayerLayer()
  var ivsPlayer: IVSPlayer?
  var ivsPlayerLayer: IVSPlayerLayer?
  private let danmakuView = UIView()
  private let statusLabel = UILabel()
  private let playbackBlocker = PlaybackBlockingOverlay()
  var playbackVolume: Float
  private var channelTask: URLSessionDataTask?
  private var chatClient: KickRealtimeClient?
  private var itemStatusObservation: NSKeyValueObservation?
  private var itemFailedObserver: NSObjectProtocol?
  private var itemEndedObserver: NSObjectProtocol?
  private var fallbackWebView: PlayerWebView?
  private var chatroomID: String?
  private var kickChannelID: String?
  private var liveCatchUpTimer: Timer?
  private var lowLatencyLoader: KickLowLatencyLoader?
  var ivsBufferingRecoveryWork: DispatchWorkItem?
  var usingIvsPlayback = false
  private var forceLegacyPlayback = false
  // PiP のために IVS→AVPlayer へ切り替える前の forceLegacyPlayback(PiP を閉じたら戻す)。
  private var pipSavedForceLegacy: Bool?
  private let ivsRetry = NativeRetryLimiter(maxAttempts: 2)
  // 回線断中に再接続を諦めずに待っている(回線復帰で視聴タブがこのセルを作り直す)。
  private var waitingForNetwork = false
  // 生存中(IVS再生開始時)にだけ作る。deinit 内の stopPlayback で初めて触れる lazy だと
  // [weak self] の生成が解放中のオブジェクトに対して行われクラッシュするため。
  private var ivsStallWatchdog: IvsStallWatchdog?
  // 直近のplayback_url(素HLS再試行用)、再生世代(古いitemのKVO/通知を無視)、
  // ネイティブ再取得リトライ(トークン失効時に新URL取得。上限超過でのみweb UIへ)。
  private var currentHLSURL: URL?
  private var playbackGeneration = 0
  private let nativeRetry = NativeRetryLimiter(maxAttempts: 2)
  // 連続ストールでアグレッシブな低遅延(LLローダー+ライブ端追従)を一時停止し安定優先へ切替。
  // 一定時間ストール無しで自動復帰(次回再接続からLL有効)。
  private var stallCount = 0
  private var stableMode = false
  private var stallCountResetWork: DispatchWorkItem?
  private var stableModeResetWork: DispatchWorkItem?
  private lazy var stallWatchdog = StallWatchdog(player: player, label: "\(stream.platform.rawValue) \(stream.channel)") { [weak self] in
    self?.recoverFromStall()
  }
  private var isLoading = false
  private var isStopped = false
  private var streamBlocked = false
  private var laneCursor = 0

  init(stream: StreamItem, settings: AppSettings) {
    self.stream = stream
    self.settings = settings
    self.playbackVolume = StreamVolumeStore.volume(for: stream)
    super.init(frame: .zero)
    backgroundColor = .black

    player.automaticallyWaitsToMinimizeStalling = false
    player.audiovisualBackgroundPlaybackPolicy = .continuesIfPossible
    playerLayer.player = player
    playerLayer.videoGravity = .resizeAspect
    layer.addSublayer(playerLayer)

    danmakuView.isUserInteractionEnabled = false
    danmakuView.clipsToBounds = true
    addSubview(danmakuView)

    statusLabel.text = "Kickをネイティブ再生で読み込み中"
    statusLabel.textColor = .white.withAlphaComponent(0.72)
    statusLabel.font = .systemFont(ofSize: 12, weight: .medium)
    statusLabel.textAlignment = .center
    statusLabel.numberOfLines = 0
    statusLabel.translatesAutoresizingMaskIntoConstraints = false
    addSubview(statusLabel)
    NSLayoutConstraint.activate([
      statusLabel.centerXAnchor.constraint(equalTo: centerXAnchor),
      statusLabel.centerYAnchor.constraint(equalTo: centerYAnchor),
      statusLabel.leadingAnchor.constraint(greaterThanOrEqualTo: leadingAnchor, constant: 16),
      statusLabel.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -16)
    ])

    playbackBlocker.translatesAutoresizingMaskIntoConstraints = false
    addSubview(playbackBlocker)
    NSLayoutConstraint.activate([
      playbackBlocker.topAnchor.constraint(equalTo: topAnchor),
      playbackBlocker.leadingAnchor.constraint(equalTo: leadingAnchor),
      playbackBlocker.trailingAnchor.constraint(equalTo: trailingAnchor),
      playbackBlocker.bottomAnchor.constraint(equalTo: bottomAnchor)
    ])

    PlaybackCoordinator.shared.register(self)
    loadNativeStream()
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  deinit {
    stopPlayback()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    playerLayer.frame = bounds
    layoutIvsLayer()
    danmakuView.frame = bounds
  }

  func resumePlayback() {
    guard !isStopped, !streamBlocked else { return }
    let session = AVAudioSession.sharedInstance()
    try? session.setCategory(.playback, mode: .default, options: [])
    try? session.setActive(true)
    if let fallbackWebView {
      fallbackWebView.resumePlayback()
      return
    }
    if resumeIvsPlaybackIfActive() { return }
    if player.currentItem == nil {
      loadNativeStream()
      return
    }
    player.isMuted = !settings.playAudio
    player.volume = settings.playAudio ? playbackVolume : 0
    player.play()
  }

  func pausePlayback() {
    pauseIvsPlayback()
    player.pause()
    fallbackWebView?.pausePlayback()
  }

  func postComment(_ text: String, completion: @escaping (Result<Void, Error>) -> Void) {
    guard KickAuthManager.shared.isSignedIn else {
      completion(.failure(NSError(domain: "Kick", code: 401, userInfo: [NSLocalizedDescriptionKey: "設定でKickにログインしてください"])))
      return
    }
    KickAuthManager.shared.sendChat(channel: stream.channel, content: text, completion: completion)
  }

  func stopPlayback() {
    isStopped = true
    streamBlocked = true
    playbackBlocker.hide()
    stallWatchdog.stop()
    stallCountResetWork?.cancel()
    stallCountResetWork = nil
    stableModeResetWork?.cancel()
    stableModeResetWork = nil
    ivsRetry.reset()
    nativeRetry.reset()
    ivsStallWatchdog?.stop()
    ivsBufferingRecoveryWork?.cancel()
    ivsBufferingRecoveryWork = nil
    teardownIvsPlayback(removeLayer: true)
    liveCatchUpTimer?.invalidate()
    liveCatchUpTimer = nil
    lowLatencyLoader = nil
    channelTask?.cancel()
    channelTask = nil
    player.pause()
    player.replaceCurrentItem(with: nil)
    chatClient?.stop()
    chatClient = nil
    chatroomID = nil
    kickChannelID = nil
    fallbackWebView?.stopPlayback()
    fallbackWebView?.removeFromSuperview()
    fallbackWebView = nil
    itemStatusObservation = nil
    if let itemFailedObserver {
      NotificationCenter.default.removeObserver(itemFailedObserver)
      self.itemFailedObserver = nil
    }
    if let itemEndedObserver {
      NotificationCenter.default.removeObserver(itemEndedObserver)
      self.itemEndedObserver = nil
    }
  }

  var needsRecoveryOnNetworkRestore: Bool {
    guard !isStopped else { return false }
    if fallbackWebView != nil { return true }
    return waitingForNetwork && player.currentItem == nil && ivsPlayer == nil && !isLoading
  }

  func setPlaybackVolume(_ volume: Float) {
    playbackVolume = min(1, max(0, volume))
    applyIvsAudio()
    player.volume = settings.playAudio ? playbackVolume : 0
    fallbackWebView?.setPlaybackVolume(playbackVolume)
  }

  private func loadNativeStream() {
    guard !isStopped, !streamBlocked, !isLoading, fallbackWebView == nil else { return }
    playbackBlocker.hide()
    let channel = stream.channel.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let escaped = channel.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed),
          let url = URL(string: "https://kick.com/api/v2/channels/\(escaped)") else {
      installFallback("Kickチャンネル名が不正です")
      return
    }
    isLoading = true
    showStatus("Kickをネイティブ再生で読み込み中")
    syncKickWebCookies { [weak self] in
      self?.fetchKickChannel(url: url, channel: channel)
    }
  }

  private func fetchKickChannel(url: URL, channel: String) {
    guard !isStopped else { return }
    var request = URLRequest(url: url)
    kickHeaders().forEach { request.setValue($0.value, forHTTPHeaderField: $0.key) }
    channelTask = URLSession.shared.dataTask(with: request) { [weak self] data, response, error in
      guard let self else { return }
      // channelTask/isLoading are read on the main thread (loadNativeStream guard),
      // so reset them there. The main queue is FIFO, so this still lands before the
      // retry/fallback/play blocks the branches below enqueue afterwards.
      DispatchQueue.main.async {
        self.channelTask = nil
        self.isLoading = false
      }
      if let error {
        self.retryKickLoadOrFallback("Kick HLS取得失敗: \(error.localizedDescription)")
        return
      }
      if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
        if http.statusCode == 401 || http.statusCode == 403 {
          self.installFallback("Kick HLS取得失敗: HTTP \(http.statusCode)")
        } else {
          self.retryKickLoadOrFallback("Kick HLS取得失敗: HTTP \(http.statusCode)")
        }
        return
      }
      guard let data else {
        self.retryKickLoadOrFallback("Kick HLS URLを取得できません")
        return
      }
      let channelInfo = Self.extractChannelInfo(from: data)
      self.kickChannelID = channelInfo.channelID
      if let chatroomID = channelInfo.chatroomID {
        self.connectKickComments(chatroomID: chatroomID)
      } else {
        self.fetchKickChatroom(channel: channel)
      }
      guard let hlsURL = channelInfo.hlsURL else {
        self.retryKickLoadOrFallback("Kick HLS URLを取得できません")
        return
      }
      self.play(hlsURL: hlsURL)
    }
    channelTask?.resume()
  }

  private func fetchKickChatroom(channel: String) {
    guard (settings.showChat || settings.autoFollowRaids), !isStopped else { return }
    guard let escaped = channel.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed),
          let url = URL(string: "https://kick.com/api/v2/channels/\(escaped)/chatroom") else { return }
    var request = URLRequest(url: url)
    kickHeaders().forEach { request.setValue($0.value, forHTTPHeaderField: $0.key) }
    URLSession.shared.dataTask(with: request) { [weak self] data, response, _ in
      guard let self, !self.isStopped else { return }
      if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
        if http.statusCode == 401 || http.statusCode == 403 {
          self.showStatus("Kick R18コメントは18歳以上確認済みログインが必要です")
        }
        return
      }
      guard let data, let chatroomID = Self.extractChatroomID(from: data) else { return }
      self.connectKickComments(chatroomID: chatroomID)
    }.resume()
  }

  // lowLatency=true は TARGETDURATION 書換ローダー経由。これで AVPlayer が稀に開けない
  // (cannot open 等)ことがあるため、失敗時は lowLatency=false の素HLSでネイティブ再試行し、
  // それでもダメな時だけ web UI フォールバックへ。これで「cannot open→Kick独自UI」を防ぐ。
  private func play(hlsURL: URL, lowLatency: Bool = true) {
    if Self.useIvsPlayer, !forceLegacyPlayback {
      playWithIvs(hlsURL: hlsURL)
    } else {
      playWithAVPlayer(hlsURL: hlsURL, lowLatency: lowLatency)
    }
  }

  private func playWithIvs(hlsURL: URL) {
    DispatchQueue.main.async {
      guard !self.isStopped, self.fallbackWebView == nil else { return }
      self.statusLabel.isHidden = true
      self.currentHLSURL = hlsURL
      self.playbackGeneration += 1
      let generation = self.playbackGeneration
      self.teardownAVPlayerPlayback()

      let ivs = IVSPlayer()
      ivs.delegate = self
      ivs.autoQualityMode = true
      ivs.setOrigin(URL(string: "https://kick.com"))
      ivs.setLiveLowLatencyEnabled(!self.stableMode)
      ivs.setRebufferToLive(!self.stableMode)
      ivs.setNetworkRecoveryMode(.resume)
      ivs.setInitialBufferDuration(CMTime(seconds: self.stableMode ? 3.0 : 1.2, preferredTimescale: 600))
      let peakBitRate = NetworkQuality.shared.effectivePeakBitRate(settings: self.settings)
      if peakBitRate > 0 {
        ivs.setAutoMaxBitrate(Int(peakBitRate))
      }

      self.attachIvsPlayer(ivs)

      ivs.load(hlsURL)
      ivs.play()
      self.scheduleIvsBufferingRecovery(generation: generation)
    }
  }

  private func playWithAVPlayer(hlsURL: URL, lowLatency: Bool = true) {
    DispatchQueue.main.async {
      guard !self.isStopped else { return }
      self.teardownIvsPlayback(removeLayer: false)
      self.statusLabel.isHidden = true
      self.currentHLSURL = hlsURL
      self.playbackGeneration += 1
      let generation = self.playbackGeneration
      // 安定モード中は低遅延ローダーを使わず素HLS(ライブ端から自然に離れ=ストール抑制)。
      let useLowLatency = lowLatency && !self.stableMode
      let headers = self.kickPlaybackHeaders()
      let assetURL: URL
      if useLowLatency, var llComponents = URLComponents(url: hlsURL, resolvingAgainstBaseURL: false) {
        llComponents.scheme = KickLowLatencyLoader.scheme
        assetURL = llComponents.url ?? hlsURL
      } else {
        assetURL = hlsURL
      }
      let asset = AVURLAsset(url: assetURL, options: [
        "AVURLAssetHTTPHeaderFieldsKey": headers,
        // Live HLS never needs a precise duration; skip that analysis to trim startup.
        AVURLAssetPreferPreciseDurationAndTimingKey: false
      ])
      if assetURL.scheme == KickLowLatencyLoader.scheme {
        let loader = KickLowLatencyLoader(headers: headers)
        asset.resourceLoader.setDelegate(loader, queue: DispatchQueue(label: "app.multiview.kick.ll"))
        self.lowLatencyLoader = loader
      } else {
        self.lowLatencyLoader = nil
      }
      let item = AVPlayerItem(asset: asset)
      item.canUseNetworkResourcesForLiveStreamingWhilePaused = true
      item.preferredPeakBitRate = NetworkQuality.shared.effectivePeakBitRate(settings: self.settings)
      // エコノミー時は 360p 以下へ解像度も制限して通信量を節約する。
      item.preferredMaximumResolution = NetworkQuality.shared.effectiveMaximumResolution(settings: self.settings)
      // Kick は低遅延HLS(LL-HLS)。ライブ端からのオフセットを 4→2 秒へ詰めて公式アプリとの
      // 遅延差を縮める(automaticallyWaitsToMinimizeStalling=false と整合)。回線が細いと
      // リバッファ寄りになるトレードオフ。通常HLSではこのプロパティは no-op。要実機A/B。
      item.configuredTimeOffsetFromLive = CMTime(seconds: 1.5, preferredTimescale: 600)
      item.automaticallyPreservesTimeOffsetFromLive = true
      self.itemStatusObservation = item.observe(\.status, options: [.new]) { [weak self] item, _ in
        if item.status == .failed {
          self?.handleNativeFailure(
            item.error?.localizedDescription ?? "Kickネイティブ再生に失敗しました",
            wasLowLatency: useLowLatency, generation: generation)
        } else if item.status == .readyToPlay {
          DispatchQueue.main.async {
            guard let self, generation == self.playbackGeneration else { return }
            self.nativeRetry.reset()   // 再生成功で再取得カウンタをリセット(長時間再生でも枯渇しない)
            self.scheduleStableModeReset()
            self.resumePlayback()
            self.startLiveCatchUp()
            self.stallWatchdog.start()
          }
        }
      }
      if let itemFailedObserver = self.itemFailedObserver {
        NotificationCenter.default.removeObserver(itemFailedObserver)
      }
      if let itemEndedObserver = self.itemEndedObserver {
        NotificationCenter.default.removeObserver(itemEndedObserver)
      }
      self.itemFailedObserver = NotificationCenter.default.addObserver(
        forName: .AVPlayerItemFailedToPlayToEndTime,
        object: item,
        queue: .main
      ) { [weak self] notification in
        // しばらく再生後に停止 → web UIへ即落とさず、素HLS再試行→playback_url再取得を試す。
        let error = notification.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? NSError
        self?.handleNativeFailure(
          error?.localizedDescription ?? "Kickネイティブ再生が停止しました",
          wasLowLatency: useLowLatency, generation: generation)
      }
      self.itemEndedObserver = NotificationCenter.default.addObserver(
        forName: .AVPlayerItemDidPlayToEndTime,
        object: item,
        queue: .main
      ) { [weak self] _ in
        self?.blockPlayback("Kick配信が終了しました", generation: generation)
      }
      self.player.replaceCurrentItem(with: item)
      self.player.isMuted = !self.settings.playAudio
      self.player.volume = self.settings.playAudio ? self.playbackVolume : 0
      self.player.play()
    }
  }

  // リバースエンジニアリング結果: Kick=Amazon IVS の標準HLS(v3)で、実セグメントは2秒なのに
  // TARGETDURATION=6。AVPlayer は TARGETDURATION 基準でライブ端から約3倍(≒18秒)後ろに居座る
  // ため、2秒セグメントが端近くにあっても遅延が大きい(体感10秒超)。LL-HLSタグは無いので
  // configuredTimeOffsetFromLive は効かない。対策: 再生中に周期的にシーク可能範囲の端付近
  // (端から3秒手前=多少のバッファ)へ寄せて遅延を詰める。Kickのみ・要実機A/B・戻すのは容易。
  private func startLiveCatchUp() {
    guard !stableMode else { return }   // 安定モードではライブ端追従せずバッファ温存(ストール抑制)
    liveCatchUpTimer?.invalidate()
    liveCatchUpTimer = Timer.scheduledTimer(withTimeInterval: 4, repeats: true) { [weak self] _ in
      self?.catchUpToLiveEdge()
    }
    catchUpToLiveEdge()
  }

  private func catchUpToLiveEdge() {
    LiveEdgeCatchUp.seekIfNeeded(player: player, isStopped: isStopped, fallbackActive: fallbackWebView != nil)
  }

  // 失敗item/通知/タイマー/ウォッチドッグ/ローダーを一掃(再接続・再試行前の後始末)。
  private func teardownPlayback() {
    playbackGeneration += 1
    teardownIvsPlayback(removeLayer: false)
    teardownAVPlayerPlayback()
  }

  private func teardownAVPlayerPlayback() {
    lowLatencyLoader = nil
    NativeAVPlaybackCleanup.run(
      player: player,
      playerLayer: playerLayer,
      liveCatchUpTimer: &liveCatchUpTimer,
      stallWatchdog: stallWatchdog,
      itemStatusObservation: &itemStatusObservation,
      itemFailedObserver: &itemFailedObserver
    )
    if let itemEndedObserver {
      NotificationCenter.default.removeObserver(itemEndedObserver)
      self.itemEndedObserver = nil
    }
  }

  // ネイティブ再生失敗の共通処理。web UIへ落とす前に: ①低遅延ローダー失敗→素HLS再試行
  // ②素HLSも失敗(=playback_url/トークン失効の可能性)→チャンネル再取得で新URLを取り直し再生。
  // 上限超過時のみ web UI フォールバック。古い世代の失敗通知は無視。
  private func handleNativeFailure(_ reason: String, wasLowLatency: Bool, generation: Int) {
    DispatchQueue.main.async {
      guard !self.isStopped, self.fallbackWebView == nil,
            generation == self.playbackGeneration else { return }
      if wasLowLatency, let url = self.currentHLSURL {
        self.play(hlsURL: url, lowLatency: false)
        return
      }
      NativeFallbackRetry.retryOrFallback(
        isStopped: self.isStopped,
        fallbackActive: self.fallbackWebView != nil,
        generation: generation,
        currentGeneration: self.playbackGeneration,
        limiter: self.nativeRetry,
        teardown: { self.teardownPlayback() },
        cancelRequest: {
          self.channelTask?.cancel()
          self.channelTask = nil
        },
        resetLoading: { self.isLoading = false },
        showRetry: { attempt in
          self.showStatus("Kick再接続中(\(attempt)/\(self.nativeRetry.maxAttempts))")
        },
        waitForNetwork: {
          self.waitingForNetwork = true
          self.showStatus("回線の復帰を待っています")
        },
        reload: { [weak self] in self?.loadNativeStream() },
        fallback: { self.blockOrInstallFallback(reason) }
      )
    }
  }

  private func retryKickLoadOrFallback(_ reason: String) {
    DispatchQueue.main.async {
      NativeFallbackRetry.retryOrFallback(
        isStopped: self.isStopped,
        fallbackActive: self.fallbackWebView != nil,
        currentGeneration: self.playbackGeneration,
        limiter: self.nativeRetry,
        teardown: { self.teardownPlayback() },
        cancelRequest: {
          self.channelTask?.cancel()
          self.channelTask = nil
        },
        resetLoading: { self.isLoading = false },
        showRetry: { attempt in
          self.showStatus("Kick再接続中(\(attempt)/\(self.nativeRetry.maxAttempts))")
        },
        waitForNetwork: {
          self.waitingForNetwork = true
          self.showStatus("回線の復帰を待っています")
        },
        reload: { [weak self] in self?.loadNativeStream() },
        fallback: { self.blockOrInstallFallback(reason) }
      )
    }
  }

  private func handleIvsFailure(_ reason: String, generation: Int) {
    DispatchQueue.main.async {
      guard !self.isStopped, self.fallbackWebView == nil,
            self.usingIvsPlayback, generation == self.playbackGeneration else { return }
      if let attempt = self.ivsRetry.nextAttempt() {
        self.teardownIvsPlayback(removeLayer: false)
        self.channelTask?.cancel()
        self.channelTask = nil
        self.isLoading = false
        self.showStatus("Kick SDK再接続中(\(attempt)/\(self.ivsRetry.maxAttempts))")
        self.loadNativeStream()
        return
      }
      if let hlsURL = self.currentHLSURL {
        self.forceLegacyPlayback = true
        self.teardownIvsPlayback(removeLayer: false)
        self.showStatus("Kick SDKが不安定なため旧ネイティブ再生へ切替中")
        self.playWithAVPlayer(hlsURL: hlsURL, lowLatency: false)
        return
      }
      self.blockOrInstallFallback(reason)
    }
  }

  private func blockOrInstallFallback(_ reason: String) {
    if Self.shouldBlockPlayback(for: reason) {
      blockPlayback(reason)
    } else {
      installFallback(reason)
    }
  }

  private func blockPlayback(_ reason: String, generation: Int? = nil) {
    DispatchQueue.main.async {
      guard !self.isStopped else { return }
      if let generation, generation != self.playbackGeneration { return }
      self.streamBlocked = true
      self.isLoading = false
      self.channelTask?.cancel()
      self.channelTask = nil
      self.teardownPlayback()
      self.fallbackWebView?.pausePlayback()
      self.fallbackWebView?.isUserInteractionEnabled = false
      self.chatClient?.stop()
      self.chatClient = nil
      self.statusLabel.isHidden = true
      self.playbackBlocker.show(
        title: "Kick配信は終了したか、再生できません",
        detail: "プレイヤー内操作を無効化しています"
      )
    }
  }

  private static func shouldBlockPlayback(for reason: String) -> Bool {
    let markers = ["終了", "停止", "HLS URLを取得できません", "not live", "offline", "404"]
    return markers.contains { reason.localizedCaseInsensitiveContains($0) }
  }

  private func scheduleIvsBufferingRecovery(generation: Int) {
    ivsBufferingRecoveryWork?.cancel()
    let work = DispatchWorkItem { [weak self] in
      guard let self, !self.isStopped, self.usingIvsPlayback,
            generation == self.playbackGeneration,
            self.ivsPlayer?.state == .buffering else { return }
      self.handleIvsFailure("Kick SDKのバッファリングが続いています", generation: generation)
    }
    ivsBufferingRecoveryWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 18, execute: work)
  }

  // 安定モードで一定時間ストール無しなら低遅延へ自動復帰(ネットワーク回復時)。次回再接続からLL有効。
  private func scheduleStableModeReset() {
    guard stableMode else { return }
    stallCountResetWork?.cancel()
    stallCountResetWork = nil
    stableModeResetWork?.cancel()
    let work = DispatchWorkItem { [weak self] in
      guard let self, !self.isStopped else { return }
      self.stableMode = false
      self.stallCount = 0
    }
    stableModeResetWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 120, execute: work)
  }

  private func scheduleStallCountReset() {
    guard !stableMode, stallCount > 0 else { return }
    stallCountResetWork?.cancel()
    let work = DispatchWorkItem { [weak self] in
      guard let self, !self.isStopped, !self.stableMode else { return }
      self.stallCount = 0
    }
    stallCountResetWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 45, execute: work)
  }

  // ストール検知時のネイティブ再接続(webviewフォールバックではなく Kick HLS を取り直す)。
  private func recoverFromStall() {
    guard !isStopped, fallbackWebView == nil else { return }
    stallCount += 1
    if stallCount >= 2 {
      stableMode = true        // 連続ストール→安定モードへ
      stallCountResetWork?.cancel()
      stallCountResetWork = nil
    } else {
      scheduleStallCountReset()
    }
    stableModeResetWork?.cancel()
    showStatus(stableMode ? "再生が不安定なため安定モードで再接続中" : "再生が止まったため再接続中")
    teardownPlayback()
    channelTask?.cancel()
    channelTask = nil
    isLoading = false
    loadNativeStream()
  }

  private func installFallback(_ reason: String) {
    DispatchQueue.main.async {
      guard !self.isStopped, self.fallbackWebView == nil else { return }
      // ネイティブ再生を完全停止してから web UI へ(失敗item/timer/watchdog/loaderの残留を防ぐ)。
      self.teardownPlayback()
      self.showStatus(reason)
      let web = PlayerWebView(stream: self.stream, settings: self.settings)
      web.setPlaybackVolume(self.playbackVolume)
      web.translatesAutoresizingMaskIntoConstraints = false
      self.insertSubview(web, belowSubview: self.statusLabel)
      NSLayoutConstraint.activate([
        web.topAnchor.constraint(equalTo: self.topAnchor),
        web.leadingAnchor.constraint(equalTo: self.leadingAnchor),
        web.trailingAnchor.constraint(equalTo: self.trailingAnchor),
        web.bottomAnchor.constraint(equalTo: self.bottomAnchor)
      ])
      self.fallbackWebView = web
      self.chatClient?.stop()
      self.chatClient = nil
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
        web.resumePlayback()
      }
    }
  }

  func player(_ player: IVSPlayer, didChangeState state: IVSPlayer.State) {
    guard ownsIvsPlayer(player), !isStopped else { return }
    let generation = playbackGeneration
    switch state {
    case .ready:
      nativeRetry.reset()
      ivsRetry.reset()
      scheduleStableModeReset()
      applyIvsAudio()
      // 画質の一覧がそろったので、タイルの大きさに合った上限をかける。
      applyIvsQualityCap()
      statusLabel.isHidden = true
      player.play()
    case .buffering:
      scheduleIvsBufferingRecovery(generation: generation)
    case .playing:
      ivsBufferingRecoveryWork?.cancel()
      ivsBufferingRecoveryWork = nil
      statusLabel.isHidden = true
      waitingForNetwork = false
      startIvsStallWatchdog()
    case .ended:
      blockPlayback("Kick SDK再生が終了しました", generation: generation)
    case .idle:
      break
    @unknown default:
      break
    }
  }

  private func startIvsStallWatchdog() {
    if ivsStallWatchdog == nil {
      ivsStallWatchdog = IvsStallWatchdog(
        label: "\(stream.platform.rawValue) \(stream.channel)",
        isPlaying: { [weak self] in
          guard let self, self.usingIvsPlayback, let ivs = self.ivsPlayer else { return false }
          return ivs.state == .playing
        },
        nudgeIfPaused: { [weak self] in
          guard let self, self.usingIvsPlayback, !self.isStopped, !self.streamBlocked,
                let ivs = self.ivsPlayer, ivs.state == .ready else { return false }
          self.applyIvsAudio()
          ivs.play()
          return true
        },
        position: { [weak self] in self?.ivsPlayer?.position },
        onStall: { [weak self] in
          guard let self else { return }
          self.handleIvsFailure("映像が止まったため再接続中", generation: self.playbackGeneration)
        }
      )
    }
    ivsStallWatchdog?.start()
  }

  func player(_ player: IVSPlayer, didFailWithError error: Error) {
    guard ownsIvsPlayer(player) else { return }
    handleIvsFailure(error.localizedDescription, generation: playbackGeneration)
  }

  func playerWillRebuffer(_ player: IVSPlayer) {
    guard ownsIvsPlayer(player), !isStopped else { return }
    scheduleIvsBufferingRecovery(generation: playbackGeneration)
  }

  func playerNetworkDidBecomeUnavailable(_ player: IVSPlayer) {
    guard ownsIvsPlayer(player), !isStopped else { return }
    showStatus("Kick SDKネットワーク復旧待ち")
    scheduleIvsBufferingRecovery(generation: playbackGeneration)
  }

  private func showStatus(_ text: String) {
    PlaybackDiagnostics.log("\(stream.platform.rawValue) \(stream.channel): \(text.replacingOccurrences(of: "\n", with: " "))")
    DispatchQueue.main.async {
      guard !self.streamBlocked else { return }
      self.statusLabel.text = text
      self.statusLabel.isHidden = false
    }
  }

  private func kickHeaders() -> [String: String] {
    var headers = [
      "Accept": "application/json, text/plain, */*",
      "User-Agent": Self.userAgent,
      "Referer": "https://kick.com/\(stream.channel)",
      "Origin": "https://kick.com"
    ]
    if let cookie = kickCookieHeader() {
      headers["Cookie"] = cookie
    }
    return headers
  }

  private func kickPlaybackHeaders() -> [String: String] {
    var headers = [
      "User-Agent": Self.userAgent,
      "Referer": "https://kick.com/\(stream.channel)",
      "Origin": "https://kick.com"
    ]
    if let cookie = kickCookieHeader() {
      headers["Cookie"] = cookie
    }
    return headers
  }

  private func kickCookieHeader() -> String? {
    let urls = [
      URL(string: "https://kick.com/"),
      URL(string: "https://www.kick.com/"),
      URL(string: "https://api.kick.com/")
    ].compactMap { $0 }
    var cookies = urls.flatMap { HTTPCookieStorage.shared.cookies(for: $0) ?? [] }
    cookies.append(contentsOf: HTTPCookieStorage.shared.cookies?.filter { $0.domain.contains("kick.com") } ?? [])
    var seen = Set<String>()
    let unique = cookies.filter { cookie in
      let key = "\(cookie.name)=\(cookie.value)"
      guard !seen.contains(key) else { return false }
      seen.insert(key)
      return true
    }
    guard !unique.isEmpty else { return nil }
    return unique.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
  }

  private func syncKickWebCookies(_ completion: @escaping () -> Void) {
    WKWebsiteDataStore.default().httpCookieStore.getAllCookies { cookies in
      cookies
        .filter { $0.domain.contains("kick.com") }
        .forEach { HTTPCookieStorage.shared.setCookie($0) }
      DispatchQueue.main.async(execute: completion)
    }
  }

  // 動画の再取得(復旧)でも呼ばれるが、同じチャットルームに接続中なら貼り直さない
  // (再接続はクライアント側が自前で行う。貼り直すとその間のコメントを落とす)。
  private func connectKickComments(chatroomID: String) {
    DispatchQueue.main.async {
      guard (self.settings.showChat || self.settings.autoFollowRaids),
            !self.isStopped,
            self.fallbackWebView == nil else { return }
      if self.chatClient != nil, self.chatroomID == chatroomID { return }
      self.chatroomID = chatroomID
      self.chatClient?.stop()
      self.chatClient = KickRealtimeClient(chatroomID: chatroomID, channelID: self.kickChannelID) { [weak self] event, payload in
        self?.handleKickEvent(event, payload: payload)
      }
    }
  }

  // Pusher / Centrifugo どちらの経路でも公式 envelope の {event, data} は同じ。main で呼ばれる。
  private func handleKickEvent(_ event: String, payload: [String: Any]) {
    guard !isStopped else { return }
    // Auto-follow a raid/host ONLY from Kick's explicit host/raid events. Chat text
    // は走査しない (誤検知の元)。Kick はイベント名を時々変えるので、Raid/Host を
    // 含む event class を網羅的に拾うようにしている。
    let normalizedEvent = event.lowercased()
    let raidEventKeywords = ["chatmovetosupportedchannel", "streamhost", "streamhosted", "streamraid", "raidevent", "hostevent", "chatroomraid"]
    if raidEventKeywords.contains(where: { normalizedEvent.contains($0) }) {
      // `hosted`/destination is the channel being hosted: the raid target when our
      // channel raids out, or our own channel on an incoming host (which
      // RaidAutoFollow.follow ignores — so an incoming host never makes us jump).
      if settings.autoFollowRaids, let target = Self.kickHostTarget(in: payload) {
        RaidAutoFollow.follow(platform: .kick, channel: target, currentChannel: stream.channel)
      }
      return
    }
    if settings.showGiftEffects, let alert = Self.kickSupportAlert(event: event, payload: payload) {
      // サブ/ギフトはニコ生と同じリッチ表示(アイコン+バースト+音)に格上げ。テキストバナーから変更。
      NativeGiftSoundMixer.shared.play(style: .gift, enabled: settings.giftSoundEnabled, volume: playbackVolume)
      NativeEventOverlay.showSupport(
        title: alert,
        subtitle: nil,
        symbolName: NativeGiftEffectStyle.gift.heroSymbol,
        progress: nil,
        effectStyle: .gift,
        assetImage: nil,
        in: danmakuView,
        tint: StreamPlatform.kick.tint
      )
      return
    }
    guard event.contains("ChatMessage"),
          let content = (payload["content"] as? String) ?? (payload["message"] as? String) else { return }
    if settings.showChat {
      let tokens = Self.kickDanmakuTokens(content)
      let filterText = Self.kickFilterText(content)
      emitDanmaku(tokens, filterText: filterText)
    }
  }

  private func emitDanmaku(_ tokens: [NativeDanmakuToken], filterText: String) {
    DispatchQueue.main.async {
      self.laneCursor = NativeDanmakuRenderer.emit(
        tokens: tokens,
        filterText: filterText,
        in: self.danmakuView,
        laneCursor: self.laneCursor
      )
    }
  }

  func emitOwnComment(_ text: String) {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    DispatchQueue.main.async {
      self.laneCursor = NativeDanmakuRenderer.emit(
        tokens: NativeDanmakuRenderer.textTokens(trimmed),
        filterText: trimmed,
        in: self.danmakuView,
        laneCursor: self.laneCursor,
        highlighted: true
      )
    }
  }

  private static func kickDanmakuTokens(_ content: String) -> [NativeDanmakuToken] {
    let pattern = #"\[emote:(\d+):([^\]]+)\]"#
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return [.text(content)] }
    let range = NSRange(content.startIndex..<content.endIndex, in: content)
    var tokens: [NativeDanmakuToken] = []
    var cursor = content.startIndex
    for match in regex.matches(in: content, range: range) {
      guard let fullRange = Range(match.range(at: 0), in: content),
            let idRange = Range(match.range(at: 1), in: content) else { continue }
      if cursor < fullRange.lowerBound {
        tokens.append(.text(String(content[cursor..<fullRange.lowerBound])))
      }
      let id = String(content[idRange])
      if let url = URL(string: "https://files.kick.com/emotes/\(id)/fullsize") {
        tokens.append(.image(url))
      }
      cursor = fullRange.upperBound
    }
    if cursor < content.endIndex {
      tokens.append(.text(String(content[cursor..<content.endIndex])))
    }
    return tokens.isEmpty ? [.text(content)] : tokens
  }

  private static func kickFilterText(_ content: String) -> String {
    let pattern = #"\[emote:(\d+):([^\]]+)\]"#
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return content }
    var output = content
    for match in regex.matches(in: output, range: NSRange(output.startIndex..<output.endIndex, in: output)).reversed() {
      guard let fullRange = Range(match.range(at: 0), in: output),
            let nameRange = Range(match.range(at: 2), in: output) else { continue }
      let name = String(output[nameRange])
      output.replaceSubrange(fullRange, with: name)
    }
    return output
  }

  private static func kickSupportAlert(event: String, payload: [String: Any]) -> String? {
    let lower = event.lowercased()
    guard !lower.contains("chatmessage") else { return nil }
    if (payload["isTest"] as? Bool) == true { return nil }
    let eventName = event.split(separator: "\\").last.map(String.init) ?? event
    let normalized = eventName.lowercased()
    let isGift = normalized == "kick.giftsubscription"
      || normalized == "giftsubscription"
      || normalized == "giftsubscriptionevent"
      || normalized == "giftedsubscriptionevent"
      || normalized == "giftedsubscriptionsevent"
      || normalized == "luckyuserswhogotgiftsubscriptionsevent"
    let isSubscription = normalized == "channelsubscriptionevent"
      || normalized == "subscriptionevent"
      || normalized == "kick.subscription"
      || normalized == "subscription"
    guard isGift || isSubscription else { return nil }
    let user = payload["user"] as? [String: Any]
    let gifter = payload["gifter"] as? [String: Any]
    let recipientObject = payload["recipient"] as? [String: Any]
    let actor = firstString([
      payload["username"],
      payload["login"],
      payload["name"],
      payload["gifter_username"],
      payload["gifter"],
      payload["sender"],
      user?["username"],
      user?["login"],
      user?["name"],
      gifter?["username"],
      gifter?["login"],
      gifter?["name"]
    ]) ?? ((payload["isAnonymous"] as? Bool) == true ? "匿名" : nil)
    guard let actor else { return nil }
    let recipient = firstString([
      payload["recipient_username"],
      payload["recipient_login"],
      payload["recipient_name"],
      recipientObject?["username"],
      recipientObject?["login"],
      recipientObject?["name"],
      user?["username"],
      user?["login"],
      user?["name"]
    ])
    let count = firstString([
      payload["gifted_quantity"],
      payload["quantity"],
      payload["count"]
    ])
    if isGift {
      if let count, count != "0" {
        return "Kick: \(actor) が \(count) 件のサブスクをギフト"
      }
      if let recipient {
        return "Kick: \(actor) が \(recipient) にサブスクをギフト"
      }
      return "Kick: \(actor) がサブスクをギフト"
    }
    return "Kick: \(actor) がサブスクしました"
  }

  // The channel being hosted/raided-to, taken from the official Kick host-event
  // payload shapes: StreamHostEvent has a `hosted` object; the chat-move event has
  // a destination `channel` object. `host_username` (the source) is intentionally
  // ignored. Never scans free text, so it cannot pick up a wrong channel name.
  private static func kickHostTarget(in payload: [String: Any]) -> String? {
    // 公式 Kick ペイロードでホスト/レイド先が入る箇所のキー名は版で揺れる:
    // StreamHostEvent.hosted, ChatMoveToSupportedChannelEvent.channel, RaidEvent.target_channel など。
    let nestedKeys = ["hosted", "channel", "target_channel", "raid_target", "target", "destination", "to_channel", "host"]
    for key in nestedKeys {
      if let nested = payload[key] as? [String: Any] {
        for slugKey in ["slug", "username", "name"] {
          if let slug = nested[slugKey] as? String, !slug.isEmpty {
            return slug
          }
        }
      }
      if let slug = payload[key] as? String, !slug.isEmpty {
        return slug
      }
    }
    for directKey in ["slug", "target_slug", "host_slug"] {
      if let slug = payload[directKey] as? String, !slug.isEmpty {
        return slug
      }
    }
    return nil
  }

  private static func extractChannelInfo(from data: Data) -> (hlsURL: URL?, chatroomID: String?, channelID: String?) {
    guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return (nil, nil, nil) }
    var hlsURL: URL?
    var chatroomID: String?
    var channelID: String?
    if let idValue = json["id"] {
      channelID = Self.stringValue(idValue)
    }
    if channelID == nil,
       let livestream = json["livestream"] as? [String: Any],
       let cid = livestream["channel_id"] {
      channelID = Self.stringValue(cid)
    }
    if let raw = json["playback_url"] as? String {
      hlsURL = URL(string: raw)
    }
    if let livestream = json["livestream"] as? [String: Any],
       let raw = livestream["playback_url"] as? String,
       let url = URL(string: raw) {
      hlsURL = url
    }
    if let chatroom = json["chatroom"] as? [String: Any],
       let id = chatroom["id"] {
      chatroomID = Self.stringValue(id)
    }
    if chatroomID == nil {
      chatroomID = Self.stringValue(json["chatroom_id"] ?? json["chatroomId"])
    }
    if chatroomID == nil,
       let livestream = json["livestream"] as? [String: Any],
       let chatroom = livestream["chatroom"] as? [String: Any],
       let id = chatroom["id"] {
      chatroomID = Self.stringValue(id)
    }
    if chatroomID == nil,
       let livestream = json["livestream"] as? [String: Any] {
      chatroomID = Self.stringValue(livestream["chatroom_id"] ?? livestream["chatroomId"])
    }
    return (hlsURL, chatroomID, channelID)
  }

  private static func extractChatroomID(from data: Data) -> String? {
    guard let json = try? JSONSerialization.jsonObject(with: data) else { return nil }
    return extractChatroomID(from: json)
  }

  private static func extractChatroomID(from value: Any) -> String? {
    if let dict = value as? [String: Any] {
      if let id = stringValue(dict["id"] ?? dict["chatroom_id"] ?? dict["chatroomId"]) {
        return id
      }
      if let chatroom = dict["chatroom"], let id = extractChatroomID(from: chatroom) {
        return id
      }
      if let data = dict["data"], let id = extractChatroomID(from: data) {
        return id
      }
    }
    if let array = value as? [Any] {
      for item in array {
        if let id = extractChatroomID(from: item) {
          return id
        }
      }
    }
    return nil
  }

  private static func stringValue(_ value: Any) -> String? {
    if let string = value as? String { return string }
    if let int = value as? Int { return String(int) }
    if let number = value as? NSNumber { return number.stringValue }
    return nil
  }

  private static func firstString(_ values: [Any?]) -> String? {
    for value in values {
      guard let value, let text = stringValue(value)?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else {
        continue
      }
      return text
    }
    return nil
  }

  private static let userAgent = BrowserUserAgent.mobileSafari
  private static var useIvsPlayer: Bool {
    !UserDefaults.standard.bool(forKey: "playback.kick.ivs.disabled")
  }
}

// Kick チャットの realtime 接続。2026-10 に Pusher(ws-us2 / 32cbd69e…)は
// "App key not in this cluster" で即切断されるようになり、公式 Web は web.kick.com の
// 交渉 API が返す provider(現状 Centrifugo)へ接続している。公式と同じく交渉結果を正とし、
// pusher が返れば従来の Pusher で接続する。状態は main キューでのみ触る。
final class KickRealtimeClient {
  enum App {
    case centrifugo(URL)
    case pusher(appKey: String, cluster: String)
  }

  enum Frame {
    case ping
    case reply(id: Int, error: String?, ttl: Double?)
    case publication(event: String, payload: [String: Any])
  }

  // 交渉 API 自体が落ちている時の既定値(2026-10 時点の公式応答)。
  private static let defaultCentrifugoURL = URL(string: "wss://realtime.us-east-1.platform.kick.com/connection/websocket")!
  private static let apiBase = "https://web.kick.com/api/v1/realtime"
  // Centrifugo は Origin を検査する(kick.com / 同一ホスト以外は 403)。
  private static let origin = "https://kick.com"

  private let channels: [String]
  private let channelID: String?
  private let onEvent: (String, [String: Any]) -> Void
  private let clientID = UUID().uuidString.lowercased()
  private var socket: URLSessionWebSocketTask?
  private var stopped = false
  private var nextCommandID = 1
  private var retryWork: DispatchWorkItem?
  private var refreshWork: DispatchWorkItem?

  init(chatroomID: String, channelID: String?, onEvent: @escaping (String, [String: Any]) -> Void) {
    // チャットは chatroom チャンネル、ホスト/レイド等はチャンネル側に来るので両方購読する。
    var channels = ["chatrooms.\(chatroomID).v2"]
    if let channelID, !channelID.isEmpty {
      channels.append("channel.\(channelID)")
    }
    self.channels = channels
    self.channelID = channelID
    self.onEvent = onEvent
    DispatchQueue.main.async { [weak self] in self?.start() }
  }

  func stop() {
    let work = { [self] in
      stopped = true
      retryWork?.cancel()
      retryWork = nil
      refreshWork?.cancel()
      refreshWork = nil
      socket?.cancel(with: .goingAway, reason: nil)
      socket = nil
    }
    if Thread.isMainThread { work() } else { DispatchQueue.main.async(execute: work) }
  }

  private func start() {
    guard !stopped else { return }
    negotiate { [weak self] app in
      guard let self, !self.stopped else { return }
      switch app {
      case .pusher(let appKey, let cluster):
        self.openPusher(appKey: appKey, cluster: cluster)
      case .centrifugo(let url):
        Self.fetchToken(clientID: self.clientID) { [weak self] token in
          guard let self, !self.stopped else { return }
          guard let token else {
            self.scheduleRetry(after: 5)
            return
          }
          self.openCentrifugo(url: url, token: token)
        }
      }
    }
  }

  private func scheduleRetry(after delay: TimeInterval) {
    guard !stopped else { return }
    retryWork?.cancel()
    refreshWork?.cancel()
    let work = DispatchWorkItem { [weak self] in self?.start() }
    retryWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
  }

  private func negotiate(_ completion: @escaping (App) -> Void) {
    guard let channelID, !channelID.isEmpty else {
      completion(.centrifugo(Self.defaultCentrifugoURL))
      return
    }
    let body: [String: Any] = [
      "client": ["id": clientID, "type": "web"],
      "capabilities": ["accepted_providers": [["provider": "pusher"], ["provider": "centrifugo"]]]
    ]
    Self.postJSON("/channels/\(channelID)/chat/connection", body: body) { json in
      completion(Self.realtimeApp(from: json) ?? .centrifugo(Self.defaultCentrifugoURL))
    }
  }

  private func openPusher(appKey: String, cluster: String) {
    guard let url = URL(string: "wss://ws-\(cluster).pusher.com/app/\(appKey)?protocol=7&client=ios-native&version=1.0&flash=false") else {
      scheduleRetry(after: 5)
      return
    }
    let task = URLSession.shared.webSocketTask(with: url)
    socket = task
    task.resume()
    for channel in channels {
      sendJSON(["event": "pusher:subscribe", "data": ["auth": "", "channel": channel]])
    }
    receive(task, parse: { Self.pusherFrame($0).map { [$0] } ?? [] }) { [weak self] frame in
      guard let self else { return }
      switch frame {
      case .ping:
        self.sendText(#"{"event":"pusher:pong","data":{}}"#)
      case .publication(let event, let payload):
        self.onEvent(event, payload)
      case .reply:
        break
      }
    }
  }

  private func openCentrifugo(url: URL, token: String) {
    var request = URLRequest(url: url)
    request.setValue(Self.origin, forHTTPHeaderField: "Origin")
    let task = URLSession.shared.webSocketTask(with: request)
    socket = task
    nextCommandID = 1
    task.resume()
    sendCommand(["connect": ["token": token, "name": "js"]])
    receive(task, parse: Self.centrifugoFrames) { [weak self] frame in
      guard let self else { return }
      switch frame {
      case .ping:
        self.sendText("{}")
      case .publication(let event, let payload):
        self.onEvent(event, payload)
      case .reply(let id, let error, let ttl):
        if id == 1, error != nil {
          self.socket?.cancel(with: .goingAway, reason: nil)
          self.socket = nil
          self.scheduleRetry(after: 5)
          return
        }
        if id == 1 {
          for channel in self.channels {
            self.sendCommand(["subscribe": ["channel": channel]])
          }
        }
        if let ttl {
          self.scheduleTokenRefresh(ttl: ttl, task: task)
        }
      }
    }
  }

  // 接続トークンは ~45 分で失効するので、期限前に refresh で貼り替える。
  // 失敗してもサーバーが失効時に切断 → receive 失敗から再接続するので致命的ではない。
  private func scheduleTokenRefresh(ttl: Double, task: URLSessionWebSocketTask) {
    refreshWork?.cancel()
    let work = DispatchWorkItem { [weak self] in
      guard let self else { return }
      Self.fetchToken(clientID: self.clientID) { [weak self] token in
        guard let self, !self.stopped, self.socket === task, let token else { return }
        self.sendCommand(["refresh": ["token": token]])
      }
    }
    refreshWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + max(30, ttl - 60), execute: work)
  }

  // JSON 解析は受信スレッドで済ませ、状態を触る処理だけ main へ戻す。
  private func receive(_ task: URLSessionWebSocketTask, parse: @escaping (String) -> [Frame], handle: @escaping (Frame) -> Void) {
    task.receive { [weak self] result in
      let frames: [Frame]?
      switch result {
      case .success(.string(let text)):
        frames = parse(text)
      case .success(.data(let data)):
        frames = String(data: data, encoding: .utf8).map(parse) ?? []
      case .success:
        frames = []
      case .failure:
        frames = nil
      }
      DispatchQueue.main.async {
        guard let self, !self.stopped, self.socket === task else { return }
        guard let frames else {
          self.socket = nil
          self.scheduleRetry(after: 3)
          return
        }
        frames.forEach(handle)
        guard self.socket === task else { return }
        self.receive(task, parse: parse, handle: handle)
      }
    }
  }

  private func sendCommand(_ command: [String: Any]) {
    var body = command
    body["id"] = nextCommandID
    nextCommandID += 1
    sendJSON(body)
  }

  private func sendJSON(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object),
          let text = String(data: data, encoding: .utf8) else { return }
    sendText(text)
  }

  private func sendText(_ text: String) {
    socket?.send(.string(text)) { _ in }
  }

  // 公式 Web の getRealtimeApp と同じ選び方: mode=websocket の connections を先頭から見て、
  // 必要な credentials が揃った最初のものを使う。
  static func realtimeApp(from json: [String: Any]?) -> App? {
    let data = (json?["data"] as? [String: Any]) ?? json
    guard (data?["mode"] as? String) == "websocket",
          let connections = data?["connections"] as? [[String: Any]] else { return nil }
    for connection in connections {
      let credentials = connection["credentials"] as? [String: Any] ?? [:]
      switch connection["provider"] as? String {
      case "centrifugo":
        if let raw = credentials["url"] as? String, let url = URL(string: raw) {
          return .centrifugo(url)
        }
      case "pusher":
        if let appKey = credentials["app_key"] as? String, !appKey.isEmpty,
           let cluster = credentials["cluster"] as? String, !cluster.isEmpty {
          return .pusher(appKey: appKey, cluster: cluster)
        }
      default:
        break
      }
    }
    return nil
  }

  // Centrifugo JSON プロトコルは 1 フレームに改行区切りで複数メッセージを載せる。
  // `{}` はサーバー ping(pong:true なので `{}` を返す必要がある)。
  static func centrifugoFrames(_ text: String) -> [Frame] {
    text.split(separator: "\n").compactMap { line -> Frame? in
      guard let data = String(line).data(using: .utf8),
            let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
      if json.isEmpty { return .ping }
      if let id = json["id"] as? Int {
        let result = (json["connect"] ?? json["refresh"]) as? [String: Any]
        var errorText: String?
        if let error = json["error"] as? [String: Any] {
          errorText = (error["message"] as? String) ?? "code \(error["code"].map { "\($0)" } ?? "?")"
        }
        let ttl = (result?["expires"] as? Bool) == true ? (result?["ttl"] as? Double) : nil
        return .reply(id: id, error: errorText, ttl: ttl)
      }
      guard let push = json["push"] as? [String: Any],
            let pub = push["pub"] as? [String: Any],
            let envelope = pub["data"] as? [String: Any],
            let event = envelope["event"] as? String,
            let payload = payloadObject(envelope["data"]) else { return nil }
      return .publication(event: event, payload: payload)
    }
  }

  static func pusherFrame(_ text: String) -> Frame? {
    guard let data = text.data(using: .utf8),
          let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let event = json["event"] as? String else { return nil }
    if event == "pusher:ping" { return .ping }
    guard let payload = payloadObject(json["data"]) else { return nil }
    return .publication(event: event, payload: payload)
  }

  // envelope の data は JSON 文字列のことがある。
  private static func payloadObject(_ value: Any?) -> [String: Any]? {
    if let dict = value as? [String: Any] { return dict }
    guard let text = value as? String, let data = text.data(using: .utf8) else { return nil }
    return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
  }

  private static func fetchToken(clientID: String, completion: @escaping (String?) -> Void) {
    postJSON("/auth/connection", body: ["client_id": clientID]) { json in
      let token = (json?["data"] as? [String: Any])?["token"] as? String
      completion(token?.isEmpty == false ? token : nil)
    }
  }

  // completion は main で呼ぶ。失敗時は nil。
  private static func postJSON(_ path: String, body: [String: Any], completion: @escaping ([String: Any]?) -> Void) {
    guard let url = URL(string: apiBase + path),
          let httpBody = try? JSONSerialization.data(withJSONObject: body) else {
      DispatchQueue.main.async { completion(nil) }
      return
    }
    var request = URLRequest(url: url, timeoutInterval: 10)
    request.httpMethod = "POST"
    request.httpBody = httpBody
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.setValue(origin, forHTTPHeaderField: "Origin")
    URLSession.shared.dataTask(with: request) { data, response, _ in
      let ok = (response as? HTTPURLResponse).map { (200..<300).contains($0.statusCode) } ?? false
      let json = ok ? data.flatMap { (try? JSONSerialization.jsonObject(with: $0)) as? [String: Any] } : nil
      DispatchQueue.main.async { completion(json) }
    }.resume()
  }
}

// ピクチャ・イン・ピクチャ(PictureInPicture.swift)。ネイティブ再生中の AVPlayer から映像フレームを取り、
// コメントを描き込んで PiP に流す。Amazon IVS SDK からは映像フレームを取り出せないので、PiP の間だけ
// 旧ネイティブ(AVPlayer)再生へ切り替え(再接続も AVPlayer のまま)、閉じたら IVS 再生へ戻す。
// Web表示へ切り替わっている間・配信終了表示中は映像が無いので不可。
extension KickNativePlayerView: PictureInPictureCapable {
  var pictureInPictureDanmakuView: UIView { danmakuView }

  func preparePictureInPicturePlayer() -> AVPlayer? {
    guard !isStopped, !streamBlocked, fallbackWebView == nil else { return nil }
    if usingIvsPlayback {
      guard let url = currentHLSURL else { return nil }
      if pipSavedForceLegacy == nil {
        pipSavedForceLegacy = forceLegacyPlayback
      }
      forceLegacyPlayback = true
      PlaybackDiagnostics.log("\(stream.platform.rawValue) \(stream.channel): PiPのためIVS→AVPlayer再生へ切替")
      playWithAVPlayer(hlsURL: url)
      return player
    }
    guard player.currentItem != nil else { return nil }
    return player
  }

  func pictureInPictureDidEnd() {
    guard let saved = pipSavedForceLegacy else { return }
    pipSavedForceLegacy = nil
    forceLegacyPlayback = saved
    guard !saved, !isStopped, !streamBlocked, fallbackWebView == nil, !usingIvsPlayback,
          let url = currentHLSURL else { return }
    PlaybackDiagnostics.log("\(stream.platform.rawValue) \(stream.channel): PiP終了→IVS再生へ戻す")
    play(hlsURL: url)
  }
}
