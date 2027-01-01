using System;
using UnityEditor;
using UnityEngine;
using UnityEngine.UIElements;

namespace LeodisOutbreak.EditorTools
{
    /// <summary>
    /// Verifies that the runtime UI document still contains every element the app binds to.
    /// <para>
    /// <c>GameApp</c> looks its controls up by name at startup and disables itself when a
    /// required one is missing, which on a device looks like a blank screen. This check turns
    /// that into a fast, loud failure on the build machine instead. It also verifies each
    /// element is the type the code expects, so a Label accidentally changed to a Button is
    /// caught before it ships.
    /// </para>
    /// <para>
    /// Command line:
    /// Unity -batchmode -quit -projectPath . -executeMethod LeodisOutbreak.EditorTools.UiContractCheck.Run
    /// </para>
    /// </summary>
    public static class UiContractCheck
    {
        private const string UxmlPath = "Assets/_Project/UI/Bootstrap.uxml";

        private readonly struct Entry
        {
            public Entry(string name, Type type)
            {
                Name = name;
                Type = type;
            }

            public readonly string Name;
            public readonly Type Type;
        }

        /// <summary>Every element GameApp resolves, with the type it casts to.</summary>
        private static readonly Entry[] Required =
        {
            new Entry("safe-area", typeof(VisualElement)),
            new Entry("home-screen", typeof(VisualElement)),
            new Entry("status-label", typeof(Label)),
            new Entry("name-field", typeof(TextField)),
            new Entry("code-field", typeof(TextField)),
            new Entry("join-button", typeof(Button)),
            new Entry("host-button", typeof(Button)),
            new Entry("online-entry", typeof(VisualElement)),
            new Entry("lobby-panel", typeof(VisualElement)),
            new Entry("lobby-count", typeof(Label)),
            new Entry("lobby-roster", typeof(ScrollView)),
            new Entry("lobby-waiting", typeof(Label)),
            new Entry("leave-lobby-button", typeof(Button)),
            new Entry("online-spinner", typeof(VisualElement)),
            new Entry("online-retry-button", typeof(Button)),
            new Entry("home-location-alert", typeof(VisualElement)),
            new Entry("home-location-text", typeof(Label)),
            new Entry("home-location-button", typeof(Button)),
            new Entry("host-panel", typeof(VisualElement)),
            new Entry("host-code", typeof(Label)),
            new Entry("start-hosted-button", typeof(Button)),
            new Entry("online-status", typeof(Label)),
            new Entry("how-to-play-button", typeof(Button)),
            new Entry("copy-code-button", typeof(Button)),
            new Entry("start-button", typeof(Button)),
            new Entry("hud-screen", typeof(VisualElement)),
            new Entry("hud-phase", typeof(Label)),
            new Entry("hud-role", typeof(Label)),
            new Entry("hud-demo", typeof(Label)),
            new Entry("hud-brief", typeof(Label)),
            new Entry("hud-alert", typeof(Label)),
            new Entry("gps-status", typeof(Label)),
            new Entry("gps-help-button", typeof(Button)),
            new Entry("hud-timer", typeof(Label)),
            new Entry("hud-connection", typeof(Label)),
            new Entry("capture-banner", typeof(VisualElement)),
            new Entry("capture-detail", typeof(Label)),
            new Entry("capture-dismiss", typeof(Button)),
            new Entry("stat-runners", typeof(Label)),
            new Entry("stat-hunters", typeof(Label)),
            new Entry("stat-reveal", typeof(Label)),
            new Entry("event-log", typeof(VisualElement)),
            new Entry("hud-roster", typeof(ScrollView)),
            new Entry("end-button", typeof(Button)),
            new Entry("confirm-end", typeof(VisualElement)),
            new Entry("confirm-end-cancel", typeof(Button)),
            new Entry("confirm-end-yes", typeof(Button)),
            new Entry("radar-host", typeof(VisualElement)),
            new Entry("compass-host", typeof(VisualElement)),
            new Entry("help-screen", typeof(VisualElement)),
            new Entry("help-back-button", typeof(Button)),
            new Entry("location-screen", typeof(VisualElement)),
            new Entry("location-title", typeof(Label)),
            new Entry("location-body", typeof(Label)),
            new Entry("location-open-settings-button", typeof(Button)),
            new Entry("location-retry-button", typeof(Button)),
            new Entry("location-back-button", typeof(Button)),
            new Entry("end-screen", typeof(VisualElement)),
            new Entry("end-result", typeof(Label)),
            new Entry("end-summary", typeof(Label)),
            new Entry("end-personal", typeof(Label)),
            new Entry("end-best-zombie", typeof(Label)),
            new Entry("end-last-survivor", typeof(Label)),
            new Entry("end-roster", typeof(ScrollView)),
            new Entry("end-play-again", typeof(Button)),
            new Entry("end-note", typeof(Label)),
            new Entry("end-share-button", typeof(Button)),
            new Entry("home-button", typeof(Button)),
            new Entry("settings-button", typeof(Button)),
            new Entry("settings-screen", typeof(VisualElement)),
            new Entry("settings-name-field", typeof(TextField)),
            new Entry("settings-haptics", typeof(Button)),
            new Entry("settings-reduce-motion", typeof(Button)),
            new Entry("settings-high-contrast", typeof(Button)),
            new Entry("settings-server-field", typeof(TextField)),
            new Entry("settings-server-hint", typeof(Label)),
            new Entry("settings-status", typeof(Label)),
            new Entry("settings-reset-button", typeof(Button)),
            new Entry("settings-back-button", typeof(Button)),
            new Entry("settings-reset-confirm", typeof(VisualElement)),
            new Entry("settings-reset-cancel", typeof(Button)),
            new Entry("settings-reset-yes", typeof(Button))
        };

