#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import <Vision/Vision.h>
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
void *recognize(const void *p,size_t n,size_t *length) {
 @autoreleasepool {
    NSData *input=[NSData dataWithBytesNoCopy:(void *)p length:n freeWhenDone:NO];
    VNImageRequestHandler *handler=[[VNImageRequestHandler alloc] initWithData:input options:@{}];
    VNRecognizeTextRequest *req=[VNRecognizeTextRequest new];
    req.recognitionLevel=VNRequestTextRecognitionLevelAccurate;
    req.recognitionLanguages=@[@"zh-Hans",@"en-US"];
    req.usesLanguageCorrection=NO;
    // A JavaScript timeout alone cannot stop Vision or release the image.
    __weak VNRecognizeTextRequest *pending=req;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 28*NSEC_PER_SEC),
                   dispatch_get_global_queue(QOS_CLASS_UTILITY,0), ^{ [pending cancel]; });
    if (![handler performRequests:@[req] error:nil]) return NULL;
    NSMutableArray *rows=[NSMutableArray new];
    for(VNRecognizedTextObservation *obs in req.results) {
        @autoreleasepool {
            VNRecognizedText *text=[obs topCandidates:1].firstObject;
            NSString *s=text.string;
            if(!s.length) continue;
            CGRect r=obs.boundingBox;
            NSUInteger len=s.length;
            NSMutableArray *glyphs=[NSMutableArray arrayWithCapacity:len];
            NSUInteger idx=0;
            while(idx<len) {
                unichar ch=[s characterAtIndex:idx];
                NSUInteger step=1;
                if(ch>=0xD800 && ch<=0xDBFF && idx+1<len) {
                    unichar next=[s characterAtIndex:idx+1];
                    if(next>=0xDC00 && next<=0xDFFF) step=2;
                }
                NSError *err=nil;
                VNRectangleObservation *box=[text boundingBoxForRange:NSMakeRange(idx,step) error:&err];
                CGRect cb=box ? box.boundingBox : CGRectZero;
                if(box && cb.size.width>0 && cb.size.height>0) {
                    [glyphs addObject:@[@(cb.origin.x),@(1-CGRectGetMaxY(cb)),@(cb.size.width),@(cb.size.height)]];
                } else {
                    [glyphs addObject:[NSNull null]];
                }
                idx+=step;
            }
            [rows addObject:@[s,@(r.origin.x),@(1-CGRectGetMaxY(r)),@(r.size.width),@(r.size.height),glyphs]];
        }
    }
    return copyBytes([NSJSONSerialization dataWithJSONObject:rows options:0 error:nil],length);
 }
}
char *choose(const char *name) {
 @autoreleasepool {
    __block char *out=NULL;
    dispatch_sync(dispatch_get_main_queue(), ^{
        NSSavePanel *panel=[NSSavePanel savePanel];
        panel.nameFieldStringValue=[NSString stringWithUTF8String:name];
        panel.level=NSStatusWindowLevel+1;
        if([panel runModal]==NSModalResponseOK)out=strdup(panel.URL.fileSystemRepresentation);
    });
    return out;
 }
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
void showPinPanel(void *parent, void *panel, double right, double top, double bottom, double width, double height) {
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
        if (y < NSMinY(area)) y = NSMaxY(pin.frame) - top + 6;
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

void watchSession(void (*notify)(int)){
    NSNotificationCenter *center=NSWorkspace.sharedWorkspace.notificationCenter;
    for(NSString *name in @[NSWorkspaceWillSleepNotification,NSWorkspaceScreensDidSleepNotification,NSWorkspaceSessionDidResignActiveNotification]){
        [center addObserverForName:name object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *__unused n){notify(0);}];
    }
    [NSDistributedNotificationCenter.defaultCenter addObserverForName:@"com.apple.screenIsLocked" object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *__unused n){notify(0);}];
    [NSNotificationCenter.defaultCenter addObserverForName:NSApplicationDidChangeScreenParametersNotification object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *__unused n){notify(1);}];
}

static void activateAppForShot(void) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    [NSApplication.sharedApplication activateIgnoringOtherApps:YES];
#pragma clang diagnostic pop
}

void revealFrame(void *raw, bool ready, bool shot) {
    NSWindow *window=(__bridge NSWindow *)raw;
    void (^apply)(void)=^{
        window.animationBehavior=NSWindowAnimationBehaviorNone;
        window.ignoresMouseEvents=!ready;
        window.alphaValue=ready ? 1 : 0;
        if (!ready) {
            [window orderFrontRegardless];
            return;
        }
        if (shot) {
            [window makeKeyAndOrderFront:nil];
            // Main window was ordered out in beginShotSession if not frontmost.
            activateAppForShot();
            if (NSPointInRect(NSEvent.mouseLocation, window.frame))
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
        [window makeKeyAndOrderFront:nil];
        activateAppForShot();
    };
    if(NSThread.isMainThread)apply();else dispatch_sync(dispatch_get_main_queue(),apply);
}

void endShotSession(void) {
    void (^apply)(void)=^{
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
