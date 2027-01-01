using System;

namespace LeodisOutbreak.Location
{
    /// <summary>How a location line should be coloured, if at all.</summary>
    public enum LocationTone
    {
        Neutral,
        Good,
        Caution,
        Bad
    }

    /// <summary>
    /// Why the location pipeline is or is not producing fixes. Unknown is the default so a
    /// hand-built status in a test keeps the plain precision wording rather than claiming the
    /// provider was never started.
    /// </summary>
    public enum LocationAvailability
    {
        Unknown,
        Idle,
        Starting,
        Running,
        Denied,
        Disabled
    }

    /// <summary>A snapshot of the location pipeline, ready to be described.</summary>
    public struct LocationStatus
    {
        /// <summary>True when the filter is holding a reading it accepted.</summary>
        public bool HasFix;

        public FixQuality Quality;

        /// <summary>
        /// Accuracy in metres: the accepted reading's own accuracy when there is one, otherwise
        /// the accuracy of the most recent rejected reading, so the player can be told how far
        /// off it was.
        /// </summary>
        public float AccuracyMetres;

        /// <summary>Seconds since the accepted reading arrived.</summary>
        public double AgeSeconds;

        public FixRejection LastRejection;

        /// <summary>Whether the platform provider is idle, starting, running or blocked.</summary>
        public LocationAvailability Availability;

        /// <summary>
        /// Seconds since location was requested while there is still no accepted fix. Zero once
        /// a fix arrives or the provider is not waiting.
        /// </summary>
        public double WaitingSeconds;
    }

    /// <summary>
    /// Turns the location pipeline's state into one honest line of text and, when needed, the
    /// longer explanation shown in the location sheet. Pure, so every wording and threshold rule
    /// is covered by the headless checks rather than by squinting at a phone.
    /// </summary>
    public static class LocationPresentation
    {
        /// <summary>After this long without a fix, the player is given something to act on.</summary>
        public const double NoFixAdviceSeconds = 30.0;

        public static string Describe(in LocationStatus status)
        {
            switch (status.Availability)
            {
                case LocationAvailability.Idle:
                    return "Location is not running. Open location help to start it.";

                case LocationAvailability.Starting:
                    return "Waiting for location permission...";

                case LocationAvailability.Denied:
                    return "Location permission is denied. Allow location for Leodis in Settings, then retry.";

                case LocationAvailability.Disabled:
                    return "Location Services are off. Turn them on in Settings, then retry.";
            }

            if (status.HasFix && status.AgeSeconds > PositionFilter.MaxFixAgeSeconds)
            {
                return "GPS signal lost. Last fix " + Seconds(status.AgeSeconds) + " s ago.";
            }

            if (status.HasFix)
            {
                return "GPS ±" + Metres(status.AccuracyMetres) + " m · " + QualityWord(status.Quality);
            }

            switch (status.LastRejection)
            {
                case FixRejection.ApproximateLocation:
                    return "Approximate location only. Turn on Precise Location for Leodis in Settings.";

                case FixRejection.Inaccurate:
                    return status.WaitingSeconds >= NoFixAdviceSeconds
                        ? "GPS is still settling (±" + Metres(status.AccuracyMetres) + " m). Move to open sky, then retry."
                        : "GPS is still settling (±" + Metres(status.AccuracyMetres) + " m). Move to open sky.";

                default:
                    return status.WaitingSeconds >= NoFixAdviceSeconds
                        ? "No GPS fix after 30 s. Move to open sky, then retry."
                        : "Waiting for a GPS fix.";
            }
        }

        public static LocationTone Tone(in LocationStatus status)
        {
            if (status.Availability == LocationAvailability.Denied ||
                status.Availability == LocationAvailability.Disabled ||
                status.Availability == LocationAvailability.Idle)
            {
                return LocationTone.Bad;
            }

            if (status.HasFix && status.AgeSeconds > PositionFilter.MaxFixAgeSeconds)
            {
                return LocationTone.Bad;
            }

            if (status.HasFix)
            {
                switch (status.Quality)
                {
                    case FixQuality.Excellent:
                    case FixQuality.Good:
                        return LocationTone.Good;
                    case FixQuality.Fair:
                        return LocationTone.Caution;
                    default:
                        return LocationTone.Bad;
                }
            }

            if (status.LastRejection == FixRejection.ApproximateLocation ||
                status.LastRejection == FixRejection.Inaccurate)
            {
                return LocationTone.Bad;
            }

            return LocationTone.Neutral;
        }