        [MenuItem("Leodis/Validate/UI Contract", priority = 20)]
        public static void Run()
        {
            string summary;
            int failures = Inspect(out summary);
            Finish(summary, failures);
        }

        /// <summary>
        /// Checks the Bootstrap tree and returns how many problems it found, without touching
        /// the batch-mode exit code. The NUnit wrapper uses this so a failure reports as a
        /// failed test rather than ending the test run.
        /// </summary>
        public static int CountProblems()
        {
            string summary;
            return Inspect(out summary);
        }

        private static int Inspect(out string summary)
        {
            var asset = AssetDatabase.LoadAssetAtPath<VisualTreeAsset>(UxmlPath);
            if (asset == null)
            {
                summary = "could not load " + UxmlPath;
                return 1;
            }

            VisualElement root = asset.Instantiate();
            if (root == null)
            {
                summary = "could not instantiate " + UxmlPath;
                return 1;
            }

            int failures = 0;
            for (int i = 0; i < Required.Length; i++)
            {
                Entry entry = Required[i];
                VisualElement element = root.Q(entry.Name);
                if (element == null)
                {
                    Debug.LogError("[ui-contract] Bootstrap.uxml is missing element '" + entry.Name + "'.");
                    failures++;
                    continue;
                }

                if (!entry.Type.IsInstanceOfType(element))
                {
                    Debug.LogError(
                        "[ui-contract] Element '" + entry.Name + "' should be " + entry.Type.Name +
                        " but is " + element.GetType().Name + ".");
                    failures++;
                }
            }

            summary = "checked " + Required.Length + " elements, " + failures + " problem(s)";
            return failures;
        }

        private static void Finish(string summary, int failures)
        {
            if (failures == 0)
            {
                Debug.Log("[ui-contract] OK: " + summary + ".");
            }
            else
            {
                Debug.LogError("[ui-contract] FAILED: " + summary + ".");
            }

            // Only force an exit code when running headless; the editor menu should survive.
            if (Application.isBatchMode && failures > 0)
            {
                EditorApplication.Exit(1);
            }
        }
    }
}
