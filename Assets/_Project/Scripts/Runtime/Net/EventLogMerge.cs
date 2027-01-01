using System.Collections.Generic;

namespace LeodisOutbreak.Net
{
    /// <summary>
    /// Keeps the HUD's event history in order when the server sends only what is new.
    /// <para>
    /// A sync returns events after the client's last sequence number, which is what makes a
    /// resumed session cheap. The client still has to defend against a repeated delivery:
    /// merging by sequence number means the same event can arrive twice without appearing
    /// twice, and the oldest lines fall away once the history is full.
    /// </para>
    /// </summary>
    public static class EventLogMerge
    {
        /// <summary>
        /// Merges <paramref name="delta"/> into <paramref name="history"/>, keeping ascending
        /// sequence order and at most <paramref name="limit"/> of the newest lines. A repeated
        /// sequence number updates the existing line rather than adding another.
        /// </summary>
        public static void MergeInto(List<EventDto> history, List<EventDto> delta, int limit)
        {
            if (history == null || limit <= 0)
            {
                return;
            }

            if (delta != null)
            {
                for (int i = 0; i < delta.Count; i++)
                {
                    EventDto incoming = delta[i];
                    if (incoming == null || incoming.seq <= 0)
                    {
                        continue;
                    }

                    int existing = IndexOfSeq(history, incoming.seq);
                    if (existing >= 0)
                    {
                        history[existing] = incoming;
                    }
                    else
                    {
                        history.Add(incoming);
                    }
                }
            }

            history.Sort((left, right) => left.seq.CompareTo(right.seq));
            if (history.Count > limit)
            {
                history.RemoveRange(0, history.Count - limit);
            }
        }

        private static int IndexOfSeq(List<EventDto> history, int seq)
        {
            for (int i = 0; i < history.Count; i++)
            {
                if (history[i] != null && history[i].seq == seq)
                {
                    return i;
                }
            }

            return -1;
        }
    }
}
