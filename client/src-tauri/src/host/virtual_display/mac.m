// macOS virtual display for filling in when the Mac has no usable display (lid closed, no monitor).
// CoreGraphics has private CGVirtualDisplay* classes (what Sidecar and AirPlay displays are built on; DeskPad,
// BetterDisplay and Chromium's tests use them too). They have no public header, so everything is looked up at run
// time and checked before use: if a macOS release changes them we report an error instead of crashing.
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#include <math.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdio.h>
#include <time.h>
#include <unistd.h>

@interface CGVirtualDisplayDescriptor : NSObject
@property(retain, nonatomic) dispatch_queue_t queue;
@property(retain, nonatomic) NSString *name;
@property(nonatomic) unsigned int maxPixelsWide;
@property(nonatomic) unsigned int maxPixelsHigh;
@property(nonatomic) CGSize sizeInMillimeters;
@property(nonatomic) unsigned int productID;
@property(nonatomic) unsigned int vendorID;
@property(nonatomic) unsigned int serialNum;
@end

@interface CGVirtualDisplayMode : NSObject
- (instancetype)initWithWidth:(unsigned int)width height:(unsigned int)height refreshRate:(double)refreshRate;
@end

@interface CGVirtualDisplaySettings : NSObject
@property(retain, nonatomic) NSArray *modes;
@property(nonatomic) unsigned int hiDPI;
@end

@interface CGVirtualDisplay : NSObject
- (instancetype)initWithDescriptor:(CGVirtualDisplayDescriptor *)descriptor;
- (BOOL)applySettings:(CGVirtualDisplaySettings *)settings;
@property(readonly, nonatomic) unsigned int displayID;
@end

static Class descriptorClass(void) { return NSClassFromString(@"CGVirtualDisplayDescriptor"); }
static Class modeClass(void) { return NSClassFromString(@"CGVirtualDisplayMode"); }
static Class settingsClass(void) { return NSClassFromString(@"CGVirtualDisplaySettings"); }
static Class displayClass(void) { return NSClassFromString(@"CGVirtualDisplay"); }

static void *failure(char *error, size_t size, NSString *what) {
    snprintf(error, size, "%s", what.UTF8String);
    return NULL;
}

// Switch `display` to the registered mode closest to `hz` (same point size), for this login session.
// The modes are registered up front (see ah_vd_create): picking another one is a plain display
// reconfiguration, not applySettings again (which would tear the built-in display while mirrored).
// Returns the refresh rate now in use, or -1 (reason in `error`).
static double select_mode(CGDirectDisplayID display, uint32_t width, uint32_t height,
                          uint32_t pixel_width, uint32_t pixel_height, double hz,
                          char *error, size_t size) {
    CFArrayRef all = CGDisplayCopyAllDisplayModes(display, NULL);
    if (!all) {
        snprintf(error, size, "CGDisplayCopyAllDisplayModes: no modes");
        return -1;
    }
    // 同一个点数尺寸下系统会摆出**两个**模式：hiDPI 那个（点数 = width，像素 = 2x）和它的低分辨率孪生
    // （点数 = 像素 = width）。只按点数找会撞上孪生（列表里通常排在前面），HiDPI 就这样被挑走了 ——
    // 实测虚拟屏 630x1266 上报出去，系统里 settle 成 630x1266 1x，画面白白丢了 3/4 的分辨率。
    // 所以先按「点数 + 像素」精确找，找不到再退回只按点数（非 HiDPI、系统只给一档的情况）。
    CGDisplayModeRef best = NULL;
    double best_diff = -1;
    for (int pass = 0; pass < 2 && !best; pass++) {
        for (CFIndex i = 0; i < CFArrayGetCount(all); i++) {
            CGDisplayModeRef mode = (CGDisplayModeRef)CFArrayGetValueAtIndex(all, i);
            if (CGDisplayModeGetWidth(mode) != width || CGDisplayModeGetHeight(mode) != height) continue;
            if (pass == 0 &&
                (CGDisplayModeGetPixelWidth(mode) != pixel_width ||
                 CGDisplayModeGetPixelHeight(mode) != pixel_height))
                continue;
            double diff = fabs(CGDisplayModeGetRefreshRate(mode) - hz);
            if (best_diff < 0 || diff < best_diff) {
                best_diff = diff;
                best = mode;
            }
        }
    }
    if (!best) {
        CFRelease(all);
        snprintf(error, size, "no registered %ux%u mode", width, height);
        return -1;
    }
    double picked = CGDisplayModeGetRefreshRate(best);
    CGDisplayConfigRef config;
    CGError code = CGBeginDisplayConfiguration(&config);
    if (!code) code = CGConfigureDisplayWithDisplayMode(config, display, best, NULL);
    if (code) {
        CGCancelDisplayConfiguration(config);
        CFRelease(all);
        snprintf(error, size, "display configuration: %d", code);
        return -1;
    }
    CFRelease(all);
    // 必须 Permanently：ForSession 只挂在本次会话的临时配置上，合成节拍不会跟着走（实测切 90 仍跑旧档）。
    code = CGCompleteDisplayConfiguration(config, kCGConfigurePermanently);
    if (code) {
        snprintf(error, size, "display configuration: %d", code);
        return -1;
    }
    return picked;
}

