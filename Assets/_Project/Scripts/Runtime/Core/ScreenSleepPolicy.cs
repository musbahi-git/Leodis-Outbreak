using UnityEngine;

namespace LeodisOutbreak.Core
{
    /// <summary>
    /// Keeps the display awake only while the live hunt is on screen. Menus go back to the
    /// device's own sleep setting so the app does not hold the screen on when it is idle.
    /// </summary>
    public static class ScreenSleepPolicy
    {
        public static int TimeoutSeconds(bool liveHuntVisible)
        {
            return liveHuntVisible ? SleepTimeout.NeverSleep : SleepTimeout.SystemSetting;
        }
    }
}
