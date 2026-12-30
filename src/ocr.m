#import <Foundation/Foundation.h>
#import <Vision/Vision.h>
#import <CoreML/CoreML.h>
#import <os/log.h>

static VNRecognizeTextRequest *textRequest(NSData *input, BOOL cpu, dispatch_time_t deadline) {
    VNRecognizeTextRequest *req = [VNRecognizeTextRequest new];
    req.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
    req.recognitionLanguages = @[@"zh-Hans", @"en-US"];
    req.usesLanguageCorrection = NO;
    if (cpu) {
        NSDictionary<VNComputeStage, NSArray<id<MLComputeDeviceProtocol>> *> *stages =
            [req supportedComputeStageDevicesAndReturnError:nil];
        BOOL assigned = NO;
        for (VNComputeStage stage in stages) {
            for (id<MLComputeDeviceProtocol> device in stages[stage]) {
                if ([device isKindOfClass:MLCPUComputeDevice.class]) {
                    [req setComputeDevice:device forComputeStage:stage];
                    assigned = YES;
                    break;
                }
            }
        }
        if (!assigned) return nil;
    }
    // Both attempts share the same deadline. A JS timeout cannot stop Vision.
    __weak VNRecognizeTextRequest *pending = req;
    dispatch_after(deadline, dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        [pending cancel];
    });
    VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithData:input options:@{}];
    NSError *failure = nil;
    if ([handler performRequests:@[req] error:&failure]) return req;
    os_log_error(OS_LOG_DEFAULT, "Vision OCR %{public}s failed (%{public}@: %ld)",
                 cpu ? "CPU" : "default", failure.domain, (long)failure.code);
    return nil;
}

static NSData *recognizeImage(NSData *input, int limit) {
    NSTimeInterval started = NSProcessInfo.processInfo.systemUptime;
    dispatch_time_t deadline = dispatch_time(DISPATCH_TIME_NOW, limit * NSEC_PER_SEC);
    VNRecognizeTextRequest *req = textRequest(input, NO, deadline);
    if (!req && NSProcessInfo.processInfo.systemUptime - started < limit - 1) {
        req = textRequest(input, YES, deadline);
    }
    if (!req) return NULL;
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
    return [NSJSONSerialization dataWithJSONObject:rows options:0 error:nil];
}

#ifndef ZYSHOT_OCR_HELPER
void *recognize(const void *p, size_t n, size_t *length, int limit) {
    @autoreleasepool {
        NSData *result = recognizeImage([NSData dataWithBytes:p length:n], limit);
        if (!result.length) return NULL;
        void *buffer = malloc(result.length);
        if (!buffer) return NULL;
        memcpy(buffer, result.bytes, result.length);
        *length = result.length;
        return buffer;
    }
}
#else
int main(void) {
    @autoreleasepool {
        NSData *input = NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
        NSData *result = input.length ? recognizeImage(input, 28) : nil;
        if (!result.length) return 1;
        [NSFileHandle.fileHandleWithStandardOutput writeData:result];
        return 0;
    }
}
#endif
