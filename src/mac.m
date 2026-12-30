#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>

static void *copyBytes(NSData *data, size_t *length) {
    if (!data.length) return NULL;
    void *p=malloc(data.length);
    if(p){ memcpy(p,data.bytes,data.length); *length=data.length; }
    return p;
}
bool allowed(void){ return CGPreflightScreenCaptureAccess(); }
bool permit(void){ return allowed() || CGRequestScreenCaptureAccess(); }

// Tauri reports physical coordinates. Look up the corresponding NSScreen first.
uint32_t displayFor(int x,int y) {
    for (NSScreen *s in NSScreen.screens) {
        CGDirectDisplayID uid=[s.deviceDescription[@"NSScreenNumber"] unsignedIntValue];
        CGRect r=CGDisplayBounds(uid);
        double scale=s.backingScaleFactor;
        if (fabs(r.origin.x*scale-x)<1 && fabs(r.origin.y*scale-y)<1) return uid;
    }
    return 0;
}
void *capture(uint32_t display, const int32_t *region, size_t *length) {
    // Copy before scheduling: callbacks may outlive the caller on timeout.
    CGRect area = region ? CGRectMake(region[0], region[1], region[2], region[3]) : CGRectZero;
 @autoreleasepool {
    if (!allowed() || !display) return NULL;
    if (@available(macOS 14.0,*)) {
        dispatch_semaphore_t done=dispatch_semaphore_create(0);
        __block NSData *data=nil;
        [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES completionHandler:^(SCShareableContent *content,NSError *__unused error){
            for (SCDisplay *d in content.displays) {
                if (d.displayID!=display) continue;
                SCContentFilter *filter=[[SCContentFilter alloc] initWithDisplay:d excludingWindows:@[]];
                SCStreamConfiguration *cfg=[SCStreamConfiguration new];
                cfg.width=round(d.width*filter.pointPixelScale);
                cfg.height=round(d.height*filter.pointPixelScale);
                if (!CGRectIsEmpty(area)) {
                    CGFloat scale = filter.pointPixelScale;
                    cfg.sourceRect = CGRectMake(area.origin.x / scale, area.origin.y / scale,
                                                area.size.width / scale, area.size.height / scale);
                    cfg.width = area.size.width;
                    cfg.height = area.size.height;
                }
                cfg.showsCursor=NO;
                [SCScreenshotManager captureImageWithFilter:filter configuration:cfg completionHandler:^(CGImageRef image,NSError *__unused error){
                    if(image) {
                        NSBitmapImageRep *rep=[[NSBitmapImageRep alloc] initWithCGImage:image];
                        data=[rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
                    }
                    dispatch_semaphore_signal(done);
                }];
                return;
            }
            dispatch_semaphore_signal(done);
        }];
        if(dispatch_semaphore_wait(done,dispatch_time(DISPATCH_TIME_NOW,5*NSEC_PER_SEC)))return NULL;
        return copyBytes(data,length);
    }
    return NULL;
 }
}
typedef void (*ChooseCallback)(void *ctx, const char *path);

static void activateAppForShot(void);
static void focusShotWindow(NSWindow *window);

@interface ZYSaveSession : NSObject
@property (nonatomic, strong) NSSavePanel *panel;
@property (nonatomic, weak) NSWindow *parent;
@property (nonatomic, strong) id closeObserver;
@property (nonatomic, assign) ChooseCallback callback;
@property (nonatomic, assign) void *ctx;
@property (nonatomic, assign) BOOL finished;
@property (nonatomic, assign) BOOL isShot;
@end

static NSMutableSet<ZYSaveSession *> *gSaveSessions = nil;

@implementation ZYSaveSession
- (BOOL)finishWithPath:(const char *)path {
    if (self.finished) return NO;
    self.finished = YES;
    if (self.closeObserver) {
        [NSNotificationCenter.defaultCenter removeObserver:self.closeObserver];
        self.closeObserver = nil;
    }
    ChooseCallback cb = self.callback;
    void *ctx = self.ctx;
    self.callback = NULL;
    self.ctx = NULL;
    self.panel = nil;
    [gSaveSessions removeObject:self];
    if (cb) {
        cb(ctx, path);
    }
    return YES;
}

- (void)cancel {
    NSSavePanel *p = self.panel;
    [self finishWithPath:NULL];
    if (p) {
        [p cancel:nil];
    }
}

- (void)dealloc {
    if (!self.finished) {
        ChooseCallback cb = self.callback;
        void *ctx = self.ctx;
        self.callback = NULL;
        self.ctx = NULL;
        if (cb) {
            cb(ctx, NULL);
        }
    }
}
@end

void dismissSavePanels(bool shotsOnly) {
    void (^apply)(void) = ^{
        if (!gSaveSessions.count) return;
        for (ZYSaveSession *session in gSaveSessions.allObjects) {
            if (!shotsOnly || session.isShot) {
                [session cancel];
            }
        }
    };
    if (NSThread.isMainThread) apply(); else dispatch_async(dispatch_get_main_queue(), apply);
}

void chooseAsync(const char *name, void *parentRaw, bool isShot, ChooseCallback callback, void *ctx) {
    if (!callback) return;
    NSString *fileName = name ? [NSString stringWithUTF8String:name] : @"";
    if (!fileName) fileName = @"";
    // Bridge parent synchronously when already on main thread so ARC tracks its lifetime safely.
    __weak NSWindow *capturedWeakParent = (NSThread.isMainThread && parentRaw)
        ? (__bridge NSWindow *)parentRaw
        : nil;
    void *fallbackRaw = NSThread.isMainThread ? NULL : parentRaw;

    dispatch_async(dispatch_get_main_queue(), ^{
        @autoreleasepool {
            if (!gSaveSessions) {
                gSaveSessions = [NSMutableSet new];
            }
            NSWindow *parent = capturedWeakParent ?: (fallbackRaw ? (__bridge NSWindow *)fallbackRaw : nil);
            if (parent && !parent.isVisible) {
                callback(ctx, NULL);
                return;
            }
            if (parent) {
                for (ZYSaveSession *existing in gSaveSessions) {
                    if (existing.parent == parent) {
                        if (existing.panel) {
                            activateAppForShot();
                            [existing.panel makeKeyAndOrderFront:nil];
                        }
                        callback(ctx, NULL);
                        return;
                    }
                }
            }

            NSSavePanel *panel = [NSSavePanel savePanel];
            panel.nameFieldStringValue = fileName;
            panel.canCreateDirectories = YES;
            panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;

            ZYSaveSession *session = [ZYSaveSession new];
            session.panel = panel;
            session.parent = parent;
            session.callback = callback;
            session.ctx = ctx;
            session.isShot = isShot ? YES : NO;
            [gSaveSessions addObject:session];

            __weak ZYSaveSession *weakSession = session;
            __weak NSWindow *weakParent = parent;

            if (parent) {
                session.closeObserver = [NSNotificationCenter.defaultCenter
                    addObserverForName:NSWindowWillCloseNotification
                                object:parent
                                 queue:NSOperationQueue.mainQueue
                            usingBlock:^(NSNotification *__unused n) {
                    ZYSaveSession *s = weakSession;
                    if (s) [s cancel];
                }];
            }

            void (^onComplete)(NSModalResponse) = ^(NSModalResponse result) {
                ZYSaveSession *s = weakSession;
                const char *path = NULL;
                if (result == NSModalResponseOK && panel.URL.isFileURL) {
                    path = panel.URL.fileSystemRepresentation;
                }
                BOOL didFinish = s ? [s finishWithPath:path] : NO;
                if (didFinish && isShot) {
                    dispatch_async(dispatch_get_main_queue(), ^{
                        NSWindow *w = weakParent;
                        if (w && w.isVisible) {
                            focusShotWindow(w);
                        }
                    });
                }
            };

            activateAppForShot();

            BOOL useSheet = isShot && parent
                && !parent.attachedSheet
                && NSWidth(parent.frame) >= 420.0
                && NSHeight(parent.frame) >= 260.0;

            if (useSheet) {
                [parent makeKeyAndOrderFront:nil];
                [panel beginSheetModalForWindow:parent completionHandler:onComplete];
            } else {
                NSWindowLevel targetLevel = NSModalPanelWindowLevel;
                if (parent && parent.level >= targetLevel) {
                    targetLevel = parent.level + 1;
                }
                panel.level = targetLevel;
                [panel beginWithCompletionHandler:onComplete];
                [panel makeKeyAndOrderFront:nil];
            }
        }
    });
}

void setOverlay(void *raw, uint32_t display, int x,int y,int w,int h,bool pin){
    NSWindow *window=(__bridge NSWindow *)raw;
    void (^apply)(void)=^{
        for (NSScreen *s in NSScreen.screens){
            uint32_t uid=[s.deviceDescription[@"NSScreenNumber"] unsignedIntValue];
            if(uid!=display) continue;
            CGFloat k=s.backingScaleFactor;
            CGRect b=CGDisplayBounds(uid);
            CGFloat dx=x/k-b.origin.x,dy=y/k-b.origin.y;
            window.level=pin ? NSFloatingWindowLevel : NSStatusWindowLevel+1;
            window.collectionBehavior=NSWindowCollectionBehaviorCanJoinAllSpaces|NSWindowCollectionBehaviorFullScreenAuxiliary;
            [window setFrame:NSMakeRect(s.frame.origin.x+dx,NSMaxY(s.frame)-dy-h/k,w/k,h/k) display:YES];
            break;
        }
    };
    if(NSThread.isMainThread)apply();else dispatch_sync(dispatch_get_main_queue(),apply);
}

void resizePin(void *raw, double width, double height, double anchorX, double anchorY) {
    NSWindow *window = (__bridge NSWindow *)raw;
    void (^apply)(void) = ^{
        NSRect frame = window.frame;
        CGFloat newW = fmax(1.0, round(width));
        CGFloat newH = fmax(1.0, round(height));
        CGFloat ax = fmin(fmax(anchorX, 0.0), 1.0);
        CGFloat ay = fmin(fmax(anchorY, 0.0), 1.0);
        CGFloat anchorScreenX = frame.origin.x + frame.size.width * ax;
        CGFloat anchorScreenY = NSMaxY(frame) - frame.size.height * ay;
        CGFloat newX = round(anchorScreenX - newW * ax);
        CGFloat newY = round(anchorScreenY - newH * (1.0 - ay));
        [window setFrame:NSMakeRect(newX, newY, newW, newH) display:YES];
    };
    if (NSThread.isMainThread) apply(); else dispatch_sync(dispatch_get_main_queue(), apply);
}

// AppKit screen coordinates are in points even across displays with different scales.
void showPinPanel(void *parent, void *panel, double right, double top, double bottom, double width, double height, bool outside) {
    NSWindow *pin = (__bridge NSWindow *)parent;
    NSWindow *bar = (__bridge NSWindow *)panel;
    void (^apply)(void) = ^{
        if (!pin.isVisible) return;
        NSPoint end = NSMakePoint(NSMinX(pin.frame) + right, NSMaxY(pin.frame) - bottom);
        NSScreen *screen = pin.screen ?: NSScreen.mainScreen;
        for (NSScreen *candidate in NSScreen.screens) {
            if (NSPointInRect(end, candidate.frame)) {
                screen = candidate;
                break;
            }
        }
        NSRect area = screen.visibleFrame;
        NSSize size = NSMakeSize(fmin(width, NSWidth(area)), fmin(height, NSHeight(area)));
        CGFloat x = end.x - size.width;
        CGFloat y = end.y - 6 - size.height;
        if (y < NSMinY(area)) {
            y = NSMaxY(pin.frame) - top + 6;
            if (outside && y + size.height > NSMaxY(area)) {
                [bar orderOut:nil];
                return;
            }
        }
        x = fmax(NSMinX(area), fmin(x, NSMaxX(area) - size.width));
        y = fmax(NSMinY(area), fmin(y, NSMaxY(area) - size.height));
        bar.animationBehavior = NSWindowAnimationBehaviorNone;
        bar.opaque = NO;
        bar.backgroundColor = NSColor.clearColor;
        bar.contentView.wantsLayer = YES;
        bar.contentView.layer.cornerRadius = 9;
        bar.contentView.layer.masksToBounds = YES;
        [bar setFrame:NSMakeRect(round(x), round(y), size.width, size.height) display:YES];
        if (bar.parentWindow != pin) [pin addChildWindow:bar ordered:NSWindowAbove];
        [bar orderFrontRegardless];
    };
    if (NSThread.isMainThread) apply(); else dispatch_sync(dispatch_get_main_queue(), apply);
}

static BOOL gDraggingPin = NO;

void startPinDrag(void *raw, double offsetX, double offsetY) {
    NSWindow *window = (__bridge NSWindow *)raw;
    void (^run)(void) = ^{
        if (gDraggingPin || !window.isVisible || ([NSEvent pressedMouseButtons] & 1) == 0) return;
        gDraggingPin = YES;
        NSRect initFrame = window.frame;
        CGFloat ox = fmin(fmax(offsetX, 0.0), initFrame.size.width);
        CGFloat oy = fmin(fmax(offsetY, 0.0), initFrame.size.height);
        NSPoint firstMouse = NSEvent.mouseLocation;
        CGFloat estX = firstMouse.x - ox;
        CGFloat estY = firstMouse.y + oy - initFrame.size.height;
        if (hypot(estX - initFrame.origin.x, estY - initFrame.origin.y) < 2.0) {
            ox = firstMouse.x - initFrame.origin.x;
            oy = NSMaxY(initFrame) - firstMouse.y;
        }
        void (^moveToMouse)(void) = ^{
            NSPoint m = NSEvent.mouseLocation;
            NSSize sz = window.frame.size;
            [window setFrameOrigin:NSMakePoint(round(m.x - ox), round(m.y + oy - sz.height))];
        };
        [NSCursor.closedHandCursor push];
        @try {
            moveToMouse();
            NSEventMask mask = NSEventMaskLeftMouseDragged | NSEventMaskLeftMouseUp;
            while (window.isVisible && ([NSEvent pressedMouseButtons] & 1) != 0) {
                NSEvent *ev = [NSApp nextEventMatchingMask:mask
                                                 untilDate:[NSDate dateWithTimeIntervalSinceNow:0.008]
                                                    inMode:NSEventTrackingRunLoopMode
                                                   dequeue:YES];
                if (ev && ev.type == NSEventTypeLeftMouseUp) {
                    moveToMouse();
                    [NSApp sendEvent:ev];
                    break;
                }
                moveToMouse();
            }
        } @finally {
            [NSCursor pop];
            gDraggingPin = NO;
        }
    };
    dispatch_async(dispatch_get_main_queue(), run);
}

// AppKit also posts screen-parameter notifications while the capture geometry
// stays unchanged. Ignore those without suppressing real display changes.
static NSDictionary *captureLayout(void) {
    NSMutableDictionary *layout = [NSMutableDictionary dictionary];
    for (NSScreen *screen in NSScreen.screens) {
        NSNumber *number = screen.deviceDescription[@"NSScreenNumber"];
        if (!number) continue;
        CGDirectDisplayID display = number.unsignedIntValue;
        layout[number] = @[[NSValue valueWithRect:CGDisplayBounds(display)],
                           @(screen.backingScaleFactor), @(CGDisplayRotation(display)),
                           @(CGDisplayPixelsWide(display)), @(CGDisplayPixelsHigh(display))];
    }
    return [layout copy];
}

void watchSession(void (*notify)(int)){
    NSNotificationCenter *center=NSWorkspace.sharedWorkspace.notificationCenter;
    for(NSString *name in @[NSWorkspaceWillSleepNotification,NSWorkspaceScreensDidSleepNotification,NSWorkspaceSessionDidResignActiveNotification]){
        [center addObserverForName:name object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *__unused n){
            dismissSavePanels(false);
            notify(0);
        }];
    }
    [NSDistributedNotificationCenter.defaultCenter addObserverForName:@"com.apple.screenIsLocked" object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *__unused n){
        dismissSavePanels(false);
        notify(0);
    }];
    __block NSDictionary *previous = captureLayout();
    [NSNotificationCenter.defaultCenter addObserverForName:NSApplicationDidChangeScreenParametersNotification
        object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *__unused n) {
            NSDictionary *current = captureLayout();
            if (current.count && [current isEqualToDictionary:previous]) return;
            previous = current;
            notify(1);
        }];
}

