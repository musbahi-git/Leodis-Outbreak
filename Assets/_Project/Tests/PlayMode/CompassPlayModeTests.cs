#if UNITY_EDITOR
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using LeodisOutbreak.Core;
using LeodisOutbreak.UI;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;
using UnityEngine.TestTools;
using UnityEngine.UIElements;

namespace LeodisOutbreak.Tests
{
    /// <summary>
    /// Play-mode checks for the HUD compass, the Leeds map and the Bootstrap tree they live in.
    /// They load the real UXML and panel settings, so they fail if the asset stops carrying the
    /// compass, if the compass stops hanging over the map's corner, if its readout stops matching
    /// the session it is given, or if the real landmark labels stop laying out.
    /// </summary>
    public sealed class CompassPlayModeTests
    {
        private const string BootstrapPath = "Assets/_Project/UI/Bootstrap.uxml";
        private const string PanelSettingsPath = "Assets/_Project/UI/LeodisPanelSettings.asset";

        private GameObject _host;

        [TearDown]
        public void TearDown()
        {
            if (_host != null)
            {
                Object.Destroy(_host);
                _host = null;
            }
        }

        [UnityTest]
        public IEnumerator CompassHangsOverTheMapsTopRightCorner()
        {
            UIDocument document = BuildDocument();
            yield return null;

            VisualElement frame = document.rootVisualElement.Q<VisualElement>(className: "radar-frame");
            VisualElement host = document.rootVisualElement.Q<VisualElement>("compass-host");
            Assert.IsNotNull(frame, "Bootstrap.uxml has no radar-frame");
            Assert.IsNotNull(host, "Bootstrap.uxml has no compass-host");
            // Panel scaling means layout units are not raw pixels, so pin the size loosely: the
            // dial must stay large enough to read at a glance, not land on an exact pixel count.
            Assert.Greater(host.layout.width, 250f, "the compass host stays large");
            Assert.Less(host.layout.width, 350f, "the compass host does not swamp the HUD");
            Assert.Greater(host.layout.height, 290f, "the compass host keeps room for its caption");
            Assert.Less(host.layout.height, 400f, "the compass host does not grow without limit");
            Assert.Less(host.worldBound.yMin, frame.worldBound.yMin, "the compass hangs above the map frame");
            Assert.Greater(host.worldBound.xMax, frame.worldBound.xMax, "the compass hangs past the map frame");

            VisualElement map = document.rootVisualElement.Q<VisualElement>("radar-host");
            Assert.IsNotNull(map, "Bootstrap.uxml has no radar-host");
            Assert.Greater(
                host.parent.IndexOf(host),
                host.parent.IndexOf(map),
                "the compass is drawn after the map, so it sits on top of it");
        }

        [UnityTest]
        public IEnumerator MapLaysOutRealLeedsLandmarks()
        {
            UIDocument document = BuildDocument();
            yield return null;

            VisualElement mapHost = document.rootVisualElement.Q<VisualElement>("radar-host");
            Assert.IsNotNull(mapHost, "Bootstrap.uxml has no radar-host");
            mapHost.style.width = 1000f;
            mapHost.style.height = 968f;

            var map = new RadarView();
            mapHost.Add(map);

            var view = new SessionView
            {
                Phase = SessionPhase.Running,
                AreaHalfExtentMetres = 280f,
                AreaCentreLatitude = 53.8111d,
                AreaCentreLongitude = -1.5611d
            };
            view.Players.Add(Player("me", PlayerRole.Runner, true, Vector2.zero));
            map.SetView(view, 20f);
            yield return null;

            List<Label> labels = map.Query<Label>().ToList();
            List<string> texts = labels.Select(label => label.text).ToList();
            CollectionAssert.Contains(texts, "LEEDS / VECTOR MAP", "the map identifies itself");
            CollectionAssert.Contains(texts, "© OPENSTREETMAP CONTRIBUTORS", "the map carries its readable OpenStreetMap credit");
            CollectionAssert.Contains(texts, "Woodhouse Moor", "the map carries the real Woodhouse Moor landmark");
            CollectionAssert.Contains(texts, "Corn Exchange", "the map carries the real Corn Exchange landmark");

            Label caption = labels.First(label => label.text == "LEEDS / VECTOR MAP");
            Label credit = labels.First(label => label.text == "© OPENSTREETMAP CONTRIBUTORS");
            Assert.GreaterOrEqual(caption.style.color.value.a, .6f, "the map caption is not too faint to read");
            Assert.GreaterOrEqual(credit.style.color.value.a, .5f, "the OpenStreetMap credit stays legible");

            List<Label> landmarks = labels
                .Where(label => label.text != "LEEDS / VECTOR MAP" && label.text != "© OPENSTREETMAP CONTRIBUTORS")
                .ToList();
            Assert.AreEqual(LeedsMapData.Landmarks.Length, landmarks.Count, "every real Leeds landmark gets a label");

            List<Label> visibleLandmarks = landmarks
                .Where(label => label.style.display.value == DisplayStyle.Flex)
                .ToList();
            Assert.GreaterOrEqual(visibleLandmarks.Count, 8, "the map lays out a readable set of landmark labels, saw " + visibleLandmarks.Count);
            Assert.IsTrue(labels.All(label => label.style.fontSize.value.value >= 20f), "every map caption and label stays at a readable size");
            foreach (Label label in labels.Where(label => label.style.display.value == DisplayStyle.Flex))
            {
                Assert.GreaterOrEqual(label.layout.xMin, map.contentRect.xMin, label.text + " starts inside the map");
                Assert.GreaterOrEqual(label.layout.yMin, map.contentRect.yMin, label.text + " stays below the map's top edge");
                Assert.LessOrEqual(label.layout.xMax, map.contentRect.xMax, label.text + " stays inside the map's right edge");
                Assert.LessOrEqual(label.layout.yMax, map.contentRect.yMax, label.text + " stays above the map's bottom edge");
            }

            Label woodhouse = labels.First(label => label.text == "Woodhouse Moor");
            StringAssert.Contains(" · ", woodhouse.tooltip, "the landmark tooltip uses a readable separator");
            Assert.IsFalse(woodhouse.tooltip.Contains("\u00C2"), "the landmark tooltip is not double-encoded");
            for (int i = 0; i < visibleLandmarks.Count; i++)
            {
                for (int j = i + 1; j < visibleLandmarks.Count; j++)
                {
                    Assert.IsFalse(visibleLandmarks[i].layout.Overlaps(visibleLandmarks[j].layout),
                        "visible landmark labels do not overlap: " + visibleLandmarks[i].text + " / " + visibleLandmarks[j].text);
                }
            }
        }

