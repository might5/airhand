import AVFoundation
import Foundation
import os

/// 一个 Opus 包（48 kHz 立体声，20 ms），带着采集时间和到达时刻（抖动缓冲据此量晚到量）
struct AudioPacket {
    var start: Bool
    var ptsUs: Int64
    var data: Data
    var arrivedNs: Int64
}

/// 声音的输入输出：一个 AVAudioEngine 同时负责播放对方的声音和录本机的麦克风
/// （同一个引擎才能做回声消除：对方的声音从扬声器放出来，不会再被录回去）
final class AudioIO {
    static let shared = AudioIO()

    typealias Render = (_ frames: Int, _ left: UnsafeMutablePointer<Float>, _ right: UnsafeMutablePointer<Float>, _ outputNs: Int64) -> Void
    typealias Tap = (AVAudioPCMBuffer) -> Void

    private let engine = AVAudioEngine()
    private var source: AVAudioSourceNode!
    private var renderLock = os_unfair_lock()
    private var render: Render?
    /// 也由 renderLock 保护：静音挂起要判断"录着麦克风时不能停引擎"，那是从渲染回调线程问的
    private var tap: Tap?
    /// 起不来时把原因交出去：菜单上能看到原因，而不是只有一条 Console 日志
    var onError: ((String) -> Void)?
    private var latencyNs: Int64 = 0
    /// render 回调被调了几次（看门狗据此判断引擎是不是真的在跑）、看门狗的第几代、已经重启过几次
    private var rendered: Int64 = 0
    private var watched: Int64 = 0
    private var watchGen = 0
    private var watchTries = 0
    private let queue = DispatchQueue(label: "airhand.audio.io")

