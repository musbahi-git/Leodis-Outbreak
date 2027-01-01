using System;

namespace LeodisOutbreak.Location
{
    /// <summary>How much the current fix can be trusted, in plain terms.</summary>
    public enum FixQuality
    {
        /// <summary>No usable fix, or the last one is too old to stand behind.</summary>
        None,
        /// <summary>The platform is only sharing an approximate location.</summary>
        Approximate,
        /// <summary>Better than nothing, but too coarse for a 12 m capture radius.</summary>
        Unusable,
        /// <summary>Marginal: usable for the map, risky for close-quarters play.</summary>
        Poor,
        /// <summary>Ordinary phone GPS.</summary>
        Fair,
        /// <summary>Good open-sky fix.</summary>
        Good,
        /// <summary>As good as a phone gets.</summary>
        Excellent
    }

    /// <summary>Why a raw fix was not accepted, so the UI can explain rather than just fail.</summary>
    public enum FixRejection
    {
        None,
        NoTimestamp,
        InvalidCoordinate,
        NullIsland,
        AccuracyMissing,
        ApproximateLocation,
        Inaccurate,
        Duplicate,
        ImplausibleSpeed
    }

    /// <summary>One raw position reading, exactly as the platform reported it.</summary>
    public struct GeoFix
    {
        public double Latitude;
        public double Longitude;

        /// <summary>Reported horizontal accuracy in metres, as a radius.</summary>
        public float AccuracyMetres;

        /// <summary>Platform timestamp for the reading, used only for ordering and deltas.</summary>
        public double TimestampSeconds;
    }

    /// <summary>
    /// Decides whether a raw GPS reading is fit to be used, and remembers the last good one.
    /// <para>
    /// The filter never moves, averages or smooths a coordinate. Every position it hands on is
    /// a reading the device actually produced, because a manhunt that invented positions would
    /// be unfair in a way nobody could appeal. Precision here comes from rejecting bad data:
    /// fixes with no accuracy, fixes that land at null island, fixes far coarser than the
    /// capture radius, and jumps that would require travelling faster than a car.
    /// </para>
    /// <para>
    /// The rejection rules deliberately mirror the server's own plausibility check so the two
    /// do not disagree about what counts as an impossible movement.
    /// </para>
    /// <para>
    /// This class is pure: it takes a clock reading as an argument and has no Unity dependency,
    /// so all of it is verified by the headless logic check rather than on a device.
    /// </para>
    /// </summary>
    public sealed class PositionFilter
    {
        /// <summary>Fixes coarser than this are never used: they would cause false captures.</summary>
        public const float MaxUsableAccuracyMetres = 75f;

        /// <summary>At or below this the fix is ordinary, trustworthy phone GPS.</summary>
        public const float FairAccuracyMetres = 30f;

        /// <summary>At or below this the fix is a good open-sky reading.</summary>
        public const float GoodAccuracyMetres = 15f;

        /// <summary>At or below this the fix is as precise as a phone is likely to get.</summary>
        public const float ExcellentAccuracyMetres = 8f;

        /// <summary>
        /// Beyond this the platform is almost certainly sharing an approximate location rather
        /// than a real fix, which is a different problem from a weak signal and needs a
        /// different message.
        /// </summary>
        public const float ApproximateAccuracyMetres = 500f;

        /// <summary>Matches the server's limit; anything faster than this is a glitch, not a player.</summary>
        public const double MaxPlausibleSpeedMetresPerSecond = 12.0;

        /// <summary>A fix older than this is no longer trusted for play.</summary>
        public const double MaxFixAgeSeconds = 20.0;

        /// <summary>
        /// After this many implausible jumps in a row the next one is accepted anyway, so a
        /// genuine re-fix (a tunnel exit, a phone that lost and regained GPS) cannot leave a
        /// player stuck reporting a position from minutes ago.
        /// </summary>
        public const int ResyncAfterRejections = 3;

        private GeoFix _fix;
        private bool _hasFix;
        private double _fixReceivedAtSeconds;
        private double _lastRawTimestamp;
        private bool _hasRawTimestamp;
        private int _consecutiveRejections;

        public bool HasFix => _hasFix;

        /// <summary>The last accepted reading. Only meaningful when <see cref="HasFix"/> is true.</summary>
        public GeoFix Fix => _fix;

        public FixRejection LastRejection { get; private set; } = FixRejection.None;

        public int ConsecutiveRejections => _consecutiveRejections;

        /// <summary>
        /// Offers a raw reading to the filter. Returns <see cref="FixRejection.None"/> when it
        /// was accepted, otherwise the reason it was not.
        /// </summary>
        /// <param name="raw">The reading exactly as the platform reported it.</param>
        /// <param name="receivedAtSeconds">
        /// A monotonic local clock reading. Platform timestamps are not comparable across
        /// devices or platforms, so age is measured against the caller's own clock.
        /// </param>
        public FixRejection Ingest(in GeoFix raw, double receivedAtSeconds)
        {
            FixRejection rejection = Evaluate(raw, receivedAtSeconds);
            LastRejection = rejection;
            return rejection;
        }

