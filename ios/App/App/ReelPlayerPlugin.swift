import AVFoundation
import Capacitor
import UIKit

/// numnum reels played by the iPhone's own video engine (AVPlayer), drawn behind the transparent web
/// page, exactly where each reel's <video> element is (src/lib/native-reels.ts drives it).
///
/// Each reel the page holds gets a "slot": its own AVPlayer and picture view. The page says where
/// each picture goes on every frame (layout), and the player state goes back as "state" events.
/// AVPlayer keeps playing through the app going to the background and back, and keeps the next
/// reels' first seconds ready (preroll), like TikTok and Instagram.
@objc(ReelPlayerPlugin)
public class ReelPlayerPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ReelPlayerPlugin"
    public let jsName = "ReelPlayer"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "load", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "preload", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "play", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pause", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "seek", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setMuted", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setRate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "layout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unload", returnType: CAPPluginReturnPromise),
    ]

    private var container: UIView?
    private var slots: [String: ReelSlot] = [:]

    override public func load() {
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback, options: [])
        DispatchQueue.main.async { self.setUpContainer() }
        // Back from another app: the reel that was playing continues by itself.
        NotificationCenter.default.addObserver(self, selector: #selector(becameActive), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    @objc private func becameActive() {
        try? AVAudioSession.sharedInstance().setActive(true)
        slots.values.forEach { $0.resumeIfWanted() }
    }

    /// The layer the pictures live in: inside the web view, below its content, so the page draws on top.
    private func setUpContainer() {
        guard container == nil, let webView = bridge?.webView else { return }
        let c = UIView(frame: webView.bounds)
        c.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        c.isUserInteractionEnabled = false
        c.backgroundColor = .clear
        c.clipsToBounds = true
        webView.insertSubview(c, at: 0)
        container = c
    }

    /// The page must be see-through for the pictures to show (only where the page itself is).
    private func seeThrough() {
        guard let webView = bridge?.webView else { return }
        if webView.isOpaque { webView.isOpaque = false }
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        if let c = container, webView.subviews.first !== c { webView.sendSubviewToBack(c) }
    }

    private func slot(_ call: CAPPluginCall) -> ReelSlot? {
        guard let id = call.getString("slot") else { return nil }
        return slots[id]
    }

    @objc func load(_ call: CAPPluginCall) {
        guard let id = call.getString("slot"), let s = call.getString("url"), let url = URL(string: s) else {
            return call.reject("slot and url are needed")
        }
        let muted = call.getBool("muted") ?? true
        let loop = call.getBool("loop") ?? true
        let preload = call.getBool("preload") ?? true
        DispatchQueue.main.async {
            self.setUpContainer()
            self.slots[id]?.destroy()
            let slot = ReelSlot(id: id, url: url, muted: muted, loop: loop) { [weak self] state in
                self?.notifyListeners("state", data: state)
            }
            self.slots[id] = slot
            self.container?.addSubview(slot.view)
            if preload { slot.prepare() }
            call.resolve()
        }
    }

    @objc func preload(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.slot(call)?.prepare()
            call.resolve()
        }
    }

    @objc func play(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            try? AVAudioSession.sharedInstance().setActive(true)
            self.slot(call)?.play()
            call.resolve()
        }
    }

    @objc func pause(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.slot(call)?.pause()
            call.resolve()
        }
    }

    @objc func seek(_ call: CAPPluginCall) {
        let t = call.getDouble("t") ?? 0
        DispatchQueue.main.async {
            self.slot(call)?.seek(to: t)
            call.resolve()
        }
    }

    @objc func setMuted(_ call: CAPPluginCall) {
        let muted = call.getBool("muted") ?? true
        DispatchQueue.main.async {
            self.slot(call)?.player.isMuted = muted
            call.resolve()
        }
    }

    @objc func setRate(_ call: CAPPluginCall) {
        let rate = Float(call.getDouble("rate") ?? 1)
        DispatchQueue.main.async {
            self.slot(call)?.setRate(rate)
            call.resolve()
        }
    }

    /// Where each picture goes, in the page's coordinates (CSS pixels = points), every frame that changed.
    ///
    /// When the page also says which scrolling list a reel is in ("feed": that list's place and full
    /// height, and per reel "cx"/"cy": its place inside the list), the picture is put inside the
    /// phone's own scroll view for that list. The phone then moves the picture and the page's text
    /// and buttons together, in the same frame, so nothing trails behind a swipe.
    @objc func layout(_ call: CAPPluginCall) {
        let items = call.getArray("items", JSObject.self) ?? []
        let feed = call.getObject("feed")
        DispatchQueue.main.async {
            var anyVisible = false
            let scroller = feed.flatMap { self.feedScrollView($0) }
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            for item in items {
                guard let id = item["slot"] as? String, let slot = self.slots[id] else { continue }
                let n = { (k: String) -> CGFloat in CGFloat((item[k] as? NSNumber)?.doubleValue ?? 0) }
                if let sv = scroller, item["cy"] != nil {
                    if slot.view.superview !== sv { sv.insertSubview(slot.view, at: 0) }
                    slot.view.frame = CGRect(x: n("cx"), y: n("cy"), width: n("w"), height: n("h"))
                } else {
                    if let c = self.container, slot.view.superview !== c { c.addSubview(slot.view) }
                    slot.view.frame = CGRect(x: n("x"), y: n("y"), width: n("w"), height: n("h"))
                }
                let visible = (item["visible"] as? Bool) ?? false
                slot.view.isHidden = !visible
                anyVisible = anyVisible || visible
            }
            CATransaction.commit()
            if anyVisible { self.seeThrough() }
            call.resolve()
        }
    }

    private weak var feedScroll: UIScrollView?

    /// The phone's scroll view showing the page's list at feed's place (x, y, w, h in page points)
    /// with feed's full height (sh). nil when there's none (then pictures stay in the layer behind).
    private func feedScrollView(_ feed: JSObject) -> UIScrollView? {
        guard let webView = bridge?.webView else { return nil }
        let f = { (k: String) -> CGFloat in CGFloat((feed[k] as? NSNumber)?.doubleValue ?? 0) }
        let want = CGRect(x: f("x"), y: f("y"), width: f("w"), height: f("h"))
        let height = f("sh")
        let matches = { (sv: UIScrollView) -> Bool in
            guard sv.window != nil, !sv.isHidden else { return false }
            let r = sv.convert(sv.bounds, to: webView)
            return abs(r.minX - want.minX) < 3 && abs(r.minY - want.minY) < 3 && abs(r.width - want.width) < 3
                && abs(r.height - want.height) < 3 && abs(sv.contentSize.height - height) < 4
        }
        if let sv = feedScroll, matches(sv) { return sv }
        var found: UIScrollView?
        func walk(_ v: UIView) {
            for sub in v.subviews where found == nil {
                if let sv = sub as? UIScrollView, sv !== webView.scrollView, matches(sv) { found = sv; return }
                walk(sub)
            }
        }
        walk(webView.scrollView)
        feedScroll = found
        return found
    }

    @objc func unload(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let id = call.getString("slot"), let slot = self.slots.removeValue(forKey: id) { slot.destroy() }
            call.resolve()
        }
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        slots.values.forEach { $0.destroy() }
    }
}

