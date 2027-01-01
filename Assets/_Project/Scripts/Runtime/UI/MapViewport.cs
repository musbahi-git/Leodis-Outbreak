using UnityEngine;

namespace LeodisOutbreak.UI
{
    /// <summary>
    /// Pure pan and zoom maths for the Leeds vector map. Keeping this separate from the
    /// pointer handling means the limits can be checked headlessly and a stray gesture can
    /// never push the city off screen or invert the map.
    /// </summary>
    public static class MapViewport
    {
        public const float MinZoom = 1f;
        public const float MaxZoom = 8f;

        /// <summary>Clamps a requested zoom to the range the map can render cleanly.</summary>
        public static float ClampZoom(float zoom)
        {
            if (float.IsNaN(zoom) || float.IsInfinity(zoom))
            {
                return MinZoom;
            }

            return Mathf.Clamp(zoom, MinZoom, MaxZoom);
        }

        /// <summary>
        /// Keeps the visible city inside its frame. At 1x there is nothing to pan to, and at
        /// higher zooms the map can move only as far as its own scaled edges allow.
        /// </summary>
        public static Vector2 ClampPan(Rect rect, float zoom, Vector2 pan)
        {
            if (rect.width <= 0f || rect.height <= 0f)
            {
                return Vector2.zero;
            }

            float z = ClampZoom(zoom);
            float maxX = Mathf.Max(0f, rect.width * (z - 1f) * 0.5f);
            float maxY = Mathf.Max(0f, rect.height * (z - 1f) * 0.5f);
            return new Vector2(
                Mathf.Clamp(pan.x, -maxX, maxX),
                Mathf.Clamp(pan.y, -maxY, maxY));
        }

        /// <summary>
        /// Computes the pan needed to keep <paramref name="focus"/> under the same screen point
        /// while zoom changes. Zoom buttons use the centre; a wheel or pinch uses the fingers.
        /// </summary>
        public static Vector2 PanForZoom(
            Rect rect,
            Vector2 pan,
            float fromZoom,
            float toZoom,
            Vector2 focus)
        {
            float from = ClampZoom(fromZoom);
            float to = ClampZoom(toZoom);
            if (Mathf.Approximately(from, to) || rect.width <= 0f || rect.height <= 0f)
            {
                return ClampPan(rect, from, pan);
            }

            Vector2 offset = focus - rect.center - pan;
            Vector2 next = focus - rect.center - offset * (to / from);
            return ClampPan(rect, to, next);
        }
    }
}
