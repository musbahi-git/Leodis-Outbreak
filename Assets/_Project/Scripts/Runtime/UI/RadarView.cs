using System.Collections.Generic;
using LeodisOutbreak.Core;
using UnityEngine;
using UnityEngine.UIElements;

namespace LeodisOutbreak.UI
{
    /// <summary>
    /// A vector map of real Leeds. The route and landmarks are verified OpenStreetMap data
    /// baked into <see cref="LeedsMapData"/>; there are no tiles and no network calls. Players
    /// are placed from their real reported coordinates, never from an invented position.
    /// </summary>
    public sealed class RadarView : VisualElement
    {
        public static readonly Color BackgroundColor = new Color(.07f,.10f,.15f,1);
        public static readonly Color BoundaryColor = new Color(.90f,.92f,.95f,.35f);
        public static readonly Color HunterColor = new Color(.86f,.17f,.24f,1);
        public static readonly Color RunnerColor = new Color(.99f,.78f,.25f,1);
        public static readonly Color LocalColor = new Color(.52f,.86f,1,1);

        private static readonly Color AreaFillColor = new Color(.30f,.88f,.55f,.10f);
        private static readonly Color AreaStrokeColor = new Color(.66f,.95f,.78f,.70f);
        private static readonly Color RouteCasingColor = new Color(.02f,.04f,.06f,.88f);
        private static readonly Color RouteColor = new Color(.86f,.78f,.61f,.92f);
        private static readonly Color LabelColor = new Color(.90f,.93f,.97f,.96f);
        private static readonly Color LabelBackground = new Color(.03f,.06f,.10f,.74f);
        private static readonly Color CaptionColor = new Color(.90f,.92f,.95f,.72f);

        private const float MapPadding = 14f;
        private const int LandmarkFontSize = 22;
        private const int CaptionFontSize = 22;
        private const int AttributionFontSize = 20;
        private const float LabelBoundsTop = 44f;
        private const float LabelBoundsBottom = 56f;
        private const float LabelBoundsSide = 12f;

        private readonly List<PlayerView> _players = new List<PlayerView>();
        private readonly List<Label> _landmarkLabels = new List<Label>();
        private readonly List<string> _landmarkNames = new List<string>();
        private readonly List<Vector2> _landmarkAnchors = new List<Vector2>();
        private readonly List<Rect> _landmarkBoxes = new List<Rect>();
        private readonly Label _caption;

        private float _elapsed;
        private float _revealInterval = 20f;
        private bool _hasArea;
        private double _areaLatitude;
        private double _areaLongitude;
        private float _areaRadiusMetres;

        public RadarView()
        {
            AddToClassList("radar");
            style.backgroundColor = BackgroundColor;
            generateVisualContent += DrawMap;

            for (int i = 0; i < LeedsMapData.Landmarks.Length; i++)
            {
                LeedsLandmark landmark = LeedsMapData.Landmarks[i];
                var label = new Label(landmark.ShortName);
                label.pickingMode = PickingMode.Ignore;
                label.style.position = Position.Absolute;
                label.style.display = DisplayStyle.None;
                label.style.fontSize = LandmarkFontSize;
                label.style.color = LabelColor;
                label.style.backgroundColor = LabelBackground;
                label.style.paddingLeft = 6;
                label.style.paddingRight = 6;
                label.style.paddingTop = 2;
                label.style.paddingBottom = 2;
                label.style.borderTopLeftRadius = 4;
                label.style.borderTopRightRadius = 4;
                label.style.borderBottomLeftRadius = 4;
                label.style.borderBottomRightRadius = 4;
                label.style.whiteSpace = WhiteSpace.NoWrap;
                label.tooltip = landmark.Name + " · " + landmark.ElevationMetres + " m";
                Add(label);
                _landmarkLabels.Add(label);
                _landmarkNames.Add(landmark.ShortName);
            }

            _caption = new Label("LEEDS / VECTOR MAP");
            _caption.pickingMode = PickingMode.Ignore;
            _caption.style.position = Position.Absolute;
            _caption.style.left = 12;
            _caption.style.top = 8;
            _caption.style.fontSize = CaptionFontSize;
            _caption.style.color = CaptionColor;
            Add(_caption);

            var attribution = new Label("© OPENSTREETMAP CONTRIBUTORS");
            attribution.pickingMode = PickingMode.Ignore;
            attribution.style.position = Position.Absolute;
            attribution.style.left = 14;
            attribution.style.bottom = 10;
            attribution.style.fontSize = AttributionFontSize;
            attribution.style.color = new Color(1f, 1f, 1f, .55f);
            Add(attribution);

            RegisterCallback<GeometryChangedEvent>(OnGeometryChanged);
        }

