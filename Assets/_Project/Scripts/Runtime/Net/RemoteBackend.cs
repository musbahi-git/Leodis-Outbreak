using System;
using System.Collections;
using System.Collections.Generic;
using System.Text;
using LeodisOutbreak.Core;
using LeodisOutbreak.Demo;
using LeodisOutbreak.Location;
using LeodisOutbreak.Ranging;
using UnityEngine;
using UnityEngine.Networking;

namespace LeodisOutbreak.Net
{
    /// <summary>
    /// Networked implementation of <see cref="IGameBackend"/>.
    /// <para>
    /// One coroutine long-polls <c>POST /v1/sync</c> roughly once a second. The request carries
    /// the player's GPS position, and the response is the server's authoritative snapshot: the
    /// client never decides roles, reveals or captures, it only draws what it is told.
    /// </para>
    /// <para>
    /// HTTP is used rather than a WebSocket because <c>UnityWebRequest</c> behaves identically on
    /// iOS, Android and in the editor. A held request gives near-realtime updates without a
    /// native socket plugin, which matters for a game that has to work on a phone in a park.
    /// </para>
    /// </summary>
    public sealed class RemoteBackend : MonoBehaviour, IGameBackend
    {
        private const float PollWaitMilliseconds = 900f;
        private const float PollCycleSeconds = 1f;
        private const float RetryDelaySeconds = 2f;
        private const int EventLineLimit = 6;
        private const double EarthRadiusMetres = 6371008.8;

        public event Action<SessionView> ViewChanged;

        public SessionView View => _view;

        /// <summary>Human-readable connection status for the lobby UI.</summary>
        public string StatusMessage { get; private set; } = string.Empty;

        public string SessionCode => _code;

        public bool IsOrganiser => !string.IsNullOrEmpty(_organiserToken);

        public bool HasJoined => !string.IsNullOrEmpty(_playerToken);

        /// <summary>True while the server is being asked to start a rematch.</summary>
        public bool IsPlayingAgain => _rematchInFlight;

        /// <summary>Why the last rematch request failed, or an empty string.</summary>
        public string PlayAgainError { get; private set; } = string.Empty;

        /// <summary>
        /// What the HUD may say about the link right now. Derived from the join state and the
        /// run of failed syncs, never from the last success, so a stalled poll stops claiming
        /// to be live as soon as the failures mount.
        /// </summary>
        public ConnectionState Connection => ConnectionStatus.FromFailures(HasJoined, _consecutiveFailures);

        /// <summary>
        /// True while a request has been in flight long enough that the free server is probably
        /// waking from sleep. The join and host screens use it to explain the wait instead of
        /// letting the player think the app has frozen.
        /// </summary>
        public bool IsServerWaking =>
            _requestInFlight &&
            RequestRetryPolicy.IsServerWaking(Time.realtimeSinceStartup - _requestStartedAt);

        /// <summary>Reveal interval advertised by the server, used to age the radar rings.</summary>
        public float RevealIntervalSeconds { get; private set; } = 120f;

        public LocationProvider Location => _location;

        private readonly SessionView _view = new SessionView();
        private readonly LocationProvider _location = new LocationProvider();
        private readonly List<EventDto> _eventHistory = new List<EventDto>();

        private string _baseUrl = string.Empty;
        private string _code = string.Empty;
        private string _playerToken = string.Empty;
        private string _organiserToken = string.Empty;
        private int _lastSeq;
#if UNITY_EDITOR
        private bool _loggedFirstEditorFix;
#endif
        private bool _polling;
        private Coroutine _pollRoutine;
        private bool _rematchInFlight;
        private int _consecutiveFailures;
        private bool _requestInFlight;
        private float _requestStartedAt;
        private bool _paused;
        private UnityWebRequest _activeRequest;
        private readonly IRangingProvider _ranging = new NativeRangingProvider();
        private string _pendingReciprocalPeerId = string.Empty;

        /// <summary>Sets the server base URL, for example <c>https://example.com</c>.</summary>
        public void Configure(string baseUrl)
        {
            _baseUrl = string.IsNullOrEmpty(baseUrl) ? string.Empty : baseUrl.TrimEnd('/');
        }

