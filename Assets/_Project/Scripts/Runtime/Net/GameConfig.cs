using UnityEngine;

namespace LeodisOutbreak.Net
{
    /// <summary>
    /// Build-time settings for online play.
    /// <para>
    /// The server URL is a constant rather than a scene value because the Bootstrap scene is
    /// generated from code, so there is nowhere durable to type it in. Change
    /// <see cref="DefaultServerUrl"/> when the server moves; a debug override can also be set at
    /// runtime with <see cref="SetServerUrl"/> (kept in PlayerPrefs on the device).
    /// </para>
    /// </summary>
    public static class GameConfig
    {
        /// <summary>
        /// Base URL of the game server, without a trailing slash. Must be HTTPS for iOS builds:
        /// App Transport Security blocks plain HTTP.
        /// </summary>
        public const string DefaultServerUrl = "https://leodis-outbreak.onrender.com";

        private const string ServerUrlPrefKey = "leodis.serverUrl";

        public static string ServerUrl
        {
            get
            {
                string overrideUrl = PlayerPrefs.GetString(ServerUrlPrefKey, string.Empty);
                return string.IsNullOrEmpty(overrideUrl) ? DefaultServerUrl : overrideUrl;
            }
        }

        public static void SetServerUrl(string url)
        {
            if (string.IsNullOrEmpty(url))
            {
                PlayerPrefs.DeleteKey(ServerUrlPrefKey);
            }
            else
            {
                PlayerPrefs.SetString(ServerUrlPrefKey, url.TrimEnd('/'));
            }

            PlayerPrefs.Save();
        }
    }
}
