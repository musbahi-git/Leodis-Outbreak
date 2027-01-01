using UnityEngine;

namespace LeodisOutbreak.Location
{
    /// <summary>
    /// Thin wrapper over Unity's <see cref="Input.location"/> with explicit permission states.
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

        /// <summary>Fixes worse than this are not sent: they would cause false captures.</summary>
        public const float MaxUsableAccuracyMetres = 75f;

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
                return;
            }

            // 5 m accuracy, 1 m movement filter: enough for a 12 m capture radius without
            // burning battery on continuous high-precision updates.
            Input.location.Start(5f, 1f);
            State = ProviderState.Starting;
            Message = "Waiting for location permission...";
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
                    break;

                case LocationServiceStatus.Initializing:
                case LocationServiceStatus.Stopped:
                default:
                    break;
            }
        }

        /// <summary>
        /// Returns the current position when it is good enough to send.
        /// A zero timestamp means the device has not produced a fix yet.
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
            if (data.timestamp <= 0.0)
            {
                return false;
            }

            // A device occasionally reports 0,0 before the first real fix. Sending that would
            // put the player in the Atlantic and get them eliminated for leaving the area.
            if (data.latitude == 0.0 && data.longitude == 0.0)
            {
                return false;
            }

            if (data.horizontalAccuracy <= 0f || data.horizontalAccuracy > MaxUsableAccuracyMetres)
            {
                accuracyMetres = data.horizontalAccuracy;
                return false;
            }

            latitude = data.latitude;
            longitude = data.longitude;
            accuracyMetres = data.horizontalAccuracy;
            return true;
        }

        public void Stop()
        {
            if (State == ProviderState.Running || State == ProviderState.Starting)
            {
                Input.location.Stop();
            }

            State = ProviderState.Idle;
            Message = string.Empty;
        }
    }
}