/// The picture: a view whose layer is the player's layer, filling it like CSS object-fit: cover.
final class ReelPictureView: UIView {
    override class var layerClass: AnyClass { AVPlayerLayer.self }
    var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }
}

/// One reel: its player, picture and state reports.
final class ReelSlot: NSObject {
    let id: String
    let url: URL
    let loop: Bool
    let player = AVPlayer()
    let view = ReelPictureView()
    private let report: (JSObject) -> Void
    private var item: AVPlayerItem?
    private var wantsPlay = false
    private var rate: Float = 1
    private var timeObserver: Any?
    private var observations: [NSKeyValueObservation] = []
    private var endObserver: NSObjectProtocol?
    private var lastSent: JSObject = [:]
    private var frameShown = false
    private var failed: String?

    init(id: String, url: URL, muted: Bool, loop: Bool, report: @escaping (JSObject) -> Void) {
        self.id = id
        self.url = url
        self.loop = loop
        self.report = report
        super.init()
        player.isMuted = muted
        // Start as soon as there's enough to play smoothly, and never play while the app is away.
        player.automaticallyWaitsToMinimizeStalling = true
        player.preventsDisplaySleepDuringVideoPlayback = true
        view.isHidden = true
        view.backgroundColor = .clear
        view.isUserInteractionEnabled = false
        view.playerLayer.videoGravity = .resizeAspectFill
        view.playerLayer.player = player
        observations.append(view.playerLayer.observe(\.isReadyForDisplay, options: [.new]) { [weak self] layer, _ in
            guard layer.isReadyForDisplay else { return }
            DispatchQueue.main.async {
                self?.frameShown = true
                self?.send()
            }
        })
        observations.append(player.observe(\.timeControlStatus, options: [.new]) { [weak self] _, _ in self?.send() })
        timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 4), queue: .main) { [weak self] _ in
            self?.send()
        }
    }

    /// Starts loading (the reel on screen and the next ones).
    func prepare() {
        guard item == nil else { return }
        let asset = AVURLAsset(url: url)
        let item = AVPlayerItem(asset: asset)
        // Enough ahead to never stop, without taking the line from the reel on screen.
        item.preferredForwardBufferDuration = 6
        self.item = item
        observations.append(item.observe(\.status, options: [.new]) { [weak self] item, _ in
            DispatchQueue.main.async { self?.itemStatusChanged(item) }
        })
        observations.append(item.observe(\.loadedTimeRanges, options: [.new]) { [weak self] _, _ in self?.send() })
        observations.append(item.observe(\.presentationSize, options: [.new]) { [weak self] _, _ in self?.send() })
        endObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
            guard let self, self.loop else { return }
            self.player.seek(to: .zero, toleranceBefore: .zero, toleranceAfter: .zero)
            if self.wantsPlay { self.player.playImmediately(atRate: self.rate) }
        }
        player.replaceCurrentItem(with: item)
    }

    private func itemStatusChanged(_ item: AVPlayerItem) {
        guard item === self.item else { return }
        if item.status == .failed { failed = item.error?.localizedDescription ?? "failed" }
        if item.status == .readyToPlay, player.status == .readyToPlay, !wantsPlay, player.rate == 0 {
            // Fill the first seconds now so the swipe to it starts at once.
            player.preroll(atRate: 1) { [weak self] _ in self?.send() }
        }
        send()
    }

    func play() {
        prepare()
        wantsPlay = true
        player.playImmediately(atRate: rate)
        send()
    }

    func resumeIfWanted() {
        if wantsPlay, player.rate == 0 { player.playImmediately(atRate: rate) }
    }

    func pause() {
        wantsPlay = false
        player.pause()
        send()
    }

    func setRate(_ r: Float) {
        rate = r
        if wantsPlay { player.rate = r }
    }

    func seek(to t: Double) {
        player.seek(to: CMTime(seconds: t, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    }

    private func send() {
        // Player observations can arrive on other threads; the state is only read and sent on main.
        guard Thread.isMainThread else {
            DispatchQueue.main.async { [weak self] in self?.send() }
            return
        }
        let t = player.currentTime().seconds
        let d = item?.duration.seconds ?? 0
        var buffered = 0.0
        for v in item?.loadedTimeRanges ?? [] {
            let r = v.timeRangeValue
            buffered = max(buffered, (r.start + r.duration).seconds)
        }
        let size = item?.presentationSize ?? .zero
        let state: JSObject = [
            "slot": id,
            "t": t.isFinite ? (t * 100).rounded() / 100 : 0,
            "d": d.isFinite ? d : 0,
            "playing": player.timeControlStatus == .playing,
            "waiting": wantsPlay && player.timeControlStatus == .waitingToPlayAtSpecifiedRate,
            "buffered": buffered.isFinite ? (buffered * 10).rounded() / 10 : 0,
            "ready": item?.status == .readyToPlay,
            "frame": frameShown,
            "h": Int(min(size.width, size.height)),
            "error": failed ?? "",
        ]
        if NSDictionary(dictionary: state).isEqual(to: lastSent) { return }
        lastSent = state
        report(state)
    }

    func destroy() {
        if let o = timeObserver { player.removeTimeObserver(o) }
        timeObserver = nil
        if let o = endObserver { NotificationCenter.default.removeObserver(o) }
        endObserver = nil
        observations.forEach { $0.invalidate() }
        observations = []
        player.pause()
        player.replaceCurrentItem(with: nil)
        view.playerLayer.player = nil
        view.removeFromSuperview()
    }
}
