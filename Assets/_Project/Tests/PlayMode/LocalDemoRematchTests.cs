using System.Linq;
using LeodisOutbreak.Core;
using LeodisOutbreak.Demo;
using NUnit.Framework;

namespace LeodisOutbreak.Tests
{
    /// <summary>
    /// Checks that the offline demo can replay a finished hunt without reloading the app or
    /// losing the settings it started with.
    /// </summary>
    public sealed class LocalDemoRematchTests
    {
        [Test]
        public void PlayAgainDoesNothingWhileTheHuntIsRunning()
        {
            var backend = new LocalDemoBackend();
            backend.StartSession(Config());

            backend.PlayAgain();

            Assert.AreEqual(SessionPhase.Running, backend.View.Phase);
            Assert.AreEqual(SessionOutcome.Undecided, backend.View.Outcome);
        }

        [Test]
        public void PlayAgainStartsAFreshHuntWithTheSameSettings()
        {
            var backend = new LocalDemoBackend();
            SessionConfig config = Config();
            backend.StartSession(config);
            int players = backend.View.Players.Count;

            backend.EndSession();
            Assert.AreEqual(SessionPhase.Ended, backend.View.Phase);
            Assert.AreEqual(SessionOutcome.Aborted, backend.View.Outcome);

            backend.PlayAgain();

            Assert.AreEqual(SessionPhase.Running, backend.View.Phase);
            Assert.AreEqual(SessionOutcome.Undecided, backend.View.Outcome);
            Assert.AreEqual(players, backend.View.Players.Count, "the same roster is replayed");
            Assert.AreEqual(config.AreaHalfExtentMetres, backend.View.AreaHalfExtentMetres);
            Assert.AreEqual(0f, backend.View.ElapsedSeconds, "the new hunt starts from zero");
            Assert.IsTrue(backend.View.Players.All(player => !player.IsCaptured));
            Assert.IsTrue(
                backend.View.RecentEvents.Any(line => line.Contains("Session started")),
                "the fresh hunt announces its start");
            Assert.IsFalse(
                backend.View.RecentEvents.Any(line => line.Contains("Session ended")),
                "the previous hunt's ending does not leak into the replay");
        }

        private static SessionConfig Config()
        {
            return new SessionConfig
            {
                DurationSeconds = 300f,
                RevealIntervalSeconds = 30f,
                RunnerCount = 3,
                HunterCount = 1,
                AreaHalfExtentMetres = 220f,
                RandomSeed = 17,
            };
        }
    }
}