// 全部可注册档位（与 mac.rs 的 HZ_RATES 对齐，只有 60 / 90 / 120）。系统设置 → 显示器 里这块屏能选到哪几档，就看这里注册了几档。
static const double kAllHz[] = {60.0, 90.0, 120.0};

// 帧缓冲上限（像素），**建屏时一次给足**，往后热切到多大都不必重建（见 ah_vd_set_size）。
//
// 以前这里给的是 `width * scale`（就建屏那一档的大小），后果是：**比建屏大的目标一律被钳回原尺寸**。
// 「建 1920x1080 就只能热切到 1920x1080 以下、建 2560x1440 才能往上切到 3072x1728」那条实测结论，
// 根因就在这里——不是 16:9 有什么特殊，是 maxPixels 把上限钉死在建屏尺寸上了。探针每一轮都用
// 8192x4320 建屏，所以 27/27 任意尺寸都能热切，两者是同一件事的两面。
//
// 给大**不占内存**：WindowServer 按**当前**尺寸分配帧缓冲，实测建 3200x1800 只多 26 MB，热切回
// 1280x720 立刻掉回去，十次大小交替也不涨。所以这里没有省的必要。
//
// 高度取 4320：HiDPI 的像素是点数的两倍，4320 像素对应 2160 点，4K 竖屏也够。
static const uint32_t kMaxPixelsWide = 8192;
static const uint32_t kMaxPixelsHigh = 4320;

