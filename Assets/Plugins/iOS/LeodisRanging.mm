// Phone-to-phone distance measurement for Leodis: Outbreak, over Nearby Interaction.
//
// Two iPhones with an ultra-wideband radio can measure the gap between themselves
// directly, which is a far better answer to "are these two players close enough to
// capture" than subtracting two GPS fixes. This file is the iOS half: it owns one
// NISession, hands Unity its discovery token, accepts a peer token in exchange, and
// reports the measured distance back.
//
// STATUS: never compiled. This machine has no Xcode, so nothing here has been built
// or run. Treat it as a reviewed starting point that the first macOS build will test,
// not as working code.
//
// Threading: NISession delegate callbacks are delivered on a private queue, and
// UnitySendMessage must run on the main thread, so every callback hops to main.

#import <Foundation/Foundation.h>
#import <NearbyInteraction/NearbyInteraction.h>

// Declared rather than imported so this file does not depend on Unity's headers.
extern void UnitySendMessage(const char *obj, const char *method, const char *msg);

static NSString *const kUnityObject = @"LeodisRanging";

API_AVAILABLE(ios(14.0))
@interface LeodisRanging : NSObject <NISessionDelegate>
@property (nonatomic, strong) NISession *session;
@property (nonatomic, strong) NINearbyPeerConfiguration *configuration;
@property (nonatomic, copy) NSString *peerId;
@property (nonatomic, assign) float lastDistanceMetres;
@property (nonatomic, assign) NSTimeInterval lastMeasurementAt;
@end

@implementation LeodisRanging

+ (instancetype)shared
{
    static LeodisRanging *shared = nil;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        shared = [[LeodisRanging alloc] init];
        shared.lastDistanceMetres = -1.0f;
        shared.lastMeasurementAt = 0;
    });
    return shared;
}

- (void)send:(NSString *)method body:(NSString *)body
{
    NSString *safeMethod = [method copy];
    NSString *safeBody = [body copy];
    dispatch_async(dispatch_get_main_queue(), ^{
        UnitySendMessage(kUnityObject.UTF8String, safeMethod.UTF8String, safeBody.UTF8String);
    });
}

/// Creates the session if there is none. The discovery token belongs to the session,
/// so it exists as soon as the session does, before anything is run.
- (NISession *)ensureSession
{
    if (self.session == nil) {
        self.session = [[NISession alloc] init];
        self.session.delegate = self;
    }
    return self.session;
}

- (NSString *)localTokenBase64
{
    NISession *session = [self ensureSession];
    NIDiscoveryToken *token = session.discoveryToken;
    if (token == nil) {
        return nil;
    }
    NSError *error = nil;
    NSData *data = [NSKeyedArchiver archivedDataWithRootObject:token
                                         requiringSecureCoding:YES
                                                         error:&error];
    if (data == nil) {
        [self send:@"OnRangingError" body:error.localizedDescription ?: @"Could not encode the discovery token."];
        return nil;
    }
    return [data base64EncodedStringWithOptions:0];
}

- (BOOL)startWithPeer:(NSString *)peerId tokenBase64:(NSString *)tokenBase64
{
    if (peerId.length == 0 || tokenBase64.length == 0) {
        return NO;
    }

    NSData *data = [[NSData alloc] initWithBase64EncodedString:tokenBase64 options:0];
    if (data == nil) {
        [self send:@"OnRangingError" body:@"The peer token was not valid base64."];
        return NO;
    }
    NSError *error = nil;
    NIDiscoveryToken *peerToken = [NSKeyedUnarchiver unarchivedObjectOfClass:[NIDiscoveryToken class]
                                                                   fromData:data
                                                                      error:&error];
    if (peerToken == nil) {
        [self send:@"OnRangingError" body:error.localizedDescription ?: @"The peer token could not be read."];
        return NO;
    }

    // Retargeting means a new session, and therefore a new local token, which the
    // Unity side re-offers on its next sync.
    if (self.session != nil && ![self.peerId isEqualToString:peerId]) {
        [self.session invalidate];
        self.session = nil;
    }

    self.peerId = peerId;
    self.lastDistanceMetres = -1.0f;
    self.lastMeasurementAt = 0;

    NISession *session = [self ensureSession];
    NINearbyPeerConfiguration *configuration =
        [[NINearbyPeerConfiguration alloc] initWithPeerToken:peerToken];
    self.configuration = configuration;
    [session runWithConfiguration:configuration];
    return YES;
}

