using System;
using UnityEngine;

namespace LeodisOutbreak.UI
{
    /// <summary>
    /// Projects real Leeds coordinates into the map panel. The projection is a local
    /// equirectangular one, matching the metre conversion the network layer uses for player
    /// positions, and fits the verified city frame without stretching it.
    /// </summary>
    public static class LeedsMapProjection
    {
        public const double EarthRadiusMetres = 6371008.8;
        private const double DegreesToRadians = Math.PI / 180.0;

        private static readonly double CentreLatitude = (LeedsMapData.South + LeedsMapData.North) * 0.5;
        private static readonly double CentreLongitude = (LeedsMapData.West + LeedsMapData.East) * 0.5;
        private static readonly double WestMetres = LongitudeToMetres(LeedsMapData.West);
        private static readonly double EastMetres = LongitudeToMetres(LeedsMapData.East);
        private static readonly double SouthMetres = LatitudeToMetres(LeedsMapData.South);
        private static readonly double NorthMetres = LatitudeToMetres(LeedsMapData.North);
        private static readonly double CentreXMetres = (WestMetres + EastMetres) * 0.5;
        private static readonly double CentreYMetres = (SouthMetres + NorthMetres) * 0.5;
        private static readonly double WidthMetres = EastMetres - WestMetres;
        private static readonly double HeightMetres = NorthMetres - SouthMetres;

        /// <summary>Pixels per metre for the largest undistorted fit inside the padded panel.</summary>
        public static float Scale(Rect rect, float padding)
        {
            if (rect.width <= 0f || rect.height <= 0f || WidthMetres <= 0d || HeightMetres <= 0d)
            {
                return 0f;
            }

            double availableWidth = Mathf.Max(1f, rect.width - padding * 2f);
            double availableHeight = Mathf.Max(1f, rect.height - padding * 2f);
            return (float)Math.Min(availableWidth / WidthMetres, availableHeight / HeightMetres);
        }

        /// <summary>Projects one real coordinate into panel pixels, with north upwards.</summary>
        public static Vector2 Project(double latitude, double longitude, Rect rect, float padding)
        {
            return ProjectAtScale(latitude, longitude, rect, Scale(rect, padding));
        }

        /// <summary>Projects one real coordinate using a scale already computed for this panel.</summary>
        public static Vector2 ProjectAtScale(double latitude, double longitude, Rect rect, float scale)
        {
            double x = LongitudeToMetres(longitude) - CentreXMetres;
            double y = LatitudeToMetres(latitude) - CentreYMetres;
            return new Vector2(
                rect.center.x + (float)(x * scale),
                rect.center.y - (float)(y * scale));
        }

        /// <summary>
        /// Places a player using its local metres from the real play-area centre. The offset is
        /// in the same east/north frame as <see cref="Project"/>, so no second approximation is
        /// introduced between the server's coordinates and the drawn mark.
        /// </summary>
        public static Vector2 ProjectFromArea(
            Vector2 localMetres,
            double areaLatitude,
            double areaLongitude,
            Rect rect,
            float padding)
        {
            float scale = Scale(rect, padding);
            Vector2 origin = ProjectAtScale(areaLatitude, areaLongitude, rect, scale);
            return origin + new Vector2(localMetres.x * scale, -localMetres.y * scale);
        }

        /// <summary>Converts a real radius in metres to its drawn pixel radius.</summary>
        public static float RadiusPixels(float radiusMetres, Rect rect, float padding)
        {
            return Mathf.Max(0f, radiusMetres) * Scale(rect, padding);
        }

        private static double LongitudeToMetres(double longitude)
        {
            return (longitude - CentreLongitude) * DegreesToRadians * EarthRadiusMetres *
                   Math.Cos(CentreLatitude * DegreesToRadians);
        }

        private static double LatitudeToMetres(double latitude)
        {
            return (latitude - CentreLatitude) * DegreesToRadians * EarthRadiusMetres;
        }
    }
}
