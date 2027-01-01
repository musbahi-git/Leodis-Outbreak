using System;
using System.Collections.Generic;

namespace LeodisOutbreak.Net
{
    // Wire format for server responses.
    //
    // JsonUtility matches field names against the JSON keys exactly, so these fields are
    // deliberately camelCase to mirror the server. Any field the server omits keeps the value
    // set here, which is why collections are created up front.

    [Serializable]
    public sealed class ErrorBodyDto
    {
        public string code;
        public string message;
    }

    [Serializable]
    public sealed class ErrorEnvelopeDto
    {
        public bool ok;
        public ErrorBodyDto error;
    }

    [Serializable]
    public sealed class JoinResponseDto
    {
        public bool ok;
        public string code;
        public string playerId;
        public string playerToken;
        public string name;
        public string phase;
    }

    [Serializable]
    public sealed class CreateSessionResponseDto
    {
        public bool ok;
        public string code;
        public string organiserToken;
        public int maxPlayers;
    }

    [Serializable]
    public sealed class StartResponseDto
    {
        public bool ok;
        public string code;
    }

    [Serializable]
    public sealed class PositionDto
    {
        // float, not double: JsonUtility only round-trips the primitive types Unity's
        // serialiser understands. 6 decimal places in float is sub-metre at Leeds latitudes,
        // far below GPS noise.
        public float lat;
        public float lon;
        public float accuracyMetres;
    }

    [Serializable]
    public sealed class PlayerDto
    {
        public string id;
        public string name;
        public string role;
        public string state;
        public bool you;
        public bool connected;

        /// <summary>False when the server is withholding this player's position entirely.</summary>
        public bool hasPosition;

        public PositionDto position;
        public bool positionIsLive;
        public float positionAgeSeconds;
        public float positionPublishedAt;
        public float accuracyMetres;
    }

    [Serializable]
    public sealed class EventDto
    {
        public int seq;
        public string type;
        public string message;
        public float at;
    }

    [Serializable]
    public sealed class AreaDto
    {
        public float centerLat;
        public float centerLon;
        public float radiusMetres;
    }

    [Serializable]
    public sealed class SessionConfigDto
    {
        public float durationSeconds;
        public float revealIntervalSeconds;
        public float captureRadiusMetres;
        public float areaRadiusMetres;
        public float stalePositionSeconds;
        public float disconnectAfterSeconds;
    }

    [Serializable]
    public sealed class YouDto
    {
        public string id;
        public string name;
        public string role;
        public string state;
        public bool connected;
        public int capturesMade;
    }

    [Serializable]
    public sealed class AwardsDto
    {
        public string bestZombie;
        public int bestZombieCaptures;
        public string lastSurvivor;
        public string survivors;
    }

    [Serializable]
    public sealed class AlertDto
    {
        public bool hunterNear;
        public int distanceMetres;
        public string hunterName;
        public int issuedCount;
        public int issuedAtSeconds;
    }

    [Serializable]
    public sealed class SnapshotDto
    {
        public int seq;
        public string code;
        public string phase;
        public string outcome;
        public float elapsedSeconds;
        public float remainingSeconds;
        public float secondsUntilNextReveal;
        public int revealsPublished;
        public AreaDto area;
        public SessionConfigDto config;
        public YouDto you;
        public AwardsDto awards;
        public AlertDto alert;
        public List<PlayerDto> players = new List<PlayerDto>();
        public List<EventDto> events = new List<EventDto>();
    }

    [Serializable]
    public sealed class PositionStatusDto
    {
        public bool accepted;
        public string reason;
    }

    [Serializable]
    public sealed class ActionStatusDto
    {
        public bool ok;
        public string reason;
        public float distanceMetres;
    }

    [Serializable]
    public sealed class RangingStatusDto
    {
        public bool ok;
        public bool paired;
        public string reason;
    }

    [Serializable]
    public sealed class RangingDeliveryDto
    {
        public string peerId;
        public string token;
        public float ageSeconds;
    }

    [Serializable]
    public sealed class RangingPendingDto
    {
        public string peerId;
        public float ageSeconds;
    }

    /// <summary>
    /// The server's answer on phone-to-phone ranging: what happened to the offer this
    /// request carried, which peer tokens are waiting, and who is waiting on ours.
    /// </summary>
    [Serializable]
    public sealed class RangingDto
    {
        public RangingStatusDto status;
        public RangingStatusDto measurement;
        public List<RangingDeliveryDto> deliveries = new List<RangingDeliveryDto>();
        public List<RangingPendingDto> pending = new List<RangingPendingDto>();
    }

    [Serializable]
    public sealed class SyncResponseDto
    {
        public bool ok;
        public bool unchanged;
        public PositionStatusDto positionStatus;
        public ActionStatusDto actionStatus;
        public RangingDto ranging;
        public SnapshotDto snapshot;
    }
}