- (void)stop
{
    if (self.session != nil) {
        [self.session invalidate];
        self.session = nil;
    }
    self.configuration = nil;
    self.peerId = nil;
    self.lastDistanceMetres = -1.0f;
    self.lastMeasurementAt = 0;
}

- (float)distance
{
    return self.lastDistanceMetres;
}

- (double)age
{
    if (self.lastMeasurementAt <= 0) {
        return -1.0;
    }
    return [NSDate date].timeIntervalSince1970 - self.lastMeasurementAt;
}

#pragma mark - NISessionDelegate

- (void)session:(NISession *)session didUpdateNearbyObjects:(NSArray<NINearbyObject *> *)nearbyObjects
{
    NINearbyObject *object = nearbyObjects.firstObject;
    if (object == nil || object.distance == nil) {
        return;
    }
    self.lastDistanceMetres = object.distance.floatValue;
    self.lastMeasurementAt = [NSDate date].timeIntervalSince1970;
    [self send:@"OnRangingDistance"
          body:[NSString stringWithFormat:@"%.3f", self.lastDistanceMetres]];
}

- (void)session:(NISession *)session
    didRemoveNearbyObjects:(NSArray<NINearbyObject *> *)nearbyObjects
               withReason:(NINearbyObjectRemovalReason)reason
{
    self.lastDistanceMetres = -1.0f;
    self.lastMeasurementAt = 0;
    [self send:@"OnRangingLost" body:@"The other phone is no longer in range."];
}

- (void)session:(NISession *)session didInvalidateWithError:(NSError *)error
{
    self.lastDistanceMetres = -1.0f;
    self.lastMeasurementAt = 0;
    self.session = nil;
    [self send:@"OnRangingError" body:error.localizedDescription ?: @"The ranging session ended."];
}

- (void)sessionWasSuspended:(NISession *)session
{
    self.lastDistanceMetres = -1.0f;
    self.lastMeasurementAt = 0;
    [self send:@"OnRangingSuspended" body:@"Ranging paused while the app was in the background."];
}

- (void)sessionSuspensionEnded:(NISession *)session
{
    // Apple requires the configuration to be run again after a suspension.
    if (self.configuration != nil) {
        [session runWithConfiguration:self.configuration];
        [self send:@"OnRangingResumed" body:@"Ranging resumed."];
    }
}

@end

extern "C" {

bool LeodisRangingIsSupported(void)
{
    if (@available(iOS 14.0, *)) {
        return [NISession isSupported];
    }
    return false;
}

/// Returns the local discovery token as base64, or NULL when unavailable. The caller
/// owns the returned string; Unity marshals and frees it.
const char *LeodisRangingLocalToken(void)
{
    if (@available(iOS 14.0, *)) {
        NSString *token = [[LeodisRanging shared] localTokenBase64];
        if (token == nil) {
            return NULL;
        }
        return strdup(token.UTF8String);
    }
    return NULL;
}

bool LeodisRangingStart(const char *peerId, const char *peerTokenBase64)
{
    if (@available(iOS 14.0, *)) {
        if (peerId == NULL || peerTokenBase64 == NULL) {
            return false;
        }
        NSString *peer = [NSString stringWithUTF8String:peerId];
        NSString *token = [NSString stringWithUTF8String:peerTokenBase64];
        return [[LeodisRanging shared] startWithPeer:peer tokenBase64:token];
    }
    return false;
}

void LeodisRangingStop(void)
{
    if (@available(iOS 14.0, *)) {
        [[LeodisRanging shared] stop];
    }
}

/// Last measured distance in metres, or a negative value when there is none.
float LeodisRangingDistance(void)
{
    if (@available(iOS 14.0, *)) {
        return [[LeodisRanging shared] distance];
    }
    return -1.0f;
}

/// Seconds since the last measurement, or a negative value when there is none.
double LeodisRangingAge(void)
{
    if (@available(iOS 14.0, *)) {
        return [[LeodisRanging shared] age];
    }
    return -1.0;
}

}
