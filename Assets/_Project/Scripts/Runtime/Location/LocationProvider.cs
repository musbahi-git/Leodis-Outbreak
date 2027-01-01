using System;
using UnityEngine;

namespace LeodisOutbreak.Location
{
    /// <summary>
    /// Wrapper over Unity's <see cref="Input.location"/> with explicit permission states and a
    /// precision pipeline in front of it.
    /// <para>
    /// On iOS the system permission prompt appears the first time location starts, and the
    /// result arrives asynchronously as <see cref="LocationServiceStatus.Failed"/> when the
    /// player declines. Callers should poll <see cref="Update"/> until the state settles rather
    /// than assuming a fix is available.
    /// </para>
    /// <para>
    /// Only foreground location is used. Tracking while the phone is locked needs a background
    /// location entitlement and extra App Store justification, which this build does not request.
    /// </para>
    /// </summary>
    public sealed class LocationProvider
    {
        public enum ProviderState
        {
            Idle,
            Starting,
            Running,
            Denied,
            Disabled
        }

        /// <summary>
        /// Requested accuracy. Unity documents 5–10 m as the best accuracy band and lower values
        /// as asking for more precision at more battery cost, so 1 m is a request for the finest
        /// fix the platform will give rather than a promise the hardware can meet.
        /// See https://docs.unity3d.com/Documentation/ScriptReference/LocationService.Start.html
        /// </summary>
        private const float RequestedAccuracyMetres = 1f;

        /// <summary>
        /// No minimum movement between updates. A distance filter would suppress updates while
        /// the player stands still, which looks identical to losing GPS — the one thing the
        /// precision readout must be able to tell apart. Every platform update costs battery,
        /// and a session is short, so freshness wins here.
        /// </summary>
        private const float RequestedUpdateDistanceMetres = 0f;

        /// <summary>Fixes coarser than this are never used: they would cause false captures.</summary>
        public const float MaxUsableAccuracyMetres = PositionFilter.MaxUsableAccuracyMetres;

        private readonly PositionFilter _filter = new PositionFilter();
        private float _lastRawAccuracyMetres;
        private double _waitingSinceSeconds;

        public ProviderState State { get; private set; } = ProviderState.Idle;

        public string Message { get; private set; } = string.Empty;

        public bool IsRunning => State == ProviderState.Running;

        /// <summary>Requests permission and starts updates. Safe to call repeatedly.</summary>
        public void Request()
        {
            if (State == ProviderState.Running || State == ProviderState.Starting)
            {
                return;
            }

            if (!Input.location.isEnabledByUser)
            {
                State = ProviderState.Disabled;
                Message = "Location services are switched off for this device.";
                _waitingSinceSeconds = 0;
                return;
            }

            Input.location.Start(RequestedAccuracyMetres, RequestedUpdateDistanceMetres);
            State = ProviderState.Starting;
            Message = "Waiting for location permission...";
            _waitingSinceSeconds = NowSeconds();
        }

        /// <summary>Advances the permission state machine. Call once per frame.</summary>
        public void Update()
        {
            if (State != ProviderState.Starting)
            {
                return;
            }

            switch (Input.location.status)
            {
                case LocationServiceStatus.Running:
                    State = ProviderState.Running;
                    Message = string.Empty;
                    break;

                case LocationServiceStatus.Failed:
                    State = ProviderState.Denied;
                    Message = "Location permission was denied. Allow it in Settings to play.";
                    _waitingSinceSeconds = 0;
                    _filter.Reset();
                    break;

                case LocationServiceStatus.Initializing:
                case LocationServiceStatus.Stopped:
                default:
                    break;
            }
        }

        /// <summary>
        /// Offers the platform's latest reading to the filter and returns the position to send,
        /// when there is one worth sending. A false return means "send nothing": the alternative
        /// would be inventing a position, which this client never does.
        /// </summary>
        public bool TryGetFix(out double latitude, out double longitude, out float accuracyMetres)
        {
            latitude = 0;
            longitude = 0;
            accuracyMetres = 0f;

            if (State != ProviderState.Running)
            {
                return false;
            }

            LocationInfo data = Input.location.lastData;

            var raw = new GeoFix
            {
                Latitude = data.latitude,
                Longitude = data.longitude,
                AccuracyMetres = data.horizontalAccuracy,
                TimestampSeconds = data.timestamp
            };

            if (data.horizontalAccuracy > 0f)
            {
                _lastRawAccuracyMetres = data.horizontalAccuracy;
            }

            _filter.Ingest(raw, NowSeconds());

            if (!_filter.HasFix)
            {
                accuracyMetres = _lastRawAccuracyMetres;
                return false;
            }

            // Keep reporting the last good reading while it is fresh: the player has not moved,
            // and the server reads a repeating position as standing still.
            if (_filter.IsStale(NowSeconds()))
            {
                accuracyMetres = _filter.Fix.AccuracyMetres;
                return false;
            }

            GeoFix fix = _filter.Fix;
            latitude = fix.Latitude;
            longitude = fix.Longitude;
            accuracyMetres = fix.AccuracyMetres;
            return true;
        }

        /// <summary>Current precision state, for the HUD and for diagnostics.</summary>
        public LocationStatus Status
        {
            get
            {
                double now = NowSeconds();
                LocationAvailability availability = AvailabilityFor(State);
                if (!_filter.HasFix)
                {
                    double waiting = 0;
                    if (_waitingSinceSeconds > 0 &&
                        (State == ProviderState.Starting || State == ProviderState.Running))
                    {
                        waiting = Math.Max(0, now - _waitingSinceSeconds);
                    }

                    return new LocationStatus
                    {
                        HasFix = false,
                        Quality = FixQuality.None,
                        AccuracyMetres = _lastRawAccuracyMetres,
                        AgeSeconds = double.PositiveInfinity,
                        LastRejection = _filter.LastRejection,
                        Availability = availability,
                        WaitingSeconds = waiting
                    };
                }

                GeoFix fix = _filter.Fix;
                return new LocationStatus
                {
                    HasFix = true,
                    Quality = _filter.Quality(now),
                    AccuracyMetres = fix.AccuracyMetres,
                    AgeSeconds = _filter.AgeSeconds(now),
                    LastRejection = _filter.LastRejection,
                    Availability = availability,
                    WaitingSeconds = 0
                };
            }
        }

        /// <summary>
        /// Stops and starts again after the player has changed permission or location settings.
        /// A denied platform service is allowed to fail again; this never invents a fix.
        /// </summary>
        public void Restart()
        {
            Stop();
            Request();
        }

        public void Stop()
        {
            if (State == ProviderState.Running || State == ProviderState.Starting)
            {
                Input.location.Stop();
            }

            State = ProviderState.Idle;
            Message = string.Empty;
            _filter.Reset();
            _lastRawAccuracyMetres = 0f;
            _waitingSinceSeconds = 0;
        }

        private static LocationAvailability AvailabilityFor(ProviderState state)
        {
            switch (state)
            {
                case ProviderState.Starting:
                    return LocationAvailability.Starting;
                case ProviderState.Running:
                    return LocationAvailability.Running;
                case ProviderState.Denied:
                    return LocationAvailability.Denied;
                case ProviderState.Disabled:
                    return LocationAvailability.Disabled;
                default:
                    return LocationAvailability.Idle;
            }
        }

        private static double NowSeconds()
        {
            return Time.realtimeSinceStartupAsDouble;
        }
    }
}
