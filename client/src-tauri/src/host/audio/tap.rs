//! macOS 系统声音采集：Core Audio 的进程 tap（macOS 14.2+）。
//!
//! 和 [`super::sck`] 采集的是同一份声音（系统正在播放的混音，不包括本进程自己播的声音），
//! 区别在于 tap 可以顺便让声音不再送到本机的输出设备：`muteBehavior` 设成
//! [`CATapMuteBehavior::MutedWhenTapped`] 时，被 tap 的声音只在控制端响，本机的扬声器/耳机是安静的
//! （"采集但不外放"，见 [`super::mute_local`]）。
//!
//! 做法：建一个 tap（排除本进程），再用一个私有的聚合设备（aggregate device）把它的输入流引出来，
//! 在聚合设备上装一个 IOProc 读样本。读到的格式跟随系统输出设备（一般是 48 kHz 立体声 float）：
//! 不是这个格式（例如 44.1 kHz 输出设备）就打不开，由调用方回退到 ScreenCaptureKit。

use std::ffi::c_void;
use std::ptr::NonNull;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use airhand_proto::media::AUDIO_SAMPLE_RATE;
use anyhow::{Result, anyhow, bail};
use block2::RcBlock;
use objc2::AnyThread;
use objc2::rc::Retained;
use objc2_core_audio::{
    AudioDeviceCreateIOProcIDWithBlock, AudioDeviceDestroyIOProcID, AudioDeviceStart,
    AudioDeviceStop, AudioHardwareCreateAggregateDevice, AudioHardwareCreateProcessTap,
    AudioHardwareDestroyAggregateDevice, AudioHardwareDestroyProcessTap,
    AudioObjectGetPropertyData, AudioObjectPropertyAddress, CATapDescription, CATapMuteBehavior,
    kAudioAggregateDeviceIsPrivateKey, kAudioAggregateDeviceNameKey,
    kAudioAggregateDeviceTapListKey, kAudioAggregateDeviceUIDKey,
    kAudioHardwarePropertyTranslatePIDToProcessObject, kAudioObjectPropertyElementMain,
    kAudioObjectPropertyScopeGlobal, kAudioObjectSystemObject, kAudioSubTapUIDKey,
    kAudioTapPropertyFormat, kAudioTapPropertyUID,
};
use objc2_core_audio_types::{
    AudioBufferList, AudioFormatFlags, AudioStreamBasicDescription, AudioTimeStamp,
    AudioTimeStampFlags, kAudioFormatLinearPCM,
};
use objc2_core_foundation::{
    CFArray, CFBoolean, CFDictionary, CFMutableArray, CFMutableDictionary, CFRetained, CFString,
    kCFBooleanTrue, kCFTypeArrayCallBacks, kCFTypeDictionaryKeyCallBacks,
    kCFTypeDictionaryValueCallBacks,
};
use objc2_foundation::{NSArray, NSNumber, NSString};

use crate::host::clock;

/// `kAudioFormatFlagIsFloat`
const FLAG_FLOAT: AudioFormatFlags = 1 << 0;

/// 本进程排除在 tap 之外：否则控制端的声音再被本进程播出来会被重新采回去（回环）
const TAP_NAME: &str = "Airhand system audio";

/// 私有聚合设备的 UID：每次采集都一样（private 的不进系统设备列表，重复用同一个名字没关系）
const AGGREGATE_UID: &str = "app.airhand.audio.tap";

/// 采到的声音
type Sink = Arc<Mutex<super::sck::Inbox>>;

/// Core Foundation 对象 → 裸指针（`objc2-core-foundation` 的 CF 类型是 opaque 的，
/// `&CFString` 的地址就是 `CFStringRef`）
fn cf_ptr<T>(value: &CFRetained<T>) -> *const c_void {
    std::ptr::from_ref(&**value).cast()
}

/// Core Audio 的属性名是 `&CStr`，建字典用的键是 CFString
fn cf_key(name: &std::ffi::CStr) -> CFRetained<CFString> {
    CFString::from_str(&name.to_string_lossy())
}

