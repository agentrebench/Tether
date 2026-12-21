#import "AgentMenu.h"
#import <ServiceManagement/ServiceManagement.h>

@interface TTAgentMenu ()
@property NSStatusItem *item;
@property NSMenuItem *status;
@property NSMenuItem *control;
@property NSMenuItem *login;
@property (copy) void (^action)(NSString *);
@end

@implementation TTAgentMenu
- (instancetype)initWithAction:(void (^)(NSString *))action {
    if (!(self = [super init])) return nil;
    self.action = action;
    self.item = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
    NSImage *image = [NSApp.applicationIconImage copy];
    image.size = NSMakeSize(21, 21);
    self.item.button.image = image;
    self.item.button.accessibilityLabel = @"Tether";
    NSMenu *menu = [[NSMenu alloc] initWithTitle:@"Tether"];
    menu.autoenablesItems = NO;
    menu.delegate = self;
    self.status = [menu addItemWithTitle:@"Tether" action:nil keyEquivalent:@""];
    self.status.enabled = NO;
    NSMenuItem *show = [menu addItemWithTitle:@"Show Tether" action:@selector(choose:) keyEquivalent:@""];
    show.representedObject = @"home";
    show.target = self;
    self.control = [menu addItemWithTitle:@"Pause Tether" action:@selector(choose:) keyEquivalent:@""];
    self.control.target = self;
    [menu addItem:NSMenuItem.separatorItem];
    self.login = [menu addItemWithTitle:@"Open at Login" action:@selector(toggleLogin:) keyEquivalent:@""];
    self.login.target = self;
    [menu addItemWithTitle:@"Quit Tether" action:@selector(terminate:) keyEquivalent:@"q"].target = NSApp;
    self.item.menu = menu;
    [self showState:@"starting"];
    return self;
}

- (void)showState:(NSString *)state {
    NSDictionary *labels = @{@"starting":@"Starting", @"ready":@"Ready on this Mac", @"agent":@"Agent mode on",
        @"loading":@"Loading model", @"thinking":@"Thinking", @"working":@"Working", @"stopping":@"Stopping",
        @"waiting":@"Waiting for you", @"paused":@"Paused", @"offline":@"Needs attention"};
    if (!labels[state]) return;
    self.status.title = [@"Tether · " stringByAppendingString:labels[state]];
    self.item.button.toolTip = self.status.title;
    self.item.button.title = [state isEqual:@"waiting"] ? @" •" : @"";
    BOOL running = [@[@"thinking", @"working", @"waiting", @"loading"] containsObject:state];
    self.control.enabled = ![state isEqual:@"starting"] && ![state isEqual:@"stopping"];
    self.control.title = running ? @"Stop Task" : [state isEqual:@"paused"] ? @"Resume Tether" :
                         [state isEqual:@"offline"] ? @"Retry Tether" : @"Pause Tether";
    self.control.representedObject = running ? @"stopAssistant" : @"toggleAssistant";
}
- (void)choose:(NSMenuItem *)item { self.action(item.representedObject); }
- (void)menuWillOpen:(NSMenu *)menu {
    (void)menu;
    SMAppServiceStatus status = SMAppService.mainAppService.status;
    self.login.state = status == SMAppServiceStatusEnabled ? NSControlStateValueOn : NSControlStateValueOff;
    self.login.title = status == SMAppServiceStatusRequiresApproval ? @"Allow in Login Items…" : @"Open at Login";
}
- (void)toggleLogin:(id)sender {
    (void)sender;
    SMAppService *service = SMAppService.mainAppService;
    if (service.status == SMAppServiceStatusRequiresApproval) {
        [SMAppService openSystemSettingsLoginItems];
        return;
    }
    NSError *error = nil;
    BOOL ok = service.status == SMAppServiceStatusEnabled ?
        [service unregisterAndReturnError:&error] : [service registerAndReturnError:&error];
    if (!ok) {
        [NSApp activateIgnoringOtherApps:YES];
        [NSApp presentError:error];
    } else if (service.status == SMAppServiceStatusRequiresApproval) {
        [SMAppService openSystemSettingsLoginItems];
    }
}
- (void)dealloc { [NSStatusBar.systemStatusBar removeStatusItem:self.item]; }
@end
