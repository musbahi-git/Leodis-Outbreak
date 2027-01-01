using System;

namespace LeodisOutbreak.Location
{
    /// <summary>
    /// Geographic maths shared by the location pipeline. All work is in double precision:
    /// a metre is about 9e-6 degrees of latitude, so single precision would lose centimetres
    /// before any arithmetic had happened.
    /// </summary>
    public static class GeoMath
    {
        /// <summary>Mean Earth radius used by WGS84 great-circle maths.</summary>
        public const double EarthRadiusMetres = 6371008.8;

        private const double DegreesToRadians = Math.PI / 180.0;

        /// <summary>Great-circle distance in metres between two WGS84 points.</summary>
        public static double DistanceMetres(double latitudeA, double longitudeA, double latitudeB, double longitudeB)
        {
            double latA = latitudeA * DegreesToRadians;
            double latB = latitudeB * DegreesToRadians;
            double deltaLat = (latitudeB - latitudeA) * DegreesToRadians;
            double deltaLon = (longitudeB - longitudeA) * DegreesToRadians;

            double sinLat = Math.Sin(deltaLat / 2.0);
            double sinLon = Math.Sin(deltaLon / 2.0);
            double h = (sinLat * sinLat) + (Math.Cos(latA) * Math.Cos(latB) * sinLon * sinLon);

            return 2.0 * EarthRadiusMetres * Math.Asin(Math.Min(1.0, Math.Sqrt(h)));
        }

        public static bool IsValidLatitude(double latitude)
        {
            return !double.IsNaN(latitude) && !double.IsInfinity(latitude) && latitude >= -90.0 && latitude <= 90.0;
        }

        public static bool IsValidLongitude(double longitude)
        {
            return !double.IsNaN(longitude) && !double.IsInfinity(longitude) && longitude >= -180.0 && longitude <= 180.0;
        }
    }
}
