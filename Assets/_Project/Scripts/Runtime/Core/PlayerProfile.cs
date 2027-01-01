using UnityEngine;

namespace LeodisOutbreak.Core
{
    /// <summary>
    /// Small key/value store the profile is written through. Implemented on device by
    /// <see cref="PlayerPrefsStore"/>; tests can supply an in-memory replacement so profile
    /// behaviour is verifiable without touching Unity's device storage.
    /// </summary>
    public interface IProfileStore
    {
        string GetString(string key, string fallback);

        void SetString(string key, string value);

        bool GetBool(string key, bool fallback);

        void SetBool(string key, bool value);

        void DeleteKey(string key);

        void Save();
    }

    /// <summary>Profile storage backed by <see cref="PlayerPrefs"/>.</summary>
    public sealed class PlayerPrefsStore : IProfileStore
    {
        public string GetString(string key, string fallback)
        {
            return PlayerPrefs.HasKey(key) ? PlayerPrefs.GetString(key, fallback) : fallback;
        }

        public void SetString(string key, string value)
        {
            PlayerPrefs.SetString(key, value ?? string.Empty);
        }

        public bool GetBool(string key, bool fallback)
        {
            return PlayerPrefs.GetInt(key, fallback ? 1 : 0) != 0;
        }

        public void SetBool(string key, bool value)
        {
            PlayerPrefs.SetInt(key, value ? 1 : 0);
        }

        public void DeleteKey(string key)
        {
            PlayerPrefs.DeleteKey(key);
        }

        public void Save()
        {
            PlayerPrefs.Save();
        }
    }

    /// <summary>
    /// Everything remembered between launches: who the player is, the last session they
    /// joined, and their preferences. Deliberately tiny and free of game state — a session
    /// lives on the server, and a stale local copy of it would be a lie.
    /// </summary>
    public sealed class PlayerProfile
    {
        public const int MaxNameLength = 24;
        public const int SessionCodeLength = 6;
        public const int MaxServerUrlLength = 200;

        private const string NameKey = "leodis.profile.displayName";
        private const string LastCodeKey = "leodis.profile.lastSessionCode";
        private const string HapticsKey = "leodis.settings.haptics";
        private const string ReduceMotionKey = "leodis.settings.reduceMotion";
        private const string HighContrastKey = "leodis.settings.highContrast";
        private const string ServerUrlKey = "leodis.settings.serverUrl";

        public string DisplayName = string.Empty;
        public string LastSessionCode = string.Empty;
        public bool HapticsEnabled = true;
        public bool ReduceMotion;
        public bool HighContrast;
        public string ServerUrlOverride = string.Empty;

        public static PlayerProfile Load(IProfileStore store)
        {
            var profile = new PlayerProfile();
            if (store == null)
            {
                return profile;
            }

            profile.DisplayName = SanitiseName(store.GetString(NameKey, string.Empty));
            profile.LastSessionCode = SanitiseCode(store.GetString(LastCodeKey, string.Empty));
            profile.HapticsEnabled = store.GetBool(HapticsKey, true);
            profile.ReduceMotion = store.GetBool(ReduceMotionKey, false);
            profile.HighContrast = store.GetBool(HighContrastKey, false);
            string storedServerUrl = store.GetString(ServerUrlKey, string.Empty);
            profile.ServerUrlOverride = TrySanitiseServerUrl(storedServerUrl, out string serverUrl)
                ? serverUrl
                : string.Empty;
            return profile;
        }

        public void Save(IProfileStore store)
        {
            if (store == null)
            {
                return;
            }

            store.SetString(NameKey, SanitiseName(DisplayName));
            store.SetString(LastCodeKey, SanitiseCode(LastSessionCode));
            store.SetBool(HapticsKey, HapticsEnabled);
            store.SetBool(ReduceMotionKey, ReduceMotion);
            store.SetBool(HighContrastKey, HighContrast);
            store.SetString(
                ServerUrlKey,
                TrySanitiseServerUrl(ServerUrlOverride, out string serverUrl) ? serverUrl : string.Empty);
            store.Save();
        }

        public void Clear(IProfileStore store)
        {
            DisplayName = string.Empty;
            LastSessionCode = string.Empty;
            HapticsEnabled = true;
            ReduceMotion = false;
            HighContrast = false;
            ServerUrlOverride = string.Empty;

            if (store == null)
            {
                return;
            }

            store.DeleteKey(NameKey);
            store.DeleteKey(LastCodeKey);
            store.DeleteKey(HapticsKey);
            store.DeleteKey(ReduceMotionKey);
            store.DeleteKey(HighContrastKey);
            store.DeleteKey(ServerUrlKey);
            store.Save();
        }

        /// <summary>
        /// Trims a typed name, collapses internal whitespace and caps the length. Kept pure so
        /// the rules are testable and identical wherever a name is accepted.
        /// </summary>
        public static string SanitiseName(string raw)
        {
            if (string.IsNullOrEmpty(raw))
            {
                return string.Empty;
            }

            var builder = new System.Text.StringBuilder(MaxNameLength);
            bool lastWasSpace = false;
            for (int i = 0; i < raw.Length && builder.Length < MaxNameLength; i++)
            {
                char c = raw[i];
                if (char.IsWhiteSpace(c))
                {
                    if (builder.Length > 0 && !lastWasSpace)
                    {
                        builder.Append(' ');
                        lastWasSpace = true;
                    }

                    continue;
                }

                builder.Append(c);
                lastWasSpace = false;
            }

            return builder.ToString().TrimEnd(' ');
        }

        /// <summary>
        /// Normalises a session code to upper-case letters and digits, keeping at most six
        /// characters. Anything else the player pasted is discarded rather than sent on.
        /// </summary>
        public static string SanitiseCode(string raw)
        {
            if (string.IsNullOrEmpty(raw))
            {
                return string.Empty;
            }

            var builder = new System.Text.StringBuilder(SessionCodeLength);
            for (int i = 0; i < raw.Length && builder.Length < SessionCodeLength; i++)
            {
                char c = raw[i];
                if (c >= 'a' && c <= 'z')
                {
                    builder.Append((char)(c - 32));
                }
                else if ((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'))
                {
                    builder.Append(c);
                }
            }

            return builder.ToString();
        }

        /// <summary>
        /// Validates a field-test server address. An empty value is valid and means "use the
        /// build default"; anything accepted is an absolute http or https URL with no query or
        /// fragment, trimmed of a trailing slash so request paths join cleanly.
        /// </summary>
        public static bool TrySanitiseServerUrl(string raw, out string cleaned)
        {
            cleaned = string.Empty;
            if (string.IsNullOrWhiteSpace(raw))
            {
                return true;
            }

            string trimmed = raw.Trim();
            if (trimmed.Length > MaxServerUrlLength)
            {
                return false;
            }

            for (int i = 0; i < trimmed.Length; i++)
            {
                if (char.IsWhiteSpace(trimmed[i]))
                {
                    return false;
                }
            }

            if (!System.Uri.TryCreate(trimmed, System.UriKind.Absolute, out System.Uri uri))
            {
                return false;
            }

            if (uri.Scheme != System.Uri.UriSchemeHttp && uri.Scheme != System.Uri.UriSchemeHttps)
            {
                return false;
            }

            if (string.IsNullOrEmpty(uri.Host))
            {
                return false;
            }

            if (!string.IsNullOrEmpty(uri.Query) || !string.IsNullOrEmpty(uri.Fragment))
            {
                return false;
            }

            cleaned = trimmed.TrimEnd('/');
            return cleaned.Length > 0;
        }
    }
}