    private init() {
        let format = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 2)!
        source = AVAudioSourceNode(format: format) { [unowned self] _, ts, frames, list in
            let abl = UnsafeMutableAudioBufferListPointer(list)
            guard abl.count >= 2, let l = abl[0].mData?.assumingMemoryBound(to: Float.self),
                  let r = abl[1].mData?.assumingMemoryBound(to: Float.self) else { return noErr }
            let n = Int(frames)
            let host = ts.pointee.mFlags.contains(.hostTimeValid) ? Clock.hostTimeToNs(ts.pointee.mHostTime) : Clock.nowNs
            os_unfair_lock_lock(&self.renderLock)
            let f = self.render
            let lat = self.latencyNs
            self.rendered &+= 1
            os_unfair_lock_unlock(&self.renderLock)
            if let f {
                f(n, l, r, host + lat)
            } else {
                for i in 0..<n { l[i] = 0; r[i] = 0 }
            }
            return noErr
        }
        engine.attach(source)
        engine.connect(source, to: engine.mainMixerNode, format: format)
        NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self] _ in
            self?.queue.async { self?.restart() }
        }
        NotificationCenter.default.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: nil) { [weak self] _ in
            self?.updateLatency()
        }
        // 来电、闹钟这些会打断 session：被打断就停，结束后（系统说可以接着放）重建一遍，否则会一直没声音
        NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: nil) { [weak self] n in
            guard let raw = n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
            if type == .began {
                self?.queue.async { self?.engine.pause() }
            } else {
                let opts = AVAudioSession.InterruptionOptions(rawValue: (n.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt) ?? 0)
                if opts.contains(.shouldResume) { self?.queue.async { self?.restart() } }
            }
        }
    }

    func setPlayer(_ r: Render?) {
        os_unfair_lock_lock(&renderLock)
        render = r
        os_unfair_lock_unlock(&renderLock)
        queue.async { self.restart() }
        if r != nil {
            watchGen += 1
            watchTries = 0
            watched = rendered
            watch(watchGen)
        } else {
            watchGen += 1
        }
    }

    /// 引擎有时候会静默地没跑起来（`start()` 没报错，但 render 回调一个都不来，听起来就是完全没声音）：
    /// 起来两秒后看回调有没有在走，没在走就重启一次，最多两次
    private func watch(_ gen: Int) {
        queue.asyncAfter(deadline: .now() + 2) { [weak self] in
            guard let self, gen == self.watchGen else { return }
            os_unfair_lock_lock(&self.renderLock)
            let playing = self.render != nil
            let now = self.rendered
            os_unfair_lock_unlock(&self.renderLock)
            guard playing else { return }
            if now != self.watched {
                self.watched = now
                self.watchTries = 0
            } else if self.watchTries < 2 {
                self.watchTries += 1
                Log.warn("audio io: the engine isn't pulling anything, restarting it")
                self.restart()
            }
            self.watch(gen)
        }
    }

    /// 麦克风是否在录：录着的时候引擎不能停（它同时负责采集），静音挂起就没有意义
    var micActive: Bool {
        os_unfair_lock_lock(&renderLock); defer { os_unfair_lock_unlock(&renderLock) }
        return tap != nil
    }

    func setMic(_ t: Tap?) throws {
        var err: Error?
        queue.sync {
            os_unfair_lock_lock(&renderLock)
            tap = t
            os_unfair_lock_unlock(&renderLock)
            do { try configure() } catch { err = error }
        }
        if let err { throw err }
    }

    private func restart() {
        do {
            try configure()
        } catch {
            Log.error("audio io: can't configure (\(error))")
            onError?("\(error)")
            // 真的起不来就别让看门狗反复重启、反复报同一个错，等下一次开关声音再说
            watchGen += 1
        }
    }

    private func updateLatency() {
        let s = AVAudioSession.sharedInstance()
        let ns = Int64((s.outputLatency + s.ioBufferDuration) * 1e9)
        os_unfair_lock_lock(&renderLock)
        latencyNs = ns
        os_unfair_lock_unlock(&renderLock)
    }

    private func configure() throws {
        os_unfair_lock_lock(&renderLock)
        let playing = render != nil
        os_unfair_lock_unlock(&renderLock)
        let mic: Bool
        os_unfair_lock_lock(&renderLock)
        mic = tap != nil
        os_unfair_lock_unlock(&renderLock)
        engine.stop()
        // 输入节点只在要录麦克风时才碰：category 是 .playback（不允许输入）时访问 inputNode，
        // 引擎会带着无效的输入格式去 start，start 失败又被 restart() 吞掉——表现就是完全没声音
        if mic { engine.inputNode.removeTap(onBus: 0) }
        let s = AVAudioSession.sharedInstance()
        guard playing || mic else {
            try? s.setActive(false, options: .notifyOthersOnDeactivation)
            return
        }
        // 从 .playAndRecord 换回 .playback（或者反过来）时先把上一次的激活放开，否则新 category 可能不生效
        let want: AVAudioSession.Category = mic ? .playAndRecord : .playback
        if s.category != want { try? s.setActive(false, options: .notifyOthersOnDeactivation) }
        if mic {
            // allowBluetoothHFP 是 iOS 26 SDK 才有的选项；老 SDK（Swift < 6.2）回退到 allowBluetooth
            #if compiler(>=6.2)
            try s.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP, .allowBluetoothA2DP])
            #else
            try s.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP])
            #endif
        } else {
            try s.setCategory(.playback, mode: .default, options: [])
        }
        try? s.setPreferredSampleRate(48000)
        // IO 缓冲别再压到 5ms：5ms 在 iPhone 上等于音频硬件每秒被唤醒 200 次、整段会话都停在
        // 低延迟供电状态，远程画面挂着不动手机也一直发热。12ms 仍在低延迟档（音乐类 App 的
        // 常规值），多出的几毫秒由 avsync 以音频时钟为准吸收（`updateLatency` 会跟着变大），
        // 画面不会因此拉开音画不同步
        try? s.setPreferredIOBufferDuration(0.012)
        try s.setActive(true)
        if mic {
            try? engine.inputNode.setVoiceProcessingEnabled(true)
            let fmt = engine.inputNode.outputFormat(forBus: 0)
            engine.inputNode.installTap(onBus: 0, bufferSize: 480, format: fmt) { [weak self] buf, _ in
                self?.tap?(buf)
            }
        }
        engine.prepare()
        do {
            try engine.start()
        } catch {
            Log.error("audio io: engine can't start (\(error))")
            throw error
        }
        #if DEBUG
        let out = engine.outputNode.outputFormat(forBus: 0)
        Log.info("audio io: running (\(out.sampleRate) Hz, \(out.channelCount) ch), playing \(playing), mic \(mic)")
        #endif
        updateLatency()
    }
}

