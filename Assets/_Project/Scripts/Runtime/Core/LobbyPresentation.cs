using System.Collections.Generic;
using System.Text;

namespace LeodisOutbreak.Core
{
    /// <summary>
    /// Wording and ordering for the lobby. Roles are deliberately absent here: the server
    /// assigns them when the hunt starts, so the lobby shows names only rather than claiming
    /// somebody is already a runner.
    /// </summary>
    public static class LobbyPresentation
    {
        /// <summary>Players with the local player first, then by display name.</summary>
        public static List<PlayerView> Ordered(IReadOnlyList<PlayerView> players)
        {
            var ordered = new List<PlayerView>(players != null ? players.Count : 0);
            if (players == null)
            {
                return ordered;
            }

            for (int i = 0; i < players.Count; i++)
            {
                ordered.Add(players[i]);
            }

            ordered.Sort(Compare);
            return ordered;
        }

        /// <summary>One roster row. The local player is always visible at a glance.</summary>
        public static string RosterLine(PlayerView player)
        {
            string name = string.IsNullOrEmpty(player.DisplayName) ? "Player" : player.DisplayName;
            return player.IsLocalPlayer ? name + " (you)" : name;
        }

        public static string CountText(int players)
        {
            int count = players < 0 ? 0 : players;
            return count == 1 ? "1 player in the lobby" : count + " players in the lobby";
        }

        public static string WaitingMessage(bool isOrganiser)
        {
            return isOrganiser ? string.Empty : "Waiting for the organiser to start.";
        }

        /// <summary>
        /// Only says welcome back when both remembered fields are present, so a first run or a
        /// cleared profile is never greeted as a return.
        /// </summary>
        public static string HomeStatus(PlayerProfile profile)
        {
            bool returning = profile != null &&
                !string.IsNullOrEmpty(profile.DisplayName) &&
                !string.IsNullOrEmpty(profile.LastSessionCode);
            return returning ? "Welcome back" : "Ready";
        }

        /// <summary>
        /// Changes whenever a row would change, so the roster is only rebuilt when something
        /// actually moved rather than on every poll.
        /// </summary>
        public static string RosterSignature(IReadOnlyList<PlayerView> players)
        {
            if (players == null || players.Count == 0)
            {
                return "0";
            }

            var builder = new StringBuilder(players.Count * 16);
            builder.Append(players.Count);
            for (int i = 0; i < players.Count; i++)
            {
                PlayerView player = players[i];
                builder.Append('|');
                builder.Append(player.Id);
                builder.Append(':');
                builder.Append(player.IsLocalPlayer ? '1' : '0');
                builder.Append(':');
                builder.Append(player.DisplayName);
            }

            return builder.ToString();
        }

        private static int Compare(PlayerView a, PlayerView b)
        {
            if (a.IsLocalPlayer != b.IsLocalPlayer)
            {
                return a.IsLocalPlayer ? -1 : 1;
            }

            return string.Compare(a.DisplayName, b.DisplayName, System.StringComparison.OrdinalIgnoreCase);
        }
    }
}
