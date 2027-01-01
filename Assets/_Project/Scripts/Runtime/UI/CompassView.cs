using System;
using LeodisOutbreak.Core;
using UnityEngine;
using UnityEngine.UIElements;

namespace LeodisOutbreak.UI
{
    /// <summary>
    /// The HUD compass: a north-up dial that points at the nearest opponent and states how far
    /// away they are, with a needle that sweeps to a new bearing and a ring that pings when the
    /// target changes.
    /// <para>
    /// It is drawn from <see cref="SessionView"/> alone and only shows a bearing when both the
    /// player's own position and the target's are known. When either is missing it says
    /// <c>NO FIX</c> or <c>NO TARGET</c> rather than pointing at a guess.
    /// </para>
    /// </summary>
    public sealed class CompassView : VisualElement
    {
        private const float CaptionHeight = 44f;
        private const float DialInset = 2f;
        private const long StepMilliseconds = 16;

        private static readonly Color RingColor = new Color(0.95f, 0.94f, 0.92f, 0.32f);
        private static readonly Color TickColor = new Color(0.95f, 0.94f, 0.92f, 0.22f);
        private static readonly Color TickMajorColor = new Color(0.95f, 0.94f, 0.92f, 0.55f);
        private static readonly Color NorthColor = new Color(0.95f, 0.94f, 0.92f, 0.9f);
        private static readonly Color RunnerColor = new Color(0.99f, 0.78f, 0.25f, 1f);
        private static readonly Color HunterColor = new Color(0.86f, 0.17f, 0.24f, 1f);
        private static readonly Color PlateColor = new Color(0.043f, 0.075f, 0.125f, 0.92f);
        private static readonly Color MutedText = new Color(0.95f, 0.94f, 0.92f, 0.62f);

        private readonly Label _caption;
        private readonly Label _distance;

        private float _needleAngle;
        private float _targetAngle;
        private bool _hasBearing;
        private Color _needleColor = MutedText;
        private float _pulse;
        private string _lastTargetId = string.Empty;
        private IVisualElementScheduledItem _ticker;
        private bool _reduceMotion;

        /// <summary>
        /// When set, the needle jumps straight to its bearing and the ping ring is suppressed.
        /// </summary>
        public bool ReduceMotion
        {
            get => _reduceMotion;
            set
            {
                _reduceMotion = value;
                if (!value)
                {
                    return;
                }

                _pulse = 0f;
                if (_hasBearing)
                {
                    _needleAngle = _targetAngle;
                }

                MarkDirtyRepaint();
            }
        }

        public CompassView()
        {
            AddToClassList("compass");
            pickingMode = PickingMode.Ignore;
            generateVisualContent += Draw;

            var hub = new VisualElement();
            hub.pickingMode = PickingMode.Ignore;
            hub.style.position = Position.Absolute;
            hub.style.left = 0;
            hub.style.right = 0;
            hub.style.top = 0;
            hub.style.bottom = CaptionHeight;
            hub.style.alignItems = Align.Center;
            hub.style.justifyContent = Justify.Center;
            Add(hub);

            _distance = new Label(string.Empty);
            _distance.pickingMode = PickingMode.Ignore;
            _distance.style.fontSize = 40;
            _distance.style.unityFontStyleAndWeight = FontStyle.Bold;
            _distance.style.color = MutedText;
            _distance.style.backgroundColor = PlateColor;
            _distance.style.paddingLeft = 16;
            _distance.style.paddingRight = 16;
            _distance.style.paddingTop = 2;
            _distance.style.paddingBottom = 2;
            _distance.style.borderTopLeftRadius = 22;
            _distance.style.borderTopRightRadius = 22;
            _distance.style.borderBottomLeftRadius = 22;
            _distance.style.borderBottomRightRadius = 22;
            hub.Add(_distance);

            var captionRow = new VisualElement();
            captionRow.pickingMode = PickingMode.Ignore;
            captionRow.style.position = Position.Absolute;
            captionRow.style.left = 0;
            captionRow.style.right = 0;
            captionRow.style.bottom = 0;
            captionRow.style.height = CaptionHeight;
            captionRow.style.flexDirection = FlexDirection.Row;
            captionRow.style.justifyContent = Justify.Center;
            captionRow.style.alignItems = Align.Center;
            Add(captionRow);

            _caption = new Label(string.Empty);
            _caption.pickingMode = PickingMode.Ignore;
            _caption.style.fontSize = 20;
            _caption.style.letterSpacing = 2;
            _caption.style.color = MutedText;
            _caption.style.backgroundColor = PlateColor;
            _caption.style.paddingLeft = 14;
            _caption.style.paddingRight = 14;
            _caption.style.paddingTop = 3;
            _caption.style.paddingBottom = 3;
            _caption.style.borderTopLeftRadius = 18;
            _caption.style.borderTopRightRadius = 18;
            _caption.style.borderBottomLeftRadius = 18;
            _caption.style.borderBottomRightRadius = 18;
            captionRow.Add(_caption);
        }

