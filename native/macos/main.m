// Cocoa/WebKit is the display adapter. PTYs, queues, lifecycle and game state
// live in C23; the bundled Python engine keeps agent behavior and shell themes.
#import <Cocoa/Cocoa.h>
#import "Dictation.h"
#import "AgentMenu.h"
#import <WebKit/WebKit.h>
#import <QuartzCore/QuartzCore.h>
#include "tether_runtime.h"
#include "tether_orb.h"
#include "tether_files.h"
#include <math.h>
#include <signal.h>
#include <sys/stat.h>
#include <unistd.h>
#include <time.h>
#include <libproc.h>
#include <limits.h>
#include <stdlib.h>
#include <string.h>

// One display window: its own WebKit page and pane layout over the shared
// runtime. Processes belong to the window that opened them.
@interface TetherWindow : NSObject
@property NSWindow *window;
@property WKWebView *web;
@property BOOL ready;
// Folder shown by this window's Explorer and used to start its new terminals.
@property NSString *root;
@end
@implementation TetherWindow
@end

// Smoke fixtures must never take real keystrokes intended for another app.
@interface TTFixtureWindow : NSWindow
@property NSPoint fixtureLocation;
@end
@implementation TTFixtureWindow
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }
- (NSPoint)mouseLocationOutsideOfEventStream { return self.fixtureLocation; }
- (NSWindowOcclusionState)occlusionState {
    // WebKit skips animation frames on fully transparent windows. Render
    // offscreen snapshots only while ordered in, respecting actual hides.
    return self.visible ? NSWindowOcclusionStateVisible : 0;
}
@end

// WebKit consults AppKit's global button state when translating a synthetic
// mouse-up into pointerup. Defer the release briefly if a real drag in another
// app overlaps the fixture, without ever posting events to that app.
static void finish_fixture_drag(NSWindow *window, NSEvent *event, unsigned retries, dispatch_block_t done) {
    if (retries && NSEvent.pressedMouseButtons) {
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 50 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
            finish_fixture_drag(window, event, retries - 1, done);
        });
        return;
    }
    [window sendEvent:event];
    done();
}

@interface TetherHost : NSObject <NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandler, WKNavigationDelegate> {
    tt_runtime *_runtime;
    tt_orb _orb;
}
@property NSMutableArray<TetherWindow *> *windows;
@property NSTimer *timer;
@property NSMutableDictionary<NSNumber *, NSMutableDictionary *> *sessions;
@property NSString *resources;
@property NSString *cwd;
@property NSString *smokePath;
@property NSPasteboard *pasteboard;
@property BOOL ready;
@property BOOL stopping;
@property TTAgentMenu *agentMenu;
@property TetherWindow *home;
@property NSNumber *assistantID;
@property (weak) TetherWindow *agentClient;
@property NSDictionary *agentSnapshot;
@property uint64_t turnNumber;
@property BOOL assistantIdle;
@property BOOL quitting;
@property BOOL deliveredOrbActive;
@property TTDictation *capture;
@property (weak) TetherWindow *voiceWindow;
@property NSNumber *voicePane;
@property NSNumber *voiceToken;
@property NSUInteger orbPending;
@property NSUInteger meterPending;
@property CFTimeInterval lastTick;
@property CFTimeInterval lastProgramPoll;
@property dispatch_queue_t fileQueue;
@property NSUInteger pendingFiles;
- (void)deliver:(NSDictionary *)event to:(TetherWindow *)target;
- (void)broadcast:(NSDictionary *)event;
- (void)output:(tt_session_id)sid bytes:(const unsigned char *)bytes length:(size_t)length;
- (void)exited:(tt_session_id)sid code:(int)code;
@end

static void on_output(void *context, tt_session_id sid, const unsigned char *bytes, size_t count) {
    [(__bridge TetherHost *)context output:sid bytes:bytes length:count];
}
static void on_exit(void *context, tt_session_id sid, int code) {
    [(__bridge TetherHost *)context exited:sid code:code];
}