        public void SetView(SessionView view, float revealIntervalSeconds)
        {
            _players.Clear();
            _hasArea = false;
            if (view != null)
            {
                _players.AddRange(view.Players);
                _elapsed = view.ElapsedSeconds;
                _hasArea = view.HasAreaCentre;
                _areaLatitude = view.AreaCentreLatitude;
                _areaLongitude = view.AreaCentreLongitude;
                _areaRadiusMetres = Mathf.Max(1f, view.AreaHalfExtentMetres);
            }

            _revealInterval = Mathf.Max(1f, revealIntervalSeconds);
            _caption.text = _hasArea ? "LEEDS / VECTOR MAP" : "LEEDS / VECTOR MAP · NO PLAY AREA";
            MarkDirtyRepaint();
        }

        private void OnGeometryChanged(GeometryChangedEvent change)
        {
            LayoutLandmarkLabels();
        }

        private void LayoutLandmarkLabels()
        {
            Rect rect = contentRect;
            if (rect.width < 40f || rect.height < 40f)
            {
                HideAllLandmarkLabels();
                return;
            }

            float scale = LeedsMapProjection.Scale(rect, MapPadding);
            if (scale <= 0f)
            {
                HideAllLandmarkLabels();
                return;
            }

            _landmarkAnchors.Clear();
            for (int i = 0; i < LeedsMapData.Landmarks.Length; i++)
            {
                LeedsLandmark landmark = LeedsMapData.Landmarks[i];
                _landmarkAnchors.Add(LeedsMapProjection.ProjectAtScale(
                    landmark.Latitude, landmark.Longitude, rect, scale));
            }

            var labelBounds = new Rect(
                rect.xMin + LabelBoundsSide,
                rect.yMin + LabelBoundsTop,
                Mathf.Max(0f, rect.width - LabelBoundsSide * 2f),
                Mathf.Max(0f, rect.height - LabelBoundsTop - LabelBoundsBottom));

            LeedsMapLabels.Place(_landmarkAnchors, _landmarkNames, labelBounds, _landmarkBoxes);
            for (int i = 0; i < _landmarkLabels.Count; i++)
            {
                Rect box = i < _landmarkBoxes.Count ? _landmarkBoxes[i] : new Rect();
                bool visible = box.width > 0f && box.height > 0f;
                _landmarkLabels[i].style.display = visible ? DisplayStyle.Flex : DisplayStyle.None;
                if (visible)
                {
                    _landmarkLabels[i].style.left = box.x;
                    _landmarkLabels[i].style.top = box.y;
                }
            }
        }

        private void HideAllLandmarkLabels()
        {
            for (int i = 0; i < _landmarkLabels.Count; i++)
            {
                _landmarkLabels[i].style.display = DisplayStyle.None;
            }
        }

        private void DrawMap(MeshGenerationContext context)
        {
            Rect rect = contentRect;
            if (rect.width < 4f || rect.height < 4f)
            {
                return;
            }

            float scale = LeedsMapProjection.Scale(rect, MapPadding);
            if (scale <= 0f)
            {
                return;
            }

            Painter2D painter = context.painter2D;
            Vector2 areaCentre = _hasArea
                ? LeedsMapProjection.ProjectAtScale(_areaLatitude, _areaLongitude, rect, scale)
                : rect.center;
            float areaRadius = _hasArea ? _areaRadiusMetres * scale : 0f;

            if (_hasArea)
            {
                painter.fillColor = AreaFillColor;
                painter.BeginPath();
                painter.Arc(areaCentre, Mathf.Max(1f, areaRadius), 0f, 360f);
                painter.Fill();
            }

            DrawRoute(painter, rect, scale);
            DrawLandmarks(painter, rect, scale);

            if (_hasArea)
            {
                painter.strokeColor = AreaStrokeColor;
                painter.lineWidth = 2f;
                painter.BeginPath();
                painter.Arc(areaCentre, Mathf.Max(1f, areaRadius), 0f, 360f);
                painter.Stroke();
            }

            for (int i = 0; i < _players.Count; i++)
            {
                if (_players[i].Role == PlayerRole.Runner)
                {
                    DrawPlayer(painter, _players[i], areaCentre, scale, rect);
                }
            }

            for (int i = 0; i < _players.Count; i++)
            {
                if (_players[i].Role == PlayerRole.Hunter)
                {
                    DrawPlayer(painter, _players[i], areaCentre, scale, rect);
                }
            }
        }