        /// <summary>
        /// True when the player can do something useful: grant permission, turn services on,
        /// enable Precise Location, or retry after a fix has not arrived. The HUD and home screen
        /// use this to show the location-help action only when it has a purpose.
        /// </summary>
        public static bool RequiresAction(in LocationStatus status)
        {
            if (status.Availability == LocationAvailability.Idle ||
                status.Availability == LocationAvailability.Denied ||
                status.Availability == LocationAvailability.Disabled)
            {
                return true;
            }

            if (status.LastRejection == FixRejection.ApproximateLocation)
            {
                return true;
            }

            return !status.HasFix &&
                status.Availability != LocationAvailability.Starting &&
                status.WaitingSeconds >= NoFixAdviceSeconds;
        }

        /// <summary>A short heading for the location help sheet.</summary>
        public static string Heading(in LocationStatus status)
        {
            switch (status.Availability)
            {
                case LocationAvailability.Denied:
                    return "Location permission denied";
                case LocationAvailability.Disabled:
                    return "Location Services are off";
                case LocationAvailability.Idle:
                    return "Location has not started";
            }

            if (status.LastRejection == FixRejection.ApproximateLocation)
            {
                return "Turn on Precise Location";
            }

            if (!status.HasFix &&
                status.Availability != LocationAvailability.Starting &&
                status.WaitingSeconds >= NoFixAdviceSeconds)
            {
                return "No GPS fix yet";
            }

            return "Waiting for a GPS fix";
        }

        /// <summary>The longer, step-by-step explanation shown when location needs attention.</summary>
        public static string Guidance(in LocationStatus status)
        {
            switch (status.Availability)
            {
                case LocationAvailability.Denied:
                    return "Open Settings, choose Location, allow access while using Leodis, and switch on Precise Location. Then come back and tap Retry location.";

                case LocationAvailability.Disabled:
                    return "Open Settings and turn on Location Services. Then come back and tap Retry location.";

                case LocationAvailability.Idle:
                    return "Location has not started. Tap Retry location to ask for permission and begin updates.";
            }

            if (status.LastRejection == FixRejection.ApproximateLocation)
            {
                return "In Settings, open Location, choose Leodis and switch on Precise Location. Approximate location is too coarse to decide a capture fairly.";
            }

            if (!status.HasFix &&
                status.Availability != LocationAvailability.Starting &&
                status.WaitingSeconds >= NoFixAdviceSeconds)
            {
                return "The phone has not produced a usable GPS fix yet. Move outside, away from tall buildings and trees, and give the phone a clear view of the sky. Then tap Retry location.";
            }

            return "If a permission prompt is showing, choose Allow While Using the App. A first GPS fix can take a few seconds, especially indoors.";
        }

        private static string QualityWord(FixQuality quality)
        {
            switch (quality)
            {
                case FixQuality.Excellent:
                    return "excellent";
                case FixQuality.Good:
                    return "good";
                case FixQuality.Fair:
                    return "fair";
                case FixQuality.Poor:
                    return "poor, move to open sky";
                case FixQuality.Unusable:
                    return "unusable, move to open sky";
                case FixQuality.Approximate:
                    return "approximate";
                default:
                    return "no fix";
            }
        }

        private static int Metres(float accuracyMetres)
        {
            int metres = (int)Math.Round(accuracyMetres, MidpointRounding.AwayFromZero);
            return metres < 1 ? 1 : metres;
        }

        private static int Seconds(double seconds)
        {
            int value = (int)Math.Round(seconds, MidpointRounding.AwayFromZero);
            return value < 0 ? 0 : value;
        }
    }
}
