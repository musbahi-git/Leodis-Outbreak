using System.Collections.Generic;
using LeodisOutbreak.Core;
using UnityEditor;
using UnityEngine;

namespace LeodisOutbreak.EditorTools
{
    /// <summary>
    /// Assertion-based checks for the client logic that has no Unity dependency: profile
    /// storage, input sanitising, and the wording and ordering rules the screens rely on.
    /// <para>
    /// These run headless in a couple of seconds, so behaviour can be verified on every
    /// change without spending a device build. The project has no test framework installed,
    /// so failures are reported through the log and the process exit code instead.
    /// </para>
    /// <para>
    /// Command line:
    /// Unity -batchmode -quit -projectPath . -executeMethod LeodisOutbreak.EditorTools.LogicSelfCheck.Run
    /// </para>
    /// </summary>
    public static class LogicSelfCheck
    {
        private static int _checks;
        private static int _failures;

        [MenuItem("Leodis/Validate/Logic Self Check", priority = 21)]
        public static void Run()
        {
            _checks = 0;
            _failures = 0;

            CheckNameSanitising();
            CheckCodeSanitising();
            CheckProfileRoundTrip();
            CheckLabels();
            CheckRoleBrief();
            CheckRoster();

            string summary = _checks + " checks, " + _failures + " failed";
            if (_failures == 0)
            {
                Debug.Log("[logic-check] OK: " + summary + ".");
            }
            else
            {
                Debug.LogError("[logic-check] FAILED: " + summary + ".");
            }

            if (Application.isBatchMode && _failures > 0)
            {
                EditorApplication.Exit(1);
            }
        }

        // ------------------------------------------------------------------ cases

        private static void CheckNameSanitising()
        {
            Equal("Ada Lovelace", PlayerProfile.SanitiseName("  Ada   Lovelace  "), "name is trimmed and inner spacing collapsed");
            Equal(string.Empty, PlayerProfile.SanitiseName(null), "null name becomes empty");
            Equal(string.Empty, PlayerProfile.SanitiseName("   "), "whitespace name becomes empty");
            Equal("Ada", PlayerProfile.SanitiseName("Ada"), "plain name is unchanged");
            Equal(PlayerProfile.MaxNameLength, PlayerProfile.SanitiseName(new string('a', 40)).Length, "long name is capped");
        }

        private static void CheckCodeSanitising()
        {
            Equal("AB12CD", PlayerProfile.SanitiseCode(" ab-12!cd9 "), "code is uppercased, stripped and capped");
            Equal("XYZ", PlayerProfile.SanitiseCode("xyz"), "lowercase code is uppercased");
            Equal(string.Empty, PlayerProfile.SanitiseCode(null), "null code becomes empty");
            Equal(string.Empty, PlayerProfile.SanitiseCode("---"), "punctuation-only code becomes empty");
        }

        private static void CheckProfileRoundTrip()
        {
            var store = new MemoryStore();
            var saved = new PlayerProfile
            {
                DisplayName = "  Ada   Lovelace ",
                LastSessionCode = "ab12cd",
                HapticsEnabled = false,
                ReduceMotion = true,
                ServerUrlOverride = "http://127.0.0.1:8080"
            };

            saved.Save(store);

            PlayerProfile loaded = PlayerProfile.Load(store);
            Equal("Ada Lovelace", loaded.DisplayName, "saved name is normalised and restored");
            Equal("AB12CD", loaded.LastSessionCode, "saved code is normalised and restored");
            Equal(false, loaded.HapticsEnabled, "haptics setting is restored");
            Equal(true, loaded.ReduceMotion, "reduce motion setting is restored");
            Equal("http://127.0.0.1:8080", loaded.ServerUrlOverride, "server override is restored");

            PlayerProfile empty = PlayerProfile.Load(new MemoryStore());
            Equal(string.Empty, empty.DisplayName, "a fresh install has no name");
            Equal(true, empty.HapticsEnabled, "haptics default to on");

            loaded.Clear(store);
            PlayerProfile cleared = PlayerProfile.Load(store);
            Equal(string.Empty, cleared.DisplayName, "clearing forgets the name");
            Equal(string.Empty, cleared.LastSessionCode, "clearing forgets the last code");
        }

        private static void CheckLabels()
        {
            Equal("Runner", SessionPresentation.RoleLabel(PlayerRole.Runner), "runner label");
            Equal("Hunter", SessionPresentation.RoleLabel(PlayerRole.Hunter), "hunter label");
            Equal("HUNT IN PROGRESS", SessionPresentation.PhaseLabel(SessionPhase.Running), "running phase label");
            Equal("SESSION OVER", SessionPresentation.PhaseLabel(SessionPhase.Ended), "ended phase label");
            Equal("LOBBY", SessionPresentation.PhaseLabel(SessionPhase.Lobby), "lobby phase label");
            Equal("Hunters win", SessionPresentation.OutcomeHeadline(SessionOutcome.AllRunnersCaptured), "hunters win headline");
            Equal("Runners survive", SessionPresentation.OutcomeHeadline(SessionOutcome.RunnersSurvived), "runners survive headline");
            Equal("Session ended", SessionPresentation.OutcomeHeadline(SessionOutcome.Aborted), "aborted headline");
            Equal("Session over", SessionPresentation.OutcomeHeadline(SessionOutcome.Undecided), "undecided headline");
        }

