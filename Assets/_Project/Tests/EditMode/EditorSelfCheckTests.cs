using LeodisOutbreak.EditorTools;
using NUnit.Framework;

namespace LeodisOutbreak.Tests
{
    /// <summary>
    /// Wraps the editor self-checks in NUnit so they run in the Test Runner and in a
    /// <c>-runTests -testPlatform EditMode</c> pass, not only through <c>-executeMethod</c>.
    /// The checks themselves live in the editor tools; this only reports their verdict.
    /// </summary>
    public sealed class EditorSelfCheckTests
    {
        [Test]
        public void ClientLogicPassesEveryCheck()
        {
            Assert.AreEqual(0, LogicSelfCheck.CountFailures(), "client logic checks failed");
        }

        [Test]
        public void BootstrapCarriesEveryRequiredElement()
        {
            Assert.AreEqual(0, UiContractCheck.CountProblems(), "the Bootstrap UI contract is broken");
        }
    }
}