typedef void (*ShotEscHandler)(void);

static NSHashTable<NSWindow *> *gShotWindows = nil;
static __weak NSWindow *gPreferredShotWindow = nil;
static id gShotEscMonitor = nil;
static ShotEscHandler gShotEscHandler = NULL;
static BOOL gHandlingShotEsc = NO;

static void activateAppForShot(void) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    [NSApplication.sharedApplication activateIgnoringOtherApps:YES];
#pragma clang diagnostic pop
}

static NSView *findWebViewInView(NSView *view) {
    if (!view) return nil;
    Class wkClass = NSClassFromString(@"WKWebView");
    if (wkClass && [view isKindOfClass:wkClass]) {
        return view;
    }
    for (NSView *sub in view.subviews) {
        NSView *found = findWebViewInView(sub);
        if (found) return found;
    }
    return nil;
}

static BOOL isResponderInsideWebView(NSWindow *window, NSView *webView) {
    if (!window || !webView) return NO;
    NSResponder *fr = window.firstResponder;
    if (fr == webView) return YES;
    if ([fr isKindOfClass:[NSView class]]) {
        return [(NSView *)fr isDescendantOf:webView];
    }
    return NO;
}

static void ensureShotWebViewFirstResponder(NSWindow *window) {
    if (!window) return;
    NSView *webView = findWebViewInView(window.contentView);
    if (webView && !isResponderInsideWebView(window, webView)) {
        [window makeFirstResponder:webView];
    }
}