@implementation TetherHost
- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    (void)notification;
    self.sessions = [NSMutableDictionary dictionary];
    self.fileQueue = dispatch_queue_create("tether.files", DISPATCH_QUEUE_SERIAL);
    self.resources = NSBundle.mainBundle.resourcePath;
    self.cwd = NSHomeDirectory();
    self.smokePath = NSProcessInfo.processInfo.environment[@"TETHER_APP_SMOKE_REPORT"];
    NSString *stored = self.smokePath ? nil : [NSUserDefaults.standardUserDefaults stringForKey:@"terminalDirectory"];
    BOOL directory = NO;
    if (stored && [NSFileManager.defaultManager fileExistsAtPath:stored isDirectory:&directory] && directory) self.cwd = stored;
    if (self.smokePath) self.cwd = self.smokePath.stringByDeletingLastPathComponent;
    // The test app must never read or replace the user's clipboard.
    self.pasteboard = self.smokePath ? [NSPasteboard pasteboardWithUniqueName] : NSPasteboard.generalPasteboard;
    _runtime = tt_runtime_create(NSBundle.mainBundle.executablePath.fileSystemRepresentation);
    if (!_runtime) { fprintf(stderr, "Cannot initialize terminal runtime\n"); [NSApp terminate:nil]; return; }
    tt_orb_init(&_orb);
    _orb.reduced_motion = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
    _orb.enabled = ![NSUserDefaults.standardUserDefaults boolForKey:@"disableThinkingLight"];
    self.windows = [NSMutableArray array];
    [self installMenu];
    TetherWindow *first = [self openWindow];
    if (!self.smokePath || [NSProcessInfo.processInfo.environment[@"TETHER_APP_SMOKE_ASSISTANT"] isEqual:@"1"]) {
        self.home = first;
        if (!self.smokePath) {
            __weak TetherHost *weakSelf = self;
            self.agentMenu = [[TTAgentMenu alloc] initWithAction:^(NSString *action) {
                TetherHost *host = weakSelf;
                if ([action isEqual:@"home"]) [host showHome:nil];
                else [host deliver:@{@"type":@"menu", @"action":action} to:host.agentClient ?: host.home];
            }];
        }
    }
    if (!self.smokePath) [NSApp activateIgnoringOtherApps:YES];
    self.lastTick = CACurrentMediaTime();
    self.timer = [NSTimer timerWithTimeInterval:1.0/60 target:self selector:@selector(tick:) userInfo:nil repeats:YES];
    [NSRunLoop.mainRunLoop addTimer:self.timer forMode:NSRunLoopCommonModes];
}
- (TetherWindow *)openWindow {
    TetherWindow *entry = [TetherWindow new];
    Class windowClass = self.smokePath ? TTFixtureWindow.class : NSWindow.class;
    NSWindow *window = [[windowClass alloc] initWithContentRect:NSMakeRect(0, 0, 1180, 780)
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable
        backing:NSBackingStoreBuffered defer:NO];
    window.title = @"Tether";
    window.minSize = NSMakeSize(680, 440);
    window.delegate = self;
    window.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
    window.backgroundColor = [NSColor colorWithSRGBRed:.047 green:.063 blue:.078 alpha:1];
    window.tabbingMode = NSWindowTabbingModeDisallowed;
    window.releasedWhenClosed = NO;
    WKWebViewConfiguration *configuration = [WKWebViewConfiguration new];
    // Keep background replies, approval badges and the menu's Stop command
    // flowing when the main window is ordered out.
    configuration.preferences.inactiveSchedulingPolicy = WKInactiveSchedulingPolicyThrottle;
    if (self.smokePath) {
        window.ignoresMouseEvents = YES;
        window.alphaValue = 0;
        // Exercise the real background scheduling policy in assistant tests.
        if (![NSProcessInfo.processInfo.environment[@"TETHER_APP_SMOKE_ASSISTANT"] isEqual:@"1"])
            configuration.preferences.inactiveSchedulingPolicy = WKInactiveSchedulingPolicyNone;
        configuration.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
    }
    [configuration.userContentController addScriptMessageHandler:self name:@"tether"];
    WKWebView *web = [[WKWebView alloc] initWithFrame:window.contentView.bounds configuration:configuration];
    web.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    web.navigationDelegate = self;
    [web setValue:@NO forKey:@"drawsBackground"];
    window.contentView = web;
    if (self.smokePath && !self.windows.count && [NSProcessInfo.processInfo.environment[@"TETHER_APP_SMOKE_SMALL"] isEqual:@"1"]) {
        // Keep the test viewport fixed even if macOS restores/tiles the window.
        NSView *fixture = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 680, 440)];
        window.contentView = fixture;
        web.autoresizingMask = NSViewNotSizable;
        web.frame = NSMakeRect(0, 0, 680, 440);
        [fixture addSubview:web];
        [window setContentSize:NSMakeSize(680, 440)];
    }
    NSURL *url = [NSURL fileURLWithPath:[self.resources stringByAppendingPathComponent:@"web/index.html"]];
    [web loadFileURL:url allowingReadAccessToURL:[url URLByDeletingLastPathComponent]];
    NSWindow *previous = self.windows.lastObject.window;
    if (previous) [window cascadeTopLeftFromPoint:NSMakePoint(NSMinX(previous.frame) + 28, NSMaxY(previous.frame) - 28)];
    else [window center];
    entry.window = window; entry.web = web;
    [self.windows addObject:entry];
    if (self.smokePath) [window orderBack:nil];
    else [window makeKeyAndOrderFront:nil];
    [self broadcast:@{@"type":@"windows", @"count":@(self.windows.count)}];
    return entry;
}
- (TetherWindow *)entryForWebView:(WKWebView *)web {
    for (TetherWindow *entry in self.windows) if (entry.web == web) return entry;
    return nil;
}
- (TetherWindow *)entryForWindow:(NSWindow *)window {
    for (TetherWindow *entry in self.windows) if (entry.window == window) return entry;
    return nil;
}
- (TetherWindow *)keyEntry {
    return [self entryForWindow:NSApp.keyWindow] ?: self.windows.firstObject;
}
- (void)windowDidResignKey:(NSNotification *)notification {
    if (notification.object == self.voiceWindow.window && self.capture.capturing) [self.capture stop];
}
- (BOOL)windowShouldClose:(NSWindow *)sender {
    if (self.stopping || (sender != self.home.window &&
        (sender != self.agentClient.window || self.assistantIdle))) return YES;
    TetherWindow *entry = [self entryForWindow:sender];
    // Keep the model, conversation, pending approvals and tabs in one place.
    // Hiding a window always ends audio capture.
    if (self.voiceWindow == entry) {
        [self deliver:@{@"type":@"voice", @"token":self.voiceToken, @"state":@"cancelled"} to:entry];
        [self cancelVoice];
    }
    [sender orderOut:nil];
    return NO;
}
- (void)showHome:(id)sender {
    if (!self.home) return;
    TetherWindow *entry = sender ? [self keyEntry] : self.agentClient ?: self.home;
    if (!self.assistantIdle && self.agentClient) entry = self.agentClient;
    if (!self.smokePath) [NSApp activateIgnoringOtherApps:YES];
    if (entry.window.miniaturized) [entry.window deminiaturize:nil];
    if (self.smokePath) [entry.window orderBack:nil];
    else [entry.window makeKeyAndOrderFront:nil];
    [self deliver:@{@"type":@"menu", @"action":@"home"} to:entry];
}
- (BOOL)applicationShouldHandleReopen:(NSApplication *)sender hasVisibleWindows:(BOOL)visible {
    (void)sender;
    if (!self.home || (visible && self.home.window.visible)) return YES;
    [self showHome:nil];
    return NO;
}
- (void)windowWillClose:(NSNotification *)notification {
    TetherWindow *entry = [self entryForWindow:notification.object];
    if (!entry) return;
    if (entry == self.voiceWindow) [self cancelVoice];
    if (entry == self.agentClient && self.assistantID && entry != self.home) {
        self.agentClient = self.home;
        self.sessions[self.assistantID][@"window"] = self.home;
    }
    // Panes die with their window; saved tmux shells detach and keep running.
    for (NSNumber *number in self.sessions.allKeys)
        if (self.sessions[number][@"window"] == entry) tt_runtime_request_close(_runtime, number.unsignedLongLongValue);
    entry.ready = NO;
    [entry.web.configuration.userContentController removeScriptMessageHandlerForName:@"tether"];
    [self.windows removeObject:entry];
    [self broadcast:@{@"type":@"windows", @"count":@(self.windows.count)}];
}
- (void)newWindow:(id)sender { (void)sender; [self openWindow]; }
- (void)installMenu {
    NSMenu *menu = [NSMenu new];
    NSMenuItem *app = [NSMenuItem new]; [menu addItem:app];
    app.submenu = [[NSMenu alloc] initWithTitle:@"Tether"];
    [app.submenu addItemWithTitle:@"About Tether" action:@selector(orderFrontStandardAboutPanel:) keyEquivalent:@""];
    [app.submenu addItemWithTitle:@"Show Tether" action:@selector(showHome:) keyEquivalent:@"1"].target = self;
    NSMenuItem *settings = [app.submenu addItemWithTitle:@"Settings…" action:@selector(settingsMenu:) keyEquivalent:@","]; settings.target = self;
    [app.submenu addItem:NSMenuItem.separatorItem];
    [app.submenu addItemWithTitle:@"Hide Tether" action:@selector(hide:) keyEquivalent:@"h"];
    [app.submenu addItemWithTitle:@"Quit Tether" action:@selector(terminate:) keyEquivalent:@"q"];
    NSMenuItem *shell = [NSMenuItem new]; [menu addItem:shell]; shell.submenu = [[NSMenu alloc] initWithTitle:@"Shell"];
    NSMenuItem *window = [shell.submenu addItemWithTitle:@"New Window" action:@selector(newWindow:) keyEquivalent:@"n"]; window.target = self;
    for (NSArray *entry in @[@[@"New Tab", @"tab", @"t"], @[@"New Terminal Pane", @"new", @""], @[@"Split Right", @"split", @"d"],
                             @[@"Agent", @"agent", @""], @[@"btop Monitor", @"monitor", @""], @[@"Close Pane", @"close", @"w"],
                             @[@"Next Tab", @"nextTab", @"]"], @[@"Previous Tab", @"previousTab", @"["]]) {
        NSMenuItem *item = [shell.submenu addItemWithTitle:entry[0] action:@selector(shellMenu:) keyEquivalent:entry[2]];
        item.target = self; item.representedObject = entry[1];
        // Tab switching is Shift-Command-] and -[, as in Terminal and Safari.
        if ([entry[1] hasSuffix:@"Tab"]) item.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
    }
    NSMenuItem *edit = [NSMenuItem new]; [menu addItem:edit]; edit.submenu = [[NSMenu alloc] initWithTitle:@"Edit"];
    [edit.submenu addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
    [edit.submenu addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
    NSMenuItem *voice = [edit.submenu addItemWithTitle:@"Toggle Dictation" action:@selector(shellMenu:) keyEquivalent:@"v"];
    voice.keyEquivalentModifierMask = NSEventModifierFlagOption | NSEventModifierFlagCommand;
    voice.target = self; voice.representedObject = @"voice";
    [edit.submenu addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
    NSMenuItem *view = [NSMenuItem new]; [menu addItem:view]; view.submenu = [[NSMenu alloc] initWithTitle:@"View"];
    NSMenuItem *files = [view.submenu addItemWithTitle:@"Toggle Explorer" action:@selector(shellMenu:) keyEquivalent:@"b"];
    files.target = self; files.representedObject = @"files";
    NSApp.mainMenu = menu;
}
- (void)settingsMenu:(id)sender { (void)sender; [self deliver:@{@"type":@"menu", @"action":@"settings"} to:self.keyEntry]; }
- (void)shellMenu:(NSMenuItem *)sender { [self deliver:@{@"type":@"menu", @"action":sender.representedObject} to:self.keyEntry]; }
- (void)deliver:(NSDictionary *)event to:(TetherWindow *)target {
    if (!target.ready || self.stopping) return;
    BOOL meter = [event[@"type"] isEqual:@"voice"] && [event[@"state"] isEqual:@"listening"];
    if (meter && self.meterPending >= 2) return; // Keep slow rendering from queuing audio levels.
    NSData *data = [NSJSONSerialization dataWithJSONObject:event options:0 error:NULL];
    if (!data) return;
    NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    BOOL isOrb = [event[@"type"] isEqual:@"orb"];
    if (isOrb) ++self.orbPending;
    if (meter) ++self.meterPending;
    [target.web evaluateJavaScript:[NSString stringWithFormat:@"window.tetherReceive(%@)", json] completionHandler:^(id result, NSError *error) {
        (void)result; (void)error;
        if (isOrb && self.orbPending) --self.orbPending;
        if (meter && self.meterPending) --self.meterPending;
    }];
}
- (void)broadcast:(NSDictionary *)event {
    for (TetherWindow *entry in [self.windows copy]) [self deliver:event to:entry];
}
- (void)reply:(id)request result:(id)result error:(NSString *)error to:(TetherWindow *)target {
    [self deliver:@{@"type":@"reply", @"request":request ?: @0, @"ok":@(error == nil),
                   @"result":result ?: NSNull.null, @"error":error ?: @""} to:target];
}
- (NSString *)rootFor:(TetherWindow *)target { return target.root ?: self.cwd; }
static NSString *real_directory(NSString *path) {
    char buffer[PATH_MAX];
    return path.length && realpath(path.fileSystemRepresentation, buffer) ? [NSFileManager.defaultManager stringWithFileSystemRepresentation:buffer length:strlen(buffer)] : nil;
}
static NSString *process_directory(pid_t pid) {
    struct proc_vnodepathinfo paths;
    if (pid <= 0 || proc_pidinfo(pid, PROC_PIDVNODEPATHINFO, 0, &paths, sizeof(paths)) != (int)sizeof(paths)) return nil;
    paths.pvi_cdir.vip_path[sizeof(paths.pvi_cdir.vip_path) - 1] = 0;
    return [NSFileManager.defaultManager stringWithFileSystemRepresentation:paths.pvi_cdir.vip_path length:strlen(paths.pvi_cdir.vip_path)];
}
static void remove_shell_link(NSString *link) {
    if (link.length) {
        (void)unlink(link.fileSystemRepresentation);
        (void)rmdir(link.stringByDeletingLastPathComponent.fileSystemRepresentation);
    }
}
static NSString *process_name(pid_t pid) {
    char name[128] = {0};
    if (pid > 0) (void)proc_name(pid, name, sizeof(name));
    return [NSString stringWithUTF8String:name] ?: @"";
}
- (void)refreshShell:(NSNumber *)number foreground:(pid_t)foreground process:(NSString *)process {
    NSMutableDictionary *session = self.sessions[number];
    if (session[@"tmux"]) {
        foreground = [session[@"shellPID"] intValue];
        if (foreground <= 1) return;
        process = process_name(foreground);
    }
    // Ignore the launcher, programs and fork-only subshells. A build that
    // temporarily changes cwd must never move the agent or the Explorer.
    NSString *comm = [process hasPrefix:@"-"] ? [process substringFromIndex:1] : process;
    if (foreground <= 0 || ![@[@"zsh", @"bash", @"sh", @"fish", @"dash", @"ksh", @"tcsh", @"csh",
                                 @"nu", @"elvish", @"xonsh"] containsObject:comm]) return;
    struct proc_bsdinfo info;
    if (proc_pidinfo(foreground, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) != (int)sizeof(info) ||
        !(info.pbi_flags & PROC_FLAG_EXEC)) return;
    if (session[@"tmux"] && ![process_name(info.pbi_ppid) hasPrefix:@"tmux"]) {
        [session removeObjectForKey:@"shellPID"];
        return;
    }
    NSString *directory = process_directory(foreground);
    if (directory.length && ![session[@"cwd"] isEqual:directory]) {
        session[@"cwd"] = directory;
        [self deliver:@{@"type":@"cwd", @"id":number, @"cwd":directory} to:session[@"window"]];
    }
}
- (NSString *)directoryForPane:(NSNumber *)number inWindow:(TetherWindow *)target {
    NSDictionary *session = self.sessions[number];
    if (session[@"window"] != target || ![session[@"kind"] isEqual:@"shell"]) return nil;
    pid_t pid = tt_runtime_foreground_pid(_runtime, number.unsignedLongLongValue);
    if (pid <= 0) return nil;
    [self refreshShell:number foreground:pid process:process_name(pid)];
    if (session[@"tmux"] && !session[@"shellPID"]) return nil;
    NSString *path = session[@"cwd"];
    return [path isEqual:real_directory(path)] ? path : nil;
}
- (BOOL)signalEditor:(NSNumber *)number action:(NSString *)packet {
    NSMutableDictionary *session = self.sessions[number];
    NSString *link = session[@"link"];
    if (!link || ![session[@"kind"] isEqual:@"shell"]) return NO;
    tt_session_id sid = number.unsignedLongLongValue;
    pid_t pid = tt_runtime_foreground_pid(_runtime, sid);
    if (![@[@"zsh", @"-zsh"] containsObject:process_name(pid)]) return NO;
    NSData *data = [packet dataUsingEncoding:NSUTF8StringEncoding];
    if (![data writeToFile:link options:NSDataWritingWithoutOverwriting error:nil]) return NO;
    static const char key[] = "\033[777;1~";
    if (tt_runtime_foreground_pid(_runtime, sid) != pid || !tt_runtime_write(_runtime, sid, key, sizeof(key)-1)) {
        (void)unlink(link.fileSystemRepresentation);
        return NO;
    }
    session[@"pending"] = packet;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        if (session[@"pending"] == packet) {
            (void)unlink(link.fileSystemRepresentation);
            [session removeObjectForKey:@"pending"];
        }
    });
    return YES;
}
- (void)readFiles:(NSDictionary *)body request:(id)request to:(TetherWindow *)target {
    NSString *path = [body[@"path"] isKindOfClass:NSString.class] ? body[@"path"] : nil;
    NSString *root = [[self rootFor:target] stringByResolvingSymlinksInPath];
    if (!path || [path lengthOfBytesUsingEncoding:NSUTF8StringEncoding] >= TT_FILE_PATH ||
        [path rangeOfString:[NSString stringWithFormat:@"%C", (unichar)0]].location != NSNotFound ||
        ![body[@"root"] isEqual:[self rootFor:target]] || self.pendingFiles >= 8) {
        [self reply:request result:nil error:@"Folder changed or file browser is busy. Refresh and try again." to:target]; return;
    }
    BOOL hidden = [body[@"hidden"] isKindOfClass:NSNumber.class] && [body[@"hidden"] boolValue];
    ++self.pendingFiles;
    dispatch_async(self.fileQueue, ^{
        tt_file_result *file = calloc(1, sizeof(*file));
        int code = file ? tt_files_read(root.fileSystemRepresentation, path.length ? path.fileSystemRepresentation : "", hidden, file) : ENOMEM;
        NSString *error = nil;
        NSMutableDictionary *result = [NSMutableDictionary dictionary];
        if (code) error = @"Cannot open this path. It may be unavailable, a symbolic link, or outside the selected folder.";
        else if (file->kind == TT_FILE_DIRECTORY) {
            NSMutableArray *entries = [NSMutableArray array];
            for (size_t i = 0; i < file->count; ++i) {
                NSString *name = [NSString stringWithUTF8String:file->entries[i].name];
                if (!name) continue;
                [entries addObject:@{@"name":name, @"directory":@(file->entries[i].kind == TT_FILE_DIRECTORY),
                                    @"symlink":@(file->entries[i].kind == TT_FILE_LINK)}];
            }
            [result addEntriesFromDictionary:@{@"kind":@"directory", @"entries":entries, @"truncated":@(file->truncated)}];
        } else {
            NSString *content = file->kind == TT_FILE_TEXT ? [[NSString alloc] initWithBytes:file->data length:file->length encoding:NSUTF8StringEncoding] : nil;
            // A byte cap can split the final UTF-8 codepoint. Trim at most 3 bytes.
            for (size_t trim = 1; !content && file->kind == TT_FILE_TEXT && file->truncated && trim <= 3 && trim <= file->length; ++trim)
                content = [[NSString alloc] initWithBytes:file->data length:file->length - trim encoding:NSUTF8StringEncoding];
            [result addEntriesFromDictionary:@{@"kind":content ? @"file" : @"binary", @"content":content ?: @"",
                                              @"size":@(file->size), @"truncated":@(file->truncated)}];
        }
        free(file);
        dispatch_async(dispatch_get_main_queue(), ^{
            --self.pendingFiles;
            [self reply:request result:result error:error to:target];
        });
    });
}
- (void)revealFile:(NSDictionary *)body request:(id)request to:(TetherWindow *)target {
    // Finder only ever sees a real path inside the selected folder. Links and
    // parent traversal are resolved first, so neither can point Finder elsewhere.
    NSString *path = [body[@"path"] isKindOfClass:NSString.class] ? body[@"path"] : nil;
    NSString *base = [self rootFor:target];
    if (!path || ![body[@"root"] isEqual:base] || [path lengthOfBytesUsingEncoding:NSUTF8StringEncoding] >= TT_FILE_PATH ||
        [path rangeOfString:[NSString stringWithFormat:@"%C", (unichar)0]].location != NSNotFound) {
        [self reply:request result:nil error:@"Folder changed. Refresh the explorer and try again." to:target]; return;
    }
    char rootBuffer[PATH_MAX], fullBuffer[PATH_MAX];
    const char *root = realpath(base.fileSystemRepresentation, rootBuffer);
    NSString *joined = path.length ? [base stringByAppendingPathComponent:path] : base;
    const char *full = root && ![path hasPrefix:@"/"] && ![path.pathComponents containsObject:@".."] ? realpath(joined.fileSystemRepresentation, fullBuffer) : NULL;
    size_t rootLength = root ? strlen(root) : 0;
    BOOL inside = full && strncmp(full, root, rootLength) == 0 && (rootLength == 1 || full[rootLength] == '\0' || full[rootLength] == '/');
    if (!inside) { [self reply:request result:nil error:@"This item is unavailable or outside the selected folder." to:target]; return; }
    NSString *resolved = [NSFileManager.defaultManager stringWithFileSystemRepresentation:full length:strlen(full)];
    BOOL directory = NO;
    [NSFileManager.defaultManager fileExistsAtPath:resolved isDirectory:&directory];
    NSDictionary *result = @{@"path":resolved, @"directory":@(directory)};
    // Smoke runs verify the resolved path without opening Finder windows.
    BOOL shown = self.smokePath != nil || (directory ? [NSWorkspace.sharedWorkspace selectFile:nil inFileViewerRootedAtPath:resolved]
                                                     : [NSWorkspace.sharedWorkspace selectFile:resolved inFileViewerRootedAtPath:@""]);
    [self reply:request result:result error:shown ? nil : @"Finder could not show this item." to:target];
}
- (tt_session_id)spawn:(NSArray<NSString *> *)arguments cwd:(NSString *)cwd pty:(BOOL)pty defer:(BOOL)defer ownGroup:(BOOL)ownGroup link:(NSString *)link error:(NSString **)error {
    NSMutableDictionary *environment = [NSProcessInfo.processInfo.environment mutableCopy];
    NSString *bin = [self.resources stringByAppendingPathComponent:@"bin"];
    environment[@"PATH"] = [NSString stringWithFormat:@"%@:%@/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:%@", bin, NSHomeDirectory(), environment[@"PATH"] ?: @""];
    [environment removeObjectForKey:@"TETHER_SHELL_LINK"];
    if (link) environment[@"TETHER_SHELL_LINK"] = link;
    environment[@"TERM"] = @"xterm-256color";
    environment[@"COLORTERM"] = @"truecolor";
    environment[@"TETHER_NATIVE_ACTIVITY"] = @"1";
    environment[@"TETHER_BUNDLED_BIN"] = bin;
    environment[@"PYINSTALLER_RESET_ENVIRONMENT"] = @"1";
    if (!environment[@"LANG"]) environment[@"LANG"] = @"en_US.UTF-8";
    NSMutableArray<NSString *> *envStrings = [NSMutableArray array];
    for (NSString *key in environment) [envStrings addObject:[NSString stringWithFormat:@"%@=%@", key, environment[key]]];
    const char **argv = calloc(arguments.count + 1, sizeof(*argv));
    const char **envp = calloc(envStrings.count + 1, sizeof(*envp));
    if (!argv || !envp) { free(argv); free(envp); *error = @"Not enough memory to open a terminal."; return 0; }
    for (NSUInteger i = 0; i < arguments.count; ++i) argv[i] = arguments[i].UTF8String;
    for (NSUInteger i = 0; i < envStrings.count; ++i) envp[i] = envStrings[i].UTF8String;
    tt_launch launch = {.argv=argv, .envp=envp, .cwd=cwd.fileSystemRepresentation, .cols=100, .rows=30, .pty=pty, .defer_tty=defer, .own_group=ownGroup};
    self.timer.fireDate = NSDate.date;
    char message[512] = {0};
    tt_session_id sid = tt_runtime_spawn(_runtime, &launch, message, sizeof(message));
    free(argv); free(envp);
    if (!sid) *error = [NSString stringWithUTF8String:message] ?: @"Cannot open terminal.";
    return sid;
}
- (void)output:(tt_session_id)sid bytes:(const unsigned char *)bytes length:(size_t)length {
    NSMutableDictionary *session = self.sessions[@(sid)];
    if (!session) { tt_runtime_ack(_runtime, sid, length); return; }
    if (session[@"job"]) {
        NSMutableData *buffer = session[@"buffer"];
        if (buffer.length + length <= 1024 * 1024) [buffer appendBytes:bytes length:length];
        else { session[@"overflow"] = @YES; tt_runtime_request_close(_runtime, sid); }
        tt_runtime_ack(_runtime, sid, length);
    } else {
        NSString *encoded = [[NSData dataWithBytes:bytes length:length] base64EncodedStringWithOptions:0];
        [self deliver:@{@"type":@"output", @"id":@(sid), @"data":encoded} to:session[@"window"]];
    }
}
- (void)exited:(tt_session_id)sid code:(int)code {
    NSMutableDictionary *session = self.sessions[@(sid)];
    remove_shell_link(session[@"link"]);
    if ([self.assistantID isEqual:@(sid)]) {
        self.assistantID = nil;
        [self.agentMenu showState:@"offline"];
        if (self.quitting) {
            // Never destroy the runtime from inside its pump callback.
            dispatch_async(dispatch_get_main_queue(), ^{ [self finishQuitting]; });
        }
    }
    if ([self.voicePane isEqual:@(sid)]) [self cancelVoice];
    tt_orb_remove(&_orb, sid);
    if (session[@"job"]) {
        id parsed = [NSJSONSerialization JSONObjectWithData:session[@"buffer"] options:0 error:NULL];
        NSDictionary *result = [parsed isKindOfClass:NSDictionary.class] ? parsed : nil;
        NSString *error = session[@"overflow"] ? @"Helper response exceeded its limit." : (code ? result[@"error"] ?: @"The terminal helper failed." : nil);
        if (![result isKindOfClass:NSDictionary.class]) { result = nil; error = @"The terminal helper returned an invalid response."; }
        NSNumber *pane = session[@"resolvePane"];
        if (pane) {
            NSMutableDictionary *entry = self.sessions[pane];
            [entry removeObjectForKey:@"shellPID"];
            if (!error && [result[@"pid"] isKindOfClass:NSNumber.class]) entry[@"shellPID"] = result[@"pid"];
            NSString *path = [self directoryForPane:pane inWindow:session[@"window"]];
            [self reply:session[@"request"] result:path error:path ? nil : @"The saved shell is not ready." to:session[@"window"]];
        } else [self reply:session[@"request"] result:result error:error to:session[@"window"]];
    } else if (!self.quitting) [self deliver:@{@"type":@"exit", @"id":@(sid), @"code":@(code)} to:session[@"window"]];
    [self.sessions removeObjectForKey:@(sid)];
}
- (void)tick:(NSTimer *)timer {
    (void)timer;
    if (self.stopping) return;
    for (NSNumber *number in self.sessions.allKeys) {
        NSDictionary *job = self.sessions[number];
        if (job[@"started"] && CACurrentMediaTime() - [job[@"started"] doubleValue] > 20)
            tt_runtime_request_close(_runtime, number.unsignedLongLongValue);
    }
    tt_runtime_pump(_runtime, on_output, on_exit, (__bridge void *)self);
    if (self.assistantIdle && self.assistantID && self.sessions.count == 1 && !_orb.active && !self.deliveredOrbActive) {
        // No terminals, animations or model work. Input wakes the pump
        // immediately, so an idle agent needn't poll at display frequency.
        timer.fireDate = [NSDate dateWithTimeIntervalSinceNow:0.5];
        return;
    }
    CFTimeInterval now = CACurrentMediaTime();
    if (now - self.lastProgramPoll >= .5) {
        self.lastProgramPoll = now;
        for (NSNumber *number in self.sessions.allKeys) {
            NSMutableDictionary *session = self.sessions[number];
            if (![session[@"kind"] isEqual:@"shell"]) continue;
            pid_t foreground = tt_runtime_foreground_pid(_runtime, number.unsignedLongLongValue);
            NSString *process = process_name(foreground);
            NSString *program = [process isEqual:@"claude"] ? @"claude" :
                ([process isEqual:@"codex"] || [process hasPrefix:@"codex-"]) ? @"codex" : @"";
            if (![session[@"program"] isEqual:program]) {
                session[@"program"] = program;
                [self deliver:@{@"type":@"program", @"id":number, @"program":program} to:session[@"window"]];
            }
            [self refreshShell:number foreground:foreground process:process];
        }
    }
    tt_orb_step(&_orb, now - self.lastTick); self.lastTick = now;
    if ((_orb.active || self.deliveredOrbActive) && !self.orbPending) {
        [self broadcast:@{@"type":@"orb", @"active":@(_orb.active), @"x":@(_orb.x), @"y":@(_orb.y), @"pulse":@(_orb.pulse), @"score":@(_orb.score), @"combo":@(_orb.combo), @"phase":_orb.phase == TT_REASONING ? @"Reasoning" : @"Thinking"}];
        self.deliveredOrbActive = _orb.active;
    }
}
- (BOOL)validSessionName:(NSString *)name {
    if (![name isKindOfClass:NSString.class] || !name.length || name.length > 32) return NO;
    NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:@"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"];
    return [name rangeOfCharacterFromSet:allowed.invertedSet].location == NSNotFound;
}
// Short-lived Python helpers answer one JSON line; a reply reaches the window that asked.
- (NSMutableDictionary *)runJob:(NSArray<NSString *> *)arguments input:(NSData *)input request:(id)request to:(TetherWindow *)target {
    NSString *error = nil;
    tt_session_id job = [self spawn:arguments cwd:self.cwd pty:NO defer:NO ownGroup:NO link:nil error:&error];
    if (!job) { [self reply:request result:nil error:error to:target]; return nil; }
    self.sessions[@(job)] = [@{@"job":@YES, @"request":request, @"window":target, @"buffer":[NSMutableData data], @"started":@(CACurrentMediaTime())} mutableCopy];
    if (input) { NSMutableData *line = [input mutableCopy]; [line appendBytes:"\n" length:1]; (void)tt_runtime_write(_runtime, job, line.bytes, line.length); }
    return self.sessions[@(job)];
}
- (void)cancelVoice {
    [self.capture cancel];
    self.capture = nil;
    self.voiceWindow = nil;
    self.voicePane = nil;
    self.voiceToken = nil;
}
- (void)voice:(NSDictionary *)body pane:(NSNumber *)pane window:(TetherWindow *)target {
    NSNumber *token = body[@"token"];
    if (![token isKindOfClass:NSNumber.class]) return;
    NSString *action = body[@"action"];
    if (![action isEqual:@"start"]) {
        if (self.voiceWindow != target || ![token isEqual:self.voiceToken] || ![pane isEqual:self.voicePane]) return;
        if ([action isEqual:@"cancel"]) [self cancelVoice];
        else if ([action isEqual:@"stop"]) [self.capture stop];
        return;
    }
    NSDictionary *session = self.sessions[pane];
    if ((session[@"window"] != target && ![pane isEqual:self.assistantID]) ||
        ![@[@"shell", @"agent", @"assistant"] containsObject:session[@"kind"]]) return;
    if (self.capture || self.smokePath || !target.window.keyWindow) {
        [self deliver:@{@"type":@"voice", @"token":token, @"state":@"error",
            @"text":self.capture ? @"Finish dictation in the other window first." : @"Voice requires an active Tether window."} to:target];
        return;
    }
    self.voiceWindow = target;
    self.voicePane = pane;
    self.voiceToken = token;
    self.capture = [TTDictation new];
    self.capture.mayStart = ^BOOL{ return target.window.keyWindow; };
    const tt_session_id sid = pane.unsignedLongLongValue;
    const pid_t foreground = tt_runtime_foreground_pid(_runtime, sid);
    __weak TetherHost *weakHost = self;
    [self.capture start:^(NSString *state, NSString *text, float level) {
        TetherHost *host = weakHost;
        if (!host || ![host.voiceToken isEqual:token] || host.voiceWindow != target) return;
        // A CLI can exit between program-name polls. Its prompt must not
        // receive speech meant for another foreground process group.
        if ([state isEqual:@"done"] && foreground > 0 && tt_runtime_foreground_pid(host->_runtime, sid) != foreground) {
            state = @"error";
            text = @"Dictation canceled because the active program changed.";
        }
        [host deliver:@{@"type":@"voice", @"token":token, @"state":state, @"text":text, @"level":@(level)} to:target];
        if ([state isEqual:@"error"] || [state isEqual:@"done"]) [host cancelVoice];
    }];
}
- (BOOL)writeAssistant:(NSDictionary *)payload {
    if (!self.assistantID || ![NSJSONSerialization isValidJSONObject:payload]) return NO;
    NSMutableDictionary *frame = [payload mutableCopy];
    frame[@"v"] = @1;
    NSMutableData *data = [[NSJSONSerialization dataWithJSONObject:frame options:0 error:NULL] mutableCopy];
    if (!data || data.length >= 60 * 1024) return NO;
    [data appendBytes:"\n" length:1];
    self.timer.fireDate = NSDate.date;
    if (!tt_runtime_write(_runtime, self.assistantID.unsignedLongLongValue, data.bytes, data.length)) return NO;
    self.assistantIdle = NO;
    return YES;
}
- (void)shareState:(NSString *)state model:(NSString *)model enabled:(BOOL)enabled {
    // Only the requesting window receives the worker pipe. Other views get
    // availability, never another project's questions, replies or approval.
    self.assistantIdle = [@[@"ready", @"agent", @"paused", @"offline"] containsObject:state];
    [self.agentMenu showState:state];
    self.agentSnapshot = @{@"type":@"assistantShared", @"id":self.assistantID ?: @0,
        @"state":self.assistantIdle ? state : @"elsewhere", @"model":model ?: @"", @"enabled":@(enabled)};
    for (TetherWindow *window in self.windows)
        if (window != self.agentClient && window.ready) [self deliver:self.agentSnapshot to:window];
}
- (void)assistantRequest:(NSDictionary *)body request:(id)request to:(TetherWindow *)target {
    NSString *type = body[@"type"];
    if ([type isEqual:@"assistantShow"]) {
        [self showHome:nil];
        if ([request integerValue]) [self reply:request result:@(self.home.window.visible) error:nil to:target];
        return;
    }
    if (!self.home) return;
    if ([type isEqual:@"assistantHide"]) {
        [target.window performClose:nil];
        if ([request integerValue]) [self reply:request result:@(!target.window.visible) error:nil to:target];
        return;
    }
    if ([type isEqual:@"assistantState"]) {
        if (target == self.agentClient && [body[@"state"] isKindOfClass:NSString.class]) {
            NSString *label = [body[@"model"] isKindOfClass:NSString.class] ? body[@"model"] : @"";
            [self shareState:body[@"state"] model:label enabled:[body[@"enabled"] isEqual:@YES]];
        }
        return;
    }
    if ([type isEqual:@"assistantStart"]) {
        NSString *error = nil;
        if (!self.assistantID) {
            NSString *engine = [self.resources stringByAppendingPathComponent:@"bin/tether"];
            tt_session_id sid = [self spawn:@[engine, @"native-app", @"assistant"] cwd:self.resources pty:NO defer:NO ownGroup:YES link:nil error:&error];
            if (sid) {
                self.agentClient = target;
                self.assistantID = @(sid);
                self.sessions[@(sid)] = [@{@"kind":@"assistant", @"window":target} mutableCopy];
            }
        }
        [self reply:request result:self.assistantID error:error to:target];
        return;
    }
    NSNumber *sid = self.assistantID;
    if (![sid isEqual:body[@"id"]]) {
        [self reply:request result:nil error:@"Tether disconnected. Please retry." to:target];
        return;
    }
    if ([type isEqual:@"assistantTurn"]) {
        self.turnNumber++;
        [self reply:request result:@(self.turnNumber) error:nil to:target];
        return;
    }
    NSDictionary *payload = [body[@"payload"] isKindOfClass:NSDictionary.class] ? body[@"payload"] : nil;
    NSString *kind = payload[@"type"];
    if (![kind isKindOfClass:NSString.class] ||
        ![@[@"mode", @"access", @"submit", @"reset", @"cancel", @"pause", @"resume", @"approval_response",
            @"questions_response", @"shutdown"] containsObject:kind]) payload = nil;
    if ([kind isEqual:@"submit"] || [kind isEqual:@"reset"] || [kind isEqual:@"access"]) {
        // The page may name a live pane and echo the expected directory.
        // It can never grant an arbitrary path to the local worker.
        NSNumber *pane = [body[@"pane"] isKindOfClass:NSNumber.class] ? body[@"pane"] : nil;
        NSString *directory = pane ? [self directoryForPane:pane inWindow:target] : nil;
        if (!directory || ![directory isEqual:body[@"expected"]]) {
            [self reply:request result:nil error:@"The terminal folder changed. Check the path and send again." to:target];
            return;
        }
        NSString *terminal = [body[@"terminal"] isKindOfClass:NSString.class] ? body[@"terminal"] : @"";
        if (terminal.length > 4096) terminal = @"";
        NSMutableDictionary *bound = [payload mutableCopy];
        bound[@"scope"] = @{@"pane":pane, @"folder":directory, @"terminal":terminal,
                            @"memory":[body[@"memory"] isEqual:@NO] ? @NO : @YES};
        payload = bound;
    }
    BOOL handoff = self.agentClient != target;
    if (handoff && (!self.assistantIdle || ![@[@"mode", @"access", @"submit", @"reset", @"pause", @"resume", @"shutdown"] containsObject:kind])) {
        [self reply:request result:nil error:@"Finish the task in the other window first." to:target];
        return;
    }
    BOOL ok = payload && [self writeAssistant:payload];
    if (ok && handoff) {
        self.agentClient = target;
        self.sessions[sid][@"window"] = target;
        [self shareState:@"working" model:self.agentSnapshot[@"model"] enabled:[self.agentSnapshot[@"enabled"] boolValue]];
    }
    [self reply:request result:@(ok) error:ok ? nil : @"Couldn’t send that request to Tether." to:target];
}
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    (void)controller;
    if (self.stopping || self.quitting || !message.frameInfo.mainFrame || ![message.body isKindOfClass:NSDictionary.class]) return;
    TetherWindow *target = [self entryForWebView:message.webView];
    if (!target) return;
    NSDictionary *body = message.body;
    NSString *type = body[@"type"];
    if (![type isKindOfClass:NSString.class]) return;
    id request = [body[@"request"] isKindOfClass:NSNumber.class] ? body[@"request"] : @0;
    NSNumber *number = [body[@"id"] isKindOfClass:NSNumber.class] ? body[@"id"] : @0;
    tt_session_id sid = number.unsignedLongLongValue;
    if ([type hasPrefix:@"assistant"]) {
        [self assistantRequest:body request:request to:target];
        return;
    }
    // Only typed requests above can control the resident agent. Keep raw
    // terminal writes, close operations and other windows away from its pipe.
    if (sid && ([self.assistantID isEqual:number] ?
        (![type isEqual:@"ack"] && ![type isEqual:@"voice"]) : self.sessions[number][@"window"] != target)) return;
    NSString *engine = [self.resources stringByAppendingPathComponent:@"bin/tether"];
    if ([type isEqualToString:@"ready"]) {
        target.ready = YES;
        if (self.smokePath && [NSProcessInfo.processInfo.environment[@"TETHER_APP_SMOKE_SMALL"] isEqual:@"1"])
            [target.window setContentSize:NSMakeSize(680, 440)];
        NSMutableArray *fonts = [NSMutableArray arrayWithObjects:@"Tether Mono", @"Menlo", @"Monaco", nil];
        for (NSString *font in NSFontManager.sharedFontManager.availableFontFamilies)
            if ([font localizedCaseInsensitiveContainsString:@"mono"] || [font localizedCaseInsensitiveContainsString:@"nerd"])
                if (![fonts containsObject:font] && fonts.count < 80) [fonts addObject:font];
        target.root = self.cwd;
        [self deliver:@{@"type":@"bootstrap", @"cwd":self.cwd, @"fonts":fonts, @"orbEnabled":@(_orb.enabled),
                        @"homeDirectory":real_directory(NSHomeDirectory()) ?: NSHomeDirectory(),
                        @"reducedMotion":@(_orb.reduced_motion), @"smoke":@(self.smokePath != nil),
                        @"home":@(target == self.home), @"hasHome":@(self.home != nil),
                        @"shared":self.agentSnapshot ?: @{},
                        @"windows":@(self.windows.count)} to:target];
    } else if ([type isEqualToString:@"voice"]) {
        [self voice:body pane:number window:target];
    } else if ([type isEqualToString:@"open"]) {
        NSString *kind = body[@"kind"];
        if (![@[@"shell", @"agent", @"monitor"] containsObject:kind]) { [self reply:request result:nil error:@"Unknown terminal type." to:target]; return; }
        NSMutableArray *args;
        NSString *root = [self rootFor:target];
        // Resolve the spawning pane at click time, even if an asynchronous
        // Explorer refresh after a cd hasn't finished yet.
        NSNumber *inherit = [body[@"inherit"] isKindOfClass:NSNumber.class] ? body[@"inherit"] : nil;
        if (inherit.unsignedLongLongValue) root = [self directoryForPane:inherit inWindow:target] ?: root;
        if ([kind isEqualToString:@"monitor"]) args = [NSMutableArray arrayWithObject:[self.resources stringByAppendingPathComponent:@"bin/btop"]];
        else args = [NSMutableArray arrayWithArray:@[engine, @"native-app", kind, @"--cwd", root]];
        NSString *theme = [body[@"theme"] isKindOfClass:NSString.class] ? body[@"theme"] : nil;
        if (theme.length && [kind isEqualToString:@"shell"] && theme.length < 1024) [args addObjectsFromArray:@[@"--theme", theme]];
        NSString *session = [body[@"session"] isKindOfClass:NSString.class] ? body[@"session"] : nil;
        if (session) {
            // Saved shells attach to a named tmux session; names are plain tokens.
            if (![kind isEqualToString:@"shell"] || ![self validSessionName:session]) { [self reply:request result:nil error:@"Invalid saved session name." to:target]; return; }
            [args addObjectsFromArray:@[@"--tmux", session]];
        }
        NSString *error = nil;
        NSString *link = nil;
        if ([kind isEqual:@"shell"] && !session) {
            // A private per-PTY slot holds only a folder path or a one-use
            // request ID. Command lines never touch this directory.
            NSString *dir = [NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
            if (mkdir(dir.fileSystemRepresentation, 0700) == 0) link = [dir stringByAppendingPathComponent:@"request"];
        }
        tt_session_id opened = [self spawn:args cwd:root pty:YES defer:![kind isEqualToString:@"monitor"] ownGroup:NO link:link error:&error];
        if (opened) {
            NSMutableDictionary *entry = [@{@"kind":kind, @"window":target, @"cwd":real_directory(root) ?: root} mutableCopy];
            if (link) entry[@"link"] = link;
            if (session) entry[@"tmux"] = session;
            self.sessions[@(opened)] = entry;
            root = entry[@"cwd"];
        } else remove_shell_link(link);
        [self reply:request result:@{@"id":@(opened), @"cwd":root} error:error to:target];
    } else if ([type isEqual:@"paneContext"]) {
        NSString *name = self.sessions[number][@"tmux"];
        if (name) {
            NSMutableDictionary *job = [self runJob:@[engine, @"native-app", @"sessions", @"--tmux", name]
                input:nil request:request to:target];
            job[@"resolvePane"] = number;
            return;
        }
        NSString *directory = [self directoryForPane:number inWindow:target];
        [self reply:request result:directory error:directory ? nil : @"Select a live terminal to talk to Tether." to:target];
    } else if ([type isEqual:@"takeLine"]) {
        NSString *token = [body[@"token"] isKindOfClass:NSString.class] ? body[@"token"] : nil;
        BOOL ok = token.length == 32 && [token rangeOfCharacterFromSet:
            [NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"].invertedSet].location == NSNotFound &&
            [self signalEditor:number action:[@"L" stringByAppendingString:token]];
        [self reply:request result:@(ok) error:nil to:target];
    } else if ([type isEqualToString:@"sessions"] || [type isEqualToString:@"endSession"]) {
        NSArray *arguments = @[engine, @"native-app", @"sessions"];
        if ([type isEqualToString:@"endSession"]) {
            NSString *session = [body[@"session"] isKindOfClass:NSString.class] ? body[@"session"] : nil;
            if (![self validSessionName:session]) { [self reply:request result:nil error:@"Invalid saved session name." to:target]; return; }
            arguments = @[engine, @"native-app", @"end-session", @"--tmux", session];
        }
        [self runJob:arguments input:nil request:request to:target];
    } else if ([type isEqualToString:@"clipboard"]) {
        // Selected terminal text and OSC 52 copies land on the system pasteboard.
        NSString *text = [body[@"text"] isKindOfClass:NSString.class] ? body[@"text"] : nil;
        if (text.length && text.length <= 1024 * 1024) {
            [self.pasteboard clearContents];
            [self.pasteboard setString:text forType:NSPasteboardTypeString];
        }
    } else if ([type isEqualToString:@"clipboardText"]) {
        NSString *text = [self.pasteboard stringForType:NSPasteboardTypeString] ?: @"";
        [self reply:request result:text.length <= 1024 * 1024 ? text : @"" error:nil to:target];
    } else if ([type isEqualToString:@"newWindow"]) {
        [self openWindow];
    } else if ([type isEqualToString:@"title"]) {
        // The active session's name becomes the window title so named windows
        // are told apart in Mission Control, the Dock, and the Window menu.
        NSString *title = [body[@"title"] isKindOfClass:NSString.class] ? body[@"title"] : @"";
        target.window.title = title.length && title.length <= 80 ? [NSString stringWithFormat:@"%@ — Tether", title] : @"Tether";
    } else if ([type isEqualToString:@"input"]) {
        NSString *input = [body[@"data"] isKindOfClass:NSString.class] ? body[@"data"] : @"";
        NSData *data = [input dataUsingEncoding:NSUTF8StringEncoding];
        if (!tt_runtime_write(_runtime, sid, data.bytes, data.length)) [self deliver:@{@"type":@"notice", @"message":@"Terminal input is busy; try a smaller paste."} to:target];
    } else if ([type isEqualToString:@"resize"]) {
        if ([body[@"cols"] isKindOfClass:NSNumber.class] && [body[@"rows"] isKindOfClass:NSNumber.class])
            (void)tt_runtime_resize(_runtime, sid, [body[@"cols"] unsignedIntValue], [body[@"rows"] unsignedIntValue]);
    } else if ([type isEqualToString:@"ack"]) {
        if ([body[@"bytes"] isKindOfClass:NSNumber.class]) tt_runtime_ack(_runtime, sid, [body[@"bytes"] unsignedLongLongValue]);
    } else if ([type isEqualToString:@"close"]) { tt_orb_remove(&_orb, sid); tt_runtime_request_close(_runtime, sid);
    } else if ([type isEqualToString:@"activity"]) {
        if ([self.sessions[number][@"kind"] isEqual:@"agent"] && [body[@"sequence"] isKindOfClass:NSNumber.class] && [body[@"phase"] isKindOfClass:NSString.class])
            (void)tt_orb_activity(&_orb, sid, [body[@"sequence"] unsignedLongLongValue], [body[@"phase"] UTF8String]);
    } else if ([type isEqualToString:@"tap"]) {
        if ([body[@"x"] isKindOfClass:NSNumber.class] && [body[@"y"] isKindOfClass:NSNumber.class]) (void)tt_orb_tap(&_orb, [body[@"x"] doubleValue], [body[@"y"] doubleValue]);
    } else if ([type isEqualToString:@"appearance"]) {
        target.window.appearance = [NSAppearance appearanceNamed:[body[@"light"] boolValue] ? NSAppearanceNameAqua : NSAppearanceNameDarkAqua];
        NSString *hex = [body[@"background"] isKindOfClass:NSString.class] ? body[@"background"] : @"";
        unsigned int rgb = 0;
        if (hex.length == 7 && [hex hasPrefix:@"#"] && [[NSScanner scannerWithString:[hex substringFromIndex:1]] scanHexInt:&rgb])
            target.window.backgroundColor = [NSColor colorWithSRGBRed:((rgb >> 16) & 255)/255.0 green:((rgb >> 8) & 255)/255.0 blue:(rgb & 255)/255.0 alpha:1];
    } else if ([type isEqualToString:@"orbPreference"]) {
        _orb.enabled = [body[@"enabled"] boolValue];
        if (!self.smokePath) [NSUserDefaults.standardUserDefaults setBool:!_orb.enabled forKey:@"disableThinkingLight"];
    } else if ([type isEqualToString:@"settings"] || [type isEqualToString:@"saveSettings"]) {
        BOOL save = [type isEqualToString:@"saveSettings"];
        NSData *payload = save && [body[@"settings"] isKindOfClass:NSDictionary.class] ? [NSJSONSerialization dataWithJSONObject:body[@"settings"] options:0 error:NULL] : nil;
        if (save && (!payload || payload.length > 16000)) { [self reply:request result:nil error:@"Invalid settings." to:target]; return; }
        [self runJob:@[engine, @"native-app", save ? @"save-settings" : @"settings"] input:payload request:request to:target];
    } else if ([type isEqualToString:@"files"]) {
        [self readFiles:body request:request to:target];
    } else if ([type isEqualToString:@"reveal"]) {
        [self revealFile:body request:request to:target];
    } else if ([type isEqualToString:@"folder"]) {
        void (^choose)(NSString *) = ^(NSString *path) {
            NSString *directory = real_directory(path);
            if (!directory) { [self reply:request result:nil error:nil to:target]; return; }
            if ([directory rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) {
                [self reply:request result:nil error:@"Choose a folder without control characters." to:target];
                return;
            }
            self.cwd = target.root = directory;
            if (!self.smokePath) [NSUserDefaults.standardUserDefaults setObject:directory forKey:@"terminalDirectory"];
            // A running program must never receive a generated command. If
            // the line editor is unavailable, open the folder in a new shell.
            BOOL moved = [body[@"editing"] isEqual:@YES] && self.sessions[number][@"window"] == target &&
                [self signalEditor:number action:[@"C" stringByAppendingString:directory]];
            [self reply:request result:@{@"folder":directory, @"signalled":@(moved)} error:nil to:target];
        };
        if (self.smokePath) {
            choose([self.smokePath.stringByDeletingLastPathComponent stringByAppendingPathComponent:@"src"]);
            return;
        }
        NSOpenPanel *panel = NSOpenPanel.openPanel;
        panel.canChooseDirectories = YES; panel.canChooseFiles = NO; panel.allowsMultipleSelection = NO;
        panel.directoryURL = [NSURL fileURLWithPath:[self rootFor:target]];
        panel.prompt = @"Open Folder";
        [panel beginSheetModalForWindow:target.window completionHandler:^(NSModalResponse response) {
            choose(response == NSModalResponseOK ? panel.URL.path : nil);
        }];
    } else if ([type isEqualToString:@"follow"]) {
        // The Explorer follows a pane's shell. The path is the one this host
        // measured for that pane, never one supplied by the page. The chosen
        // startup folder in preferences is left alone.
        NSDictionary *session = self.sessions[@(sid)];
        NSString *directory = session[@"window"] == target ? session[@"cwd"] : nil, *current = [self rootFor:target];
        BOOL isDirectory = NO;
        if (directory && ![current isEqual:directory] &&
            [NSFileManager.defaultManager fileExistsAtPath:directory isDirectory:&isDirectory] && isDirectory) target.root = directory;
        [self reply:request result:[self rootFor:target] error:NULL to:target];
    } else if (([type isEqualToString:@"testDrag"] || [type isEqualToString:@"testRightClick"] || [type isEqualToString:@"testHover"]) && self.smokePath) {
        // Native input regression only: route mouse events through Cocoa and
        // WebKit, including hit testing and pointer capture (never DOM stubs).
        BOOL rightClick = [type isEqualToString:@"testRightClick"];
        BOOL hover = [type isEqualToString:@"testHover"];
        NSArray *keys = rightClick || hover ? @[@"x", @"y"] : @[@"x", @"y", @"endX", @"endY"];
        for (NSString *key in keys) {
            if (![body[key] isKindOfClass:NSNumber.class]) { [self reply:request result:nil error:@"Invalid drag coordinate." to:target]; return; }
            double value = [body[key] doubleValue];
            double limit = [key hasSuffix:@"X"] || [key isEqual:@"x"] ? target.web.bounds.size.width : target.web.bounds.size.height;
            if (!isfinite(value) || value < 0 || value > limit) { [self reply:request result:nil error:@"Drag outside test window." to:target]; return; }
        }
        dispatch_block_t settled = ^{
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 700 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
                [self reply:request result:@YES error:nil to:target];
            });
        };
        for (NSInteger step = 0; step <= (hover ? 0 : rightClick ? 1 : 13); ++step) {
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(step * 0.025 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
                double fraction = rightClick || hover ? 0 : MIN(1.0, (double)step / 12.0);
                double x = [body[@"x"] doubleValue] + ([body[@"endX"] doubleValue] - [body[@"x"] doubleValue]) * fraction;
                double y = [body[@"y"] doubleValue] + ([body[@"endY"] doubleValue] - [body[@"y"] doubleValue]) * fraction;
                NSPoint point = [target.web convertPoint:NSMakePoint(x, target.web.isFlipped ? y : target.web.bounds.size.height - y) toView:nil];
                NSEventType eventType = rightClick ? (step == 0 ? NSEventTypeRightMouseDown : NSEventTypeRightMouseUp) : step == 0 ? NSEventTypeLeftMouseDown : step == 13 ? NSEventTypeLeftMouseUp : NSEventTypeLeftMouseDragged;
                // Inactive windows discard ordinary mouseMoved events. A
                // motion event with no preceding press reaches the hit view,
                // exercising WebKit's hover logic without moving the cursor.
                if (hover) eventType = NSEventTypeLeftMouseDragged;
                NSEvent *event = [NSEvent mouseEventWithType:eventType location:point modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime
                    windowNumber:target.window.windowNumber context:nil eventNumber:step clickCount:1 pressure:step == 13 ? 0 : 1];
                ((TTFixtureWindow *)target.window).fixtureLocation = point;
                if (hover) {
                    [[target.window.contentView hitTest:point] mouseDragged:event];
                    settled();
                } else if (eventType == NSEventTypeLeftMouseUp || eventType == NSEventTypeRightMouseUp) {
                    finish_fixture_drag(target.window, event, 60, settled);
                } else [target.window sendEvent:event];
            });
        }
    } else if ([type isEqualToString:@"snapshot"] && self.smokePath) {
        NSString *name = body[@"name"];
        if ([@[@"terminal", @"btop", @"light", @"explorer", @"themes"] containsObject:name]) {
            [target.web takeSnapshotWithConfiguration:nil completionHandler:^(NSImage *image, NSError *error) {
                if (image && !error) {
                    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithData:image.TIFFRepresentation];
                    NSString *path = [NSString stringWithFormat:@"%@.%@.png", self.smokePath, name];
                    [[rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:path atomically:YES];
                }
                [self reply:request result:@(image != nil && error == nil) error:nil to:target];
            }];
        }
    } else if ([type isEqualToString:@"smoke"]) {
        // Only enabled by an explicit test environment; no public execution hook.
        if (self.smokePath && [body[@"result"] isKindOfClass:NSDictionary.class]) {
            NSData *data = [NSJSONSerialization dataWithJSONObject:body[@"result"] options:NSJSONWritingPrettyPrinted error:NULL];
            [data writeToFile:self.smokePath atomically:YES];
            [target.web takeSnapshotWithConfiguration:nil completionHandler:^(NSImage *image, NSError *error) {
                if (image && !error) { NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithData:image.TIFFRepresentation];
                    [[rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:[self.smokePath stringByAppendingString:@".png"] atomically:YES]; }
                [NSApp terminate:nil];
            }];
        }
    }
}
- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    (void)webView;
    // Terminal escape sequences and rendered text cannot navigate into remote pages.
    NSURL *url = action.request.URL;
    NSString *allowed = [self.resources stringByAppendingPathComponent:@"web/"];
    decisionHandler(url.isFileURL && [url.path hasPrefix:allowed] ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender { (void)sender; return self.home == nil; }
- (void)finishQuitting {
    if (!self.quitting || self.stopping) return;
    self.quitting = NO;
    [NSApp replyToApplicationShouldTerminate:YES];
}
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
    (void)sender;
    if (self.quitting) return NSTerminateLater;
    [self cancelVoice];
    if (!self.assistantID || ![self writeAssistant:@{@"type":@"shutdown"}]) return NSTerminateNow;
    self.quitting = YES;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        [self finishQuitting];
    });
    return NSTerminateLater;
}
- (void)applicationWillTerminate:(NSNotification *)notification {
    (void)notification; self.stopping = YES; [self cancelVoice]; [self.timer invalidate];
    if (self.smokePath) [self.pasteboard releaseGlobally];
    if (_runtime) { tt_runtime_destroy(_runtime); _runtime = NULL; }
    for (NSDictionary *session in self.sessions.allValues) remove_shell_link(session[@"link"]);
    for (TetherWindow *entry in self.windows) [entry.web.configuration.userContentController removeScriptMessageHandlerForName:@"tether"];
}
@end

int main(int argc, char *argv[]) {
    if (argc > 1 && !strcmp(argv[1], "--pty-child")) return tt_runtime_child_main(argc, argv);
    @autoreleasepool {
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSProcessInfo.processInfo.environment[@"TETHER_APP_SMOKE_REPORT"] ?
            NSApplicationActivationPolicyAccessory : NSApplicationActivationPolicyRegular];
        TetherHost *host = [TetherHost new]; NSApp.delegate = host;
        [NSApp run];
    }
    return 0;
}