// 注册 `count` 个同尺寸模式，把 `hz` 排在第一个（`applySettings` 自己会挑一档，通常是最快的，所以建屏之后
// 还要用 select_mode 拉回 `hz`）。
// 合成节拍跟的是**当前选中的那一档**，不是 modes 的第一个元素（实测建屏首档 60、系统自选 120 时画面就跑
// 120；把模式列表重排成首档 75 也不会让节拍变成 75）。要让 系统设置 → 显示器 里有刷新率选项，靠的是把这几档
// 全注册上；要让某一档真的生效，靠的是 select_mode 的事务（见 ah_vd_set_refresh_rate）。
static BOOL apply_modes(CGVirtualDisplay *virtualDisplay, uint32_t width, uint32_t height,
                        int hidpi, double hz, size_t count) {
    // CGVirtualDisplayMode 的宽高系统是当**点数**使的，不是像素：hiDPI 由 settings.hiDPI 打开，帧缓冲
    // 自动是点数的两倍。以前这里按像素注册（width*2），系统就当成「点数也是 width*2 的一块屏」，点数凭空
    // 翻倍 ——「适应屏幕后字太小」正是这条路；hiDPI 只在这块 mode 小于 descriptor.maxPixels 的一半时才
    // 被接受（实测 maxPixels = 2 * mode 才行），所以 descriptor 那边留的是点数的两倍（见 ah_vd_create）。
    // 实测：这里写 1280x800 + maxPixels 2560x1600 → 点 1280x800、像素 2560x1600（真 HiDPI）；
    // 这里写 1206x2622 + maxPixels 1206x2622 → 点 1206x2622、像素一样（1x，字的笔画只有一个像素）。
    uint32_t pw = width, ph = height;
    CGVirtualDisplayMode *first = [[modeClass() alloc] initWithWidth:pw height:ph refreshRate:hz];
    if (!first) return NO;
    NSMutableArray *modes = [NSMutableArray arrayWithObject:first];
    size_t all = sizeof(kAllHz) / sizeof(kAllHz[0]);
    for (size_t i = 0; i < all && modes.count < count; i++) {
        if (fabs(kAllHz[i] - hz) < 0.01) continue;
        CGVirtualDisplayMode *mode = [[modeClass() alloc] initWithWidth:pw height:ph refreshRate:kAllHz[i]];
        if (mode) [modes addObject:mode];
    }
    CGVirtualDisplaySettings *settings = [[settingsClass() alloc] init];
    settings.modes = modes;
    settings.hiDPI = hidpi ? 1 : 0;
    return [virtualDisplay applySettings:settings];
}

int ah_vd_supported(void) {
    Class d = descriptorClass(), m = modeClass(), s = settingsClass(), v = displayClass();
    return d && m && s && v &&
           [d instancesRespondToSelector:@selector(setQueue:)] &&
           [d instancesRespondToSelector:@selector(setMaxPixelsWide:)] &&
           [d instancesRespondToSelector:@selector(setMaxPixelsHigh:)] &&
           [d instancesRespondToSelector:@selector(setSizeInMillimeters:)] &&
           [m instancesRespondToSelector:@selector(initWithWidth:height:refreshRate:)] &&
           [s instancesRespondToSelector:@selector(setModes:)] &&
           [s instancesRespondToSelector:@selector(setHiDPI:)] &&
           [v instancesRespondToSelector:@selector(initWithDescriptor:)] &&
           [v instancesRespondToSelector:@selector(applySettings:)] &&
           [v instancesRespondToSelector:@selector(displayID)];
}

// `width` x `height`: points when `hidpi` (the frame buffer is twice as large), pixels otherwise. Every rate in
// kAllHz is registered (with `hz` first, see apply_modes) so 系统设置 → 显示器 里能挑刷新率;
// ah_vd_set_refresh_rate re-applies them later without rebuilding the display.
// Returns the display (retained: it exists until ah_vd_destroy) and its CGDirectDisplayID in `display`.
void *ah_vd_create(uint32_t width, uint32_t height, int hidpi, double hz,
                   double mm_w, double mm_h, uint32_t vendor, uint32_t product, uint32_t serial,
                   const char *name, uint32_t *display, char *error, size_t size) {
    @autoreleasepool {
        *display = kCGNullDirectDisplay;
        if (!ah_vd_supported()) return failure(error, size, @"this macOS has no usable CGVirtualDisplay");
        @try {
            static dispatch_queue_t queue;
            static dispatch_once_t once;
            dispatch_once(&once, ^{
                queue = dispatch_queue_create("app.airhand.virtual-display", DISPATCH_QUEUE_SERIAL);
            });
            uint32_t scale = hidpi ? 2 : 1;
            CGVirtualDisplayDescriptor *descriptor = [[descriptorClass() alloc] init];
            descriptor.queue = queue;
            if ([descriptor respondsToSelector:@selector(setName:)]) descriptor.name = @(name);
            descriptor.maxPixelsWide = kMaxPixelsWide;
            descriptor.maxPixelsHigh = kMaxPixelsHigh;
            // The physical size decides how large things look (the default "looks like" size)
            descriptor.sizeInMillimeters = CGSizeMake(mm_w, mm_h);
            // Fixed identity: macOS remembers the arrangement and the windows' places per display
            if ([descriptor respondsToSelector:@selector(setVendorID:)]) descriptor.vendorID = vendor;
            if ([descriptor respondsToSelector:@selector(setProductID:)]) descriptor.productID = product;
            if ([descriptor respondsToSelector:@selector(setSerialNum:)]) descriptor.serialNum = serial;

            CGVirtualDisplay *virtualDisplay = [[displayClass() alloc] initWithDescriptor:descriptor];
            if (!virtualDisplay) return failure(error, size, @"CGVirtualDisplay refused the descriptor");
            if (!apply_modes(virtualDisplay, width, height, hidpi, hz,
                             sizeof(kAllHz) / sizeof(kAllHz[0])))
                return failure(error, size, @"CGVirtualDisplay refused the settings");
            *display = virtualDisplay.displayID;
            // applySettings picks a mode itself (usually the fastest one registered): put it back on the
            // one we asked for. Failing here is not fatal: the display exists, just possibly at another rate.
            char ignored[128];
            select_mode(*display, width, height, width * scale, height * scale, hz, ignored,
                        sizeof ignored);
            return (__bridge_retained void *)virtualDisplay;
        } @catch (NSException *e) {
            return failure(error, size, [NSString stringWithFormat:@"CGVirtualDisplay: %@", e.reason]);
        }
    }
}