/// 建一个可以改的字典
unsafe fn new_dict() -> Result<CFRetained<CFMutableDictionary>> {
    unsafe {
        CFMutableDictionary::new(
            None,
            0,
            std::ptr::addr_of!(kCFTypeDictionaryKeyCallBacks),
            std::ptr::addr_of!(kCFTypeDictionaryValueCallBacks),
        )
        .ok_or_else(|| anyhow!("can't allocate a dictionary"))
    }
}

pub struct Tap {
    /// tap 对象（`AudioHardwareDestroyProcessTap` 用）
    tap: u32,
    /// 私有聚合设备：把 tap 的输入流引出来
    aggregate: u32,
    /// 聚合设备上的读取回调
    proc_id: objc2_core_audio::AudioDeviceIOProcID,
    /// 回调要一直活着（`AudioDeviceDestroyIOProcID` 之前不能释放）
    _block: RcBlock<
        dyn Fn(
            NonNull<AudioTimeStamp>,
            NonNull<AudioBufferList>,
            NonNull<AudioTimeStamp>,
            NonNull<AudioBufferList>,
            NonNull<AudioTimeStamp>,
        ),
    >,
}

impl Tap {
    /// 这个系统做不做得到进程 tap（macOS 14.2 起）
    pub fn supported() -> bool {
        let info = objc2_foundation::NSProcessInfo::processInfo().operatingSystemVersion();
        (info.majorVersion, info.minorVersion) >= (14, 2)
    }

    /// 打开一个 tap 并开始读样本，读到的内容放进 `inbox`。`mute`：本机不再外放这些声音。
    pub fn open(inbox: Sink, mute: bool) -> Result<Self> {
        let info = objc2_foundation::NSProcessInfo::processInfo().operatingSystemVersion();
        if (info.majorVersion, info.minorVersion) < (14, 2) {
            bail!(
                "Core Audio taps need macOS 14.2 (this is {}.{})",
                info.majorVersion,
                info.minorVersion
            );
        }
        let tap = unsafe { create_tap(mute)? };
        // 后面任何一步失败都要把 tap 销毁
        let description = unsafe { tap_description(tap)? };
        let aggregate = match unsafe { create_aggregate(&description) } {
            Ok(a) => a,
            Err(e) => {
                unsafe { AudioHardwareDestroyProcessTap(tap) };
                return Err(e);
            }
        };
        let format = match unsafe { tap_format(tap) } {
            Ok(f) => f,
            Err(e) => {
                unsafe {
                    AudioHardwareDestroyAggregateDevice(aggregate);
                    AudioHardwareDestroyProcessTap(tap);
                }
                return Err(e);
            }
        };
        check_format(&format, description.channels)?;

        let proc_id = match unsafe { start_io(aggregate, &format, inbox) } {
            Ok(p) => p,
            Err(e) => {
                unsafe {
                    AudioHardwareDestroyAggregateDevice(aggregate);
                    AudioHardwareDestroyProcessTap(tap);
                }
                return Err(e);
            }
        };
        tracing::info!(
            "audio capture opened (Core Audio process tap, {} Hz, mute local: {mute})",
            format.mSampleRate as u32
        );
        Ok(Self {
            tap,
            aggregate,
            proc_id: proc_id.0,
            _block: proc_id.1,
        })
    }
}

impl Drop for Tap {
    fn drop(&mut self) {
        unsafe {
            AudioDeviceStop(self.aggregate, self.proc_id);
            AudioDeviceDestroyIOProcID(self.aggregate, self.proc_id);
            AudioHardwareDestroyAggregateDevice(self.aggregate);
            AudioHardwareDestroyProcessTap(self.tap);
        }
    }
}

/// tap 的格式（`kAudioTapPropertyFormat`，就是一个 `AudioStreamBasicDescription`）
struct TapFormat {
    /// 采样率、声道数、是否交错
    stereo: bool,
    asbd: AudioStreamBasicDescription,
}