        [UnityTest]
        public IEnumerator CompassReadsTheNearestHunter()
        {
            UIDocument document = BuildDocument();
            yield return null;

            var compass = new CompassView();
            document.rootVisualElement.Q<VisualElement>("compass-host").Add(compass);

            compass.SetView(Scene(PlayerRole.Runner, Vector2.zero, PlayerRole.Hunter, new Vector2(12f, 0f)));
            yield return null;

            List<string> labels = compass.Query<Label>().ToList().Select(label => label.text).ToList();
            CollectionAssert.Contains(labels, "12 m", "the compass states the distance");
            CollectionAssert.Contains(labels, "NEAREST HUNTER", "the compass names what it points at");
            Assert.AreEqual(PickingMode.Ignore, compass.pickingMode, "the compass never eats map taps");
        }

        [UnityTest]
        public IEnumerator CompassSaysWhenItHasNoFix()
        {
            UIDocument document = BuildDocument();
            yield return null;

            var compass = new CompassView();
            document.rootVisualElement.Q<VisualElement>("compass-host").Add(compass);

            Assert.DoesNotThrow(() => compass.SetView(null), "a missing session must not break the compass");
            yield return null;

            List<string> labels = compass.Query<Label>().ToList().Select(label => label.text).ToList();
            CollectionAssert.Contains(labels, "NO FIX", "the compass admits when it cannot find the player");
            CollectionAssert.DoesNotContain(labels, "0 m", "the compass never invents a distance");
        }

        private UIDocument BuildDocument()
        {
            var go = new GameObject("CompassPlayModeTests");
            go.SetActive(false);

            var document = go.AddComponent<UIDocument>();
            document.panelSettings = AssetDatabase.LoadAssetAtPath<PanelSettings>(PanelSettingsPath);
            document.visualTreeAsset = AssetDatabase.LoadAssetAtPath<VisualTreeAsset>(BootstrapPath);

            _host = go;
            go.SetActive(true);

            Assert.IsNotNull(document.panelSettings, "the panel settings asset is missing");
            Assert.IsNotNull(document.visualTreeAsset, "the Bootstrap.uxml asset is missing");
            return document;
        }

        private static SessionView Scene(PlayerRole me, Vector2 meAt, PlayerRole them, Vector2 themAt)
        {
            var view = new SessionView { Phase = SessionPhase.Running };
            view.Players.Add(Player("me", me, true, meAt));
            view.Players.Add(Player("them", them, false, themAt));
            return view;
        }

        private static PlayerView Player(string id, PlayerRole role, bool local, Vector2 at)
        {
            return new PlayerView
            {
                Id = id,
                DisplayName = id,
                Role = role,
                IsLocalPlayer = local,
                KnownPosition = at,
                HasKnownPosition = true
            };
        }
    }
}
#endif