        /// <summary>
        /// Re-reads the session. Called whenever the view changes, which is roughly once a
        /// second online, so the needle animates towards a bearing it has not seen before.
        /// </summary>
        public void SetView(SessionView view)
        {
            CompassReading reading = CompassPolicy.Nearest(view);
            _caption.text = CompassPolicy.Caption(reading);
            _distance.text = CompassPolicy.Distance(reading);
            _hasBearing = reading.HasBearing;

            if (reading.HasBearing)
            {
                _targetAngle = reading.BearingDegrees;
                _needleColor = reading.Role == PlayerRole.Runner ? RunnerColor : HunterColor;
                _distance.style.color = _needleColor;

                if (!string.Equals(reading.Id, _lastTargetId, StringComparison.Ordinal))
                {
                    _lastTargetId = reading.Id;
                    _pulse = _reduceMotion ? 0f : 0.0001f;
                }
            }
            else
            {
                _lastTargetId = string.Empty;
                _distance.style.color = MutedText;
            }

            EnsureTicker();
            MarkDirtyRepaint();
        }

        private void EnsureTicker()
        {
            if (_ticker != null)
            {
                return;
            }

            _ticker = schedule.Execute(Step).Every(StepMilliseconds);
        }

        /// <summary>
        /// One animation step. It eases the needle towards its bearing and runs the ping ring,
        /// then stops the ticker once both have settled, so an idle compass costs nothing.
        /// </summary>
        private void Step()
        {
            bool busy = false;

            if (_hasBearing)
            {
                float delta = Mathf.DeltaAngle(_needleAngle, _targetAngle);
                if (Mathf.Abs(delta) > 0.3f)
                {
                    _needleAngle = _reduceMotion
                        ? _targetAngle
                        : Mathf.LerpAngle(_needleAngle, _targetAngle, 0.18f);
                    busy = !_reduceMotion;
                }
                else if (_needleAngle != _targetAngle)
                {
                    _needleAngle = _targetAngle;
                }
            }

            if (_pulse > 0f)
            {
                _pulse += 0.055f;
                if (_pulse >= 1f)
                {
                    _pulse = 0f;
                }
                else
                {
                    busy = true;
                }
            }

            MarkDirtyRepaint();

            if (!busy && _ticker != null)
            {
                _ticker.Pause();
                _ticker = null;
            }
        }

        private void Draw(MeshGenerationContext context)
        {
            Rect rect = contentRect;
            float size = Mathf.Min(rect.width, rect.height - CaptionHeight);
            if (size < 80f)
            {
                return;
            }

            Painter2D painter = context.painter2D;
            Vector2 centre = new Vector2(rect.width * 0.5f, size * 0.5f);
            float outer = size * 0.5f - DialInset;

            if (_pulse > 0f && _hasBearing)
            {
                Color ping = _needleColor;
                ping.a = Mathf.Lerp(0.45f, 0f, _pulse);
                painter.strokeColor = ping;
                painter.lineWidth = 3f;
                painter.BeginPath();
                painter.Arc(centre, Mathf.Lerp(outer * 0.35f, outer * 0.92f, _pulse), 0f, 360f);
                painter.Stroke();
            }

            painter.strokeColor = RingColor;
            painter.lineWidth = 2f;
            painter.BeginPath();
            painter.Arc(centre, outer, 0f, 360f);
            painter.Stroke();

            DrawTicks(painter, centre, outer);
            DrawNorthMark(painter, centre, outer);
            DrawNeedle(painter, centre, outer);
        }

        /// <summary>Twenty-four ticks, longer on the four cardinal bearings.</summary>
        private static void DrawTicks(Painter2D painter, Vector2 centre, float outer)
        {
            for (int i = 0; i < 24; i++)
            {
                float degrees = i * 15f;
                bool cardinal = i % 6 == 0;
                float length = cardinal ? outer * 0.11f : outer * 0.055f;
                Vector2 direction = Direction(degrees);

                painter.strokeColor = cardinal ? TickMajorColor : TickColor;
                painter.lineWidth = cardinal ? 3f : 1.5f;
                painter.BeginPath();
                painter.MoveTo(centre + direction * (outer - 8f));
                painter.LineTo(centre + direction * (outer - 8f - length));
                painter.Stroke();
            }
        }

        private static void DrawNorthMark(Painter2D painter, Vector2 centre, float outer)
        {
            Vector2 apex = centre + new Vector2(0f, -(outer - outer * 0.16f));
            Vector2 left = centre + new Vector2(-outer * 0.045f, -(outer - outer * 0.28f));
            Vector2 right = centre + new Vector2(outer * 0.045f, -(outer - outer * 0.28f));

            painter.fillColor = NorthColor;
            painter.BeginPath();
            painter.MoveTo(apex);
            painter.LineTo(left);
            painter.LineTo(right);
            painter.ClosePath();
            painter.Fill();
        }

        private void DrawNeedle(Painter2D painter, Vector2 centre, float outer)
        {
            if (!_hasBearing)
            {
                return;
            }

            Vector2 direction = Direction(_needleAngle);
            Vector2 side = new Vector2(-direction.y, direction.x) * (outer * 0.052f);
            Vector2 tip = centre + direction * (outer * 0.84f);
            Vector2 root = centre + direction * (outer * 0.10f);

            painter.fillColor = _needleColor;
            painter.BeginPath();
            painter.MoveTo(tip);
            painter.LineTo(root + side);
            painter.LineTo(root - side);
            painter.ClosePath();
            painter.Fill();

            painter.BeginPath();
            painter.Arc(tip, 4f, 0f, 360f);
            painter.Fill();
        }

        /// <summary>Unit vector for a bearing, with north up and angles clockwise.</summary>
        private static Vector2 Direction(float degrees)
        {
            float radians = degrees * Mathf.Deg2Rad;
            return new Vector2(Mathf.Sin(radians), -Mathf.Cos(radians));
        }
    }
}