// Switch a display made by ah_vd_create to another refresh rate. The display itself is kept (same
// CGDirectDisplayID, so the arrangement and the windows' places stay), and this takes effect at once.
//
// 只走显示器配置事务（CGBeginDisplayConfiguration → CGConfigureDisplayWithDisplayMode →
// CGCompleteDisplayConfiguration），**不再**热重 `applySettings`：建屏时已经注册了 kAllHz 全部档位，换档只需
// 选中其中一档。热重 apply 会让合成节拍死在某个值上（实测 120 档建屏后再 apply 首档 75，画面反而跑 120，
// 之后系统设置里再挑任何档都不动），而事务换档实测精确跟随：60 → 60.0 fps、75 → 75.0 fps、90 → 91.4 fps。
// 顺带：用户在 系统设置 → 显示器 里自己挑档走的也是同一条事务，所以那条路也照样生效，Airhand 不去覆盖它。
// ---------------------------------------------------------------------------------------------
// 热切节流：这里是所有换档/换尺寸路径的**最后一道闸**。
//
// 显示器配置事务（CGBeginDisplayConfiguration → … → CGCompleteDisplayConfiguration）是**同步**的，
// 但 WindowServer 那边要被重新提交、影响到的还有合成器、捕捉链、每个窗口的图层树。一次没走完又来
// 一次，请求就排在 WindowServer 的队列里；零等待连发几十次会把这条队列堵死，整个图形栈毫无响应
// （实测：不看间隔连切 30 次，整机卡死，只能硬重启）。
//
// 上层（`mod.rs` 的 `SIZE_SETTLE` = 800 ms）本来就跟不上这么快的节奏，但那是**业务层**的节流，
// 探针、测试程序、将来的新调用方都可能直接打到这里。所以底层自己再兜一道，代价可以忽略：
//
//   * 同时只允许一次在飞（`s_switching`）：上一次还没走完，后来的要先等它；
//   * 两次之间至少隔 `SWITCH_GAP_US`：把总速率限死在 2 次/秒，不管上游多急；
//   * 等也**有界**（`SWITCH_WAIT_US`）：等不到就这一次不切，绝不无限排队——排队正是要避免的东西。
//
// 为什么是「有界等待」而不是「直接丢弃」：上层（`mac.rs` 的 `follow_hz`）拿到 -1 会认为这一档
// 已经切上去了、记下 `self.hz = hz` 从此不再重试（那里刻意避免每轮刷屏），所以直接丢弃会让屏
// 永久停在旧尺寸，比连发卡死更难查。间隔只有 500 ms，等的上限给到 800 ms，正常情况下必然等到。
//
// 被挡下来只是这一次不生效（返回 -1 + 原因，屏保持原尺寸），不会留下中间状态。
static atomic_bool s_switching = false;
static _Atomic uint64_t s_last_switch_us = 0;
static const uint64_t SWITCH_GAP_US = 500 * 1000;   // 两次热切的最小间隔：500 ms
static const uint64_t SWITCH_WAIT_US = 800 * 1000;  // 抢闸门最多等这么久