static void focusShotWindow(NSWindow *window) {
    if (!window) return;
    activateAppForShot();
    [window makeKeyAndOrderFront:nil];
    ensureShotWebViewFirstResponder(window);
}

static void registerShotWindow(NSWindow *window) {
    if (!window) return;
    if (!gShotWindows) {
        gShotWindows = [NSHashTable weakObjectsHashTable];
    }
    [gShotWindows addObject:window];
}

static BOOL isActiveShotWindow(NSWindow *window) {
    return window && window.isVisible && window.alphaValue > 0.0 && [gShotWindows containsObject:window];
}

static BOOL hasActiveShotWindow(void) {
    if (!gShotWindows) return NO;
    for (NSWindow *w in gShotWindows.allObjects) {
        if (isActiveShotWindow(w)) return YES;
    }
    return NO;
}

static BOOL hasKeyShotWindow(void) {
    return isActiveShotWindow(NSApp.keyWindow);
}

static NSWindow *preferredActiveShotWindow(void) {
    NSWindow *kw = NSApp.keyWindow;
    if (isActiveShotWindow(kw)) return kw;
    NSWindow *pref = gPreferredShotWindow;
    if (isActiveShotWindow(pref)) return pref;
    NSPoint mouse = NSEvent.mouseLocation;
    NSWindow *fallback = nil;
    for (NSWindow *w in gShotWindows.allObjects) {
        if (!isActiveShotWindow(w)) continue;
        if (NSPointInRect(mouse, w.frame)) return w;
        if (!fallback) fallback = w;
    }
    return fallback;
}