        /// <summary>Seconds since the last accepted reading, or infinity when there is none.</summary>
        public double AgeSeconds(double nowSeconds)
        {
            if (!_hasFix)
            {
                return double.PositiveInfinity;
            }

            double age = nowSeconds - _fixReceivedAtSeconds;
            return age > 0.0 ? age : 0.0;
        }

        /// <summary>True when there is no fix, or the last one is too old to stand behind.</summary>
        public bool IsStale(double nowSeconds)
        {
            return !_hasFix || AgeSeconds(nowSeconds) > MaxFixAgeSeconds;
        }

        public FixQuality Quality(double nowSeconds)
        {
            return Classify(_hasFix, _fix.AccuracyMetres, AgeSeconds(nowSeconds));
        }

        /// <summary>Forgets everything. Used when location stops or permission is lost.</summary>
        public void Reset()
        {
            _hasFix = false;
            _fix = default;
            _fixReceivedAtSeconds = 0.0;
            _hasRawTimestamp = false;
            _lastRawTimestamp = 0.0;
            _consecutiveRejections = 0;
            LastRejection = FixRejection.None;
        }

        /// <summary>Maps an accuracy and an age onto a quality band.</summary>
        public static FixQuality Classify(bool hasFix, float accuracyMetres, double ageSeconds)
        {
            if (!hasFix || ageSeconds > MaxFixAgeSeconds)
            {
                return FixQuality.None;
            }

            if (accuracyMetres > ApproximateAccuracyMetres)
            {
                return FixQuality.Approximate;
            }

            if (accuracyMetres > MaxUsableAccuracyMetres)
            {
                return FixQuality.Unusable;
            }

            if (accuracyMetres > FairAccuracyMetres)
            {
                return FixQuality.Poor;
            }

            if (accuracyMetres > GoodAccuracyMetres)
            {
                return FixQuality.Fair;
            }

            return accuracyMetres > ExcellentAccuracyMetres ? FixQuality.Good : FixQuality.Excellent;
        }

        private FixRejection Evaluate(in GeoFix raw, double receivedAtSeconds)
        {
            if (raw.TimestampSeconds <= 0.0 || double.IsNaN(raw.TimestampSeconds))
            {
                return FixRejection.NoTimestamp;
            }

            if (!GeoMath.IsValidLatitude(raw.Latitude) || !GeoMath.IsValidLongitude(raw.Longitude))
            {
                return FixRejection.InvalidCoordinate;
            }

            // A device occasionally reports 0,0 before its first real fix. Accepting it would
            // put the player in the Atlantic and get them eliminated for leaving the area.
            if (raw.Latitude == 0.0 && raw.Longitude == 0.0)
            {
                return FixRejection.NullIsland;
            }

            if (float.IsNaN(raw.AccuracyMetres) || raw.AccuracyMetres <= 0f)
            {
                return FixRejection.AccuracyMissing;
            }

            if (raw.AccuracyMetres > ApproximateAccuracyMetres)
            {
                return FixRejection.ApproximateLocation;
            }

            if (raw.AccuracyMetres > MaxUsableAccuracyMetres)
            {
                return FixRejection.Inaccurate;
            }

            // The platform repeats the same reading until it has a new one. That is not an
            // error, but it tells us nothing new, so it must not disturb the plausibility state.
            bool duplicate = _hasRawTimestamp && raw.TimestampSeconds == _lastRawTimestamp;
            _lastRawTimestamp = raw.TimestampSeconds;
            _hasRawTimestamp = true;
            if (duplicate)
            {
                return FixRejection.Duplicate;
            }

            if (_hasFix && WouldRequireImpossibleTravel(raw))
            {
                if (_consecutiveRejections < ResyncAfterRejections - 1)
                {
                    _consecutiveRejections++;
                    return FixRejection.ImplausibleSpeed;
                }
            }

            _fix = raw;
            _hasFix = true;
            _fixReceivedAtSeconds = receivedAtSeconds;
            _consecutiveRejections = 0;
            return FixRejection.None;
        }

        /// <summary>
        /// Mirrors the server's allowance: a movement is only impossible if it exceeds both the
        /// fastest a player could plausibly travel and twice the reported accuracy, plus a
        /// margin for ordinary GPS noise.
        /// </summary>
        private bool WouldRequireImpossibleTravel(in GeoFix raw)
        {
            double seconds = raw.TimestampSeconds - _fix.TimestampSeconds;
            if (seconds <= 0.25)
            {
                // Too close together to judge, or the clock went backwards.
                return false;
            }

            double travelled = GeoMath.DistanceMetres(_fix.Latitude, _fix.Longitude, raw.Latitude, raw.Longitude);
            double allowance = Math.Max(MaxPlausibleSpeedMetresPerSecond * seconds, raw.AccuracyMetres * 2.0) + 15.0;
            return travelled > allowance;
        }
    }
}