static uint64_t now_us(void) {
    return (uint64_t)(clock_gettime_nsec_np(CLOCK_MONOTONIC) / 1000);
}

// 拿到"可以切了"的许可：0 = 继续，-1 = 等超时了、这次别切（原因写进 error）
static int switch_gate_open(char *error, size_t size) {
    uint64_t deadline = now_us() + SWITCH_WAIT_US;
    for (;;) {
        bool expected = false;
        if (atomic_compare_exchange_strong(&s_switching, &expected, true)) {
            uint64_t last = atomic_load(&s_last_switch_us);
            if (!last || now_us() - last >= SWITCH_GAP_US) return 0;
            // 间隔还没够：放开闸门，等够 500 ms 再来抢（别占着不放）
            atomic_store(&s_switching, false);
        }
        if (now_us() >= deadline) {
            snprintf(error, size, "switch gate busy after %llu ms; dropped this one",
                     (unsigned long long)(SWITCH_WAIT_US / 1000));
            return -1;
        }
        usleep(10 * 1000);  // 10 ms 一轮：既不至于空转烧 CPU，也不会把间隔拖过头
    }
}

static void switch_gate_close(void) {
    atomic_store(&s_last_switch_us, now_us());
    atomic_store(&s_switching, false);
}

// Returns the refresh rate now in use, or -1 (reason in `error`).
double ah_vd_set_refresh_rate(void *display, uint32_t width, uint32_t height, int hidpi, double hz,
                             char *error, size_t size) {
    @autoreleasepool {
        if (!display) {
            snprintf(error, size, "no display");
            return -1;
        }
        (void)hidpi;  // 档位在建屏时就按这个 hiDPI 注册好了，换档不改它
        if (switch_gate_open(error, size)) return -1;
        CGVirtualDisplay *virtualDisplay = (__bridge CGVirtualDisplay *)display;
        // 换档也要认准 HiDPI 那一档：同一个点数下还有它的低分辨率孪生（见 select_mode）
        uint32_t scale = hidpi ? 2 : 1;
        char ignored[128];
        double picked = select_mode(virtualDisplay.displayID, width, height, width * scale,
                                    height * scale, hz, ignored, sizeof ignored);
        if (picked < 0.0) {
            snprintf(error, size, "%s", ignored);
        }
        // 只有一个出口：失败也放闸，否则一次失败就永久锁死（比连发卡死更难查）
        switch_gate_close();
        return picked;
    }
}

