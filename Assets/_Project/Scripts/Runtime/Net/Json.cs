using System;
using System.Globalization;
using System.Text;

namespace LeodisOutbreak.Net
{
    /// <summary>
    /// Minimal JSON writing helpers.
    /// <para>
    /// Requests are built by hand rather than with <c>JsonUtility</c> so that exactly the fields
    /// the server expects are sent, numbers always use invariant culture (a comma decimal
    /// separator would break the payload on a European phone), and no null-reference
    /// serialisation rules can surprise us on device.
    /// </para>
    /// </summary>
    public static class Json
    {
        private static readonly CultureInfo Invariant = CultureInfo.InvariantCulture;

        /// <summary>Quotes and escapes a string for use as a JSON value.</summary>
        public static string Str(string value)
        {
            if (value == null)
            {
                return "null";
            }

            var builder = new StringBuilder(value.Length + 2);
            builder.Append('"');
            for (int i = 0; i < value.Length; i++)
            {
                char c = value[i];
                switch (c)
                {
                    case '"': builder.Append("\\\""); break;
                    case '\\': builder.Append("\\\\"); break;
                    case '\n': builder.Append("\\n"); break;
                    case '\r': builder.Append("\\r"); break;
                    case '\t': builder.Append("\\t"); break;
                    case '\b': builder.Append("\\b"); break;
                    case '\f': builder.Append("\\f"); break;
                    default:
                        if (c < ' ')
                        {
                            builder.Append("\\u");
                            builder.Append(((int)c).ToString("x4", Invariant));
                        }
                        else
                        {
                            builder.Append(c);
                        }

                        break;
                }
            }

            builder.Append('"');
            return builder.ToString();
        }

        /// <summary>Formats a number for JSON without scientific notation or locale commas.</summary>
        public static string Num(double value)
        {
            if (double.IsNaN(value) || double.IsInfinity(value))
            {
                return "0";
            }

            return value.ToString("0.######", Invariant);
        }

        public static string Num(float value)
        {
            return Num((double)value);
        }

        public static string Num(int value)
        {
            return value.ToString(Invariant);
        }

        public static string Num(long value)
        {
            return value.ToString(Invariant);
        }

        public static string Bool(bool value)
        {
            return value ? "true" : "false";
        }

        /// <summary>Wraps already-serialised JSON so a field can be built inline.</summary>
        public static string Raw(string json)
        {
            return string.IsNullOrEmpty(json) ? "null" : json;
        }
    }
}
