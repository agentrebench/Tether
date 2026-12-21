// Opt-in hardware-independent integration test. Compile this one translation
// unit to exercise the private input adapter without a test path in the app.
#import "../macos/Dictation.m"

@interface FixtureInput : TTVoiceInput
@property NSURL *sample;
@property BOOL simulateDisconnect;
@property BOOL realtime;
@property NSUInteger connections;
@end

@implementation FixtureInput
- (void)connect {
    if (self.cancelled) return;
    self.connections++;
    if (self.simulateDisconnect && self.connections == 1) return;
    AVURLAsset *asset = [AVURLAsset URLAssetWithURL:self.sample options:nil];
    [asset loadTracksWithMediaType:AVMediaTypeAudio completionHandler:^(NSArray<AVAssetTrack *> *tracks, NSError *error) {
        dispatch_async(audioQueue(), ^{
            if (self.cancelled) return;
            assert(!error && tracks.count == 1);
            AVAssetReader *reader = [AVAssetReader assetReaderWithAsset:asset error:NULL];
            AVAssetReaderTrackOutput *output = [[AVAssetReaderTrackOutput alloc] initWithTrack:tracks.firstObject
                                                                              outputSettings:speechFormat()];
            [reader addOutput:output];
            assert([reader startReading]);
            for (NSUInteger n = 0; n < 1000 && !self.cancelled; ++n) {
                CMSampleBufferRef buffer = [output copyNextSampleBuffer];
                if (!buffer) break;
                [self append:buffer];
                if (self.realtime) {
                    [NSThread sleepForTimeInterval:CMSampleBufferGetNumSamples(buffer) / 16000.0];
                }
                CFRelease(buffer);
            }
            assert(self.cancelled || reader.status == AVAssetReaderStatusCompleted);
        });
    }];
}
@end

@interface FixtureCapture : TTDictation
@property FixtureInput *fixture;
@end

@implementation FixtureCapture
- (void)authorize { [self startAfterPermission:YES]; } // Supplied synthetic speech only
- (TTVoiceInput *)makeInput { return self.fixture; }
@end

int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc != 2) return 2;
        NSURL *sample = [NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[1]]];
        enum { Pause, Reconnect, Stop, Cancel, LostFocus };
        for (int mode = Pause; mode <= LostFocus; ++mode) {
            FixtureCapture *capture = [FixtureCapture new];
            FixtureInput *fixture = [FixtureInput new];
            fixture.sample = sample;
            fixture.simulateDisconnect = mode == Reconnect;
            fixture.realtime = mode == Pause;
            capture.mayStart = ^BOOL{ return mode != LostFocus; };
            capture.fixture = fixture;
            __block NSUInteger updates = 0, finals = 0, partials = 0, retries = 0;
            __block NSString *final = nil;
            __block float peak = 0;
            __block BOOL finishing = NO;
            __weak TTDictation *weakCapture = capture;
            [capture start:^(NSString *state, NSString *text, float level) {
                ++updates;
                if ([state isEqual:@"error"]) {
                    if (mode == LostFocus) { final = text; return; }
                    NSLog(@"%@", text);
                    exit(1);
                }
                if ([state isEqual:@"listening"]) peak = MAX(peak, level);
                if ([state isEqual:@"connecting"]) ++retries;
                if ([state isEqual:@"partial"]) {
                    ++partials;
                    if (mode == Stop && [text.lowercaseString containsString:@"folder"])
                        dispatch_async(dispatch_get_main_queue(), ^{ [weakCapture stop]; });
                }
                if ([state isEqual:@"finishing"]) finishing = YES;
                if ([state isEqual:@"done"]) { ++finals; final = text; }
            }];
            if (mode == Cancel) [capture cancel];
            NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:mode == Cancel ? .5 : 16];
            while (!final && deadline.timeIntervalSinceNow > 0)
                [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.1]];
            [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.3]];
            if (mode == Cancel) { assert(!updates); puts("cancel: no late updates"); continue; }
            if (mode == LostFocus) {
                assert(!fixture.connections && [final containsString:@"window"]);
                puts("focus: microphone not opened");
                continue;
            }
            NSLog(@"synthetic speech: %@, peak %.2f, partials %lu, restarts %lu, finals %lu",
                  final, peak, (unsigned long)partials, (unsigned long)retries, (unsigned long)finals);
            assert(finals == 1 && peak > 0 && partials && retries == (mode == Reconnect) && finishing);
            assert([final.lowercaseString containsString:@"explain the changes in this folder"]);
            assert(!capture.capturing);
        }
    }
    return 0;
}