static BOOL shouldInterceptShotEscEvent(NSEvent *event) {
    if (!event || event.type != NSEventTypeKeyDown) return NO;
    if (event.keyCode != 53 || event.isARepeat) return NO;
    NSEventModifierFlags mods = event.modifierFlags & (
        NSEventModifierFlagCommand |
        NSEventModifierFlagControl |
        NSEventModifierFlagOption
    );
    if (mods != 0) return NO;
    if (gSaveSessions.count > 0) return NO;
    if (!hasActiveShotWindow()) return NO;

    NSWindow *kw = NSApp.keyWindow;
    if (isActiveShotWindow(kw)) {
        NSView *webView = findWebViewInView(kw.contentView);
        if (isResponderInsideWebView(kw, webView)) {
            return NO;
        }
    }
    return YES;
}

static NSEvent *handleShotEscMonitorEvent(NSEvent *event) {
    if (!shouldInterceptShotEscEvent(event)) {
        return event;
    }
    if (gHandlingShotEsc) {
        return nil;
    }
    ShotEscHandler handler = gShotEscHandler;
    if (!handler) {
        return event;
    }
    NSWindow *kw = NSApp.keyWindow;
    if (kw && [kw isKindOfClass:[NSColorPanel class]]) {
        [kw orderOut:nil];
    }
    NSWindow *target = preferredActiveShotWindow();
    if (target) {
        focusShotWindow(target);
    }
    gHandlingShotEsc = YES;
    dispatch_async(dispatch_get_main_queue(), ^{
        @try {
            ShotEscHandler h = gShotEscHandler;
            if (h && hasActiveShotWindow() && gSaveSessions.count == 0) {
                h();
            }
        } @finally {
            gHandlingShotEsc = NO;
        }
    });
    return nil;
}

