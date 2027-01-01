using System;

namespace LeodisOutbreak.Net
{
    /// <summary>
    /// How the client bounds and retries an HTTP request. The server is a free-tier instance that
    /// sleeps when idle, so the first request of the day can take half a minute; a request that
    /// never returns must still end. Only idempotent work is retried: repeating a join would put
    /// two copies of the same player in a lobby, which is worse than a clear failure.
    /// </summary>
    public static class RequestRetryPolicy
    {
        /// <summary>How many times one request may be attempted in total.</summary>
        public const int MaxAttempts = 3;

        /// <summary>
        /// Per-attempt ceiling in seconds. Long enough for a cold free-tier server to wake, short
        /// enough that a dead connection fails while the player is still looking at the screen.
        /// </summary>
        public const int RequestTimeoutSeconds = 60;

        /// <summary>How long a request may take before the UI says the server is waking up.</summary>
        public const float ServerWakingSeconds = 3f;

        /// <summary>
        /// Statuses worth another try: no response at all, a timeout, or a gateway saying the
        /// server is unavailable. A 4xx is the client's fault and will not improve by repeating.
        /// </summary>
        public static bool IsTransient(int status)
        {
            return status == 0 || status == 408 || status == 502 || status == 503 || status == 504;
        }

        /// <summary>
        /// True when a failed attempt should be repeated. <paramref name="attempt"/> is the
        /// one-based attempt that just failed.
        /// </summary>
        public static bool ShouldRetry(int status, int attempt, bool idempotent)
        {
            return idempotent && attempt < MaxAttempts && IsTransient(status);
        }

        /// <summary>
        /// Delay before the next attempt, in seconds: 1, 2, then 4. Increasing rather than fixed so
        /// a server that is waking up is not hammered while it starts.
        /// </summary>
        public static float DelaySeconds(int attempt)
        {
            int step = Math.Max(1, attempt);
            return (float)Math.Min(8.0, Math.Pow(2.0, step - 1));
        }

        /// <summary>The plain-language failure once every attempt has been used.</summary>
        public static string ExhaustedMessage(int attempts)
        {
            int tries = Math.Max(1, attempts);
            return "The game server did not answer after " + tries +
                (tries == 1 ? " try. " : " tries. ") +
                "Check your connection, then retry.";
        }

        /// <summary>True once a request has been in flight long enough to be a waking server.</summary>
        public static bool IsServerWaking(float elapsedSeconds)
        {
            return elapsedSeconds >= ServerWakingSeconds;
        }
    }
}