// 把 ah_vd_create 建出来的屏换成另一个尺寸（`width`/`height` 是点数，`hidpi` 决定帧缓冲是不是两倍）。
// 和 ah_vd_set_refresh_rate 一样屏本身留着：displayID 不变，窗口的位置和排列都不用动，画面也不会断一下。
//
// 为什么不能用 ah_vd_set_refresh_rate 换尺寸：那条走 select_mode，找的是**已经注册过**的 mode，
// 而建屏时只注册了建屏那一档尺寸（见 apply_modes）。换个尺寸根本没有对应的 mode，会直接报
// `no registered WxH mode`。所以换尺寸必须重新 applySettings，把新尺寸的那组档位注册进去。
//
// 两句都做完才算切好：
//   1. applySettings 注册新尺寸的 modes。它只更新注册表、**不会**改当前选中的模式，但实测应用之后
//      系统会自己选中新注册的那一档（1513x985、1281x801、1280x800 热切成功、displayID 不变、屏不消失）；
//   2. 再用 select_mode 把刷新率拉回 `hz`（同尺寸下的其它档位）。这步失败不算失败——尺寸已经过去了，
//      只是刷新率可能不是要的那个，照实把它报回去让上层知道。
//
// 返回现在实际用上的刷新率（< 0 表示没切成，原因在 error）。和换档共用同一道闸（见 switch_gate_open）。
double ah_vd_set_size(void *display, uint32_t width, uint32_t height, int hidpi, double hz,
                      char *error, size_t size) {
    @autoreleasepool {
        if (!display) {
            snprintf(error, size, "no display");
            return -1;
        }
        if (switch_gate_open(error, size)) return -1;
        CGVirtualDisplay *virtualDisplay = (__bridge CGVirtualDisplay *)display;
        double picked = -1.0;
        if (!apply_modes(virtualDisplay, width, height, hidpi, hz,
                         sizeof(kAllHz) / sizeof(kAllHz[0]))) {
            snprintf(error, size, "CGVirtualDisplay refused the settings for %ux%u", width, height);
        } else {
            uint32_t scale = hidpi ? 2 : 1;
            char ignored[128];
            picked = select_mode(virtualDisplay.displayID, width, height, width * scale,
                                 height * scale, hz, ignored, sizeof ignored);
            // 选档没成功也还有救：尺寸已经按新 modes 生效了，只是刷新率不确定，按申请的报回去
            if (picked < 0.0) picked = hz;
        }
        // 只有一个出口：失败也放闸，否则一次失败就永久锁死
        switch_gate_close();
        return picked;
    }
}

// The display goes away once nothing holds it.
//
// 试过更彻底的做法，系统不接受：先 CGBeginDisplayConfiguration 再 CGConfigureDisplayWithDisplayMode(config, id, NULL, NULL)
// 想走一次"把这块屏撤下来"的配置事务，实测返回 kCGErrorRangeCheck(1001)，非事务的 CGDisplaySetDisplayMode(id, NULL)
// 返回 kCGErrorFailure(1000)——虚拟显示器不给做禁用事务。所以这里只放掉对象，靠 WindowServer 自己收。
//
// 会留下残留屏的是"进程被 SIGTERM 直接杀掉"这条路（RunEvent::Exit 不跑、管理线程来不及 drop），只能用注销或重启清；
// 正常退出走 `shutdown` → 管理线程 drop → 这里，不会留
void ah_vd_destroy(void *display) {
    @autoreleasepool {
        (void)CFBridgingRelease(display);
    }
}

// The current mode of `display`: its size in points and in pixels (`out`: width, height, pixel width, pixel height).
// Returns 0 if it can't be read. The process that created a virtual display can't read (or set) its mode, other
// processes can (see mac.rs).
int ah_vd_mode(uint32_t display, uint32_t out[4]) {
    CGDisplayModeRef mode = CGDisplayCopyDisplayMode(display);
    if (!mode) return 0;
    out[0] = (uint32_t)CGDisplayModeGetWidth(mode);
    out[1] = (uint32_t)CGDisplayModeGetHeight(mode);
    out[2] = (uint32_t)CGDisplayModeGetPixelWidth(mode);
    out[3] = (uint32_t)CGDisplayModeGetPixelHeight(mode);
    CGDisplayModeRelease(mode);
    return 1;
}

// How long a detour mode stays before switching to the wanted one (see ah_vd_set_mode; 50 ms was enough in testing)
static const useconds_t DETOUR_WAIT_US = 100000;

// Switch `display` to `mode`, remembered by macOS or for this login session only (`option`). Returns a CGError.
static CGError configure_mode(uint32_t display, CGDisplayModeRef mode, CGConfigureOption option) {
    CGDisplayConfigRef config;
    CGError error = CGBeginDisplayConfiguration(&config);
    if (error) return error;
    error = CGConfigureDisplayWithDisplayMode(config, display, mode, NULL);
    if (error) {
        CGCancelDisplayConfiguration(config);
        return error;
    }
    return CGCompleteDisplayConfiguration(config, option);
}

