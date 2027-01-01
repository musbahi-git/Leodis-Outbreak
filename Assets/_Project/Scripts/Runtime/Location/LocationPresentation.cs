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
    }

    /// <summary>
    /// Turns the location pipeline's state into one honest line of text. Pure, so every
    /// wording rule is covered by the headless checks rather than by squinting at a phone.
    /// </summary>
    public static class LocationPresentation
    {
        public static string Describe(in LocationStatus status)
        {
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
                    return "GPS is still settling (±" + Metres(status.AccuracyMetres) + " m). Move to open sky.";

                default:
                    return "Waiting for a GPS fix.";
            }
        }

        public static LocationTone Tone(in LocationStatus status)
        {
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