        /// <summary>
        /// A phone in a pocket must not keep polling or holding the GPS awake. Polling and
        /// location stop on the way out; on the way back, polling starts with a sync that
        /// carries the last sequence number the client saw, so the server sends only what
        /// happened while it was away and no event is counted twice.
        /// </summary>
        private void OnApplicationPause(bool paused)
        {
            if (paused == _paused)
            {
                return;
            }

            _paused = paused;
            if (!HasJoined)
            {
                return;
            }

            if (paused)
            {
                StopPolling();
                _location.Stop();
                return;
            }

            StartPolling();
            _location.Request();
        }

        // ------------------------------------------------------------------ joining

        /// <summary>Joins an existing lobby and starts polling. Yields until done.</summary>
        public IEnumerator JoinCoroutine(string code, string displayName, Action<bool, string> complete)
        {
            if (string.IsNullOrEmpty(_baseUrl))
            {
                complete(false, "No game server is configured for this build.");
                yield break;
            }

            string body = "{\"name\":" + Json.Str(displayName) + "}";
            int status = -1;
            string response = string.Empty;
            yield return Post("/v1/sessions/" + code + "/join", body, null, (code2, text, attempts) =>
            {
                status = code2;
                response = text;
            });

            if (status != 201)
            {
                complete(false, DescribeFailure(status, response, "Could not join"));
                yield break;
            }

            JoinResponseDto joined = Parse<JoinResponseDto>(response);
            if (joined == null || string.IsNullOrEmpty(joined.playerToken))
            {
                complete(false, "The server sent an unexpected response.");
                yield break;
            }

            _code = string.IsNullOrEmpty(joined.code) ? code : joined.code;
            _playerToken = joined.playerToken;
            _lastSeq = 0;
            _eventHistory.Clear();
            _consecutiveFailures = 0;
            StatusMessage = "Joined. Waiting for the game to start...";
            StartPolling();
            _location.Request();
            complete(true, "Joined session " + _code + ".");
        }

        /// <summary>Creates a session, joins it as a player, and starts polling.</summary>
        public IEnumerator HostCoroutine(string displayName, Action<bool, string> complete)
        {
            if (string.IsNullOrEmpty(_baseUrl))
            {
                complete(false, "No game server is configured for this build.");
                yield break;
            }

            int status = -1;
            string response = string.Empty;
            yield return Post("/v1/sessions", "{}", null, (code, text, attempts) =>
            {
                status = code;
                response = text;
            });

            if (status != 201)
            {
                complete(false, DescribeFailure(status, response, "Could not create a session"));
                yield break;
            }

            CreateSessionResponseDto created = Parse<CreateSessionResponseDto>(response);
            if (created == null || string.IsNullOrEmpty(created.code) || string.IsNullOrEmpty(created.organiserToken))
            {
                complete(false, "The server sent an unexpected response.");
                yield break;
            }

            _code = created.code;
            _organiserToken = created.organiserToken;
            _lastSeq = 0;
            _eventHistory.Clear();

            string body = "{\"name\":" + Json.Str(displayName) + "}";
            int joinStatus = -1;
            string joinResponse = string.Empty;
            yield return Post("/v1/sessions/" + _code + "/join", body, null, (code, text, attempts) =>
            {
                joinStatus = code;
                joinResponse = text;
            });

            if (joinStatus != 201)
            {
                _organiserToken = string.Empty;
                _code = string.Empty;
                complete(false, DescribeFailure(joinStatus, joinResponse, "Could not join your own session"));
                yield break;
            }

            JoinResponseDto joined = Parse<JoinResponseDto>(joinResponse);
            if (joined == null || string.IsNullOrEmpty(joined.playerToken))
            {
                complete(false, "The server sent an unexpected response.");
                yield break;
            }

            _playerToken = joined.playerToken;
            _consecutiveFailures = 0;
            StatusMessage = "Share the code, then start when everyone is in.";
            StartPolling();
            _location.Request();
            complete(true, "Session " + _code + " created.");
        }

        /// <summary>Organiser action: starts the session everyone is waiting in.</summary>
        public void RequestStart()
        {
            if (!IsOrganiser || string.IsNullOrEmpty(_code))
            {
                return;
            }

            StartCoroutine(StartSessionCoroutine());
        }

        private IEnumerator StartSessionCoroutine()
        {
            // A single-player start is allowed on purpose so the game can be field-tested alone:
            // the server treats it as practice and assigns no hunters.
            bool practice = _view.Players.Count < 2;
            string body = "{\"practice\":" + Json.Bool(practice) + "}";
            int status = -1;
            string response = string.Empty;
            yield return Post("/v1/sessions/" + _code + "/start", body, _organiserToken, (code, text, attempts) =>
            {
                status = code;
                response = text;
            });

            if (status != 200)
            {
                StatusMessage = DescribeFailure(status, response, "Could not start the session");
                RaiseViewChanged();
            }
        }