/// Opus 解码 → 自适应 PCM 抖动缓冲 → 声卡（和 Android 的 AudioPlayer.kt 一样）
final class AudioPlayer {
    private let sync: AvSync
    private let token: Int64
    private let onFailure: (String) -> Void
    private let queue = DispatchQueue(label: "airhand.audio.decode", qos: .userInteractive)
    private var decoder: OpusDecoder?
    private var lock = os_unfair_lock()
    private let jitter = JitterBuffer()
    private var lastPcmNs = Clock.nowNs
    private var lastClockNs = Int64.min
    private var running = true
    /// 交给声卡的回调：静音挂起把引擎停掉之后，来新包还要靠它把引擎重新接上
    private var sink: AudioIO.Render?
    /// 已经因为静音把引擎停了（等新包再起），由 lock 保护
    private var suspended = false
    /// 连续这么久没有新包就彻底停引擎：不是把 IO 缓冲调大继续空转，而是让声卡真的不再被唤醒
    private static let idleSuspendNs: Int64 = 1_500_000_000
    #if DEBUG
    private var decodedFrames = 0, loggedFrames = 0, peak = 0, playedFrames = 0
    #endif

    init(sync: AvSync, token: Int64, onFailure: @escaping (String) -> Void) {
        self.sync = sync
        self.token = token
        self.onFailure = onFailure
        do {
            decoder = try OpusDecoder(channels: 2)
        } catch {
            onFailure("\(error)")
            running = false
            return
        }
        // 声卡起不来（换 category 失败、被别的 App 占着）也要说出来，否则就是"一点声音都没有、也没有提示"
        AudioIO.shared.onError = onFailure
        let sink: AudioIO.Render = { [weak self] n, l, r, outNs in
            guard let self else { for i in 0..<n { l[i] = 0; r[i] = 0 }; return }
            self.render(n, l, r, outNs)
        }
        self.sink = sink
        AudioIO.shared.setPlayer(sink)
    }

    func submit(_ p: AudioPacket) {
        guard running else { return }
        queue.async { self.decode(p) }
    }

    func release() {
        running = false
        os_unfair_lock_lock(&lock)
        suspended = false
        os_unfair_lock_unlock(&lock)
        AudioIO.shared.setPlayer(nil)
        AudioIO.shared.onError = nil
    }

    private func decode(_ p: AudioPacket) {
        guard running, let decoder else { return }
        let frames = p.data.withUnsafeBytes { decoder.decode($0) }
        guard frames > 0 else { return }
        #if DEBUG
        decodedFrames += frames
        peak = max(peak, decoder.pcm[0..<frames * 2].map { abs(Int($0)) }.max() ?? 0)
        if decodedFrames - loggedFrames >= 48000 * 2 {
            loggedFrames = decodedFrames
            Log.info("audio: decoded \(decodedFrames) frames, peak \(peak), played \(playedFrames)")
            peak = 0
        }
        #endif
        // 第一包会裁掉编码器前瞻：裁掉的是开头的采样
        let skipped = max(960 - frames, 0)
        var resume = false
        decoder.pcm.withUnsafeBufferPointer { pcm in
            os_unfair_lock_lock(&lock)
            jitter.push(pcm, frames: frames, start: p.start, hostUs: p.ptsUs + Int64(skipped) * 1_000_000 / 48000,
                        arrivedMs: Double(p.arrivedNs) / 1e6)
            lastPcmNs = Clock.nowNs
            // 静音期引擎是停着的：来新包就把声卡重新接上
            if suspended {
                suspended = false
                resume = true
            }
            os_unfair_lock_unlock(&lock)
        }
        if resume, let sink {
            Log.info("audio: packets are back, resuming the engine")
            AudioIO.shared.setPlayer(sink)
        }
    }