impl std::ops::Deref for TapFormat {
    type Target = AudioStreamBasicDescription;
    fn deref(&self) -> &Self::Target {
        &self.asbd
    }
}

fn check_format(f: &TapFormat, _channels: u32) -> Result<()> {
    let asbd = &f.asbd;
    if asbd.mFormatID != kAudioFormatLinearPCM {
        bail!("the tap isn't linear PCM (format {:#x})", asbd.mFormatID);
    }
    if asbd.mFormatFlags & FLAG_FLOAT == 0 || asbd.mBitsPerChannel != 32 {
        bail!(
            "unsupported sample format (flags {:#x}, {} bits)",
            asbd.mFormatFlags,
            asbd.mBitsPerChannel
        );
    }
    if (asbd.mSampleRate - f64::from(AUDIO_SAMPLE_RATE)).abs() > 1.0 {
        bail!("unexpected sample rate {}", asbd.mSampleRate);
    }
    if asbd.mChannelsPerFrame != 2 {
        bail!("unexpected channel count {}", asbd.mChannelsPerFrame);
    }
    if !f.stereo {
        // 非交错的两条单声道：IOProc 里一样能拼成交错的
    }
    Ok(())
}

/// 本进程的 Core Audio 进程对象，建 tap 时排除掉
unsafe fn self_process_id() -> Option<u32> {
    let pid = std::process::id() as i32;
    let mut addr = AudioObjectPropertyAddress {
        mSelector: kAudioHardwarePropertyTranslatePIDToProcessObject,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain,
    };
    let mut out: u32 = 0;
    let mut size = size_of::<u32>() as u32;
    let status = unsafe {
        AudioObjectGetPropertyData(
            kAudioObjectSystemObject as u32,
            NonNull::from(&mut addr),
            size_of::<i32>() as u32,
            std::ptr::addr_of!(pid).cast::<c_void>(),
            NonNull::from(&mut size),
            NonNull::from(&mut out).cast(),
        )
    };
    (status == 0 && out != 0).then_some(out)
}

unsafe fn create_tap(mute: bool) -> Result<u32> {
    let exclude: Retained<NSArray<NSNumber>> = match unsafe { self_process_id() } {
        Some(id) => NSArray::from_retained_slice(&[NSNumber::new_u32(id)]),
        None => NSArray::from_retained_slice(&[]),
    };
    let description = unsafe {
        let d = CATapDescription::initStereoGlobalTapButExcludeProcesses(
            CATapDescription::alloc(),
            &exclude,
        );
        d.setName(&NSString::from_str(TAP_NAME));
        d.setMuteBehavior(if mute {
            CATapMuteBehavior::MutedWhenTapped
        } else {
            CATapMuteBehavior::Unmuted
        });
        d
    };
    let mut tap: u32 = 0;
    let status = unsafe { AudioHardwareCreateProcessTap(Some(&description), &mut tap) };
    if status != 0 {
        bail!("can't create the audio process tap (error {status})");
    }
    Ok(tap)
}

/// tap 的 UID（建聚合设备时要用）
unsafe fn tap_uid(tap: u32) -> Result<CFRetained<CFString>> {
    let mut addr = AudioObjectPropertyAddress {
        mSelector: kAudioTapPropertyUID,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain,
    };
    let mut out: *const CFString = std::ptr::null();
    let mut size = size_of::<*const CFString>() as u32;
    let status = unsafe {
        AudioObjectGetPropertyData(
            tap,
            NonNull::from(&mut addr),
            0,
            std::ptr::null(),
            NonNull::from(&mut size),
            NonNull::from(&mut out).cast(),
        )
    };
    if status != 0 || out.is_null() {
        bail!("can't read the audio process tap's UID (error {status})");
    }
    // 属性给出的 CFString 归 tap 所有，用之前先自己拿一份
    unsafe { Ok(CFString::new_copy(None, Some(&*out)).ok_or_else(|| anyhow!("no tap UID"))?) }
}

