#import "Dictation.h"
#import <AVFoundation/AVFoundation.h>
#import <Speech/Speech.h>
#import <math.h>

// A Bluetooth headset can change from 48 to 24 kHz as soon as its mic opens.
// Let AVCaptureSession negotiate that hardware transition and deliver one
// stable PCM format to Speech. The capture queue serializes setup, samples,
// retries and teardown, even across an immediate cancel/restart.
static dispatch_queue_t audioQueue(void) {
    static dispatch_queue_t queue;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ queue = dispatch_queue_create("tether.voice.input", DISPATCH_QUEUE_SERIAL); });
    return queue;
}

static NSDictionary *speechFormat(void) {
    return @{ AVFormatIDKey:@(kAudioFormatLinearPCM), AVSampleRateKey:@16000,
              AVNumberOfChannelsKey:@1, AVLinearPCMBitDepthKey:@16, AVLinearPCMIsFloatKey:@NO,
              AVLinearPCMIsBigEndianKey:@NO, AVLinearPCMIsNonInterleaved:@NO };
}

static double now(void) { return NSProcessInfo.processInfo.systemUptime; }

@interface TTVoiceInput : NSObject <AVCaptureAudioDataOutputSampleBufferDelegate>
@property (atomic) BOOL cancelled;
@property (nonatomic) SFSpeechAudioBufferRecognitionRequest *request;
@property (nonatomic, copy) void (^report)(float level, NSString *error);
- (void)connect;
- (void)disconnect;
@end

@implementation TTVoiceInput {
    AVCaptureSession *_session;
    AVCaptureAudioDataOutput *_output;
    double _lastMeter;
    int _peak;
}

- (void)connect {
    if (self.cancelled) return;
    AVCaptureDevice *device = [AVCaptureDevice defaultDeviceWithMediaType:AVMediaTypeAudio];
    AVCaptureDeviceInput *input = device ? [AVCaptureDeviceInput deviceInputWithDevice:device error:NULL] : nil;
    _session = [AVCaptureSession new];
    _output = [AVCaptureAudioDataOutput new];
    if (!input || ![_session canAddInput:input]) {
        _report(0, @"No microphone available. Choose an input in System Settings → Sound.");
        return;
    }
    [_session addInput:input];
    if (![_session canAddOutput:_output]) {
        _report(0, @"Couldn't connect to the microphone. Check Sound → Input.");
        return;
    }
    [_session addOutput:_output];
    @try {
        _output.audioSettings = speechFormat();
        [_output setSampleBufferDelegate:self queue:audioQueue()];
        if (!self.cancelled) [_session startRunning];
    } @catch (NSException *exception) {
        // Some virtual inputs reject the requested format. Do not put the
        // device name or exception details into the transcript or logs.
        (void)exception;
        _report(0, @"Couldn't start this microphone. Choose another input in System Settings → Sound.");
    }
}

- (void)disconnect {
    [_output setSampleBufferDelegate:nil queue:NULL];
    [_session stopRunning];
    _output = nil;
    _session = nil;
}

- (void)captureOutput:(AVCaptureOutput *)output didOutputSampleBuffer:(CMSampleBufferRef)buffer
       fromConnection:(AVCaptureConnection *)connection {
    (void)connection;
    if (output == _output) [self append:buffer];
}

- (void)append:(CMSampleBufferRef)buffer {
    if (self.cancelled || !CMSampleBufferDataIsReady(buffer) || CMSampleBufferGetNumSamples(buffer) <= 0) return;
    [_request appendAudioSampleBuffer:buffer];
    CMBlockBufferRef block = CMSampleBufferGetDataBuffer(buffer);
    char *bytes = NULL;
    size_t length = 0;
    if (block && CMBlockBufferGetDataPointer(block, 0, &length, NULL, &bytes) == noErr) {
        for (size_t i = 0; i + sizeof(int16_t) <= length; i += sizeof(int16_t)) {
            int16_t sample;
            memcpy(&sample, bytes + i, sizeof sample);
            _peak = MAX(_peak, abs(sample));
        }
    }
    const double time = now();
    if (time - _lastMeter >= .08) {
        _report(sqrtf(_peak / 32768.f), nil);
        _peak = 0;
        _lastMeter = time;
    }
}
@end

@implementation TTDictation {
    TTVoiceInput *_input;
    SFSpeechRecognizer *_recognizer;
    SFSpeechAudioBufferRecognitionRequest *_request;
    SFSpeechRecognitionTask *_task;
    TTVoiceUpdate _update;
    NSTimer *_watchdog;
    NSString *_partial;
    double _started, _connected, _lastAudio, _lastWords, _stopping;
    BOOL _retried;
}

- (BOOL)capturing { return _input != nil; }

- (void)endAudio {
    TTVoiceInput *input = _input;
    if (!input) return;
    _input = nil;
    input.cancelled = YES;
    dispatch_async(audioQueue(), ^{
        [input.request endAudio];
        [input disconnect];
    });
}

- (void)cancel {
    _update = nil;
    self.mayStart = nil;
    [_watchdog invalidate];
    _watchdog = nil;
    [self endAudio];
    [_task cancel];
    _task = nil;
    _request = nil;
    _recognizer = nil;
    _partial = nil;
}

