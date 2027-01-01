using UnityEngine;
#if UNITY_IOS && !UNITY_EDITOR
using System.Runtime.InteropServices;
#endif

namespace LeodisOutbreak.Ranging
{
    /// <summary>
    /// The iOS implementation of <see cref="IRangingProvider"/>, over Apple's Nearby
    /// Interaction framework.
    /// <para>
    /// This is a thin translation layer: it forwards to the native plugin and never
    /// interprets a measurement. Every judgement about whether a distance is usable
    /// lives in <see cref="RangingPolicy"/>, and every decision about a capture lives
    /// on the server.
    /// </para>
    /// <para>
    /// On every other platform, and in the editor, it reports that ranging is not
    /// supported rather than pretending to measure anything.
    /// </para>
    /// </summary>
    public sealed class NativeRangingProvider : IRangingProvider
    {
        private bool _supportChecked;
        private bool _supported;
        private string _peerId = string.Empty;

        public bool IsSupported
        {
            get
            {
                if (!_supportChecked)
                {
                    _supportChecked = true;
#if UNITY_IOS && !UNITY_EDITOR
                    _supported = LeodisRangingIsSupported() != 0;
#else
                    _supported = false;
#endif
                }

                return _supported;
            }
        }

        public string LocalToken
        {
            get
            {
#if UNITY_IOS && !UNITY_EDITOR
                if (!IsSupported)
                {
                    return string.Empty;
                }

                string token = LeodisRangingLocalToken();
                return token ?? string.Empty;
#else
                return string.Empty;
#endif
            }
        }

        public string PeerId
        {
            get { return _peerId; }
        }

        public bool Start(string peerId, string peerToken)
        {
#if UNITY_IOS && !UNITY_EDITOR
            if (!IsSupported || string.IsNullOrEmpty(peerId) || string.IsNullOrEmpty(peerToken))
            {
                return false;
            }

            EnsureBridge();
            if (LeodisRangingStart(peerId, peerToken) == 0)
            {
                return false;
            }

            _peerId = peerId;
            return true;
#else
            return false;
#endif
        }

        public void Stop()
        {
#if UNITY_IOS && !UNITY_EDITOR
            if (IsSupported)
            {
                LeodisRangingStop();
            }
#endif
            _peerId = string.Empty;
        }

        public bool TryGetDistance(out float metres, out double ageSeconds)
        {
            metres = -1f;
            ageSeconds = -1d;

#if UNITY_IOS && !UNITY_EDITOR
            if (!IsSupported || string.IsNullOrEmpty(_peerId))
            {
                return false;
            }

            float measured = LeodisRangingDistance();
            double age = LeodisRangingAge();
            if (!RangingPolicy.IsMeasurementUsable(measured, age))
            {
                return false;
            }

            metres = measured;
            ageSeconds = age;
            return true;
#else
            return false;
#endif
        }

#if UNITY_IOS && !UNITY_EDITOR
        private static void EnsureBridge()
        {
            if (RangingBridge.Exists)
            {
                return;
            }

            var host = new GameObject("LeodisRanging");
            Object.DontDestroyOnLoad(host);
            host.AddComponent<RangingBridge>();
        }

        [DllImport("__Internal")]
        private static extern int LeodisRangingIsSupported();

        [DllImport("__Internal")]
        private static extern string LeodisRangingLocalToken();

        [DllImport("__Internal")]
        private static extern int LeodisRangingStart(string peerId, string peerTokenBase64);

        [DllImport("__Internal")]
        private static extern void LeodisRangingStop();

        [DllImport("__Internal")]
        private static extern float LeodisRangingDistance();

        [DllImport("__Internal")]
        private static extern double LeodisRangingAge();
#endif
    }

    /// <summary>
    /// Holds the native plugin's messages. The plugin calls UnitySendMessage on a
    /// GameObject named "LeodisRanging"; this component is that receiver. The text is
    /// only ever logged and stored — no message here changes game state, because a
    /// phone cannot decide a capture.
    /// </summary>
    public sealed class RangingBridge : MonoBehaviour
    {
        /// <summary>The most recent problem the radio reported, for the HUD and logs.</summary>
        public static string LastError { get; private set; } = string.Empty;

        /// <summary>The live bridge, set when the host object wakes.</summary>
        public static RangingBridge Instance { get; private set; }

        public static bool Exists
        {
            get { return Instance != null; }
        }

        private void Awake()
        {
            Instance = this;
        }

        public void OnRangingError(string message)
        {
            LastError = string.IsNullOrEmpty(message) ? "Ranging stopped." : message;
            Debug.LogWarning("Leodis ranging: " + LastError);
        }

        public void OnRangingLost(string message)
        {
            Debug.Log("Leodis ranging lost: " + message);
        }

        public void OnRangingSuspended(string message)
        {
            Debug.Log("Leodis ranging suspended: " + message);
        }

        public void OnRangingResumed(string message)
        {
            Debug.Log("Leodis ranging resumed: " + message);
        }

        public void OnRangingDistance(string distanceMetres)
        {
            // The distance itself is read back from the plugin when it is needed; this
            // callback exists so the value has somewhere to arrive and be logged.
            float parsed;
            if (float.TryParse(distanceMetres, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out parsed))
            {
                Debug.Log("Leodis ranging: " + RangingPolicy.Describe(parsed));
            }
        }
    }
}
