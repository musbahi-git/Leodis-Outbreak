namespace LeodisOutbreak.Ranging
{
    /// <summary>
    /// Phone-to-phone distance measurement, as the rest of the app sees it.
    /// <para>
    /// One peer at a time, because that is what Nearby Interaction gives a phone: a
    /// session measures the gap to exactly one other device. Implementations must
    /// return negative or empty values rather than guesses when they cannot measure
    /// anything, so nothing downstream can mistake silence for a short distance.
    /// </para>
    /// </summary>
    public interface IRangingProvider
    {
        /// <summary>True when this device has the radio and the OS to use it.</summary>
        bool IsSupported { get; }

        /// <summary>
        /// This phone's discovery token, base64, for the session it would measure
        /// with. Empty when ranging is unavailable. The value changes when the
        /// provider retargets to a different peer.
        /// </summary>
        string LocalToken { get; }

        /// <summary>The peer currently being measured, or empty when there is none.</summary>
        string PeerId { get; }

        /// <summary>Begins measuring the given peer. False when that is not possible.</summary>
        bool Start(string peerId, string peerToken);

        /// <summary>Stops measuring, releasing the session.</summary>
        void Stop();

        /// <summary>
        /// The latest measured gap in metres and its age in seconds. False when there
        /// is no measurement, which is different from a measurement of zero.
        /// </summary>
        bool TryGetDistance(out float metres, out double ageSeconds);
    }
}
