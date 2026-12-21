#import <Foundation/Foundation.h>

// A capture is single-use. UI events, including audio levels, arrive on main.
typedef void (^TTVoiceUpdate)(NSString *state, NSString *text, float level);

@interface TTDictation : NSObject
@property (readonly) BOOL capturing;
// Check focus again when the system permission panels have closed.
@property (copy) BOOL (^mayStart)(void);
- (void)start:(TTVoiceUpdate)update;
- (void)stop;
- (void)cancel;
@end
