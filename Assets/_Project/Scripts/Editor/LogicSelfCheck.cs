using System.Collections.Generic;
using System.Globalization;
using LeodisOutbreak.Core;
using LeodisOutbreak.Location;
using LeodisOutbreak.Net;
using LeodisOutbreak.Ranging;
using LeodisOutbreak.UI;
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

            RunEveryCheck();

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

        /// <summary>
        /// Runs every check and returns how many failed, without touching the batch-mode exit
        /// code. The NUnit wrapper uses this so a failure reports as a failed test rather than
        /// ending the test run.
        /// </summary>
        public static int CountFailures()
        {
            _checks = 0;
            _failures = 0;
            RunEveryCheck();
            return _failures;
        }

        private static void RunEveryCheck()
        {
            CheckNameSanitising();
            CheckCodeSanitising();
            CheckProfileRoundTrip();
            CheckServerUrlValidation();
            CheckLabels();
            CheckScreenSleepPolicy();
            CheckRoleBrief();
            CheckAlertText();
            CheckRoster();
            CheckGeoMath();
            CheckLeedsMapData();
            CheckLeedsMapProjection();
            CheckMapViewport();
            CheckLeedsMapLabels();
            CheckAreaCentre();
            CheckPositionFilter();
            CheckLocationPresentation();
            CheckRangingPolicy();
            CheckConnectionStatus();
            CheckRequestRetryPolicy();
            CheckEventLogMerge();
            CheckCaptureDetail();
            CheckCompass();
            CheckLobby();
            CheckResultsWording();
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
                HighContrast = true,
                ServerUrlOverride = "http://127.0.0.1:8080/"
            };

            saved.Save(store);

            PlayerProfile loaded = PlayerProfile.Load(store);
            Equal("Ada Lovelace", loaded.DisplayName, "saved name is normalised and restored");
            Equal("AB12CD", loaded.LastSessionCode, "saved code is normalised and restored");
            Equal(false, loaded.HapticsEnabled, "haptics setting is restored");
            Equal(true, loaded.ReduceMotion, "reduce motion setting is restored");
            Equal(true, loaded.HighContrast, "high contrast setting is restored");
            Equal("http://127.0.0.1:8080", loaded.ServerUrlOverride, "server override is restored and trimmed");

            PlayerProfile empty = PlayerProfile.Load(new MemoryStore());
            Equal(string.Empty, empty.DisplayName, "a fresh install has no name");
            Equal(true, empty.HapticsEnabled, "haptics default to on");
            Equal(false, empty.HighContrast, "high contrast defaults to off");

            loaded.Clear(store);
            PlayerProfile cleared = PlayerProfile.Load(store);
            Equal(string.Empty, cleared.DisplayName, "clearing forgets the name");
            Equal(string.Empty, cleared.LastSessionCode, "clearing forgets the last code");
            Equal(false, cleared.HighContrast, "clearing restores the contrast default");
        }

        private static void CheckServerUrlValidation()
        {
            Equal(true, PlayerProfile.TrySanitiseServerUrl(null, out string blank), "a blank server address is allowed");
            Equal(string.Empty, blank, "a blank server address means the build default");

            Equal(true, PlayerProfile.TrySanitiseServerUrl("  https://example.com/  ", out string trimmed), "a full https address is allowed");
            Equal("https://example.com", trimmed, "a trailing slash is removed");

            Equal(true, PlayerProfile.TrySanitiseServerUrl("http://127.0.0.1:8080/game/", out string local), "a local http address is allowed");
            Equal("http://127.0.0.1:8080/game", local, "a path is kept while its trailing slash goes");

            Equal(false, PlayerProfile.TrySanitiseServerUrl("ftp://example.com", out _), "a non-http scheme is rejected");
            Equal(false, PlayerProfile.TrySanitiseServerUrl("example.com", out _), "a bare host is rejected");
            Equal(false, PlayerProfile.TrySanitiseServerUrl("https://example.com/?token=1", out _), "a query is rejected");
            Equal(false, PlayerProfile.TrySanitiseServerUrl("https://example.com/#top", out _), "a fragment is rejected");
            Equal(false, PlayerProfile.TrySanitiseServerUrl("https://exa mple.com", out _), "whitespace inside the address is rejected");
            Equal(false, PlayerProfile.TrySanitiseServerUrl("https://" + new string('a', PlayerProfile.MaxServerUrlLength) + ".com", out _), "an overlong address is rejected");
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

        private static void CheckScreenSleepPolicy()
        {
            Equal(
                SleepTimeout.NeverSleep,
                ScreenSleepPolicy.TimeoutSeconds(true),
                "a live hunt keeps the display awake");
            Equal(
                SleepTimeout.SystemSetting,
                ScreenSleepPolicy.TimeoutSeconds(false),
                "menus return to the device sleep setting");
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

        private static void CheckAlertText()
        {
            SessionView calm = RunningView(PlayerRole.Runner, false, true);
            Equal(string.Empty, SessionPresentation.AlertText(calm), "no warning unless the server says a hunter is near");
            Equal(string.Empty, SessionPresentation.AlertText(null), "no view means no warning");

            var near = new SessionView
            {
                Phase = SessionPhase.Running,
                HunterNear = true,
                HunterDistanceMetres = 42,
                HunterName = "Parkinson"
            };
            Equal("A zombie is nearby! Parkinson is 42 m away.", SessionPresentation.AlertText(near), "the warning names the hunter and the distance");

            near.HunterName = string.Empty;
            Equal("A zombie is nearby! A zombie is 18 m away.", SessionPresentation.AlertText(new SessionView
            {
                Phase = SessionPhase.Running,
                HunterNear = true,
                HunterDistanceMetres = 18
            }), "an unnamed hunter still gets a distance");

            near.HunterNear = false;
            Equal(string.Empty, SessionPresentation.AlertText(near), "the warning clears as soon as the hunter is out of range");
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

            Equal("Me (you) - Runner", SessionPresentation.HudRosterLine(roster[0]), "the HUD marks the local player");
            Equal("Amy - Runner", SessionPresentation.HudRosterLine(roster[1]), "the HUD roster names the role");
            Equal("Bob - Runner - caught", SessionPresentation.HudRosterLine(roster[4]), "the HUD roster marks a caught player");

            string namedBefore = SessionPresentation.RosterSignature(view);
            view.Players[1] = Player("b", "Amy B", PlayerRole.Runner, false, false);
            NotEqual(namedBefore, SessionPresentation.RosterSignature(view), "the roster signature changes when a name changes");

            string before = SessionPresentation.RosterSignature(view);
            view.Players[3] = Player("d", "Bob", PlayerRole.Hunter, false, true);
            string after = SessionPresentation.RosterSignature(view);
            NotEqual(before, after, "the roster signature changes when a player is caught");
            Equal(after, SessionPresentation.RosterSignature(view), "the roster signature is stable when nothing changes");
        }

        private static void CheckGeoMath()
        {
            Record(GeoMath.DistanceMetres(53.8008, -1.5491, 53.8008, -1.5491) < 0.001, "a point is zero metres from itself", "distance was not zero");

            double hundredMetres = GeoMath.DistanceMetres(53.8008, -1.5491, 53.8008 + 0.0009, -1.5491);
            Record(hundredMetres > 95.0 && hundredMetres < 105.0, "0.0009 degrees of latitude is about 100 m", "measured " + hundredMetres);

            double leedsToLondon = GeoMath.DistanceMetres(53.8008, -1.5491, 51.5074, -0.1278);
            Record(leedsToLondon > 265000.0 && leedsToLondon < 280000.0, "Leeds to London is about 272 km", "measured " + leedsToLondon);

            Equal(false, GeoMath.IsValidLatitude(91.0), "latitude 91 is invalid");
            Equal(false, GeoMath.IsValidLatitude(double.NaN), "NaN latitude is invalid");
            Equal(true, GeoMath.IsValidLongitude(-1.5491), "a Leeds longitude is valid");
            Equal(false, GeoMath.IsValidLongitude(181.0), "longitude 181 is invalid");
        }

        private static void CheckLeedsMapData()
        {
            double[] route = LeedsMapData.RouteLongitudeLatitude;
            Equal(true, route.Length % 2 == 0, "the Leeds route stores longitude/latitude pairs");
            Equal(true, route.Length >= 200, "the Leeds route keeps enough surveyed points to stay accurate");
            Equal(true, LeedsMapData.RouteDistanceMetres > 20000d, "the Leeds route is the full 20 km route");
            Equal(17, LeedsMapData.Landmarks.Length, "all seventeen Leeds landmarks are available to the map");

            bool routeInFrame = true;
            for (int i = 0; i + 1 < route.Length; i += 2)
            {
                double longitude = route[i];
                double latitude = route[i + 1];
                routeInFrame &= longitude >= LeedsMapData.West && longitude <= LeedsMapData.East &&
                                 latitude >= LeedsMapData.South && latitude <= LeedsMapData.North;
            }

            Record(routeInFrame, "every route point sits inside the framed city map", "a route point fell outside the frame");

            bool landmarksValid = true;
            for (int i = 0; i < LeedsMapData.Landmarks.Length; i++)
            {
                LeedsLandmark landmark = LeedsMapData.Landmarks[i];
                landmarksValid &= !string.IsNullOrEmpty(landmark.Name) && !string.IsNullOrEmpty(landmark.ShortName) &&
                                  landmark.Longitude >= LeedsMapData.West && landmark.Longitude <= LeedsMapData.East &&
                                  landmark.Latitude >= LeedsMapData.South && landmark.Latitude <= LeedsMapData.North &&
                                  landmark.ElevationMetres >= 0 && landmark.ElevationMetres <= 500;
            }

            Record(landmarksValid, "every landmark has a name, a real frame position and a plausible elevation", "a landmark was incomplete or outside the frame");
            Equal("Woodhouse Moor", LeedsMapData.Landmarks[0].Name, "the map starts with the current Woodhouse Moor play area");
            Record(LeedsMapData.Attribution.Contains("OpenStreetMap"), "the map carries its OpenStreetMap attribution", "attribution was missing");
        }

        private static void CheckLeedsMapProjection()
        {
            var rect = new Rect(0f, 0f, 1000f, 800f);
            const float padding = 20f;
            float scale = LeedsMapProjection.Scale(rect, padding);
            Record(scale > 0f, "the Leeds frame produces a positive map scale", "scale was " + scale);

            double centreLatitude = (LeedsMapData.South + LeedsMapData.North) * 0.5d;
            double centreLongitude = (LeedsMapData.West + LeedsMapData.East) * 0.5d;
            Vector2 centre = LeedsMapProjection.Project(centreLatitude, centreLongitude, rect, padding);
            Equal(rect.center.x, centre.x, "the Leeds frame is centred horizontally");
            Equal(rect.center.y, centre.y, "the Leeds frame is centred vertically");

            Vector2 north = LeedsMapProjection.Project(centreLatitude + 0.001d, centreLongitude, rect, padding);
            Vector2 east = LeedsMapProjection.Project(centreLatitude, centreLongitude + 0.001d, rect, padding);
            Record(north.y < centre.y, "north points up on the map", "north did not move upwards");
            Record(east.x > centre.x, "east points right on the map", "east did not move rightwards");

            Vector2 areaOrigin = LeedsMapProjection.Project(centreLatitude, centreLongitude, rect, padding);
            Vector2 fiveHundredNorth = LeedsMapProjection.ProjectFromArea(
                new Vector2(0f, 500f), centreLatitude, centreLongitude, rect, padding);
            Vector2 fiveHundredEast = LeedsMapProjection.ProjectFromArea(
                new Vector2(500f, 0f), centreLatitude, centreLongitude, rect, padding);
            Equal(areaOrigin.y - 500f * scale, fiveHundredNorth.y, "500 m north is 500 m at map scale");
            Equal(areaOrigin.x + 500f * scale, fiveHundredEast.x, "500 m east is 500 m at map scale");
            Equal(280f * scale, LeedsMapProjection.RadiusPixels(280f, rect, padding), "the play-area radius uses the same map scale");

            LeedsLandmark woodhouse = LeedsMapData.Landmarks[0];
            Vector2 woodhouseAt = LeedsMapProjection.Project(woodhouse.Latitude, woodhouse.Longitude, rect, padding);
            Record(woodhouseAt.x < centre.x && woodhouseAt.y < centre.y, "Woodhouse Moor sits north-west of the city centre", "Woodhouse Moor was in the wrong quadrant");
            Record(woodhouseAt.x >= rect.xMin && woodhouseAt.x <= rect.xMax &&
                   woodhouseAt.y >= rect.yMin && woodhouseAt.y <= rect.yMax,
                "Woodhouse Moor is drawn inside the frame", "Woodhouse Moor fell outside the frame");

            double[] route = LeedsMapData.RouteLongitudeLatitude;
            bool routeInside = true;
            for (int i = 0; i + 1 < route.Length; i += 2)
            {
                Vector2 point = LeedsMapProjection.Project(route[i + 1], route[i], rect, padding);
                routeInside &= point.x >= rect.xMin - 0.5f && point.x <= rect.xMax + 0.5f &&
                               point.y >= rect.yMin - 0.5f && point.y <= rect.yMax + 0.5f;
            }

            Record(routeInside, "the whole surveyed route projects inside the panel", "a projected route point left the panel");
            Equal(0f, LeedsMapProjection.Scale(new Rect(0f, 0f, 0f, 0f), padding), "a collapsed panel has no map scale");
        }

        private static void CheckMapViewport()
        {
            Equal(MapViewport.MinZoom, MapViewport.ClampZoom(0.2f), "zoom cannot go below the whole-city view");
            Equal(MapViewport.MaxZoom, MapViewport.ClampZoom(50f), "zoom is capped before detail breaks down");
            Equal(MapViewport.MinZoom, MapViewport.ClampZoom(float.NaN), "a broken zoom falls back to the whole city");

            var rect = new Rect(0f, 0f, 1000f, 800f);
            Vector2 fixedPan = MapViewport.ClampPan(rect, 1f, new Vector2(500f, 500f));
            Equal(0f, fixedPan.x, "the whole city cannot be panned sideways");
            Equal(0f, fixedPan.y, "the whole city cannot be panned vertically");

            Vector2 clamped = MapViewport.ClampPan(rect, 2f, new Vector2(900f, -900f));
            Equal(500f, clamped.x, "panning stops at the scaled right edge");
            Equal(-400f, clamped.y, "panning stops at the scaled bottom edge");

            Vector2 centred = MapViewport.PanForZoom(rect, Vector2.zero, 1f, 2f, rect.center);
            Equal(0f, centred.x, "zooming on the centre does not drift sideways");
            Equal(0f, centred.y, "zooming on the centre does not drift vertically");

            Vector2 held = MapViewport.PanForZoom(rect, new Vector2(100f, 0f), 2f, 4f, rect.center);
            Equal(200f, held.x, "pan scales with a centre zoom so the same place stays under it");

            Vector2 edge = MapViewport.PanForZoom(rect, Vector2.zero, 1f, 2f, new Vector2(rect.xMax, rect.center.y));
            Equal(-500f, edge.x, "zooming on the right edge pulls that edge towards the centre");

            Vector2 empty = MapViewport.ClampPan(new Rect(0f, 0f, 0f, 0f), 4f, new Vector2(20f, 20f));
            Equal(0f, empty.x, "a collapsed map never keeps a pan offset");
            Equal(0f, empty.y, "a collapsed map has no vertical pan");
        }

        private static void CheckLeedsMapLabels()
        {
            var anchors = new List<Vector2> { new Vector2(200f, 200f), new Vector2(200f, 200f) };
            var names = new List<string> { "Alpha", "Beta" };
            var boxes = new List<Rect>();
            LeedsMapLabels.Place(anchors, names, new Rect(0f, 0f, 500f, 400f), boxes);

            Equal(2, boxes.Count, "the label layout returns one box per landmark");
            Record(boxes[0].width > 0f && boxes[1].width > 0f, "two labels at one point can both be placed", "a label was dropped despite room around it");
            Record(!RectsOverlap(boxes[0], boxes[1]), "placed labels do not overlap", "two labels overlapped");

            var crowded = new List<Vector2>();
            var crowdedNames = new List<string>();
            for (int i = 0; i < 10; i++)
            {
                crowded.Add(new Vector2(250f, 200f));
                crowdedNames.Add("Landmark " + i);
            }

            var crowdedBoxes = new List<Rect>();
            LeedsMapLabels.Place(crowded, crowdedNames, new Rect(0f, 0f, 500f, 400f), crowdedBoxes);
            Equal(10, crowdedBoxes.Count, "the crowded layout keeps a result for every label");

            int visible = 0;
            bool crowdedOverlap = false;
            for (int i = 0; i < crowdedBoxes.Count; i++)
            {
                if (crowdedBoxes[i].width <= 0f)
                {
                    continue;
                }

                visible++;
                for (int j = i + 1; j < crowdedBoxes.Count; j++)
                {
                    if (crowdedBoxes[j].width > 0f && RectsOverlap(crowdedBoxes[i], crowdedBoxes[j]))
                    {
                        crowdedOverlap = true;
                    }
                }
            }

            Record(visible > 0 && visible < 10, "a crowded cluster keeps what fits and hides the rest", "visible labels were " + visible);
            Record(!crowdedOverlap, "crowded labels never overlap", "two crowded labels overlapped");

            var emptyBoxes = new List<Rect>();
            LeedsMapLabels.Place(anchors, names, new Rect(0f, 0f, 0f, 0f), emptyBoxes);
            Equal(0f, emptyBoxes[0].width, "labels are hidden when the map has no room");
            Equal(0f, emptyBoxes[1].width, "every label is hidden when the map has no room");
        }

        private static void CheckAreaCentre()
        {
            var view = new SessionView();
            Equal(false, view.HasAreaCentre, "a session without a real centre cannot place players on the map");

            view.AreaCentreLatitude = 53.8111d;
            view.AreaCentreLongitude = -1.5611d;
            Equal(true, view.HasAreaCentre, "Woodhouse Moor is a usable play-area centre");

            view.AreaCentreLongitude = 0d;
            Equal(false, view.HasAreaCentre, "a zero coordinate is not mistaken for Leeds");

            view.AreaCentreLongitude = -1.5611d;
            view.AreaCentreLatitude = 91d;
            Equal(false, view.HasAreaCentre, "an out-of-range latitude is refused");

            view.AreaCentreLatitude = double.NaN;
            Equal(false, view.HasAreaCentre, "a NaN latitude is refused");
        }

        private static bool RectsOverlap(Rect a, Rect b)
        {
            return a.xMin < b.xMax && a.xMax > b.xMin && a.yMin < b.yMax && a.yMax > b.yMin;
        }

        private static void CheckPositionFilter()
        {
            var filter = new PositionFilter();
            Equal(true, filter.IsStale(0.0), "a filter with no fix is stale");

            EqualEnum(FixRejection.NullIsland, filter.Ingest(Fix(0.0, 0.0, 5f, 1000.0), 0.0), "a null island reading is refused");
            EqualEnum(FixRejection.AccuracyMissing, filter.Ingest(Fix(53.8008, -1.5491, 0f, 1001.0), 0.0), "a reading without accuracy is refused");
            EqualEnum(FixRejection.ApproximateLocation, filter.Ingest(Fix(53.8008, -1.5491, 900f, 1002.0), 0.0), "a 900 m reading is treated as approximate location");
            EqualEnum(FixRejection.Inaccurate, filter.Ingest(Fix(53.8008, -1.5491, 120f, 1003.0), 0.0), "a 120 m reading is refused");
            Equal(false, filter.HasFix, "no bad reading has been accepted");

            EqualEnum(FixRejection.None, filter.Ingest(Fix(53.8008, -1.5491, 6f, 1010.0), 0.0), "a 6 m reading is accepted");
            Equal(true, filter.HasFix, "the accepted reading is held");
            EqualEnum(FixQuality.Excellent, filter.Quality(0.0), "6 m counts as excellent");

            EqualEnum(FixRejection.Duplicate, filter.Ingest(Fix(53.8008, -1.5491, 6f, 1010.0), 1.0), "a repeated reading is not new information");
            EqualEnum(FixQuality.Excellent, filter.Quality(1.0), "a repeated reading does not disturb the fix");

            // About 10 m north, five seconds later: an ordinary walk.
            double walked = 53.8008 + (10.0 / 111320.0);
            EqualEnum(FixRejection.None, filter.Ingest(Fix(walked, -1.5491, 6f, 1015.0), 5.0), "walking 10 m in 5 s is accepted");

            // About 500 m north in one second: a glitch, not a player.
            double glitch = walked + (500.0 / 111320.0);
            EqualEnum(FixRejection.ImplausibleSpeed, filter.Ingest(Fix(glitch, -1.5491, 6f, 1016.0), 6.0), "a 500 m jump in one second is refused");
            EqualEnum(FixRejection.ImplausibleSpeed, filter.Ingest(Fix(glitch, -1.5491, 6f, 1017.0), 7.0), "a second jump is still refused");
            EqualEnum(FixRejection.None, filter.Ingest(Fix(glitch, -1.5491, 6f, 1018.0), 8.0), "a third reading is accepted so a real re-fix cannot desync the player");

            Record(filter.AgeSeconds(10.0) > 1.9 && filter.AgeSeconds(10.0) < 2.1, "fix age is measured from when it arrived", "age was " + filter.AgeSeconds(10.0));
            Equal(false, filter.IsStale(10.0), "a two second old fix is fresh");
            Equal(true, filter.IsStale(30.0), "a fix older than the limit is stale");
            EqualEnum(FixQuality.None, filter.Quality(30.0), "a stale fix has no usable quality");

            filter.Reset();
            Equal(false, filter.HasFix, "resetting forgets the fix");
            Equal(true, filter.IsStale(0.0), "a reset filter is stale again");
        }

        private static void CheckLocationPresentation()
        {
            var excellent = Status(true, FixQuality.Excellent, 4f, 1.0, FixRejection.None);
            Equal("GPS ±4 m · excellent", LocationPresentation.Describe(excellent), "an excellent fix reads plainly");
            EqualEnum(LocationTone.Good, LocationPresentation.Tone(excellent), "an excellent fix is good news");

            var fair = Status(true, FixQuality.Fair, 22f, 2.0, FixRejection.None);
            Equal("GPS ±22 m · fair", LocationPresentation.Describe(fair), "a fair fix reads plainly");
            EqualEnum(LocationTone.Caution, LocationPresentation.Tone(fair), "a fair fix is a caution");

            var poor = Status(true, FixQuality.Poor, 48f, 2.0, FixRejection.None);
            Equal("GPS ±48 m · poor, move to open sky", LocationPresentation.Describe(poor), "a poor fix says what to do");
            EqualEnum(LocationTone.Bad, LocationPresentation.Tone(poor), "a poor fix is a problem");

            var waiting = Status(false, FixQuality.None, 0f, double.PositiveInfinity, FixRejection.NoTimestamp);
            Equal("Waiting for a GPS fix.", LocationPresentation.Describe(waiting), "no fix yet says so");
            EqualEnum(LocationTone.Neutral, LocationPresentation.Tone(waiting), "waiting is not an error");
            Equal(false, LocationPresentation.RequiresAction(waiting), "a young wait needs no action");

            var almostTimedOut = Status(
                false,
                FixQuality.None,
                0f,
                double.PositiveInfinity,
                FixRejection.NoTimestamp,
                LocationAvailability.Running,
                29.0);
            Equal(false, LocationPresentation.RequiresAction(almostTimedOut), "twenty-nine seconds is still a normal wait");

            var timedOut = Status(
                false,
                FixQuality.None,
                0f,
                double.PositiveInfinity,
                FixRejection.NoTimestamp,
                LocationAvailability.Running,
                30.0);
            Contains("No GPS fix after 30 s", LocationPresentation.Describe(timedOut), "a thirty second wait gives clear advice");
            Equal(true, LocationPresentation.RequiresAction(timedOut), "a thirty second wait offers help");
            Equal("No GPS fix yet", LocationPresentation.Heading(timedOut), "a timed-out fix has its own heading");
            Contains("clear view of the sky", LocationPresentation.Guidance(timedOut), "the fix guidance explains where to stand");

            var denied = Status(
                false,
                FixQuality.None,
                0f,
                double.PositiveInfinity,
                FixRejection.NoTimestamp,
                LocationAvailability.Denied);
            Contains("permission is denied", LocationPresentation.Describe(denied), "denied permission is named");
            EqualEnum(LocationTone.Bad, LocationPresentation.Tone(denied), "denied permission is a problem");
            Equal(true, LocationPresentation.RequiresAction(denied), "denied permission offers help");
            Equal("Location permission denied", LocationPresentation.Heading(denied), "denied permission has its own heading");
            Contains("Open Settings", LocationPresentation.Guidance(denied), "denied permission points at Settings");

            var disabled = Status(
                false,
                FixQuality.None,
                0f,
                double.PositiveInfinity,
                FixRejection.NoTimestamp,
                LocationAvailability.Disabled);
            Contains("Location Services are off", LocationPresentation.Describe(disabled), "disabled services read differently from denied permission");
            Equal(true, LocationPresentation.RequiresAction(disabled), "disabled services offer help");

            var starting = Status(
                false,
                FixQuality.None,
                0f,
                double.PositiveInfinity,
                FixRejection.NoTimestamp,
                LocationAvailability.Starting,
                45.0);
            Equal(false, LocationPresentation.RequiresAction(starting), "a pending permission prompt is not a timeout");

            var idle = Status(
                false,
                FixQuality.None,
                0f,
                double.PositiveInfinity,
                FixRejection.NoTimestamp,
                LocationAvailability.Idle);
            Equal("Location has not started", LocationPresentation.Heading(idle), "an idle provider says it has not started");
            Equal(true, LocationPresentation.RequiresAction(idle), "an idle provider offers a retry");

            var approximate = Status(false, FixQuality.None, 900f, double.PositiveInfinity, FixRejection.ApproximateLocation);
            Contains("Precise Location", LocationPresentation.Describe(approximate), "approximate location explains the setting to change");
            EqualEnum(LocationTone.Bad, LocationPresentation.Tone(approximate), "approximate location is a problem");
            Equal(true, LocationPresentation.RequiresAction(approximate), "approximate location offers Settings guidance");
            Equal("Turn on Precise Location", LocationPresentation.Heading(approximate), "approximate location names the setting to change");

            var settling = Status(false, FixQuality.None, 90f, double.PositiveInfinity, FixRejection.Inaccurate);
            Contains("still settling", LocationPresentation.Describe(settling), "a coarse fix explains it is settling");

            var stale = Status(true, FixQuality.None, 6f, 34.0, FixRejection.None);
            Contains("signal lost", LocationPresentation.Describe(stale), "an old fix is reported as lost");
            EqualEnum(LocationTone.Bad, LocationPresentation.Tone(stale), "an old fix is a problem");
        }

        private static void CheckRangingPolicy()
        {
            // A runner sees hunters live, so the closest hunter is the one worth measuring.
            var view = new SessionView { Phase = SessionPhase.Running };
            view.Players.Add(RangingPlayer("me", "Me", PlayerRole.Runner, true, Vector2.zero));
            view.Players.Add(RangingPlayer("h1", "Hunter One", PlayerRole.Hunter, false, new Vector2(10f, 0f)));
            view.Players.Add(RangingPlayer("h2", "Hunter Two", PlayerRole.Hunter, false, new Vector2(5f, 0f)));
            view.Players.Add(RangingPlayer("r2", "Runner Two", PlayerRole.Runner, false, new Vector2(1f, 0f)));

            PlayerView? nearest = RangingPolicy.NearestOpponent(view);
            Equal(true, nearest.HasValue, "ranging finds an opponent to measure");
            Equal("h2", nearest.Value.Id, "ranging picks the closest opponent, never a team-mate");

            // Beyond the pairing radius there is nothing worth asking the server about.
            var far = new SessionView { Phase = SessionPhase.Running };
            far.Players.Add(RangingPlayer("me", "Me", PlayerRole.Runner, true, Vector2.zero));
            far.Players.Add(RangingPlayer(
                "h1",
                "Hunter One",
                PlayerRole.Hunter,
                false,
                new Vector2(RangingPolicy.PairingRadiusMetres + 5f, 0f)));
            Equal(false, RangingPolicy.NearestOpponent(far).HasValue, "ranging ignores opponents beyond the pairing radius");

            // No local player, or nobody else, means no offer.
            Equal(false, RangingPolicy.NearestOpponent(new SessionView()).HasValue, "ranging needs a local player");
            var alone = new SessionView { Phase = SessionPhase.Running };
            alone.Players.Add(RangingPlayer("me", "Me", PlayerRole.Runner, true, Vector2.zero));
            Equal(false, RangingPolicy.NearestOpponent(alone).HasValue, "ranging alone finds nobody");

            // A distance is only usable when it is real and recent.
            Equal(true, RangingPolicy.IsMeasurementUsable(3.2f, 0.4d), "a fresh measured distance is usable");
            Equal(false, RangingPolicy.IsMeasurementUsable(-1f, 0.4d), "a missing distance is not usable");
            Equal(false, RangingPolicy.IsMeasurementUsable(3.2f, 9d), "a stale distance is not usable");
            Equal(false, RangingPolicy.IsMeasurementUsable(float.NaN, 0d), "a NaN distance is not usable");
            Equal(false, RangingPolicy.IsMeasurementUsable(200f, 0d), "an implausible distance is not usable");

            // Wording stays exact and culture-independent.
            Equal("3.2 m", RangingPolicy.Describe(3.24f), "a short distance reads to 10 cm");
            Equal("14 m", RangingPolicy.Describe(13.6f), "a longer distance reads in whole metres");
            Equal("distance unknown", RangingPolicy.Describe(-1f), "an unknown distance says so");
        }

        private static void CheckConnectionStatus()
        {
            EqualEnum(
                ConnectionState.Offline,
                ConnectionStatus.FromFailures(false, 0),
                "a player who has not joined yet is offline");

            EqualEnum(
                ConnectionState.Live,
                ConnectionStatus.FromFailures(true, 0),
                "a clean run of syncs is live");

            EqualEnum(
                ConnectionState.Reconnecting,
                ConnectionStatus.FromFailures(true, 1),
                "one failed sync reconnects rather than declaring the game offline");

            EqualEnum(
                ConnectionState.Reconnecting,
                ConnectionStatus.FromFailures(true, ConnectionStatus.OfflineAfterFailures - 1),
                "the last failure before the threshold is still reconnecting");

            EqualEnum(
                ConnectionState.Offline,
                ConnectionStatus.FromFailures(true, ConnectionStatus.OfflineAfterFailures),
                "the threshold failure reports offline");

            EqualEnum(
                ConnectionState.Offline,
                ConnectionStatus.FromFailures(true, 40),
                "a long outage stays offline");

            EqualEnum(
                ConnectionState.Live,
                ConnectionStatus.FromFailures(true, -1),
                "a negative failure count cannot happen but never reads offline");

            Equal("LIVE", ConnectionStatus.ShortLabel(ConnectionState.Live), "the live label is one word");
            Equal(
                "RECONNECTING",
                ConnectionStatus.ShortLabel(ConnectionState.Reconnecting),
                "the reconnecting label says what is happening");
            Equal("OFFLINE", ConnectionStatus.ShortLabel(ConnectionState.Offline), "the offline label says what it is");

            Contains("live", ConnectionStatus.ToneClass(ConnectionState.Live), "the live tone class names its state");
            Contains(
                "reconnecting",
                ConnectionStatus.ToneClass(ConnectionState.Reconnecting),
                "the reconnecting tone class names its state");
            Contains("offline", ConnectionStatus.ToneClass(ConnectionState.Offline), "the offline tone class names its state");
            NotEqual(
                ConnectionStatus.ToneClass(ConnectionState.Live),
                ConnectionStatus.ToneClass(ConnectionState.Offline),
                "live and offline never share a colour");
        }

        private static void CheckRequestRetryPolicy()
        {
            Equal(3, RequestRetryPolicy.MaxAttempts, "a request is attempted three times at most");
            Equal(60, RequestRetryPolicy.RequestTimeoutSeconds, "a request is bounded at one minute");
            Equal(
                true,
                RequestRetryPolicy.RequestTimeoutSeconds > 30,
                "the timeout leaves room for a cold free-tier server to wake");

            Equal(true, RequestRetryPolicy.IsTransient(0), "no response at all is worth retrying");
            Equal(true, RequestRetryPolicy.IsTransient(408), "a request timeout is worth retrying");
            Equal(true, RequestRetryPolicy.IsTransient(502), "a bad gateway is worth retrying");
            Equal(true, RequestRetryPolicy.IsTransient(503), "an unavailable server is worth retrying");
            Equal(true, RequestRetryPolicy.IsTransient(504), "a gateway timeout is worth retrying");
            Equal(false, RequestRetryPolicy.IsTransient(400), "a bad request is the client's fault");
            Equal(false, RequestRetryPolicy.IsTransient(401), "an expired session never fixes itself");
            Equal(false, RequestRetryPolicy.IsTransient(404), "a missing session is not retried");
            Equal(false, RequestRetryPolicy.IsTransient(409), "a conflict is not retried");
            Equal(false, RequestRetryPolicy.IsTransient(500), "a server error is reported, not repeated");

            Equal(true, RequestRetryPolicy.ShouldRetry(0, 1, true), "the first transient failure is retried");
            Equal(true, RequestRetryPolicy.ShouldRetry(503, 2, true), "the second transient failure is retried");
            Equal(false, RequestRetryPolicy.ShouldRetry(0, 3, true), "the third failure is final");
            Equal(false, RequestRetryPolicy.ShouldRetry(0, 1, false), "a join is never blindly repeated");
            Equal(false, RequestRetryPolicy.ShouldRetry(401, 1, true), "an auth failure is not retried even when idempotent");

            Equal(1f, RequestRetryPolicy.DelaySeconds(1), "the first retry waits one second");
            Equal(2f, RequestRetryPolicy.DelaySeconds(2), "the second retry waits two seconds");
            Equal(4f, RequestRetryPolicy.DelaySeconds(3), "the third retry waits four seconds");
            Equal(
                true,
                RequestRetryPolicy.DelaySeconds(2) > RequestRetryPolicy.DelaySeconds(1),
                "the retry delay increases");

            Contains("3 tries", RequestRetryPolicy.ExhaustedMessage(3), "the failure says how many tries were made");
            Contains("Check your connection", RequestRetryPolicy.ExhaustedMessage(3), "the failure offers a next step");

            Equal(false, RequestRetryPolicy.IsServerWaking(2.9f), "a normal reply is not called a waking server");
            Equal(true, RequestRetryPolicy.IsServerWaking(3f), "three seconds of waiting reads as a waking server");
            Equal(true, RequestRetryPolicy.IsServerWaking(30f), "a cold start is still a waking server");
        }

        private static void CheckEventLogMerge()
        {
            var history = new List<EventDto>();
            EventLogMerge.MergeInto(history, null, 6);
            Equal(0, history.Count, "no delta leaves the event history alone");

            EventLogMerge.MergeInto(
                history,
                new List<EventDto> { EventLine(2, "two", 20f), EventLine(1, "one", 10f) },
                6);
            Equal(2, history.Count, "a delta adds its events");
            Equal(1, history[0].seq, "the merge keeps ascending sequence order");
            Equal(2, history[1].seq, "the newest event stays last");

            EventLogMerge.MergeInto(
                history,
                new List<EventDto> { EventLine(2, "two again", 20f), EventLine(2, "two again", 20f) },
                6);
            Equal(2, history.Count, "a repeated sequence is never added twice");
            Equal("two again", history[1].message, "a repeated sequence updates the line in place");

            EventLogMerge.MergeInto(
                history,
                new List<EventDto> { EventLine(0, "zero", 0f), EventLine(-4, "negative", 0f), null },
                6);
            Equal(2, history.Count, "events without a real sequence number are ignored");

            var capped = new List<EventDto>();
            EventLogMerge.MergeInto(
                capped,
                new List<EventDto>
                {
                    EventLine(1, "one", 1f),
                    EventLine(2, "two", 2f),
                    EventLine(3, "three", 3f),
                    EventLine(4, "four", 4f),
                    EventLine(5, "five", 5f)
                },
                3);
            Equal(3, capped.Count, "the event history is capped");
            Equal(3, capped[0].seq, "the cap drops the oldest lines");
            Equal(5, capped[2].seq, "the cap keeps the newest line");

            var disabled = new List<EventDto>();
            EventLogMerge.MergeInto(disabled, new List<EventDto> { EventLine(1, "one", 1f) }, 0);
            Equal(0, disabled.Count, "a zero limit keeps no events");
        }

        private static EventDto EventLine(int seq, string message, float at)
        {
            return new EventDto { seq = seq, type = "test", message = message, at = at };
        }

        private static void CheckCaptureDetail()
        {
            Equal(
                string.Empty,
                SessionPresentation.CaptureDetail(null),
                "no local player means no capture claim");

            Equal(
                string.Empty,
                SessionPresentation.CaptureDetail(Player("local", "Me", PlayerRole.Runner, true, false)),
                "a runner still free gets no capture copy");

            Contains(
                "hunter",
                SessionPresentation.CaptureDetail(Player("local", "Me", PlayerRole.Hunter, true, true)),
                "a caught player is told they hunt now");
        }

        private static void CheckCompass()
        {
            Equal(
                "NO FIX",
                CompassPolicy.Caption(CompassPolicy.Nearest(null)),
                "a compass without a session says it has no fix");
            EqualEnum(
                CompassStatus.NoFix,
                CompassPolicy.Nearest(null).Status,
                "no session means no compass fix");
            Equal(
                string.Empty,
                CompassPolicy.Distance(CompassPolicy.Nearest(null)),
                "a compass without a fix shows no distance");

            var unplaced = new SessionView();
            unplaced.Players.Add(Player("local", "Me", PlayerRole.Runner, true, false));
            EqualEnum(
                CompassStatus.NoFix,
                CompassPolicy.Nearest(unplaced).Status,
                "a local player without a position leaves the compass without a fix");

            Equal(
                0,
                Mathf.RoundToInt(CompassPolicy.Nearest(CompassScene(PlayerRole.Runner, Vector2.zero, PlayerRole.Hunter, new Vector2(0f, 10f))).BearingDegrees),
                "a target due north reads zero degrees");
            Equal(
                90,
                Mathf.RoundToInt(CompassPolicy.Nearest(CompassScene(PlayerRole.Runner, Vector2.zero, PlayerRole.Hunter, new Vector2(10f, 0f))).BearingDegrees),
                "a target due east reads ninety degrees");
            Equal(
                180,
                Mathf.RoundToInt(CompassPolicy.Nearest(CompassScene(PlayerRole.Runner, Vector2.zero, PlayerRole.Hunter, new Vector2(0f, -10f))).BearingDegrees),
                "a target due south reads one hundred and eighty degrees");
            Equal(
                270,
                Mathf.RoundToInt(CompassPolicy.Nearest(CompassScene(PlayerRole.Runner, Vector2.zero, PlayerRole.Hunter, new Vector2(-10f, 0f))).BearingDegrees),
                "a target due west reads two hundred and seventy degrees");
            Equal(
                45,
                Mathf.RoundToInt(CompassPolicy.Nearest(CompassScene(PlayerRole.Runner, Vector2.zero, PlayerRole.Hunter, new Vector2(10f, 10f))).BearingDegrees),
                "a target to the north east reads forty five degrees");

            CompassReading near = CompassPolicy.Nearest(
                CompassScene(PlayerRole.Runner, Vector2.zero, PlayerRole.Hunter, new Vector2(12f, 0f)));
            Equal("12 m", CompassPolicy.Distance(near), "the compass states the distance in whole metres");
            Equal("NEAREST HUNTER", CompassPolicy.Caption(near), "a runner's compass names its quarry");

            CompassReading close = CompassPolicy.Nearest(
                CompassScene(PlayerRole.Runner, Vector2.zero, PlayerRole.Hunter, new Vector2(3.2f, 0f)));
            Equal("3.2 m", CompassPolicy.Distance(close), "close targets keep one decimal place");

            CompassReading hunter = CompassPolicy.Nearest(
                CompassScene(PlayerRole.Hunter, Vector2.zero, PlayerRole.Runner, new Vector2(0f, 8f)));
            Equal("NEAREST RUNNER", CompassPolicy.Caption(hunter), "a hunter's compass names its quarry");
            EqualEnum(PlayerRole.Runner, hunter.Role, "the compass reports the role it points at");

            Equal(
                "NO TARGET",
                CompassPolicy.Caption(CompassPolicy.Nearest(
                    CompassScene(PlayerRole.Runner, Vector2.zero, PlayerRole.Runner, new Vector2(4f, 0f)))),
                "team-mates are never a compass target");

            var crowd = new SessionView { Phase = SessionPhase.Running };
            crowd.Players.Add(RangingPlayer("me", "Me", PlayerRole.Runner, true, Vector2.zero));
            crowd.Players.Add(RangingPlayer("far", "Far", PlayerRole.Hunter, false, new Vector2(0f, 40f)));
            crowd.Players.Add(RangingPlayer("near", "Near", PlayerRole.Hunter, false, new Vector2(6f, 0f)));
            Equal("near", CompassPolicy.Nearest(crowd).Id, "the compass picks the nearest threat");

            var stale = new SessionView { Phase = SessionPhase.Running, ElapsedSeconds = 40f };
            stale.Players.Add(RangingPlayer("me", "Me", PlayerRole.Runner, true, Vector2.zero));
            PlayerView old = RangingPlayer("old", "Old", PlayerRole.Hunter, false, new Vector2(0f, 9f));
            old.KnownPositionTime = 30f;
            stale.Players.Add(old);
            CompassReading aged = CompassPolicy.Nearest(stale);
            Equal(10f, aged.AgeSeconds, "the compass measures how old the sighting is");
            Contains("10 s OLD", CompassPolicy.Caption(aged), "an old sighting is labelled as old");
        }

        private static void CheckLobby()
        {
            Equal("Ready", LobbyPresentation.HomeStatus(null), "no profile is not a returning player");

            var fresh = new PlayerProfile();
            Equal("Ready", LobbyPresentation.HomeStatus(fresh), "a fresh profile is not a returning player");

            var returning = new PlayerProfile { DisplayName = "Ada", LastSessionCode = "AB12CD" };
            Equal("Welcome back", LobbyPresentation.HomeStatus(returning), "a remembered name and code welcome the player back");

            var nameOnly = new PlayerProfile { DisplayName = "Ada" };
            Equal("Ready", LobbyPresentation.HomeStatus(nameOnly), "a name without a code is not a complete return");

            Equal(string.Empty, LobbyPresentation.WaitingMessage(true), "the organiser gets no waiting instruction");
            Equal("Waiting for the organiser to start.", LobbyPresentation.WaitingMessage(false), "every other player is told who starts");

            Equal("0 players in the lobby", LobbyPresentation.CountText(0), "an empty lobby is counted honestly");
            Equal("1 player in the lobby", LobbyPresentation.CountText(1), "one player is singular");
            Equal("4 players in the lobby", LobbyPresentation.CountText(4), "several players are plural");
            Equal("0 players in the lobby", LobbyPresentation.CountText(-2), "a nonsense count never goes negative");

            var bob = new PlayerView { Id = "bob", DisplayName = "Bob" };
            var ada = new PlayerView { Id = "ada", DisplayName = "Ada", IsLocalPlayer = true };
            var cal = new PlayerView { Id = "cal", DisplayName = "Cal" };
            var players = new List<PlayerView> { bob, ada, cal };
            List<PlayerView> ordered = LobbyPresentation.Ordered(players);
            Equal("ada", ordered[0].Id, "the local player is pinned first");
            Equal("bob", ordered[1].Id, "the rest are alphabetical");
            Equal("cal", ordered[2].Id, "every player is kept");
            Equal("Ada (you)", LobbyPresentation.RosterLine(ada), "the local roster row marks the player");
            Equal("Bob", LobbyPresentation.RosterLine(bob), "other roster rows stay unmarked");
            Equal("Player", LobbyPresentation.RosterLine(new PlayerView()), "a nameless row has a safe fallback");
            Equal(0, LobbyPresentation.Ordered(null).Count, "no players means an empty roster");
            Equal("0", LobbyPresentation.RosterSignature(null), "no players has a stable signature");

            string firstSignature = LobbyPresentation.RosterSignature(players);
            Equal(firstSignature, LobbyPresentation.RosterSignature(players), "an unchanged roster keeps its signature");
            cal.DisplayName = "Calvin";
            players[2] = cal;
            Equal(false, firstSignature == LobbyPresentation.RosterSignature(players), "a renamed player changes the signature");
        }

        private static void CheckResultsWording()
        {
            var survived = RunningView(PlayerRole.Runner, false, true);
            survived.Phase = SessionPhase.Ended;
            survived.Outcome = SessionOutcome.RunnersSurvived;
            survived.ElapsedSeconds = 305f;
            survived.RevealsPublished = 7;
            survived.Players.Add(Player("amy", "Amy", PlayerRole.Runner, false, false));
            survived.Players.Add(Player("bob", "Bob", PlayerRole.Hunter, false, true));

            Equal("You survived the hunt.", SessionPresentation.PersonalResult(survived, string.Empty), "a surviving runner is told so");
            Contains("Leodis: Outbreak - Runners survive", SessionPresentation.ShareSummary(survived), "the shared summary leads with the outcome");
            Contains("05:05 played, 1 caught, 2 still free, 7 reveals", SessionPresentation.ShareSummary(survived), "the shared summary carries the numbers");
            survived.BestZombieName = "Bob";
            survived.BestZombieCaptures = 2;
            survived.SurvivorNames = "Amy, Me";
            List<string> survivorAwards = SessionPresentation.AwardLines(survived);
            Equal(2, survivorAwards.Count, "a hunt with a top zombie and survivors has two trophy lines");
            Equal("Best zombie: Bob (2 catches)", survivorAwards[0], "the best zombie line counts catches");
            Equal("Survivors: Amy, Me", survivorAwards[1], "the survivor line names everyone still free");
            Contains("Best zombie: Bob (2 catches)", SessionPresentation.ShareSummary(survived), "the shared summary includes trophies");

            var caught = RunningView(PlayerRole.Runner, true, true);
            caught.Phase = SessionPhase.Ended;
            caught.Outcome = SessionOutcome.AllRunnersCaptured;
            Equal("You were caught at 03:12 and joined the hunt.", SessionPresentation.PersonalResult(caught, "03:12"), "a caught player is told when it happened");
            Equal("You were caught and joined the hunt.", SessionPresentation.PersonalResult(caught, string.Empty), "a catch with no known time does not invent one");
            caught.BestZombieName = "Bob";
            caught.BestZombieCaptures = 1;
            caught.LastSurvivorName = "Me";
            List<string> captureAwards = SessionPresentation.AwardLines(caught);
            Equal(2, captureAwards.Count, "a final catch gets both trophy lines");
            Equal("Best zombie: Bob (1 catch)", captureAwards[0], "one catch is singular");
            Equal("Last survivor: Me", captureAwards[1], "the last runner caught is named");
            Equal(0, SessionPresentation.AwardLines(null).Count, "no session means no trophies");
            Equal(0, SessionPresentation.AwardLines(new SessionView()).Count, "blank awards are not printed");

            var hunter = RunningView(PlayerRole.Hunter, false, true);
            hunter.Phase = SessionPhase.Ended;
            hunter.Outcome = SessionOutcome.RunnersSurvived;
            Equal("You hunted from the start.", SessionPresentation.PersonalResult(hunter, string.Empty), "a hunter gets a hunter's line");

            var watching = RunningView(PlayerRole.Runner, false, false);
            watching.Phase = SessionPhase.Ended;
            watching.Outcome = SessionOutcome.Aborted;
            Equal("You watched this one.", SessionPresentation.PersonalResult(watching, string.Empty), "a spectator is not given a role they did not play");

            Equal(string.Empty, SessionPresentation.PersonalResult(null, "01:00"), "no session means no personal line");
            Equal(string.Empty, SessionPresentation.ShareSummary(null), "no session means no shared summary");
        }

        // ------------------------------------------------------------------ helpers

        private static PlayerView RangingPlayer(string id, string name, PlayerRole role, bool local, Vector2 position)
        {
            return new PlayerView
            {
                Id = id,
                DisplayName = name,
                Role = role,
                IsLocalPlayer = local,
                KnownPosition = position,
                HasKnownPosition = true
            };
        }

        private static SessionView CompassScene(PlayerRole me, Vector2 meAt, PlayerRole them, Vector2 themAt)
        {
            var view = new SessionView { Phase = SessionPhase.Running };
            view.Players.Add(RangingPlayer("me", "Me", me, true, meAt));
            view.Players.Add(RangingPlayer("them", "Them", them, false, themAt));
            return view;
        }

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

        private static void Equal(float expected, float actual, string what)
        {
            Record(
                Mathf.Abs(expected - actual) <= 0.01f,
                what,
                "expected " + expected.ToString("0.###", CultureInfo.InvariantCulture) +
                " but got " + actual.ToString("0.###", CultureInfo.InvariantCulture));
        }

        private static void Contains(string fragment, string actual, string what)
        {
            Record(actual != null && actual.Contains(fragment), what, "'" + actual + "' does not contain '" + fragment + "'");
        }

        private static void NotEqual(string a, string b, string what)
        {
            Record(a != b, what, "both values were '" + a + "'");
        }

        private static void EqualEnum<T>(T expected, T actual, string what) where T : struct
        {
            Record(expected.Equals(actual), what, "expected " + expected + " but got " + actual);
        }

        private static GeoFix Fix(double latitude, double longitude, float accuracyMetres, double timestampSeconds)
        {
            return new GeoFix
            {
                Latitude = latitude,
                Longitude = longitude,
                AccuracyMetres = accuracyMetres,
                TimestampSeconds = timestampSeconds
            };
        }

        private static LocationStatus Status(
            bool hasFix,
            FixQuality quality,
            float accuracyMetres,
            double ageSeconds,
            FixRejection rejection,
            LocationAvailability availability = LocationAvailability.Unknown,
            double waitingSeconds = 0.0)
        {
            return new LocationStatus
            {
                HasFix = hasFix,
                Quality = quality,
                AccuracyMetres = accuracyMetres,
                AgeSeconds = ageSeconds,
                LastRejection = rejection,
                Availability = availability,
                WaitingSeconds = waitingSeconds
            };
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
