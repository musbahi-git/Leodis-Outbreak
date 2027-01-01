using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;

namespace LeodisOutbreak.EditorTools
{
    /// <summary>
    /// Configures the Editor-side Unity Remote connection used for iPhone playtesting.
    /// <para>
    /// Unity Remote runs the project in the Editor and streams the device screen and inputs over
    /// USB, so no signed iOS build is involved. The generic iOS option accepts any connected
    /// iPhone and avoids storing a machine-specific device identifier in the repository.
    /// </para>
    /// </summary>
    public static class UnityRemoteSetup
    {
        public const string IosDevice = "Any iOS Device";

        [MenuItem("Leodis/Playtest/Configure Unity Remote for iOS")]
        public static void ConfigureForIos()
        {
            string previous = EditorSettings.unityRemoteDevice;
            EditorSettings.unityRemoteDevice = IosDevice;
            AssetDatabase.SaveAssets();

            string configured = EditorSettings.unityRemoteDevice;
            if (configured != IosDevice)
            {
                Debug.LogError(
                    "Leodis: Unity Remote device did not change to '" + IosDevice +
                    "'. The Editor reported '" + configured + "' instead.");
                return;
            }

            Debug.Log(
                "Leodis: Unity Remote device set to '" + configured +
                "' (was '" + previous + "'). Open Unity Remote 5 on the iPhone, then press Play.");
        }

        /// <summary>
        /// Opens the bootstrap scene and enters Play Mode for a Unity Remote session. The Editor
        /// device is configured first so the phone's touch and location input are available.
        /// </summary>
        [MenuItem("Leodis/Playtest/Start Unity Remote Playtest")]
        public static void StartPlaytest()
        {
            ConfigureForIos();

            if (EditorApplication.isPlayingOrWillChangePlaymode)
            {
                Debug.Log("Leodis: Play Mode is already running.");
                return;
            }

            if (EditorSceneManager.GetActiveScene().path != BootstrapSceneBuilder.ScenePath)
            {
                EditorSceneManager.OpenScene(BootstrapSceneBuilder.ScenePath, OpenSceneMode.Single);
            }

            Debug.Log("Leodis: entering Play Mode for Unity Remote.");
            EditorApplication.EnterPlaymode();
        }

        /// <summary>
        /// Starts a playtest from the command line so the Editor UI is never touched:
        /// <c>Unity.exe -projectPath . -buildTarget iOS -executeMethod
        /// LeodisOutbreak.EditorTools.UnityRemoteSetup.StartPlaytestFromCommandLine</c>.
        /// <para>
        /// Unity runs the execute method while the project is still importing, and entering Play
        /// Mode at that moment is unreliable. The request is therefore deferred until compilation
        /// and asset updating have both finished.
        /// </para>
        /// </summary>
        public static void StartPlaytestFromCommandLine()
        {
            EditorApplication.CallbackFunction startWhenReady = null;
            startWhenReady = () =>
            {
                if (EditorApplication.isCompiling || EditorApplication.isUpdating)
                {
                    return;
                }

                EditorApplication.update -= startWhenReady;
                Debug.Log("Leodis: command-line playtest request is now running.");
                StartPlaytest();
            };

            EditorApplication.update += startWhenReady;
        }
    }
}
