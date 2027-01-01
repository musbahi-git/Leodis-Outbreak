using System;
using UnityEngine;

namespace LeodisOutbreak.Location
{
    /// <summary>
    /// Opens the operating system's page for this app's permissions. The iOS deep link lands on
    /// Leodis in Settings so the player can grant location or Precise Location without hunting
    /// through the whole Settings app.
    /// </summary>
    public static class LocationSettings
    {
        /// <summary>Returns false only when the platform has no supported settings link.</summary>
        public static bool Open()
        {
#if UNITY_IOS && !UNITY_EDITOR
            Application.OpenURL("app-settings:");
            return true;
#elif UNITY_ANDROID && !UNITY_EDITOR
            try
            {
                using (var unityPlayer = new AndroidJavaClass("com.unity3d.player.UnityPlayer"))
                using (var activity = unityPlayer.GetStatic<AndroidJavaObject>("currentActivity"))
                using (var intent = new AndroidJavaObject(
                    "android.content.Intent",
                    "android.settings.APPLICATION_DETAILS_SETTINGS"))
                using (var uriClass = new AndroidJavaClass("android.net.Uri"))
                using (var uri = uriClass.CallStatic<AndroidJavaObject>(
                    "parse",
                    "package:" + Application.identifier))
                {
                    intent.Call<AndroidJavaObject>("setData", uri);
                    activity.Call("startActivity", intent);
                }

                return true;
            }
            catch (Exception error)
            {
                Debug.LogWarning("Leodis location: could not open app settings: " + error.Message);
                return false;
            }
#else
            Debug.Log("Leodis location: open the device settings for this app to change location permission.");
            return false;
#endif
        }
    }
}