struct TapDescription {
    uid: CFRetained<CFString>,
    channels: u32,
}

unsafe fn tap_description(tap: u32) -> Result<TapDescription> {
    let uid = unsafe { tap_uid(tap)? };
    Ok(TapDescription { uid, channels: 2 })
}

unsafe fn create_aggregate(description: &TapDescription) -> Result<u32> {
    unsafe {
        // tap 列表：一项，就是上面那个 tap 的 UID
        let entry = new_dict()?;
        CFMutableDictionary::set_value(
            Some(&entry),
            cf_ptr(&cf_key(kAudioSubTapUIDKey)),
            cf_ptr(&description.uid),
        );
        let entry =
            CFDictionary::new_copy(None, Some(&entry)).ok_or_else(|| anyhow!("no tap entry"))?;
        let mut values = [cf_ptr(&entry)];
        let taps = CFArray::new(
            None,
            values.as_mut_ptr(),
            1,
            std::ptr::addr_of!(kCFTypeArrayCallBacks),
        )
        .ok_or_else(|| anyhow!("can't allocate the tap list"))?;

        let dict = new_dict()?;
        let uid = CFString::from_str(AGGREGATE_UID);
        let name = CFString::from_str(TAP_NAME);
        let private: &CFBoolean = kCFBooleanTrue.ok_or_else(|| anyhow!("no kCFBooleanTrue"))?;
        let set = |key: &std::ffi::CStr, value: *const c_void| {
            CFMutableDictionary::set_value(Some(&dict), cf_ptr(&cf_key(key)), value);
        };
        set(kAudioAggregateDeviceUIDKey, cf_ptr(&uid));
        set(kAudioAggregateDeviceNameKey, cf_ptr(&name));
        set(
            kAudioAggregateDeviceIsPrivateKey,
            private as *const CFBoolean as *const c_void,
        );
        set(kAudioAggregateDeviceTapListKey, cf_ptr(&taps));
        let dict: &CFDictionary = &*(&*dict as *const CFMutableDictionary as *const CFDictionary);

        let mut device: u32 = 0;
        let status = AudioHardwareCreateAggregateDevice(dict, NonNull::from(&mut device));
        if status != 0 {
            bail!("can't create the aggregate device for the audio tap (error {status})");
        }
        Ok(device)
    }
}

unsafe fn tap_format(tap: u32) -> Result<TapFormat> {
    let mut addr = AudioObjectPropertyAddress {
        mSelector: kAudioTapPropertyFormat,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain,
    };
    let mut asbd = AudioStreamBasicDescription {
        mSampleRate: 0.0,
        mFormatID: 0,
        mFormatFlags: 0,
        mBytesPerPacket: 0,
        mFramesPerPacket: 0,
        mBytesPerFrame: 0,
        mChannelsPerFrame: 0,
        mBitsPerChannel: 0,
        mReserved: 0,
    };
    let mut size = size_of::<AudioStreamBasicDescription>() as u32;
    let status = unsafe {
        AudioObjectGetPropertyData(
            tap,
            NonNull::from(&mut addr),
            0,
            std::ptr::null(),
            NonNull::from(&mut size),
            NonNull::from(&mut asbd).cast(),
        )
    };
    if status != 0 {
        bail!("can't read the tap's format (error {status})");
    }
    // 一块里面两条单声道（非交错）时，IOProc 拿到的是两个 AudioBuffer
    let stereo = asbd.mFormatFlags & (1 << 5) == 0;
    Ok(TapFormat { stereo, asbd })
}

type IoProc = (
    objc2_core_audio::AudioDeviceIOProcID,
    RcBlock<
        dyn Fn(
            NonNull<AudioTimeStamp>,
            NonNull<AudioBufferList>,
            NonNull<AudioTimeStamp>,
            NonNull<AudioBufferList>,
            NonNull<AudioTimeStamp>,
        ),
    >,
);