        // ------------------------------------------------------------------ IGameBackend

        /// <summary>
        /// Starts the session through the organiser token. Players who are not the organiser
        /// cannot start a game; the server would reject it, so nothing is sent.
        /// </summary>
        public void StartSession(SessionConfig config)
        {
            RequestStart();
        }

        /// <summary>
        /// Ends the session for everyone when this device is the organiser. For an ordinary
        /// player it simply leaves the session locally.
        /// </summary>
        public void EndSession()
        {
            if (IsOrganiser)
            {
                StartCoroutine(EndSessionCoroutine());
            }
            else
            {
                ResetToLobby();
            }
        }

        private IEnumerator EndSessionCoroutine()
        {
            int status = -1;
            string response = string.Empty;
            yield return Post("/v1/sessions/" + _code + "/end", "{}", _organiserToken, (code, text, attempts) =>
            {
                status = code;
                response = text;
            });

            if (status != 200)
            {
                StatusMessage = DescribeFailure(status, response, "Could not end the session");
                RaiseViewChanged();
            }
        }

        /// <summary>
        /// Asks the server for a fresh hunt in the same session. Any player can ask once the
        /// previous hunt has ended; the server keeps the players, settings and session code.
        /// </summary>
        public void PlayAgain()
        {
            if (_rematchInFlight)
            {
                return;
            }

            PlayAgainError = string.Empty;
            if (string.IsNullOrEmpty(_code) || string.IsNullOrEmpty(_playerToken))
            {
                PlayAgainError = "Join a session before asking to play again.";
                RaiseViewChanged();
                return;
            }

            StartCoroutine(RematchCoroutine());
        }

        private IEnumerator RematchCoroutine()
        {
            _rematchInFlight = true;
            int status = -1;
            string response = string.Empty;
            yield return Post("/v1/sessions/" + _code + "/rematch", "{}", _playerToken, (code, text, attempts) =>
            {
                status = code;
                response = text;
            });
            _rematchInFlight = false;

            if (status != 200)
            {
                PlayAgainError = DescribeFailure(status, response, "Could not start a new hunt");
                RaiseViewChanged();
            }
        }

        public void ResetToLobby()
        {
            StopPolling();
            _location.Stop();
            _code = string.Empty;
            _playerToken = string.Empty;
            _organiserToken = string.Empty;
            _lastSeq = 0;
            _eventHistory.Clear();
            _consecutiveFailures = 0;
            StatusMessage = string.Empty;
            PlayAgainError = string.Empty;
            _ranging.Stop();
            _pendingReciprocalPeerId = string.Empty;

            _view.Phase = SessionPhase.Lobby;
            _view.Outcome = SessionOutcome.Undecided;
            _view.ElapsedSeconds = 0f;
            _view.RemainingSeconds = 0f;
            _view.SecondsUntilNextReveal = 0f;
            _view.RevealsPublished = 0;
            _view.BestZombieName = string.Empty;
            _view.BestZombieCaptures = 0;
            _view.LastSurvivorName = string.Empty;
            _view.SurvivorNames = string.Empty;
            _view.HunterNear = false;
            _view.HunterDistanceMetres = 0;
            _view.HunterName = string.Empty;
            _view.AlertIssuedCount = 0;
            _view.Players.Clear();
            _view.RecentEvents.Clear();
            RaiseViewChanged();
        }

        public void Tick(float deltaSeconds)
        {
            // Polling runs on its own coroutine; this only advances the permission state machine.
            _location.Update();
        }

        // ------------------------------------------------------------------ polling

        private void StartPolling()
        {
            if (_pollRoutine != null)
            {
                return;
            }

            _polling = true;
            _pollRoutine = StartCoroutine(PollLoop());
        }

        private void StopPolling()
        {
            _polling = false;
            if (_pollRoutine != null)
            {
                StopCoroutine(_pollRoutine);
                _pollRoutine = null;
            }

            // A request stopped mid-flight will never reach its own cleanup, so do it here.
            _requestInFlight = false;
            if (_activeRequest != null)
            {
                _activeRequest.Dispose();
                _activeRequest = null;
            }
        }