- (void)finish:(NSString *)state text:(NSString *)text {
    if (!_update) return;
    TTVoiceUpdate deliver = _update;
    [self cancel];
    deliver(state, text, 0);
}

- (void)stop {
    if (!_update || _stopping) return;
    _stopping = now();
    [self endAudio];
    if (!_task || !_lastAudio) { [self finish:@"done" text:@""]; return; }
    _update(@"finishing", @"", 0);
}

- (void)checkCapture {
    const double time = now();
    if (_stopping) {
        if (time - _stopping > 2.5) [self finish:@"done" text:_partial ?: @""];
    } else if (time - _started >= 55 || (_partial.length && time - _lastWords > 2.4)
               || (!_partial.length && _lastAudio && time - _connected > 15)) {
        [self stop];
    } else if (_lastAudio ? time - _lastAudio > 2 : time - _connected > 5) {
        if (_partial.length) {
            [self stop];
        } else if (!_retried) {
            _retried = YES;
            _lastAudio = 0;
            _connected = time;
            _update(@"connecting", @"", 0);
            TTVoiceInput *input = _input;
            dispatch_async(audioQueue(), ^{ [input disconnect]; [input connect]; });
        } else {
            [self finish:@"error" text:@"No audio from the microphone. Check Sound → Input and try again."];
        }
    }
}

- (TTVoiceInput *)makeInput { return [TTVoiceInput new]; }

- (void)listen {
    if (!_update || _stopping) return;
    _recognizer = [[SFSpeechRecognizer alloc] initWithLocale:NSLocale.currentLocale];
    if (!_recognizer.supportsOnDeviceRecognition || !_recognizer.available) {
        [self finish:@"error" text:@"On-device speech unavailable. Check your language in System Settings → Keyboard → Dictation."];
        return;
    }
    _recognizer.queue = NSOperationQueue.mainQueue;
    _request = [SFSpeechAudioBufferRecognitionRequest new];
    _request.requiresOnDeviceRecognition = YES;
    _request.shouldReportPartialResults = YES;
    _request.addsPunctuation = YES;
    _request.taskHint = SFSpeechRecognitionTaskHintDictation;
    _request.contextualStrings = @[@"Tether", @"Codex", @"Claude", @"Qwen"];
    __weak TTDictation *weakSelf = self;
    _task = [_recognizer recognitionTaskWithRequest:_request resultHandler:^(SFSpeechRecognitionResult *result, NSError *error) {
        TTDictation *capture = weakSelf;
        if (!capture || !capture->_update) return;
        NSString *text = result.bestTranscription.formattedString;
        if (text.length > 4096) {
            [capture stop];
            [capture finish:@"done" text:capture->_partial ?: @""];
        } else if (result.isFinal) {
            [capture finish:@"done" text:text.length ? text : capture->_partial ?: @""];
        } else if (error) {
            if (capture->_stopping && capture->_partial.length)
                [capture finish:@"done" text:capture->_partial];
            else [capture finish:@"error" text:capture->_lastAudio ?
                  @"Speech wasn't recognized. Check your microphone or Dictation language." :
                  @"Microphone unavailable. Check System Settings → Sound → Input."];
        } else if (text.length && ![text isEqual:capture->_partial]) {
            capture->_partial = text;
            capture->_lastWords = now();
            capture->_update(@"partial", text, 0);
        }
    }];
    _started = _connected = now();
    _watchdog = [NSTimer scheduledTimerWithTimeInterval:.2 repeats:YES block:^(NSTimer *timer) {
        (void)timer;
        [weakSelf checkCapture];
    }];
    TTVoiceInput *input = [self makeInput];
    _input = input;
    input.request = _request;
    input.report = ^(float level, NSString *error) {
        dispatch_async(dispatch_get_main_queue(), ^{
            TTDictation *capture = weakSelf;
            if (!capture || !capture->_update || capture->_stopping) return;
            if (error) { [capture finish:@"error" text:error]; return; }
            capture->_lastAudio = now();
            capture->_update(@"listening", @"", level);
        });
    };
    dispatch_async(audioQueue(), ^{ [input connect]; });
}

- (void)startAfterPermission:(BOOL)retry {
    if (!_update) return;
    if (!self.mayStart || self.mayStart()) {
        [self listen];
    } else if (retry) {
        // macOS can grant access just before returning key-window focus.
        __weak TTDictation *weakSelf = self;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 750 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
            [weakSelf startAfterPermission:NO];
        });
    } else {
        [self finish:@"error" text:@"Select this window and click Voice again."];
    }
}

- (void)authorize {
    __weak TTDictation *weakSelf = self;
    [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus status) {
        dispatch_async(dispatch_get_main_queue(), ^{
            TTDictation *capture = weakSelf;
            if (!capture || !capture->_update) return;
            if (status != SFSpeechRecognizerAuthorizationStatusAuthorized) {
                [capture finish:@"error" text:@"Allow Tether in System Settings → Privacy & Security → Speech Recognition."];
                return;
            }
            [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL allowed) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (allowed) [weakSelf startAfterPermission:YES];
                    else [weakSelf finish:@"error" text:@"Allow Tether in System Settings → Privacy & Security → Microphone."];
                });
            }];
        });
    }];
}

- (void)start:(TTVoiceUpdate)update {
    _update = [update copy];
    [self authorize];
}
@end
