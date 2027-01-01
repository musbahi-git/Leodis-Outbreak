using System.Globalization;
using UnityEngine;

namespace LeodisOutbreak.Core
{
    /// <summary>Why the compass has, or has not, got a bearing to show.</summary>
    public enum CompassStatus
    {
        /// <summary>The local player's own position is unknown, so no bearing can be honest.</summary>
        NoFix,

        /// <summary>The player knows where they are, but no opponent position is available.</summary>
        NoTarget,

        /// <summary>A bearing and a distance are ready to show.</summary>
        Ready
    }

    /// <summary>
    /// One reading for the HUD compass: which opponent it points at, how far away they were,
    /// and how old that position is.
    /// <para>
    /// Bearings are degrees clockwise from north, worked out in the session's local metre grid
    /// where x is east and y is north. Over a city that arithmetic is exact enough that the
    /// needle cannot be the thing that is wrong.
    /// </para>
    /// </summary>
    public readonly struct CompassReading
    {
        public CompassReading(
            CompassStatus status,
            string id,
            string name,
            PlayerRole role,
            float metres,
            float bearingDegrees,
            float ageSeconds)
        {
            Status = status;
            Id = id ?? string.Empty;
            Name = name ?? string.Empty;
            Role = role;
            Metres = metres;
            BearingDegrees = bearingDegrees;
            AgeSeconds = ageSeconds;
        }

        public readonly CompassStatus Status;
        public readonly string Id;
        public readonly string Name;
        public readonly PlayerRole Role;
        public readonly float Metres;
        public readonly float BearingDegrees;
        public readonly float AgeSeconds;

        public bool HasBearing => Status == CompassStatus.Ready;

        public static CompassReading None(CompassStatus status)
        {
            return new CompassReading(status, string.Empty, string.Empty, PlayerRole.Runner, 0f, 0f, 0f);
        }
    }

    /// <summary>
    /// Decides what the compass points at, and words the readout.
    /// <para>
    /// A runner is pointed at the nearest hunter, because that is the danger. A hunter is
    /// pointed at the nearest runner whose reveal position is known, because that is the prey.
    /// Nothing is invented: when either end of the bearing is unknown the compass says so
    /// rather than pointing somewhere plausible.
    /// </para>
    /// </summary>
    public static class CompassPolicy
    {
        /// <summary>Age at which a revealed position is called out as old in the readout.</summary>
        public const float NoticeableAgeSeconds = 5f;

        public static CompassReading Nearest(SessionView view)
        {
            if (view == null)
            {
                return CompassReading.None(CompassStatus.NoFix);
            }

            PlayerView? local = view.LocalPlayer;
            if (!local.HasValue || !local.Value.HasKnownPosition)
            {
                return CompassReading.None(CompassStatus.NoFix);
            }

            PlayerView me = local.Value;
            bool found = false;
            PlayerView best = default;
            float bestDistance = float.MaxValue;

            for (int i = 0; i < view.Players.Count; i++)
            {
                PlayerView candidate = view.Players[i];
                if (candidate.IsLocalPlayer || candidate.Role == me.Role || !candidate.HasKnownPosition)
                {
                    continue;
                }

                float distance = Vector2.Distance(me.KnownPosition, candidate.KnownPosition);
                if (distance < bestDistance)
                {
                    bestDistance = distance;
                    best = candidate;
                    found = true;
                }
            }

            if (!found)
            {
                return CompassReading.None(CompassStatus.NoTarget);
            }

            Vector2 delta = best.KnownPosition - me.KnownPosition;
            float bearing = Mathf.Atan2(delta.x, delta.y) * Mathf.Rad2Deg;
            if (bearing < 0f)
            {
                bearing += 360f;
            }

            float age = Mathf.Max(0f, view.ElapsedSeconds - best.KnownPositionTime);
            return new CompassReading(
                CompassStatus.Ready,
                best.Id,
                best.DisplayName,
                best.Role,
                bestDistance,
                bearing,
                age);
        }

        /// <summary>Distance in metres, with one decimal place under ten metres.</summary>
        public static string Distance(CompassReading reading)
        {
            if (reading.Status != CompassStatus.Ready)
            {
                return string.Empty;
            }

            float metres = Mathf.Max(0f, reading.Metres);
            if (metres < 10f)
            {
                return metres.ToString("0.0", CultureInfo.InvariantCulture) + " m";
            }

            return Mathf.RoundToInt(metres).ToString(CultureInfo.InvariantCulture) + " m";
        }

        /// <summary>
        /// The line under the dial: who is being pointed at, and how fresh that position is.
        /// A stale reveal is said out loud, because a needle aimed at old news is a different
        /// promise from one aimed at a live hunter.
        /// </summary>
        public static string Caption(CompassReading reading)
        {
            switch (reading.Status)
            {
                case CompassStatus.NoFix:
                    return "NO FIX";
                case CompassStatus.NoTarget:
                    return "NO TARGET";
                default:
                    string caption = "NEAREST " + SessionPresentation.RoleLabel(reading.Role).ToUpperInvariant();
                    if (reading.AgeSeconds >= NoticeableAgeSeconds)
                    {
                        caption += " · " +
                            Mathf.RoundToInt(reading.AgeSeconds).ToString(CultureInfo.InvariantCulture) +
                            " s OLD";
                    }

                    return caption;
            }
        }
    }
}