        private IEnumerator PollLoop()
        {
            while (_polling)
            {
                float startedAt = Time.realtimeSinceStartup;
                yield return SyncOnce();
                float elapsed = Time.realtimeSinceStartup - startedAt;
                float wait = Mathf.Max(0.05f, PollCycleSeconds - elapsed);
                if (_consecutiveFailures > 0)
                {
                    wait = RetryDelaySeconds;
                }

                yield return new WaitForSecondsRealtime(wait);
            }

            _pollRoutine = null;
        }

        private IEnumerator SyncOnce()
        {
            if (string.IsNullOrEmpty(_playerToken) || string.IsNullOrEmpty(_code))
            {
                yield break;
            }

            var body = new StringBuilder(256);
            body.Append("{\"code\":").Append(Json.Str(_code));
            body.Append(",\"lastSeq\":").Append(Json.Num(_lastSeq));
            body.Append(",\"waitMs\":").Append(Json.Num(PollWaitMilliseconds));

            double latitude;
            double longitude;
            float accuracy;
            if (_location.TryGetFix(out latitude, out longitude, out accuracy))
            {
#if UNITY_EDITOR
                if (!_loggedFirstEditorFix)
                {
                    _loggedFirstEditorFix = true;
                    Debug.Log(
                        "Leodis playtest: first real GPS fix lat=" + latitude +
                        " lon=" + longitude + " accuracy=" + accuracy + "m");
                }
#endif
                body.Append(",\"position\":{\"lat\":").Append(Json.Num(latitude));
                body.Append(",\"lon\":").Append(Json.Num(longitude));
                body.Append(",\"accuracy\":").Append(Json.Num(accuracy));
                body.Append('}');
            }

            // Offer a token when a measurement is worth setting up: either the server
            // says someone nearby asked, or an opponent is visible inside the pairing
            // radius. Everything here is a request; the server decides who may pair.
            if (_ranging.IsSupported && string.IsNullOrEmpty(_ranging.PeerId))
            {
                string peer = _pendingReciprocalPeerId;
                if (string.IsNullOrEmpty(peer))
                {
                    PlayerView? target = RangingPolicy.NearestOpponent(_view);
                    if (target.HasValue)
                    {
                        peer = target.Value.Id;
                    }
                }

                string token = _ranging.LocalToken;
                if (!string.IsNullOrEmpty(peer) && !string.IsNullOrEmpty(token))
                {
                    body.Append(",\"ranging\":{\"peerId\":").Append(Json.Str(peer));
                    body.Append(",\"token\":").Append(Json.Str(token)).Append('}');
                }
            }

            float measuredMetres;
            double measuredAge;
            string measuredPeer = _ranging.PeerId;
            if (!string.IsNullOrEmpty(measuredPeer) &&
                _ranging.TryGetDistance(out measuredMetres, out measuredAge) &&
                RangingPolicy.IsMeasurementUsable(measuredMetres, measuredAge))
            {
                body.Append(",\"range\":{\"peerId\":").Append(Json.Str(measuredPeer));
                body.Append(",\"distanceMetres\":").Append(Json.Num(measuredMetres)).Append('}');
            }

            body.Append('}');

            int status = -1;
            int syncAttempts = 0;
            string response = string.Empty;
            yield return Post("/v1/sync", body.ToString(), _playerToken, (code, text, attempts) =>
            {
                status = code;
                response = text;
                syncAttempts = attempts;
            }, true);

            if (status != 200)
            {
                _consecutiveFailures++;
                StatusMessage = syncAttempts > 1 && RequestRetryPolicy.IsTransient(status)
                    ? RequestRetryPolicy.ExhaustedMessage(syncAttempts)
                    : DescribeFailure(status, response, "Connection problem");
                RaiseViewChanged();

                // An invalid token will never fix itself; stop instead of hammering the server.
                if (status == 401)
                {
                    StopPolling();
                }

                yield break;
            }

            _consecutiveFailures = 0;
            SyncResponseDto sync = Parse<SyncResponseDto>(response);
            if (sync == null || sync.snapshot == null)
            {
                StatusMessage = "The server sent an unexpected response.";
                RaiseViewChanged();
                yield break;
            }

            StatusMessage = string.Empty;
            ApplySnapshot(sync.snapshot);
            ApplyRanging(sync.ranging);
        }