        private static void CheckRoleBrief()
        {
            var lobby = new SessionView { Phase = SessionPhase.Lobby };
            Equal("Waiting for the session to start.", SessionPresentation.RoleBrief(lobby), "lobby brief");

            var ended = new SessionView { Phase = SessionPhase.Ended };
            Equal("This session has finished.", SessionPresentation.RoleBrief(ended), "ended brief");

            SessionView running = RunningView(PlayerRole.Runner, false, true);
            Equal("Keep moving. Hunters only see where you were.", SessionPresentation.RoleBrief(running), "runner brief");

            SessionView hunting = RunningView(PlayerRole.Hunter, false, true);
            Equal("Close in on the last known runner positions.", SessionPresentation.RoleBrief(hunting), "hunter brief");

            SessionView caught = RunningView(PlayerRole.Hunter, true, true);
            Contains("You were caught.", SessionPresentation.RoleBrief(caught), "captured brief explains the new role");

            SessionView spectating = RunningView(PlayerRole.Runner, false, false);
            Equal("Watching this session.", SessionPresentation.RoleBrief(spectating), "no local player means watching");
        }

        private static void CheckRoster()
        {
            var view = new SessionView { Phase = SessionPhase.Running };
            view.Players.Add(Player("a", "Zoe", PlayerRole.Hunter, false, false));
            view.Players.Add(Player("b", "Amy", PlayerRole.Runner, false, false));
            view.Players.Add(Player("c", "Me", PlayerRole.Runner, true, false));
            view.Players.Add(Player("d", "Bob", PlayerRole.Runner, false, true));
            view.Players.Add(Player("e", "Ann", PlayerRole.Hunter, false, false));

            List<PlayerView> roster = SessionPresentation.BuildRoster(view);
            Equal(5, roster.Count, "roster keeps every player");
            Equal("Me", roster[0].DisplayName, "the local player is pinned first");
            Equal("Amy", roster[1].DisplayName, "free runners come next");
            Equal("Ann", roster[2].DisplayName, "then hunters alphabetically");
            Equal("Zoe", roster[3].DisplayName, "hunters stay alphabetical");
            Equal("Bob", roster[4].DisplayName, "caught players come last");

            Equal("still free", SessionPresentation.RosterState(roster[1]), "free runner state");
            Equal("hunting", SessionPresentation.RosterState(roster[2]), "hunter state");
            Equal("caught, now hunting", SessionPresentation.RosterState(roster[4]), "caught state");

            string before = SessionPresentation.RosterSignature(view);
            view.Players[3] = Player("d", "Bob", PlayerRole.Hunter, false, true);
            string after = SessionPresentation.RosterSignature(view);
            NotEqual(before, after, "the roster signature changes when a player is caught");
            Equal(after, SessionPresentation.RosterSignature(view), "the roster signature is stable when nothing changes");
        }

        // ------------------------------------------------------------------ helpers

        private static SessionView RunningView(PlayerRole role, bool captured, bool withLocalPlayer)
        {
            var view = new SessionView { Phase = SessionPhase.Running };
            if (withLocalPlayer)
            {
                view.Players.Add(Player("local", "Me", role, true, captured));
            }

            return view;
        }

        private static PlayerView Player(string id, string name, PlayerRole role, bool local, bool captured)
        {
            return new PlayerView
            {
                Id = id,
                DisplayName = name,
                Role = role,
                IsLocalPlayer = local,
                IsCaptured = captured
            };
        }

        private static void Equal(string expected, string actual, string what)
        {
            Record(expected == actual, what, "expected '" + expected + "' but got '" + actual + "'");
        }

        private static void Equal(int expected, int actual, string what)
        {
            Record(expected == actual, what, "expected " + expected + " but got " + actual);
        }

        private static void Equal(bool expected, bool actual, string what)
        {
            Record(expected == actual, what, "expected " + expected + " but got " + actual);
        }

        private static void Contains(string fragment, string actual, string what)
        {
            Record(actual != null && actual.Contains(fragment), what, "'" + actual + "' does not contain '" + fragment + "'");
        }

        private static void NotEqual(string a, string b, string what)
        {
            Record(a != b, what, "both values were '" + a + "'");
        }

        private static void Record(bool passed, string what, string detail)
        {
            _checks++;
            if (passed)
            {
                return;
            }

            _failures++;
            Debug.LogError("[logic-check] " + what + ": " + detail);
        }

        /// <summary>In-memory <see cref="IProfileStore"/> so profile logic is checked without PlayerPrefs.</summary>
        private sealed class MemoryStore : IProfileStore
        {
            private readonly Dictionary<string, string> _strings = new Dictionary<string, string>();
            private readonly Dictionary<string, bool> _bools = new Dictionary<string, bool>();

            public string GetString(string key, string fallback)
            {
                return _strings.TryGetValue(key, out string value) ? value : fallback;
            }

            public void SetString(string key, string value)
            {
                _strings[key] = value;
            }

            public bool GetBool(string key, bool fallback)
            {
                return _bools.TryGetValue(key, out bool value) ? value : fallback;
            }

            public void SetBool(string key, bool value)
            {
                _bools[key] = value;
            }

            public void DeleteKey(string key)
            {
                _strings.Remove(key);
                _bools.Remove(key);
            }

            public void Save()
            {
            }
        }
    }
}
