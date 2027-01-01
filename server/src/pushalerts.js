// Delivers the warnings a session raises as real Web Push messages.
//
// Delivery is deliberately fire-and-forget: a hunt is a live game on a free server, so a slow
// or broken push service must never add latency to a sync or hold a long poll open. Alerts are
// taken off the session queue in one go and posted after the response has been sent.

import { proximityPushPayload, sendWebPush } from "./webpush.js";

export function createPushDelivery({
  vapid,
  subject,
  log = () => {},
  fetchImpl,
  now = () => Date.now(),
  maxInFlight = 24,
} = {}) {
  let inFlight = 0;

  return function deliverProximityAlerts(session) {
    if (!vapid || inFlight >= maxInFlight) {
      // The queue keeps the warning; the next sync will hand it over.
      return;
    }
    const alerts = session.drainAlerts();
    if (alerts.length === 0) {
      return;
    }

    inFlight += 1;
    void (async () => {
      try {
        for (const alert of alerts) {
          const subscription = session.pushSubscriptionFor(alert.playerId);
          if (!subscription) {
            continue;
          }
          const result = await sendWebPush(subscription, proximityPushPayload(alert), {
            vapid,
            subject,
            fetchImpl,
            now: now(),
          });
          if (result.gone) {
            session.forgetPushSubscription(alert.playerId);
            log("info", "Forgot a push subscription the service retired", {
              player: alert.playerName,
            });
          } else if (!result.ok) {
            log("warn", "Push delivery failed", {
              player: alert.playerName,
              status: result.status,
              error: result.error ?? "",
            });
          }
        }
      } catch (error) {
        log("warn", "Push delivery threw", { error: String(error?.message ?? error) });
      } finally {
        inFlight -= 1;
      }
    })();
  };
}