// `mode` is `width` x `height` points
static int has_points(CGDisplayModeRef mode, uint32_t width, uint32_t height) {
    return CGDisplayModeGetWidth(mode) == width && CGDisplayModeGetHeight(mode) == height;
}

// `mode` is `width` x `height` points and `pixel_width` x `pixel_height` pixels
static int is_mode(CGDisplayModeRef mode, uint32_t width, uint32_t height, uint32_t pixel_width,
                   uint32_t pixel_height) {
    return has_points(mode, width, height) && CGDisplayModeGetPixelWidth(mode) == pixel_width &&
           CGDisplayModeGetPixelHeight(mode) == pixel_height;
}

// Switch `display` to its mode of `width` x `height` points and `pixel_width` x `pixel_height` pixels (the low
// resolution twins of HiDPI modes included), remembered by macOS: the next time this display is in the same set of
// displays, macOS picks this mode again. Returns a CGError, kCGErrorIllegalArgument if there's no such mode.
//
// WindowServer may skip the switch. Issue #40 (macOS 15.6): the virtual display, taken out of the mirror set when the
// lid closed, was put in its mode 0 (800x520 1x; the mode remembered for leaving the mirror set was an invalid 1x1),
// while WindowServer still had the wanted mode down as the current one, so switching to it was "desired mode change
// 9 -> 9", "No change between prior and requested configuration". So if the display isn't in the wanted mode
// afterwards, it goes through another mode first (for this login session only), then to the wanted one: one of the
// same size in points (the 1x twin of a HiDPI mode or the other way round: windows stay where they are; this is what
// fixed it on that Mac), or else the mode it's actually in (nothing changes on the screen). Never a mode of another
// size: macOS would squeeze the windows into it and leave them like that.
int ah_vd_set_mode(uint32_t display, uint32_t width, uint32_t height, uint32_t pixel_width, uint32_t pixel_height) {
    @autoreleasepool {
        NSDictionary *options = @{(__bridge NSString *)kCGDisplayShowDuplicateLowResolutionModes : @YES};
        CFArrayRef modes = CGDisplayCopyAllDisplayModes(display, (__bridge CFDictionaryRef)options);
        if (!modes) return kCGErrorIllegalArgument;
        CGDisplayModeRef wanted = NULL, twin = NULL;
        for (CFIndex i = 0; i < CFArrayGetCount(modes); i++) {
            CGDisplayModeRef mode = (CGDisplayModeRef)CFArrayGetValueAtIndex(modes, i);
            if (!CGDisplayModeIsUsableForDesktopGUI(mode)) continue;
            if (is_mode(mode, width, height, pixel_width, pixel_height)) {
                if (!wanted) wanted = mode;
            } else if (!twin && has_points(mode, width, height)) {
                twin = mode;
            }
        }
        CGError error = kCGErrorIllegalArgument;
        if (wanted) {
            error = configure_mode(display, wanted, kCGConfigurePermanently);
            CGDisplayModeRef now = error ? NULL : CGDisplayCopyDisplayMode(display);
            if (now && !is_mode(now, width, height, pixel_width, pixel_height)) {
                error = configure_mode(display, twin ? twin : now, kCGConfigureForSession);
                if (!error) {
                    usleep(DETOUR_WAIT_US);
                    error = configure_mode(display, wanted, kCGConfigurePermanently);
                }
            }
            if (now) CGDisplayModeRelease(now);
        }
        CFRelease(modes);
        return error;
    }
}

// Put `display` into the mirror set of `of` (0: take it out of any mirror set), for this login session only.
// Returns a CGError.
int ah_vd_mirror(uint32_t display, uint32_t of) {
    CGDisplayConfigRef config;
    CGError error = CGBeginDisplayConfiguration(&config);
    if (error) return error;
    error = CGConfigureDisplayMirrorOfDisplay(config, display, of);
    if (error) {
        CGCancelDisplayConfiguration(config);
        return error;
    }
    return CGCompleteDisplayConfiguration(config, kCGConfigureForSession);
}
