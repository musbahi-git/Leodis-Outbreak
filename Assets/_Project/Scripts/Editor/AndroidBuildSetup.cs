using System.IO;
using UnityEditor;
using UnityEditor.Build.Reporting;
using UnityEngine;

namespace LeodisOutbreak.EditorTools
{
    /// <summary>
    /// Android settings that live in ProjectSettings, plus a one-click APK build.
    /// <para>
    /// For Unity Build Automation, call <see cref="Apply"/> as a pre-build method:
    /// -executeMethod LeodisOutbreak.EditorTools.AndroidBuildSetup.Apply
    /// </para>
    /// </summary>
    public static class AndroidBuildSetup
    {
        public const string ScenePath = "Assets/_Project/Scenes/Bootstrap.unity";
        public const string OutputDirectory = "Builds/Android";
        public const string ApkPath = OutputDirectory + "/LeodisOutbreak.apk";

        // Must match ProjectSettings.asset. Written here too so the menu item repairs the file if
        // Unity ever resets it, exactly as IosBuildSetup does for the usage description.
        public const string ApplicationIdentifier = "com.musbahi.leodisoutbreak";
        public const int MinimumSdkVersion = 26;

        [MenuItem("Leodis/Setup/Apply Android Player Settings")]
        public static void Apply()
        {
            if (PlayerSettings.GetApplicationIdentifier(BuildTargetGroup.Android) != ApplicationIdentifier)
            {
                PlayerSettings.SetApplicationIdentifier(BuildTargetGroup.Android, ApplicationIdentifier);
            }

            if ((int)PlayerSettings.Android.minSdkVersion != MinimumSdkVersion)
            {
                PlayerSettings.Android.minSdkVersion = (AndroidSdkVersions)MinimumSdkVersion;
            }

            // A plain APK installs from a file transfer or a download link, which is what testing
            // on a phone needs. An App Bundle only installs through Google Play.
            EditorUserBuildSettings.buildAppBundle = false;

            AssetDatabase.SaveAssets();
            Debug.Log("Leodis: Android player settings applied. Package " + ApplicationIdentifier +
                      ", minimum SDK " + MinimumSdkVersion + ".");
        }

        /// <summary>
        /// Builds Builds/Android/LeodisOutbreak.apk. Needs the Android Build Support module
        /// (SDK, NDK and OpenJDK) installed for this editor version. Debug signing is Unity's
        /// default, so no keystore is read, written or committed.
        /// </summary>
        [MenuItem("Leodis/Build/Android APK")]
        public static void BuildAndroid()
        {
            if (!BuildPipeline.IsBuildTargetSupported(BuildTargetGroup.Android, BuildTarget.Android))
            {
                Debug.LogError("Leodis: the Android build module is not installed for this editor. " +
                               "Install Android Build Support from Unity Hub, including the SDK, " +
                               "NDK and OpenJDK sub-modules, or build on Unity Build Automation.");
                return;
            }

            Apply();

            if (!EditorUserBuildSettings.SwitchActiveBuildTarget(BuildTargetGroup.Android, BuildTarget.Android))
            {
                Debug.LogError("Leodis: could not switch the active build target to Android.");
                return;
            }

            Directory.CreateDirectory(OutputDirectory);

            var options = new BuildPlayerOptions
            {
                scenes = new[] { ScenePath },
                locationPathName = ApkPath,
                target = BuildTarget.Android,
                options = BuildOptions.None,
            };

            BuildReport report = BuildPipeline.BuildPlayer(options);
            if (report.summary.result == BuildResult.Succeeded)
            {
                Debug.Log("Leodis: APK written to " + ApkPath + " (" +
                          report.summary.totalSize + " bytes). Copy it to the phone, allow install " +
                          "from unknown sources, and open it.");
            }
            else
            {
                Debug.LogError("Leodis: Android build failed with " + report.summary.result + " (" +
                               report.summary.totalErrors + " errors).");
            }
        }
    }
}