    private func render(_ n: Int, _ l: UnsafeMutablePointer<Float>, _ r: UnsafeMutablePointer<Float>, _ outNs: Int64) {
        let now = Clock.nowNs
        os_unfair_lock_lock(&lock)
        jitter.setExtraDelay(sync.extraMs)
        let clock = jitter.pull(left: l, right: r, frames: n, finishBurst: now - lastPcmNs > 100_000_000)
        // 对端一直不说话时，引擎没有理由还为播静音每 12 ms 被唤醒一次：攒够 1.5 秒没包就把引擎停掉，
        // 声卡彻底不工作、CPU 也不再被这块拉起来；下一个包到了在 decode 里重新接上
        let suspend = !suspended && now - lastPcmNs > Self.idleSuspendNs
        if suspend { suspended = true }
        #if DEBUG
        if clock != nil { playedFrames += n }
        #endif
        os_unfair_lock_unlock(&lock)
        // 麦克风开着时引擎不能停（它同时在采集），这种情形挂起没有收益，判定作废、保持现状
        if suspend, !suspendEngine() {
            os_unfair_lock_lock(&lock)
            suspended = false
            os_unfair_lock_unlock(&lock)
        }
        if let clock, lastClockNs == .min || now - lastClockNs >= 100_000_000 {
            sync.onAudioClock(token: token, hostUs: clock.hostUs, localNs: outNs, appliedMs: clock.appliedMs, nowNs: now)
            lastClockNs = now
        }
    }

    /// 把引擎停掉（release 的语义不变，之后照样能被 setPlayer 接回来）。返回是否真的停了
    @discardableResult
    private func suspendEngine() -> Bool {
        guard running, !AudioIO.shared.micActive else { return false }
        Log.info("audio: silent for 1.5s, pausing the engine")
        AudioIO.shared.setPlayer(nil)
        return true
    }
}

/// 本机麦克风 → 48 kHz 单声道 → Opus（32 kbps，每包 20 ms）→ 声音包，交给被控端的虚拟麦克风
final class MicCapture {
    private let deliver: (Data) -> Void
    private var encoder: OpusEncoder?
    private var converter: AVAudioConverter?
    private let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 48000, channels: 1, interleaved: true)!
    private var pending: [Int16] = []
    private var seq: UInt32 = 0
    private var first = true
    private let queue = DispatchQueue(label: "airhand.mic", qos: .userInteractive)

    init(deliver: @escaping (Data) -> Void) { self.deliver = deliver }

    static func requestPermission(_ done: @escaping (Bool) -> Void) {
        AVAudioApplication.requestRecordPermission { ok in DispatchQueue.main.async { done(ok) } }
    }

    func start() throws {
        encoder = try OpusEncoder(channels: 1, bitrate: 32000)
        try AudioIO.shared.setMic { [weak self] buf in self?.onBuffer(buf) }
    }

    func stop() {
        try? AudioIO.shared.setMic(nil)
        queue.async { self.encoder = nil }
    }

    private func onBuffer(_ buf: AVAudioPCMBuffer) {
        if converter == nil || converter?.inputFormat != buf.format {
            converter = AVAudioConverter(from: buf.format, to: target)
        }
        guard let converter else { return }
        let cap = AVAudioFrameCount(Double(buf.frameLength) * 48000 / buf.format.sampleRate) + 32
        guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: cap) else { return }
        var given = false
        var err: NSError?
        converter.convert(to: out, error: &err) { _, status in
            if given {
                status.pointee = .noDataNow
                return nil
            }
            given = true
            status.pointee = .haveData
            return buf
        }
        guard err == nil, let ch = out.int16ChannelData else { return }
        let samples = Array(UnsafeBufferPointer(start: ch[0], count: Int(out.frameLength)))
        let captureUs = UInt64(Clock.nowNs / 1000)
        queue.async { self.append(samples, captureUs) }
    }

    private func append(_ s: [Int16], _ captureUs: UInt64) {
        guard let encoder else { return }
        pending.append(contentsOf: s)
        while pending.count >= 960 {
            let frame = Array(pending.prefix(960))
            pending.removeFirst(960)
            guard let opus = frame.withUnsafeBufferPointer({ encoder.encode($0) }) else { continue }
            seq &+= 1
            let packet = Media.audioPacket(seq: seq, start: first, captureUs: captureUs, opus: opus)
            first = false
            deliver(packet)
        }
    }
}
