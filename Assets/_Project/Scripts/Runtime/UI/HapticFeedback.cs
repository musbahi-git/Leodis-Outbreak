using UnityEngine;

namespace LeodisOutbreak.UI
{
    /// <summary>
    /// Thumb-level confirmation for events the player should notice without staring at the
    /// screen: a reveal landing, or being caught. Silently does nothing where haptics are
    /// unavailable, so callers never need platform checks.
    /// </summary>
    public static class HapticFeedback
    {
        /// <summary>Mirrors the player's setting; set once when the profile loads.</summary>
        public static bool Enabled = true;

        public static void Pulse()
        {
            if (!Enabled)
            {
                return;
            }

#if UNITY_IOS || UNITY_ANDROID
            Handheld.Vibrate();
#endif
        }
    }
}