static void installShotEscMonitor(void) {
    if (gShotEscMonitor) return;
    gShotEscMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown
                                                            handler:^NSEvent * _Nullable(NSEvent *event) {
        return handleShotEscMonitorEvent(event);
    }];
}

static void removeShotEscMonitor(void) {
    if (gShotEscMonitor) {
        [NSEvent removeMonitor:gShotEscMonitor];
        gShotEscMonitor = nil;
    }
    gHandlingShotEsc = NO;
}

void setShotEscHandler(ShotEscHandler handler) {
    void (^apply)(void) = ^{
        gShotEscHandler = handler;
    };
    if (NSThread.isMainThread) apply(); else dispatch_sync(dispatch_get_main_queue(), apply);
}

void revealFrame(void *raw, bool ready, bool shot) {
    NSWindow *window=(__bridge NSWindow *)raw;
    void (^apply)(void)=^{
        window.animationBehavior=NSWindowAnimationBehaviorNone;
        window.ignoresMouseEvents=!ready;
        window.alphaValue=ready ? 1 : 0;
        if (shot) {
            registerShotWindow(window);
        }
        if (!ready) {
            [window orderFrontRegardless];
            return;
        }
        if (shot) {
            installShotEscMonitor();
            BOOL hasCursor = NSPointInRect(NSEvent.mouseLocation, window.frame);
            BOOL preferredActive = isActiveShotWindow(gPreferredShotWindow);
            if (hasCursor || (!hasKeyShotWindow() && !preferredActive)) {
                if (hasCursor) {
                    gPreferredShotWindow = window;
                }
                // Main window was ordered out in beginShotSession if not frontmost.
                focusShotWindow(window);
            } else {
                [window orderFrontRegardless];
            }
            if (hasCursor)
                [NSCursor.crosshairCursor set];
        }
    };
    if(NSThread.isMainThread)apply();else dispatch_sync(dispatch_get_main_queue(),apply);
}