        /// <summary>
        /// Reacts to the server's ranging answer: answer an invitation, accept a paired
        /// token, and forget requests that have gone away. Nothing here decides a
        /// capture; it only moves tokens between phones through the server.
        /// </summary>
        private void ApplyRanging(RangingDto ranging)
        {
            if (ranging == null)
            {
                return;
            }

            if (ranging.pending != null)
            {
                _pendingReciprocalPeerId = ranging.pending.Count > 0 && string.IsNullOrEmpty(_ranging.PeerId)
                    ? ranging.pending[0].peerId ?? string.Empty
                    : string.Empty;
            }

            if (ranging.deliveries == null || ranging.deliveries.Count == 0)
            {
                return;
            }

            for (int i = 0; i < ranging.deliveries.Count; i++)
            {
                RangingDeliveryDto delivery = ranging.deliveries[i];
                if (delivery == null || string.IsNullOrEmpty(delivery.peerId) || string.IsNullOrEmpty(delivery.token))
                {
                    continue;
                }

                // A repeated delivery for the peer already being measured is not news.
                if (_ranging.PeerId == delivery.peerId)
                {
                    continue;
                }

                if (_ranging.Start(delivery.peerId, delivery.token))
                {
                    _pendingReciprocalPeerId = string.Empty;
                }
            }
        }

        // ------------------------------------------------------------------ mapping

        private void ApplySnapshot(SnapshotDto snapshot)
        {
            _lastSeq = snapshot.seq;
            _view.Phase = MapPhase(snapshot.phase);
            _view.Outcome = MapOutcome(snapshot.outcome);
            _view.ElapsedSeconds = snapshot.elapsedSeconds;
            _view.RemainingSeconds = snapshot.remainingSeconds;
            _view.SecondsUntilNextReveal = snapshot.secondsUntilNextReveal;
            _view.RevealsPublished = snapshot.revealsPublished;
            _view.BestZombieName = snapshot.awards != null ? snapshot.awards.bestZombie ?? string.Empty : string.Empty;
            _view.BestZombieCaptures = snapshot.awards != null ? snapshot.awards.bestZombieCaptures : 0;
            _view.LastSurvivorName = snapshot.awards != null ? snapshot.awards.lastSurvivor ?? string.Empty : string.Empty;
            _view.SurvivorNames = snapshot.awards != null ? snapshot.awards.survivors ?? string.Empty : string.Empty;
            _view.HunterNear = snapshot.alert != null && snapshot.alert.hunterNear;
            _view.HunterDistanceMetres = snapshot.alert != null ? snapshot.alert.distanceMetres : 0;
            _view.HunterName = snapshot.alert != null ? snapshot.alert.hunterName ?? string.Empty : string.Empty;
            _view.AlertIssuedCount = snapshot.alert != null ? snapshot.alert.issuedCount : 0;
            _view.AreaHalfExtentMetres = snapshot.area != null ? snapshot.area.radiusMetres : 250f;
            _view.AreaCentreLatitude = snapshot.area != null ? snapshot.area.centerLat : 0d;
            _view.AreaCentreLongitude = snapshot.area != null ? snapshot.area.centerLon : 0d;
            if (snapshot.config != null && snapshot.config.revealIntervalSeconds > 1f)
            {
                RevealIntervalSeconds = snapshot.config.revealIntervalSeconds;
            }

            // Ranging only means anything while the hunt is on.
            if (_view.Phase != SessionPhase.Running && !string.IsNullOrEmpty(_ranging.PeerId))
            {
                _ranging.Stop();
            }

            _view.Players.Clear();
            if (snapshot.players != null)
            {
                for (int i = 0; i < snapshot.players.Count; i++)
                {
                    _view.Players.Add(MapPlayer(snapshot.players[i], snapshot));
                }
            }

            EventLogMerge.MergeInto(_eventHistory, snapshot.events, EventLineLimit);
            _view.RecentEvents.Clear();
            // Newest first, matching the order the demo backend produces.
            for (int i = _eventHistory.Count - 1; i >= 0; i--)
            {
                EventDto line = _eventHistory[i];
                _view.RecentEvents.Add(LocalDemoBackend.FormatClock(line.at) + "  " + line.message);
            }

            RaiseViewChanged();
        }

        private static PlayerView MapPlayer(PlayerDto player, SnapshotDto snapshot)
        {
            var view = new PlayerView();
            view.Id = player.id ?? string.Empty;
            view.DisplayName = player.name ?? string.Empty;
            view.Role = string.Equals(player.role, "hunter", StringComparison.OrdinalIgnoreCase)
                ? PlayerRole.Hunter
                : PlayerRole.Runner;
            view.IsLocalPlayer = player.you;
            view.IsCaptured = string.Equals(player.state, "converted", StringComparison.OrdinalIgnoreCase);

            if (player.hasPosition && player.position != null && snapshot.area != null)
            {
                view.KnownPosition = ToLocalMetres(
                    snapshot.area.centerLat,
                    snapshot.area.centerLon,
                    player.position.lat,
                    player.position.lon);
                view.HasKnownPosition = true;
                view.KnownPositionTime = Mathf.Max(0f, snapshot.elapsedSeconds - player.positionAgeSeconds);
            }

            return view;
        }

