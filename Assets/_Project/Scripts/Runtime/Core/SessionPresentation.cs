using System;
using System.Collections.Generic;
using System.Text;

namespace LeodisOutbreak.Core
{
    /// <summary>
    /// Turns a <see cref="SessionView"/> into the words and orderings the screens show.
    /// <para>
    /// This class formats state; it never decides state. Nothing here can capture a player,
    /// start a reveal or change a role — every line it produces is a restatement of a field
    /// the backend already published.
    /// </para>
    /// </summary>
    public static class SessionPresentation
    {
        public static string RoleLabel(PlayerRole role)
        {
            return role == PlayerRole.Runner ? "Runner" : "Hunter";
        }

        public static string PhaseLabel(SessionPhase phase)
        {
            switch (phase)
            {
                case SessionPhase.Running:
                    return "HUNT IN PROGRESS";
                case SessionPhase.Ended:
                    return "SESSION OVER";
                default:
                    return "LOBBY";
            }
        }

        /// <summary>One line telling the player what to do right now.</summary>
        public static string RoleBrief(SessionView view)
        {
            if (view == null)
            {
                return string.Empty;
            }

            if (view.Phase == SessionPhase.Ended)
            {
                return "This session has finished.";
            }

            if (view.Phase == SessionPhase.Lobby)
            {
                return "Waiting for the session to start.";
            }

            PlayerView? local = view.LocalPlayer;
            if (!local.HasValue)
            {
                return "Watching this session.";
            }

            PlayerView me = local.Value;
            if (me.IsCaptured)
            {
                return "You were caught. Hunt a runner down to convert them.";
            }

            if (me.Role == PlayerRole.Runner)
            {
                return "Keep moving. Hunters only see where you were.";
            }

            return "Close in on the last known runner positions.";
        }

        /// <summary>
        /// The warning a hunted runner sees when the server has measured a hunter close by. Empty
        /// when nobody is near, so a caller can hide the banner by testing the text.
        /// </summary>
        public static string AlertText(SessionView view)
        {
            if (view == null || !view.HunterNear)
            {
                return string.Empty;
            }

            int metres = Math.Max(0, view.HunterDistanceMetres);
            string who = string.IsNullOrEmpty(view.HunterName)
                ? "A zombie is " + metres + " m away."
                : view.HunterName + " is " + metres + " m away.";
            return "A zombie is nearby! " + who;
        }

        /// <summary>
        /// Second line of the capture banner: what being caught changed, in the present tense.
        /// Empty when the player has not been caught, so the banner can never claim otherwise.
        /// </summary>
        public static string CaptureDetail(PlayerView? player)
        {
            if (!player.HasValue || !player.Value.IsCaptured)
            {
                return string.Empty;
            }

            return "You are a hunter now. Catch a runner to convert them.";
        }

        public static string OutcomeHeadline(SessionOutcome outcome)
        {
            switch (outcome)
            {
                case SessionOutcome.RunnersSurvived:
                    return "Runners survive";
                case SessionOutcome.AllRunnersCaptured:
                    return "Hunters win";
                case SessionOutcome.Aborted:
                    return "Session ended";
                default:
                    return "Session over";
            }
        }

        /// <summary>Short state word for one row of the results roster.</summary>
        public static string RosterState(PlayerView player)
        {
            if (player.IsCaptured)
            {
                return "caught, now hunting";
            }

            return player.Role == PlayerRole.Runner ? "still free" : "hunting";
        }

        /// <summary>One compact HUD roster entry naming a player and their part in the hunt.</summary>
        public static string HudRosterLine(PlayerView player)
        {
            string name = player.DisplayName + (player.IsLocalPlayer ? " (you)" : string.Empty);
            string line = name + " - " + RoleLabel(player.Role);
            return player.IsCaptured ? line + " - caught" : line;
        }

        /// <summary>
        /// Roster order for the results screen: you first, then runners still free, then
        /// hunters, then anyone caught — each group alphabetical so the list is stable.
        /// </summary>
        public static List<PlayerView> BuildRoster(SessionView view)
        {
            var roster = new List<PlayerView>();
            if (view == null || view.Players == null)
            {
                return roster;
            }

            for (int i = 0; i < view.Players.Count; i++)
            {
                roster.Add(view.Players[i]);
            }

            roster.Sort(CompareRoster);
            return roster;
        }