static __strong NSRunningApplication *gPrevApp = nil;

void clearPrevApp(void) {
    void (^apply)(void)=^{
        gPrevApp = nil;
    };
    if(NSThread.isMainThread)apply();else dispatch_sync(dispatch_get_main_queue(),apply);
}

void beginShotSession(void *mainRaw) {
    void (^apply)(void)=^{
        NSRunningApplication *front = NSWorkspace.sharedWorkspace.frontmostApplication;
        pid_t selfPid = NSRunningApplication.currentApplication.processIdentifier;
        BOOL weAreFront = (front && front.processIdentifier == selfPid);
        BOOL wasHidden = NSApp.isHidden;
        gPrevApp = weAreFront ? nil : front;
        gPreferredShotWindow = nil;
        installShotEscMonitor();
        // Order out a background or Cmd+H-hidden main window before activating the shot overlay.
        if (mainRaw && (!weAreFront || wasHidden)) {
            NSWindow *mainWin = (__bridge NSWindow *)mainRaw;
            if (mainWin.isVisible || wasHidden) {
                [mainWin orderOut:nil];
            }
        }
    };
    if(NSThread.isMainThread)apply();else dispatch_sync(dispatch_get_main_queue(),apply);
}

void focusShot(void *raw) {
    NSWindow *window=(__bridge NSWindow *)raw;
    void (^apply)(void)=^{
        registerShotWindow(window);
        gPreferredShotWindow = window;
        installShotEscMonitor();
        focusShotWindow(window);
    };
    if(NSThread.isMainThread)apply();else dispatch_sync(dispatch_get_main_queue(),apply);
}

void endShotSession(void) {
    void (^apply)(void)=^{
        removeShotEscMonitor();
        gPreferredShotWindow = nil;
        [gShotWindows removeAllObjects];
        dismissSavePanels(true);
        NSRunningApplication *prev = gPrevApp;
        gPrevApp = nil;
        if (prev && !prev.terminated) {
            if (@available(macOS 14.0, *)) {
                [NSApp yieldActivationToApplication:prev];
            }
            [prev activateWithOptions:0];
        }
    };
    if(NSThread.isMainThread)apply();else dispatch_sync(dispatch_get_main_queue(),apply);
}

bool prefersChinese(void) {
    @autoreleasepool {
        NSString *lang = NSLocale.preferredLanguages.firstObject;
        return [lang.lowercaseString hasPrefix:@"zh"];
    }
}

void setDockIcon(bool visible, void *mainRaw) {
    void (^apply)(void)=^{
        NSApplication *app = NSApplication.sharedApplication;
        NSApplicationActivationPolicy policy = visible
            ? NSApplicationActivationPolicyRegular
            : NSApplicationActivationPolicyAccessory;
        if (app.activationPolicy != policy) {
            [app setActivationPolicy:policy];
        }
        if (mainRaw) {
            NSWindow *mainWin = (__bridge NSWindow *)mainRaw;
            if (mainWin.isVisible) {
                [mainWin makeKeyAndOrderFront:nil];
                activateAppForShot();
            }
        }
    };
    if(NSThread.isMainThread)apply();else dispatch_sync(dispatch_get_main_queue(),apply);
}