unsafe fn start_io(device: u32, format: &TapFormat, inbox: Sink) -> Result<IoProc> {
    let interleaved = format.stereo;
    let sink = inbox;
    let block = RcBlock::new(
        move |now: NonNull<AudioTimeStamp>,
              input: NonNull<AudioBufferList>,
              input_time: NonNull<AudioTimeStamp>,
              _output: NonNull<AudioBufferList>,
              _output_time: NonNull<AudioTimeStamp>| {
            let captured = captured_at(unsafe { input_time.as_ref() }, unsafe { now.as_ref() });
            let mut pcm = Vec::new();
            unsafe { collect(input.as_ref(), interleaved, &mut pcm) };
            if pcm.is_empty() {
                return;
            }
            if let Ok(mut inbox) = sink.lock() {
                inbox.push(&pcm, captured);
            }
        },
    );
    let mut proc_id: objc2_core_audio::AudioDeviceIOProcID = None;
    let status = unsafe {
        AudioDeviceCreateIOProcIDWithBlock(
            NonNull::from(&mut proc_id),
            device,
            None,
            RcBlock::as_ptr(&block) as *mut _,
        )
    };
    if status != 0 {
        bail!("can't register the audio read callback (error {status})");
    }
    if proc_id.is_none() {
        bail!("the audio read callback wasn't created");
    }
    let status = unsafe { AudioDeviceStart(device, proc_id) };
    if status != 0 {
        unsafe { AudioDeviceDestroyIOProcID(device, proc_id) };
        bail!("can't start reading the tapped audio (error {status})");
    }
    Ok((proc_id, block))
}

/// 这一批样本的采集时间（`AudioTimeStamp` 的 host time 是 `mach_absolute_time` 的刻度）
fn captured_at(ts: &AudioTimeStamp, _now: &AudioTimeStamp) -> Option<Instant> {
    if !ts.mFlags.contains(AudioTimeStampFlags::HostTimeValid) {
        return None;
    }
    let (now, then) = unsafe {
        (
            objc2_core_media::CMClock::host_time_clock().time(),
            objc2_core_media::CMTime::new(ts.mHostTime as i64, 1_000_000_000),
        )
    };
    let age = unsafe { now.seconds() - then.seconds() };
    clock::ago(age)
}

/// 一块样本 → 交错的立体声 float
unsafe fn collect(abl: &AudioBufferList, interleaved: bool, out: &mut Vec<f32>) {
    let count = abl.mNumberBuffers as usize;
    let buffers = unsafe { std::slice::from_raw_parts(abl.mBuffers.as_ptr(), count) };
    if interleaved {
        if let Some(b) = buffers.first() {
            if b.mData.is_null() {
                return;
            }
            let samples = b.mDataByteSize as usize / size_of::<f32>();
            let src = unsafe { std::slice::from_raw_parts(b.mData.cast::<f32>(), samples) };
            if b.mNumberChannels <= 2 {
                out.extend_from_slice(src);
            } else {
                // 多于两个声道：只取前两个
                let channels = b.mNumberChannels as usize;
                for frame in src.chunks_exact(channels) {
                    out.extend_from_slice(&frame[..2]);
                }
            }
        }
        return;
    }
    if count < 2 {
        return;
    }
    let (left, right) = (&buffers[0], &buffers[1]);
    if left.mData.is_null() || right.mData.is_null() {
        return;
    }
    let frames = (left.mDataByteSize as usize / size_of::<f32>())
        .min(right.mDataByteSize as usize / size_of::<f32>());
    let l = unsafe { std::slice::from_raw_parts(left.mData.cast::<f32>(), frames) };
    let r = unsafe { std::slice::from_raw_parts(right.mData.cast::<f32>(), frames) };
    out.reserve(frames * 2);
    for (a, b) in l.iter().zip(r) {
        out.push(*a);
        out.push(*b);
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn _assert_types(_: &CFMutableArray) {}