        private static Vector2 ToLocalMetres(double originLat, double originLon, double latitude, double longitude)
        {
            const double degreesToRadians = Math.PI / 180.0;
            double originRadians = originLat * degreesToRadians;
            double x = (longitude - originLon) * degreesToRadians * EarthRadiusMetres * Math.Cos(originRadians);
            double y = (latitude - originLat) * degreesToRadians * EarthRadiusMetres;
            return new Vector2((float)x, (float)y);
        }

        private static SessionPhase MapPhase(string phase)
        {
            if (string.Equals(phase, "running", StringComparison.OrdinalIgnoreCase))
            {
                return SessionPhase.Running;
            }

            if (string.Equals(phase, "ended", StringComparison.OrdinalIgnoreCase))
            {
                return SessionPhase.Ended;
            }

            return SessionPhase.Lobby;
        }

        private static SessionOutcome MapOutcome(string outcome)
        {
            if (string.Equals(outcome, "runnersSurvived", StringComparison.OrdinalIgnoreCase))
            {
                return SessionOutcome.RunnersSurvived;
            }

            if (string.Equals(outcome, "allRunnersCaptured", StringComparison.OrdinalIgnoreCase))
            {
                return SessionOutcome.AllRunnersCaptured;
            }

            if (string.Equals(outcome, "aborted", StringComparison.OrdinalIgnoreCase))
            {
                return SessionOutcome.Aborted;
            }

            return SessionOutcome.Undecided;
        }

        private void RaiseViewChanged()
        {
            ViewChanged?.Invoke(_view);
        }

        // ------------------------------------------------------------------ transport

        private IEnumerator Post(
            string path,
            string json,
            string token,
            Action<int, string, int> complete,
            bool idempotent = false)
        {
            string url = _baseUrl + path;
            int attempt = 1;
            int status = -1;
            string body = string.Empty;

            _requestStartedAt = Time.realtimeSinceStartup;
            _requestInFlight = true;

            while (true)
            {
                var request = new UnityWebRequest(url, UnityWebRequest.kHttpVerbPOST);
                request.uploadHandler = new UploadHandlerRaw(Encoding.UTF8.GetBytes(json));
                request.downloadHandler = new DownloadHandlerBuffer();
                request.SetRequestHeader("Content-Type", "application/json");
                if (!string.IsNullOrEmpty(token))
                {
                    request.SetRequestHeader("Authorization", "Bearer " + token);
                }

                request.timeout = RequestRetryPolicy.RequestTimeoutSeconds;
                _activeRequest = request;
                yield return request.SendWebRequest();

                status = (int)request.responseCode;
                body = request.downloadHandler != null ? request.downloadHandler.text : string.Empty;
                if (request.result == UnityWebRequest.Result.ConnectionError)
                {
                    status = 0;
                    body = string.IsNullOrEmpty(body) ? request.error : body;
                }

                _activeRequest = null;
                request.Dispose();

                if (!RequestRetryPolicy.ShouldRetry(status, attempt, idempotent))
                {
                    break;
                }

                yield return new WaitForSeconds(RequestRetryPolicy.DelaySeconds(attempt));
                attempt++;
            }

            _requestInFlight = false;
            complete(status, body ?? string.Empty, attempt);
        }

        private static T Parse<T>(string json) where T : class
        {
            if (string.IsNullOrEmpty(json))
            {
                return null;
            }

            try
            {
                return JsonUtility.FromJson<T>(json);
            }
            catch (Exception)
            {
                return null;
            }
        }

        private static string DescribeFailure(int status, string body, string fallback)
        {
            ErrorEnvelopeDto envelope = Parse<ErrorEnvelopeDto>(body);
            if (envelope != null && envelope.error != null && !string.IsNullOrEmpty(envelope.error.message))
            {
                return envelope.error.message;
            }

            if (status == 0)
            {
                return "Can't reach the game server. Check your connection.";
            }

            return fallback + " (HTTP " + status + ").";
        }
    }
}