        /// <summary>
        /// Changes whenever anything the roster displays changes, so the UI can rebuild rows
        /// only when it must instead of every frame.
        /// </summary>
        public static string RosterSignature(SessionView view)
        {
            if (view == null || view.Players == null)
            {
                return string.Empty;
            }

            var builder = new StringBuilder(view.Players.Count * 16);
            for (int i = 0; i < view.Players.Count; i++)
            {
                PlayerView player = view.Players[i];
                builder.Append(player.Id);
                builder.Append(':');
                builder.Append(player.DisplayName);
                builder.Append(':');
                builder.Append((int)player.Role);
                builder.Append(player.IsCaptured ? '!' : '.');
                builder.Append(player.IsLocalPlayer ? '*' : '.');
                builder.Append('|');
            }

            return builder.ToString();
        }

        private static int CompareRoster(PlayerView a, PlayerView b)
        {
            if (a.IsLocalPlayer != b.IsLocalPlayer)
            {
                return a.IsLocalPlayer ? -1 : 1;
            }

            int rankA = RosterRank(a);
            int rankB = RosterRank(b);
            if (rankA != rankB)
            {
                return rankA.CompareTo(rankB);
            }

            return string.Compare(a.DisplayName, b.DisplayName, StringComparison.OrdinalIgnoreCase);
        }

        private static int RosterRank(PlayerView player)
        {
            if (player.IsCaptured)
            {
                return 2;
            }

            return player.Role == PlayerRole.Runner ? 0 : 1;
        }

        /// <summary>
        /// The one line on the results screen that is about this player rather than the
        /// session. It never guesses: a capture time is only mentioned when one was seen.
        /// </summary>
        public static string PersonalResult(SessionView view, string capturedAtClock)
        {
            if (view == null)
            {
                return string.Empty;
            }

            PlayerView? local = view.LocalPlayer;
            if (!local.HasValue)
            {
                return "You watched this one.";
            }

            PlayerView player = local.Value;
            if (player.IsCaptured)
            {
                return string.IsNullOrEmpty(capturedAtClock)
                    ? "You were caught and joined the hunt."
                    : "You were caught at " + capturedAtClock + " and joined the hunt.";
            }

            return player.Role == PlayerRole.Runner
                ? "You survived the hunt."
                : "You hunted from the start.";
        }

        /// <summary>
        /// End-of-hunt trophy lines, in the order the results screen shows them. A trophy with
        /// no winner is omitted rather than rendered with a blank name.
        /// </summary>
        public static List<string> AwardLines(SessionView view)
        {
            List<string> lines = new List<string>();
            if (view == null)
            {
                return lines;
            }

            if (!string.IsNullOrEmpty(view.BestZombieName))
            {
                int captures = Math.Max(0, view.BestZombieCaptures);
                string catches = captures == 1 ? "1 catch" : captures + " catches";
                lines.Add("Best zombie: " + view.BestZombieName + " (" + catches + ")");
            }

            if (!string.IsNullOrEmpty(view.LastSurvivorName))
            {
                lines.Add("Last survivor: " + view.LastSurvivorName);
            }
            else if (!string.IsNullOrEmpty(view.SurvivorNames))
            {
                lines.Add("Survivors: " + view.SurvivorNames);
            }

            return lines;
        }

        /// <summary>
        /// A short, plain-text result a player can paste into a group chat. It stays free of
        /// markup so it reads correctly wherever it lands.
        /// </summary>
        public static string ShareSummary(SessionView view)
        {
            if (view == null)
            {
                return string.Empty;
            }

            int captured = 0;
            for (int i = 0; i < view.Players.Count; i++)
            {
                if (view.Players[i].IsCaptured)
                {
                    captured++;
                }
            }

            string summary = "Leodis: Outbreak - " + OutcomeHeadline(view.Outcome) + "\n" +
                Clock(view.ElapsedSeconds) + " played, " + captured + " caught, " +
                view.CountRole(PlayerRole.Runner) + " still free, " +
                view.RevealsPublished + " reveals";

            List<string> awards = AwardLines(view);
            for (int i = 0; i < awards.Count; i++)
            {
                summary += "\n" + awards[i];
            }

            return summary;
        }

        private static string Clock(float seconds)
        {
            int total = (int)Math.Ceiling(Math.Max(0.0, seconds));
            return (total / 60).ToString("00") + ":" + (total % 60).ToString("00");
        }
    }
}
