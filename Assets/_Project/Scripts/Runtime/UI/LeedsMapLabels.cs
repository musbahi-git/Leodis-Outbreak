using System.Collections.Generic;
using UnityEngine;

namespace LeodisOutbreak.UI
{
    /// <summary>
    /// Chooses where landmark names sit without covering each other. The layout is deterministic
    /// and pure so it can be checked headlessly, while the map keeps the final say on which
    /// labels are visible when space runs out.
    /// </summary>
    public static class LeedsMapLabels
    {
        private const float LabelHeight = 40f;
        private const float MarkerGap = 11f;
        private const float CollisionGap = 3f;

        /// <summary>
        /// Fills <paramref name="boxes"/> with one entry per label, in the same order. A zero-size
        /// box means the label could not be placed without overlap and should be hidden.
        /// </summary>
        public static void Place(
            IReadOnlyList<Vector2> anchors,
            IReadOnlyList<string> labels,
            Rect bounds,
            List<Rect> boxes)
        {
            boxes.Clear();
            if (anchors == null || labels == null)
            {
                return;
            }

            int count = Mathf.Min(anchors.Count, labels.Count);
            for (int i = 0; i < count; i++)
            {
                Vector2 anchor = anchors[i];
                string text = labels[i];
                if (string.IsNullOrEmpty(text) || !IsFinite(anchor) || bounds.width <= 0f || bounds.height <= 0f)
                {
                    boxes.Add(new Rect(0f, 0f, 0f, 0f));
                    continue;
                }

                float width = EstimateWidth(text);
                Rect chosen = new Rect(0f, 0f, 0f, 0f);
                for (int candidate = 0; candidate < 8; candidate++)
                {
                    Rect box = Candidate(candidate, anchor, width);
                    if (!Fits(box, bounds) || Overlaps(box, boxes))
                    {
                        continue;
                    }

                    chosen = box;
                    break;
                }

                boxes.Add(chosen);
            }
        }

        private static float EstimateWidth(string text)
        {
            // The map uses 22-pixel UI Toolkit text with a small dark backing. A generous
            // per-character estimate keeps a placed label from growing into its neighbour.
            return Mathf.Max(57f, text.Length * 12.8f + 18f);
        }

        private static Rect Candidate(int index, Vector2 anchor, float width)
        {
            switch (index)
            {
                case 0: return new Rect(anchor.x + MarkerGap, anchor.y - LabelHeight * 0.5f, width, LabelHeight);
                case 1: return new Rect(anchor.x - MarkerGap - width, anchor.y - LabelHeight * 0.5f, width, LabelHeight);
                case 2: return new Rect(anchor.x - width * 0.5f, anchor.y - MarkerGap - LabelHeight, width, LabelHeight);
                case 3: return new Rect(anchor.x - width * 0.5f, anchor.y + MarkerGap, width, LabelHeight);
                case 4: return new Rect(anchor.x + MarkerGap, anchor.y - MarkerGap - LabelHeight, width, LabelHeight);
                case 5: return new Rect(anchor.x + MarkerGap, anchor.y + MarkerGap, width, LabelHeight);
                case 6: return new Rect(anchor.x - MarkerGap - width, anchor.y - MarkerGap - LabelHeight, width, LabelHeight);
                default: return new Rect(anchor.x - MarkerGap - width, anchor.y + MarkerGap, width, LabelHeight);
            }
        }

        private static bool Fits(Rect box, Rect bounds)
        {
            return box.xMin >= bounds.xMin && box.xMax <= bounds.xMax &&
                   box.yMin >= bounds.yMin && box.yMax <= bounds.yMax;
        }

        private static bool Overlaps(Rect box, List<Rect> placed)
        {
            for (int i = 0; i < placed.Count; i++)
            {
                Rect other = placed[i];
                if (other.width <= 0f || other.height <= 0f)
                {
                    continue;
                }

                if (box.xMin < other.xMax + CollisionGap && box.xMax + CollisionGap > other.xMin &&
                    box.yMin < other.yMax + CollisionGap && box.yMax + CollisionGap > other.yMin)
                {
                    return true;
                }
            }

            return false;
        }

        private static bool IsFinite(Vector2 point)
        {
            return !float.IsNaN(point.x) && !float.IsInfinity(point.x) &&
                   !float.IsNaN(point.y) && !float.IsInfinity(point.y);
        }
    }
}
