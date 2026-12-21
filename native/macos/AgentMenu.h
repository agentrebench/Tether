#import <Cocoa/Cocoa.h>

// The status item lives for the application lifetime, independent of windows.
@interface TTAgentMenu : NSObject <NSMenuDelegate>
- (instancetype)initWithAction:(void (^)(NSString *action))action;
- (void)showState:(NSString *)state;
@end
