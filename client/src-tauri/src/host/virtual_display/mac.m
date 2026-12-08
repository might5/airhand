// macOS virtual display for filling in when the Mac has no usable display (lid closed, no monitor).
// CoreGraphics has private CGVirtualDisplay* classes (what Sidecar and AirPlay displays are built on; DeskPad,
// BetterDisplay and Chromium's tests use them too). They have no public header, so everything is looked up at run
// time and checked before use: if a macOS release changes them we report an error instead of crashing.
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#include <math.h>
#include <stdio.h>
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

// 全部可注册档位（与 mac.rs 的 HZ_RATES 对齐）。系统设置 → 显示器 里这块屏能选到哪几档，就看这里注册了几档。
static const double kAllHz[] = {50.0, 60.0, 75.0, 90.0, 120.0};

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
            descriptor.maxPixelsWide = width * scale;
            descriptor.maxPixelsHigh = height * scale;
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
// Returns the refresh rate now in use, or -1 (reason in `error`).
double ah_vd_set_refresh_rate(void *display, uint32_t width, uint32_t height, int hidpi, double hz,
                             char *error, size_t size) {
    @autoreleasepool {
        if (!display) {
            snprintf(error, size, "no display");
            return -1;
        }
        (void)hidpi;  // 档位在建屏时就按这个 hiDPI 注册好了，换档不改它
        CGVirtualDisplay *virtualDisplay = (__bridge CGVirtualDisplay *)display;
        // 换档也要认准 HiDPI 那一档：同一个点数下还有它的低分辨率孪生（见 select_mode）
        uint32_t scale = hidpi ? 2 : 1;
        char ignored[128];
        double picked = select_mode(virtualDisplay.displayID, width, height, width * scale,
                                    height * scale, hz, ignored, sizeof ignored);
        if (picked < 0.0) {
            snprintf(error, size, "%s", ignored);
            return -1;
        }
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