        private static void DrawRoute(Painter2D painter, Rect rect, float scale)
        {
            double[] route = LeedsMapData.RouteLongitudeLatitude;
            if (route == null || route.Length < 4)
            {
                return;
            }

            TraceRoute(painter, rect, scale, route);
            painter.strokeColor = RouteCasingColor;
            painter.lineWidth = 10f;
            painter.Stroke();

            TraceRoute(painter, rect, scale, route);
            painter.strokeColor = RouteColor;
            painter.lineWidth = 3.5f;
            painter.Stroke();
        }

        private static void TraceRoute(Painter2D painter, Rect rect, float scale, double[] route)
        {
            painter.BeginPath();
            Vector2 first = LeedsMapProjection.ProjectAtScale(route[1], route[0], rect, scale);
            painter.MoveTo(first);
            for (int i = 2; i + 1 < route.Length; i += 2)
            {
                painter.LineTo(LeedsMapProjection.ProjectAtScale(route[i + 1], route[i], rect, scale));
            }
        }

        private static void DrawLandmarks(Painter2D painter, Rect rect, float scale)
        {
            for (int i = 0; i < LeedsMapData.Landmarks.Length; i++)
            {
                LeedsLandmark landmark = LeedsMapData.Landmarks[i];
                Vector2 at = LeedsMapProjection.ProjectAtScale(landmark.Latitude, landmark.Longitude, rect, scale);
                if (!Inside(rect, at, 8f))
                {
                    continue;
                }

                Color color = ColorForKind(landmark.Kind);
                Color halo = color;
                halo.a = .22f;
                painter.fillColor = halo;
                painter.BeginPath();
                painter.Arc(at, 7f, 0f, 360f);
                painter.Fill();

                painter.fillColor = color;
                painter.BeginPath();
                painter.Arc(at, 2.8f, 0f, 360f);
                painter.Fill();
            }
        }

        private void DrawPlayer(Painter2D painter, PlayerView player, Vector2 areaCentre, float scale, Rect rect)
        {
            if (!_hasArea || !player.HasKnownPosition)
            {
                return;
            }

            Vector2 pos = areaCentre + new Vector2(player.KnownPosition.x * scale, -player.KnownPosition.y * scale);
            if (!Inside(rect, pos, 30f))
            {
                return;
            }

            if (player.Role == PlayerRole.Runner)
            {
                float age = Mathf.Clamp01((_elapsed - player.KnownPositionTime) / _revealInterval);
                Color ring = RunnerColor;
                ring.a = Mathf.Lerp(.55f, .08f, age);
                painter.lineWidth = 2f;
                painter.strokeColor = ring;
                painter.BeginPath();
                painter.Arc(pos, Mathf.Lerp(9f, 26f, age), 0f, 360f);
                painter.Stroke();
                painter.fillColor = RunnerColor;
                painter.BeginPath();
                painter.Arc(pos, 6f, 0f, 360f);
                painter.Fill();
                return;
            }

            float radius = player.IsLocalPlayer ? 9f : 7f;
            if (player.IsLocalPlayer)
            {
                Color halo = LocalColor;
                halo.a = .25f;
                painter.fillColor = halo;
                painter.BeginPath();
                painter.Arc(pos, 18f, 0f, 360f);
                painter.Fill();
            }

            painter.fillColor = player.IsLocalPlayer ? LocalColor : HunterColor;
            painter.BeginPath();
            painter.MoveTo(pos + new Vector2(0f, -radius));
            painter.LineTo(pos + new Vector2(radius, 0f));
            painter.LineTo(pos + new Vector2(0f, radius));
            painter.LineTo(pos + new Vector2(-radius, 0f));
            painter.ClosePath();
            painter.Fill();
        }

        private static bool Inside(Rect rect, Vector2 point, float margin)
        {
            return point.x >= rect.xMin - margin && point.x <= rect.xMax + margin &&
                   point.y >= rect.yMin - margin && point.y <= rect.yMax + margin;
        }

        private static Color ColorForKind(string kind)
        {
            switch (kind)
            {
                case "park":
                case "neighbourhood":
                    return new Color(.46f, .80f, .55f, 1f);
                case "university":
                case "station":
                    return new Color(.46f, .72f, 1f, 1f);
                case "library":
                    return new Color(.38f, .86f, .90f, 1f);
                case "hospital":
                    return new Color(.95f, .40f, .44f, 1f);
                case "venue":
                case "cinema":
                    return new Color(.80f, .58f, 1f, 1f);
                case "shopping":
                case "market":
                case "square":
                case "landmark":
                    return new Color(.96f, .74f, .36f, 1f);
                case "street":
                    return new Color(.74f, .80f, .88f, 1f);
                default:
                    return new Color(.84f, .88f, .93f, 1f);
            }
        }
    }
}
