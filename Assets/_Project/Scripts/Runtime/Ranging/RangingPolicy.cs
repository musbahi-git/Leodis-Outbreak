using System.Globalization;
using LeodisOutbreak.Core;
using UnityEngine;

namespace LeodisOutbreak.Ranging
{
    /// <summary>
    /// Decides which nearby player is worth measuring against, and whether a
    /// measurement is current enough to report.
    /// <para>
    /// This is deliberately the whole of the client's ranging judgement. It never
    /// invents a distance and never decides a capture: the server owns that, and a
    /// number from here only ever travels as evidence.
    /// </para>
    /// </summary>
    public static class RangingPolicy
    {
        /// <summary>
        /// Mirrors the server's relay gate. Offering to pair with someone further
        /// away would only waste a request; the server checks the truth anyway.
        /// </summary>
        public const float PairingRadiusMetres = 20f;

        /// <summary>A distance older than this describes a moment that has passed.</summary>
        public const float MaxMeasurementAgeSeconds = 2.5f;

        /// <summary>Beyond this a reported distance is not believable in this game.</summary>
        public const float MaxPlausibleMetres = 60f;

        /// <summary>
        /// The closest player on the other side who is close enough to pair with,
        /// or null when there is nobody worth asking about.
        /// <para>
        /// Runners can see hunters live, so this finds them. A hunter cannot see a
        /// runner who has not been revealed, so hunters normally pair by answering
        /// a request the server relays instead.
        /// </para>
        /// </summary>
        public static PlayerView? NearestOpponent(SessionView view)
        {
            if (view == null || view.Players == null)
            {
                return null;
            }

            PlayerView? local = view.LocalPlayer;
            if (!local.HasValue || !local.Value.HasKnownPosition)
            {
                return null;
            }

            PlayerView me = local.Value;
            PlayerView? best = null;
            float bestDistance = PairingRadiusMetres;

            for (int i = 0; i < view.Players.Count; i++)
            {
                PlayerView candidate = view.Players[i];
                if (candidate.IsLocalPlayer || !candidate.HasKnownPosition)
                {
                    continue;
                }

                // Captures pair a hunter with a runner, so measuring a team-mate is wasted.
                if (candidate.Role == me.Role)
                {
                    continue;
                }

                float distance = Vector2.Distance(me.KnownPosition, candidate.KnownPosition);
                if (distance <= bestDistance)
                {
                    bestDistance = distance;
                    best = candidate;
                }
            }

            return best;
        }

        /// <summary>
        /// True when a measured distance is worth sending: a real number, inside the
        /// believable range, and recent enough to describe where the phones are now.
        /// </summary>
        public static bool IsMeasurementUsable(float metres, double ageSeconds)
        {
            if (float.IsNaN(metres) || float.IsInfinity(metres))
            {
                return false;
            }

            if (metres < 0f || metres > MaxPlausibleMetres)
            {
                return false;
            }

            return ageSeconds >= 0d && ageSeconds <= MaxMeasurementAgeSeconds;
        }

        /// <summary>Plain description of a measured gap, for the HUD and event log.</summary>
        public static string Describe(float metres)
        {
            if (float.IsNaN(metres) || metres < 0f)
            {
                return "distance unknown";
            }

            if (metres < 10f)
            {
                return metres.ToString("0.0", CultureInfo.InvariantCulture) + " m";
            }

            return Mathf.RoundToInt(metres) + " m";
        }
    }
}
