namespace LeodisOutbreak.Core
{
    /// <summary>
    /// What the app is allowed to say about its link to the server.
    /// <para>
    /// A display state only. It changes no game rule and hides no data: the player is told
    /// plainly whether updates are arriving, because a stale map that looks live is worse
    /// than an honest warning.
    /// </para>
    /// </summary>
    public enum ConnectionState
    {
        /// <summary>No link: either not joined yet, or syncs have been failing for a while.</summary>
        Offline,

        /// <summary>The last sync succeeded.</summary>
        Live,

        /// <summary>Syncs are failing, but the app is still retrying.</summary>
        Reconnecting
    }

    /// <summary>
    /// Decides and words the connection indicator from the counts the backend already keeps.
    /// <para>
    /// The threshold lives here so the HUD and the checks cannot drift apart. One failed sync
    /// is a blip worth admitting but not worth alarming anyone about; three in a row is
    /// roughly six seconds of silence at the polling cadence, which is long enough that the
    /// map on screen should be presumed stale.
    /// </para>
    /// </summary>
    public static class ConnectionStatus
    {
        /// <summary>Consecutive failed syncs after which the app calls itself offline.</summary>
        public const int OfflineAfterFailures = 3;

        public static ConnectionState FromFailures(bool joined, int consecutiveFailures)
        {
            if (!joined)
            {
                return ConnectionState.Offline;
            }

            if (consecutiveFailures <= 0)
            {
                return ConnectionState.Live;
            }

            return consecutiveFailures < OfflineAfterFailures
                ? ConnectionState.Reconnecting
                : ConnectionState.Offline;
        }

        /// <summary>Three words, no sentences: the indicator sits beside the clock.</summary>
        public static string ShortLabel(ConnectionState state)
        {
            switch (state)
            {
                case ConnectionState.Live:
                    return "LIVE";
                case ConnectionState.Reconnecting:
                    return "RECONNECTING";
                default:
                    return "OFFLINE";
            }
        }

        /// <summary>The USS class that colours the indicator for this state.</summary>
        public static string ToneClass(ConnectionState state)
        {
            switch (state)
            {
                case ConnectionState.Live:
                    return "hud__connection--live";
                case ConnectionState.Reconnecting:
                    return "hud__connection--reconnecting";
                default:
                    return "hud__connection--offline";
            }
        }
    }
}
