using System.IO;
using UnityEditor;
using UnityEditor.Build.Reporting;
using UnityEditor.Callbacks;
using UnityEditor.iOS.Xcode;
using UnityEngine;

namespace LeodisOutbreak.EditorTools
{
    /// <summary>
    /// iOS settings that live in ProjectSettings rather than in Assets, plus a one-click Xcode
    /// build. The location permission string is written here as well as in ProjectSettings.asset
    /// so that running the menu item repairs it if Unity ever resets the file.
    /// <para>
    /// For Unity Build Automation, call <see cref="Apply"/> as a pre-build method:
    /// -executeMethod LeodisOutbreak.EditorTools.IosBuildSetup.Apply
    /// </para>
    /// </summary>
    public static class IosBuildSetup
    {
        public const string ScenePath = "Assets/_Project/Scenes/Bootstrap.unity";
        public const string OutputPath = "Builds/iOS";

        public const string LocationUsageDescription =
            "Leodis Outbreak uses your location to place you on the map during a live game.";

        public const string NearbyUsageDescription =
            "Leodis Outbreak measures the distance to another player's phone when you try to catch them.";

        [MenuItem("Leodis/Setup/Apply iOS Player Settings")]
        public static void Apply()
        {
            if (PlayerSettings.iOS.locationUsageDescription != LocationUsageDescription)
            {
                PlayerSettings.iOS.locationUsageDescription = LocationUsageDescription;
            }

            AssetDatabase.SaveAssets();
            Debug.Log("Leodis: iOS location usage description applied. Player settings saved.");
        }

        /// <summary>
        /// Repairs the generated Xcode project so the phone-to-phone ranging plugin can
        /// run: the Nearby Interaction usage description is required the moment a
        /// ranging session starts, and the framework has to be linked.
        /// <para>
        /// Doing this here rather than by hand means whoever builds the app does not
        /// have to know about either. The handler has not run yet — it fires during the
        /// first iOS build — but it compiles as part of the project.
        /// </para>
        /// </summary>
        [PostProcessBuild(100)]
        public static void OnPostprocessBuild(BuildTarget target, string buildPath)
        {
            if (target != BuildTarget.iOS)
            {
                return;
            }

            string plistPath = Path.Combine(buildPath, "Info.plist");
            if (File.Exists(plistPath))
            {
                var plist = new PlistDocument();
                plist.ReadFromFile(plistPath);
                plist.root.SetString("NSNearbyInteractionUsageDescription", NearbyUsageDescription);
                plist.WriteToFile(plistPath);
            }
            else
            {
                Debug.LogWarning("Leodis: no Info.plist in the iOS build output, so the ranging usage description was not written.");
            }

            string projectPath = PBXProject.GetPBXProjectPath(buildPath);
            var project = new PBXProject();
            project.ReadFromFile(projectPath);
            string frameworkTarget = project.GetUnityFrameworkTargetGuid();
            if (!project.ContainsFramework(frameworkTarget, "NearbyInteraction.framework"))
            {
                project.AddFrameworkToProject(frameworkTarget, "NearbyInteraction.framework", false);
            }

            project.WriteToFile(projectPath);
            Debug.Log("Leodis: iOS project prepared for ranging (usage description + NearbyInteraction.framework).");
        }

        /// <summary>
        /// Generates an Xcode project at Builds/iOS. Only works on a Mac with the iOS module
        /// installed; signing is configured in Xcode or by Unity Build Automation, never here.
        /// </summary>
        [MenuItem("Leodis/Build/iOS Xcode Project")]
        public static void BuildIos()
        {
            if (!BuildPipeline.IsBuildTargetSupported(BuildTargetGroup.iOS, BuildTarget.iOS))
            {
                Debug.LogError("Leodis: the iOS build module is not installed for this editor. " +
                               "Install it from Unity Hub, or build on Unity Build Automation.");
                return;
            }

            Apply();

            if (!EditorUserBuildSettings.SwitchActiveBuildTarget(BuildTargetGroup.iOS, BuildTarget.iOS))
            {
                Debug.LogError("Leodis: could not switch the active build target to iOS.");
                return;
            }

            Directory.CreateDirectory(OutputPath);

            var options = new BuildPlayerOptions
            {
                scenes = new[] { ScenePath },
                locationPathName = OutputPath,
                target = BuildTarget.iOS,
                options = BuildOptions.None,
            };

            BuildReport report = BuildPipeline.BuildPlayer(options);
            if (report.summary.result == BuildResult.Succeeded)
            {
                Debug.Log("Leodis: Xcode project written to " + OutputPath + ". Open the generated " +
                          "Unity-iPhone.xcodeproj, set your signing team, and run on the device.");
            }
            else
            {
                Debug.LogError("Leodis: iOS build failed with " + report.summary.result + " (" +
                               report.summary.totalErrors + " errors).");
            }
        }
    }
}
