using System.Collections.Generic;
using LeodisOutbreak.Core;
using LeodisOutbreak.Demo;
using LeodisOutbreak.Location;
using LeodisOutbreak.Net;
using LeodisOutbreak.UI;
using UnityEngine;
using UnityEngine.UIElements;

namespace LeodisOutbreak
{
    /// <summary>
    /// Entry point of the app. Owns the backend instance and binds the UI Toolkit document
    /// (Bootstrap.uxml) to it. One instance lives in the Bootstrap scene on the "App" object,
    /// created by the editor menu Leodis > Setup > Rebuild Bootstrap Scene.
    /// <para>
    /// Two backends exist: the offline <see cref="LocalDemoBackend"/> behind the Start button,
    /// and <see cref="RemoteBackend"/> for a real game against the server. The UI cannot tell
    /// them apart, it only reads <see cref="SessionView"/>.
    /// </para>
    /// </summary>
    [RequireComponent(typeof(UIDocument))]
    [DisallowMultipleComponent]
    public sealed class GameApp : MonoBehaviour
    {
        private enum OnlineRequestKind
        {
            None,
            Join,
            Host
        }

        [Header("Demo session")]
        [SerializeField] private SessionConfig _demoConfig = new SessionConfig();

        [Header("Online")]
        [Tooltip("Overrides the server URL in GameConfig. Leave empty to use the build default.")]
        [SerializeField] private string _serverUrlOverride = "";

        [Header("Behaviour")]
        [Tooltip("Delay between tapping Start and the HUD appearing, so the 'Started' status is visible.")]
        [SerializeField, Range(0f, 2f)] private float _startTransitionSeconds = 0.7f;

        private IGameBackend _backend;
        private LocalDemoBackend _demoBackend;
        private RemoteBackend _remote;
        private bool _hosting;
        private string _onlineStatusBase = string.Empty;
        private bool _cueStateInitialised;
        private int _lastRevealsPublished;
        private bool _lastCaptured;
        private int _lastAlertIssuedCount;
        private float _capturedAtSeconds = -1f;
        private float _revealFlashUntil;

        /// <summary>How long the capture banner stays before it dismisses itself.</summary>
        private const float CaptureBannerSeconds = 7f;

        /// <summary>How long the reveal stat stays highlighted after a reveal lands.</summary>
        private const float RevealFlashSeconds = 0.9f;

        /// <summary>Shown while a free-tier server takes longer than usual to answer a join.</summary>
        private const string ServerWakingMessage =
            "Waking the game server. It sleeps when idle, so this can take up to 30 seconds.";

        private UIDocument _document;
        private VisualElement _root;
        private bool _bound;

        // Home
        private VisualElement _homeScreen;
        private Label _statusLabel;
        private Button _startButton;
        private TextField _nameField;
        private TextField _codeField;
        private Button _joinButton;
        private Button _hostButton;
        private VisualElement _hostPanel;
        private Label _hostCode;
        private Button _startHostedButton;
        private Label _onlineStatus;
        private Button _howToPlayButton;
        private Button _copyCodeButton;
        private VisualElement _onlineEntry;
        private VisualElement _lobbyPanel;
        private Label _lobbyCount;
        private ScrollView _lobbyRoster;
        private Label _lobbyWaiting;
        private Button _leaveLobbyButton;
        private VisualElement _onlineSpinner;
        private Button _onlineRetryButton;
        private VisualElement _homeLocationAlert;
        private Label _homeLocationText;
        private Button _homeLocationButton;
        private IVisualElementScheduledItem _spinnerTicker;
        private int _spinnerStep;
        private OnlineRequestKind _onlineRequest;
        private OnlineRequestKind _retryKind;
        private string _retryName = string.Empty;
        private string _retryCode = string.Empty;
        private string _lobbySignature = null;

        // Settings
        private Button _settingsButton;
        private VisualElement _settingsScreen;
        private TextField _settingsNameField;
        private Button _settingsHaptics;
        private Button _settingsReduceMotion;
        private Button _settingsHighContrast;
        private TextField _settingsServerField;
        private Label _settingsServerHint;
        private Label _settingsStatus;
        private Button _settingsResetButton;
        private Button _settingsBackButton;
        private VisualElement _settingsResetConfirm;
        private Button _settingsResetCancel;
        private Button _settingsResetYes;

        // How to play
        private VisualElement _helpScreen;
        private Button _helpBackButton;
        private VisualElement _modalScreen;

        // Location help
        private VisualElement _locationScreen;
        private Label _locationTitle;
        private Label _locationBody;
        private Button _locationOpenSettingsButton;
        private Button _locationRetryButton;
        private Button _locationBackButton;

        // Profile
        private IProfileStore _profileStore;
        private PlayerProfile _profile;

        // HUD
        private VisualElement _hudScreen;
        private Label _hudPhase;
        private Label _hudRole;
        private Label _hudDemo;
        private Label _hudBrief;
        private Label _hudAlert;
        private Label _gpsStatus;
        private Button _gpsHelpButton;
        private string _gpsText;
        private LocationTone _gpsTone;
        private bool _gpsSet;
        private Label _hudTimer;
        private Label _hudConnection;
        private VisualElement _captureBanner;
        private Label _captureDetail;
        private Button _captureDismiss;
        private float _captureBannerHideAt;
        private Label _statRunners;
        private Label _statHunters;
        private Label _statReveal;
        private VisualElement _eventLog;
        private ScrollView _hudRoster;
        private string _hudRosterSignature;
        private Button _endButton;

        // End session confirmation
        private VisualElement _confirmEnd;
        private Button _confirmEndCancel;
        private Button _confirmEndYes;
        private RadarView _radar;
        private CompassView _compass;

        // End
        private VisualElement _endScreen;
        private Label _endResult;
        private Label _endSummary;
        private Label _endPersonal;
        private Label _endBestZombie;
        private Label _endLastSurvivor;
        private ScrollView _endRoster;
        private string _rosterSignature;
        private Button _endPlayAgainButton;
        private Label _endNote;
        private bool _playAgainPending;
        private string _playAgainNote = string.Empty;
        private Button _endShareButton;
        private Button _homeButton;

        private VisualElement _safeArea;
        private ScreenSwitcher _screens;
        private Vector2Int _lastScreenSize;

        public IGameBackend Backend => _backend;

        private void Awake()
        {
            Application.targetFrameRate = 60;
            Screen.sleepTimeout = SleepTimeout.SystemSetting;
            _document = GetComponent<UIDocument>();
            _demoBackend = new LocalDemoBackend();
            _backend = _demoBackend;
        }

        private void OnEnable()
        {
            TryBind();
        }

        private void Start()
        {
            // UIDocument may build its tree after our OnEnable on first load; bind again if needed.
            TryBind();
        }

        private void OnDisable()
        {
            Screen.sleepTimeout = SleepTimeout.SystemSetting;
            Unbind();
        }

        private void Update()
        {
            if (!_bound)
            {
                TryBind();
                return;
            }

            _backend.Tick(Time.unscaledDeltaTime);
            ApplySafeAreaIfChanged();
            UpdateGpsStatus();
            UpdateLocationGuidance();
            UpdateServerWakingNotice();

            // The capture banner clears itself, so a player who is running does not have to
            // stop and tap it. Tapping Got it is the shortcut, not the only way out.
            if (_captureBannerHideAt > 0f && Time.realtimeSinceStartup >= _captureBannerHideAt)
            {
                HideCaptureBanner();
            }

            if (_revealFlashUntil > 0f && Time.realtimeSinceStartup >= _revealFlashUntil)
            {
                _revealFlashUntil = 0f;
                if (_statReveal != null)
                {
                    _statReveal.RemoveFromClassList("stat__value--flash");
                }
            }
        }

        // ------------------------------------------------------------------ binding

        private void TryBind()
        {
            if (_bound || _document == null)
            {
                return;
            }

            _root = _document.rootVisualElement;
            if (_root == null)
            {
                return;
            }

            _safeArea = _root.Q<VisualElement>("safe-area");

            _homeScreen = _root.Q<VisualElement>("home-screen");
            _statusLabel = _root.Q<Label>("status-label");
            _startButton = _root.Q<Button>("start-button");

            _nameField = _root.Q<TextField>("name-field");
            _codeField = _root.Q<TextField>("code-field");
            _joinButton = _root.Q<Button>("join-button");
            _hostButton = _root.Q<Button>("host-button");
            _hostPanel = _root.Q<VisualElement>("host-panel");
            _hostCode = _root.Q<Label>("host-code");
            _startHostedButton = _root.Q<Button>("start-hosted-button");
            _onlineStatus = _root.Q<Label>("online-status");
            _howToPlayButton = _root.Q<Button>("how-to-play-button");
            _copyCodeButton = _root.Q<Button>("copy-code-button");
            _onlineEntry = _root.Q<VisualElement>("online-entry");
            _lobbyPanel = _root.Q<VisualElement>("lobby-panel");
            _lobbyCount = _root.Q<Label>("lobby-count");
            _lobbyRoster = _root.Q<ScrollView>("lobby-roster");
            _lobbyWaiting = _root.Q<Label>("lobby-waiting");
            _leaveLobbyButton = _root.Q<Button>("leave-lobby-button");
            _onlineSpinner = _root.Q<VisualElement>("online-spinner");
            _onlineRetryButton = _root.Q<Button>("online-retry-button");
            _homeLocationAlert = _root.Q<VisualElement>("home-location-alert");
            _homeLocationText = _root.Q<Label>("home-location-text");
            _homeLocationButton = _root.Q<Button>("home-location-button");

            _settingsButton = _root.Q<Button>("settings-button");
            _settingsScreen = _root.Q<VisualElement>("settings-screen");
            _settingsNameField = _root.Q<TextField>("settings-name-field");
            _settingsHaptics = _root.Q<Button>("settings-haptics");
            _settingsReduceMotion = _root.Q<Button>("settings-reduce-motion");
            _settingsHighContrast = _root.Q<Button>("settings-high-contrast");
            _settingsServerField = _root.Q<TextField>("settings-server-field");
            _settingsServerHint = _root.Q<Label>("settings-server-hint");
            _settingsStatus = _root.Q<Label>("settings-status");
            _settingsResetButton = _root.Q<Button>("settings-reset-button");
            _settingsBackButton = _root.Q<Button>("settings-back-button");
            _settingsResetConfirm = _root.Q<VisualElement>("settings-reset-confirm");
            _settingsResetCancel = _root.Q<Button>("settings-reset-cancel");
            _settingsResetYes = _root.Q<Button>("settings-reset-yes");

            _hudScreen = _root.Q<VisualElement>("hud-screen");
            _hudPhase = _root.Q<Label>("hud-phase");
            _hudRole = _root.Q<Label>("hud-role");
            _hudDemo = _root.Q<Label>("hud-demo");
            _hudBrief = _root.Q<Label>("hud-brief");
            _hudAlert = _root.Q<Label>("hud-alert");
            _gpsStatus = _root.Q<Label>("gps-status");
            _gpsHelpButton = _root.Q<Button>("gps-help-button");
            _hudTimer = _root.Q<Label>("hud-timer");
            _hudConnection = _root.Q<Label>("hud-connection");
            _captureBanner = _root.Q<VisualElement>("capture-banner");
            _captureDetail = _root.Q<Label>("capture-detail");
            _captureDismiss = _root.Q<Button>("capture-dismiss");
            _statRunners = _root.Q<Label>("stat-runners");
            _statHunters = _root.Q<Label>("stat-hunters");
            _statReveal = _root.Q<Label>("stat-reveal");
            _eventLog = _root.Q<VisualElement>("event-log");
            _hudRoster = _root.Q<ScrollView>("hud-roster");
            _endButton = _root.Q<Button>("end-button");

            _confirmEnd = _root.Q<VisualElement>("confirm-end");
            _confirmEndCancel = _root.Q<Button>("confirm-end-cancel");
            _confirmEndYes = _root.Q<Button>("confirm-end-yes");

            _endScreen = _root.Q<VisualElement>("end-screen");
            _endResult = _root.Q<Label>("end-result");
            _endSummary = _root.Q<Label>("end-summary");
            _endPersonal = _root.Q<Label>("end-personal");
            _endBestZombie = _root.Q<Label>("end-best-zombie");
            _endLastSurvivor = _root.Q<Label>("end-last-survivor");
            _endRoster = _root.Q<ScrollView>("end-roster");
            _endPlayAgainButton = _root.Q<Button>("end-play-again");
            _endNote = _root.Q<Label>("end-note");
            _endShareButton = _root.Q<Button>("end-share-button");
            _homeButton = _root.Q<Button>("home-button");

            _helpScreen = _root.Q<VisualElement>("help-screen");
            _helpBackButton = _root.Q<Button>("help-back-button");

            _locationScreen = _root.Q<VisualElement>("location-screen");
            _locationTitle = _root.Q<Label>("location-title");
            _locationBody = _root.Q<Label>("location-body");
            _locationOpenSettingsButton = _root.Q<Button>("location-open-settings-button");
            _locationRetryButton = _root.Q<Button>("location-retry-button");
            _locationBackButton = _root.Q<Button>("location-back-button");

            if (_homeScreen == null || _statusLabel == null || _startButton == null || _hudScreen == null || _endScreen == null)
            {
                Debug.LogError("GameApp: Bootstrap.uxml is missing required elements. Re-run Leodis > Setup > Rebuild Bootstrap Scene.", this);
                enabled = false;
                return;
            }

            VisualElement radarHost = _root.Q<VisualElement>("radar-host");
            if (radarHost != null)
            {
                _radar = new RadarView();
                radarHost.Add(_radar);
            }

            VisualElement compassHost = _root.Q<VisualElement>("compass-host");
            if (compassHost != null)
            {
                _compass = new CompassView();
                compassHost.Add(_compass);
            }

            _screens = new ScreenSwitcher(
                _homeScreen,
                _hudScreen,
                _endScreen,
                _helpScreen,
                _locationScreen,
                _settingsScreen);

            _startButton.clicked += OnStartClicked;
            if (_endButton != null)
            {
                _endButton.clicked += OnEndClicked;
            }

            if (_confirmEndCancel != null)
            {
                _confirmEndCancel.clicked += HideEndConfirmation;
            }

            if (_confirmEndYes != null)
            {
                _confirmEndYes.clicked += OnConfirmEndClicked;
            }

            if (_endShareButton != null)
            {
                _endShareButton.clicked += OnShareResultClicked;
            }

            if (_endPlayAgainButton != null)
            {
                _endPlayAgainButton.clicked += OnPlayAgainClicked;
            }

            if (_homeButton != null)
            {
                _homeButton.clicked += OnHomeClicked;
            }

            if (_joinButton != null)
            {
                _joinButton.clicked += OnJoinClicked;
            }

            if (_hostButton != null)
            {
                _hostButton.clicked += OnHostClicked;
            }

            if (_startHostedButton != null)
            {
                _startHostedButton.clicked += OnStartHostedClicked;
            }

            if (_howToPlayButton != null)
            {
                _howToPlayButton.clicked += OnHowToPlayClicked;
            }

            if (_settingsButton != null)
            {
                _settingsButton.clicked += OnSettingsClicked;
            }

            if (_settingsHaptics != null)
            {
                _settingsHaptics.clicked += OnToggleHaptics;
            }

            if (_settingsReduceMotion != null)
            {
                _settingsReduceMotion.clicked += OnToggleReduceMotion;
            }

            if (_settingsHighContrast != null)
            {
                _settingsHighContrast.clicked += OnToggleHighContrast;
            }

            if (_settingsResetButton != null)
            {
                _settingsResetButton.clicked += OnSettingsResetClicked;
            }

            if (_settingsBackButton != null)
            {
                _settingsBackButton.clicked += OnSettingsBackClicked;
            }

            if (_settingsResetCancel != null)
            {
                _settingsResetCancel.clicked += HideSettingsResetConfirmation;
            }

            if (_settingsResetYes != null)
            {
                _settingsResetYes.clicked += OnSettingsResetConfirmed;
            }

            if (_copyCodeButton != null)
            {
                _copyCodeButton.clicked += OnCopyCodeClicked;
            }

            if (_leaveLobbyButton != null)
            {
                _leaveLobbyButton.clicked += OnLeaveLobbyClicked;
            }

            if (_onlineRetryButton != null)
            {
                _onlineRetryButton.clicked += OnOnlineRetryClicked;
            }

            if (_homeLocationButton != null)
            {
                _homeLocationButton.clicked += OnLocationHelpClicked;
            }

            if (_gpsHelpButton != null)
            {
                _gpsHelpButton.clicked += OnLocationHelpClicked;
            }

            if (_locationOpenSettingsButton != null)
            {
                _locationOpenSettingsButton.clicked += OnLocationOpenSettingsClicked;
            }

            if (_locationRetryButton != null)
            {
                _locationRetryButton.clicked += OnLocationRetryClicked;
            }

            if (_locationBackButton != null)
            {
                _locationBackButton.clicked += OnLocationBackClicked;
            }

            if (_captureDismiss != null)
            {
                _captureDismiss.clicked += HideCaptureBanner;
            }

            if (_helpBackButton != null)
            {
                _helpBackButton.clicked += OnHelpBackClicked;
            }

            if (_nameField != null)
            {
                _nameField.maxLength = PlayerProfile.MaxNameLength;
            }

            if (_codeField != null)
            {
                _codeField.maxLength = PlayerProfile.SessionCodeLength;
            }

            if (_settingsNameField != null)
            {
                _settingsNameField.maxLength = PlayerProfile.MaxNameLength;
            }

            if (_settingsServerField != null)
            {
                _settingsServerField.maxLength = PlayerProfile.MaxServerUrlLength;
            }

            if (_settingsResetConfirm != null)
            {
                _settingsResetConfirm.AddToClassList("confirm--hidden");
            }

            LoadProfile();

            if (_hostPanel != null)
            {
                _hostPanel.style.display = DisplayStyle.None;
            }

            if (_captureBanner != null)
            {
                _captureBanner.style.display = DisplayStyle.None;
            }

            _backend.ViewChanged += OnViewChanged;
            _bound = true;

            _statusLabel.text = "Ready";
            _lastScreenSize = Vector2Int.zero;
            Render(_backend.View);
        }

        private void ShowScreen(VisualElement target)
        {
            _screens.Show(target);
            Screen.sleepTimeout = ScreenSleepPolicy.TimeoutSeconds(target == _hudScreen);
        }

        private void Unbind()
        {
            if (!_bound)
            {
                return;
            }

            _startButton.clicked -= OnStartClicked;
            if (_endButton != null)
            {
                _endButton.clicked -= OnEndClicked;
            }

            if (_confirmEndCancel != null)
            {
                _confirmEndCancel.clicked -= HideEndConfirmation;
            }

            if (_confirmEndYes != null)
            {
                _confirmEndYes.clicked -= OnConfirmEndClicked;
            }

            if (_endShareButton != null)
            {
                _endShareButton.clicked -= OnShareResultClicked;
            }

            if (_endPlayAgainButton != null)
            {
                _endPlayAgainButton.clicked -= OnPlayAgainClicked;
            }

            if (_homeButton != null)
            {
                _homeButton.clicked -= OnHomeClicked;
            }

            if (_joinButton != null)
            {
                _joinButton.clicked -= OnJoinClicked;
            }

            if (_hostButton != null)
            {
                _hostButton.clicked -= OnHostClicked;
            }

            if (_startHostedButton != null)
            {
                _startHostedButton.clicked -= OnStartHostedClicked;
            }

            if (_howToPlayButton != null)
            {
                _howToPlayButton.clicked -= OnHowToPlayClicked;
            }

            if (_settingsButton != null)
            {
                _settingsButton.clicked -= OnSettingsClicked;
            }

            if (_settingsHaptics != null)
            {
                _settingsHaptics.clicked -= OnToggleHaptics;
            }

            if (_settingsReduceMotion != null)
            {
                _settingsReduceMotion.clicked -= OnToggleReduceMotion;
            }

            if (_settingsHighContrast != null)
            {
                _settingsHighContrast.clicked -= OnToggleHighContrast;
            }

            if (_settingsResetButton != null)
            {
                _settingsResetButton.clicked -= OnSettingsResetClicked;
            }

            if (_settingsBackButton != null)
            {
                _settingsBackButton.clicked -= OnSettingsBackClicked;
            }

            if (_settingsResetCancel != null)
            {
                _settingsResetCancel.clicked -= HideSettingsResetConfirmation;
            }

            if (_settingsResetYes != null)
            {
                _settingsResetYes.clicked -= OnSettingsResetConfirmed;
            }

            if (_copyCodeButton != null)
            {
                _copyCodeButton.clicked -= OnCopyCodeClicked;
            }

            if (_leaveLobbyButton != null)
            {
                _leaveLobbyButton.clicked -= OnLeaveLobbyClicked;
            }

            if (_onlineRetryButton != null)
            {
                _onlineRetryButton.clicked -= OnOnlineRetryClicked;
            }

            if (_homeLocationButton != null)
            {
                _homeLocationButton.clicked -= OnLocationHelpClicked;
            }

            if (_gpsHelpButton != null)
            {
                _gpsHelpButton.clicked -= OnLocationHelpClicked;
            }

            if (_locationOpenSettingsButton != null)
            {
                _locationOpenSettingsButton.clicked -= OnLocationOpenSettingsClicked;
            }

            if (_locationRetryButton != null)
            {
                _locationRetryButton.clicked -= OnLocationRetryClicked;
            }

            if (_locationBackButton != null)
            {
                _locationBackButton.clicked -= OnLocationBackClicked;
            }

            if (_helpBackButton != null)
            {
                _helpBackButton.clicked -= OnHelpBackClicked;
            }

            if (_spinnerTicker != null)
            {
                _spinnerTicker.Pause();
            }

            _backend.ViewChanged -= OnViewChanged;
            _bound = false;
        }

        // ------------------------------------------------------------------ input

        private void OnStartClicked()
        {
            // The Start button always runs the offline demo, so make sure the demo is the
            // active backend before asking it to start.
            UseBackend(_demoBackend);

            if (_backend.View.Phase != SessionPhase.Lobby)
            {
                return;
            }

            // First-milestone behaviour: the button changes the status label to "Started".
            _statusLabel.text = "Started";
            _statusLabel.AddToClassList("status-card__value--started");
            _startButton.SetEnabled(false);

            long delayMs = (long)(_startTransitionSeconds * 1000f);
            _root.schedule.Execute(() =>
            {
                _backend.StartSession(_demoConfig);
                _startButton.SetEnabled(true);
            }).StartingIn(delayMs);
        }

        private void OnPlayAgainClicked()
        {
            if (_playAgainPending || _backend == null || _backend.View.Phase != SessionPhase.Ended)
            {
                return;
            }

            _playAgainPending = true;
            SetPlayAgainNote("Starting a new hunt...");
            if (_endPlayAgainButton != null)
            {
                _endPlayAgainButton.text = "Starting...";
                _endPlayAgainButton.SetEnabled(false);
            }

            if (_homeButton != null)
            {
                _homeButton.SetEnabled(false);
            }

            _backend.PlayAgain();
        }

        private void SetPlayAgainNote(string text)
        {
            _playAgainNote = text ?? string.Empty;
            if (_endNote == null)
            {
                return;
            }

            _endNote.text = _playAgainNote;
            _endNote.EnableInClassList("end__note--hidden", string.IsNullOrEmpty(_playAgainNote));
        }

        private void RenderPlayAgain(SessionView view)
        {
            bool isRemote = _remote != null && object.ReferenceEquals(_backend, _remote);
            if (_playAgainPending && isRemote && !string.IsNullOrEmpty(_remote.PlayAgainError))
            {
                _playAgainPending = false;
                SetPlayAgainNote(_remote.PlayAgainError);
            }

            if (_endPlayAgainButton != null)
            {
                _endPlayAgainButton.text = _playAgainPending ? "Starting..." : "Play again";
                _endPlayAgainButton.SetEnabled(view.Phase == SessionPhase.Ended && !_playAgainPending);
            }

            if (_homeButton != null)
            {
                _homeButton.SetEnabled(!_playAgainPending);
            }
        }

        private void OnEndClicked()
        {
            if (_confirmEnd == null)
            {
                _backend.EndSession();
                return;
            }

            _confirmEnd.EnableInClassList("confirm--hidden", false);
            _confirmEnd.BringToFront();
        }

        private void OnConfirmEndClicked()
        {
            HideEndConfirmation();
            _backend.EndSession();
        }

        /// <summary>Closes the confirmation without touching the session.</summary>
        private void HideEndConfirmation()
        {
            if (_confirmEnd != null)
            {
                _confirmEnd.EnableInClassList("confirm--hidden", true);
            }
        }

        /// <summary>
        /// Puts a plain-text result on the clipboard and says so on the button for a moment.
        /// </summary>
        private void OnShareResultClicked()
        {
            if (_backend == null || _backend.View == null)
            {
                return;
            }

            GUIUtility.systemCopyBuffer = SessionPresentation.ShareSummary(_backend.View);

            if (_endShareButton == null)
            {
                return;
            }

            _endShareButton.text = "Copied";
            _endShareButton.schedule.Execute(() =>
            {
                if (_endShareButton != null)
                {
                    _endShareButton.text = "Copy summary";
                }
            }).StartingIn(1800);
        }

        private void OnHomeClicked()
        {
            _hosting = false;
            _rosterSignature = null;
            _hudRosterSignature = null;
            _lobbySignature = null;
            ClearOnlineFailure();
            SetOnlineBusy(false);
            HideLobbyPanels();
            SetOnlineStatus(string.Empty);
            _backend.ResetToLobby();
        }

        private void OnJoinClicked()
        {
            string displayName = PlayerProfile.SanitiseName(_nameField != null ? _nameField.value : string.Empty);
            string code = PlayerProfile.SanitiseCode(_codeField != null ? _codeField.value : string.Empty);

            if (_nameField != null)
            {
                _nameField.SetValueWithoutNotify(displayName);
            }

            if (_codeField != null)
            {
                _codeField.SetValueWithoutNotify(code);
            }

            if (displayName.Length == 0)
            {
                ClearOnlineFailure();
                SetOnlineStatus("Enter your name first.");
                return;
            }

            if (code.Length != 6)
            {
                ClearOnlineFailure();
                SetOnlineStatus("Session codes are six characters.");
                return;
            }

            StartJoin(displayName, code);
        }

        private void StartJoin(string displayName, string code)
        {
            EnsureRemote();
            if (_remote == null)
            {
                return;
            }

            _hosting = false;
            if (_hostPanel != null)
            {
                _hostPanel.style.display = DisplayStyle.None;
            }

            RememberIdentity(displayName, code);
            BeginOnlineRequest(OnlineRequestKind.Join, displayName, code);
            SetOnlineStatus("Joining " + code + "...");
            StartCoroutine(_remote.JoinCoroutine(code, displayName, OnRemoteReady));
        }

        private void OnHostClicked()
        {
            string displayName = PlayerProfile.SanitiseName(_nameField != null ? _nameField.value : string.Empty);
            if (_nameField != null)
            {
                _nameField.SetValueWithoutNotify(displayName);
            }

            if (displayName.Length == 0)
            {
                ClearOnlineFailure();
                SetOnlineStatus("Enter your name first.");
                return;
            }

            StartHost(displayName);
        }

        private void StartHost(string displayName)
        {
            RememberIdentity(displayName, null);
            EnsureRemote();
            if (_remote == null)
            {
                return;
            }

            _hosting = true;
            BeginOnlineRequest(OnlineRequestKind.Host, displayName, string.Empty);
            SetOnlineStatus("Creating a session...");
            StartCoroutine(_remote.HostCoroutine(displayName, OnRemoteReady));
        }

        private void OnStartHostedClicked()
        {
            if (_remote == null || !_remote.IsOrganiser)
            {
                return;
            }

            SetOnlineStatus("Starting...");
            _remote.RequestStart();
        }

        private void OnRemoteReady(bool success, string message)
        {
            EndOnlineRequest();
            SetOnlineStatus(message);
            if (!success || _remote == null)
            {
                _hosting = false;
                ShowOnlineRetry();
                return;
            }

            ClearOnlineFailure();
            if (_hostPanel != null)
            {
                _hostPanel.style.display = _hosting ? DisplayStyle.Flex : DisplayStyle.None;
            }

            if (_hostCode != null && _hosting)
            {
                _hostCode.text = _remote.SessionCode;
            }

            UseBackend(_remote);
        }

        private void OnOnlineRetryClicked()
        {
            if (_onlineRequest != OnlineRequestKind.None || _retryKind == OnlineRequestKind.None)
            {
                return;
            }

            if (_retryKind == OnlineRequestKind.Join)
            {
                StartJoin(_retryName, _retryCode);
                return;
            }

            StartHost(_retryName);
        }

        private void OnLeaveLobbyClicked()
        {
            _hosting = false;
            _lobbySignature = null;
            ClearOnlineFailure();
            SetOnlineBusy(false);
            HideLobbyPanels();
            SetOnlineStatus(string.Empty);
            _backend.ResetToLobby();
        }

        private void BeginOnlineRequest(OnlineRequestKind kind, string displayName, string code)
        {
            _onlineRequest = kind;
            _retryKind = kind;
            _retryName = displayName ?? string.Empty;
            _retryCode = code ?? string.Empty;
            HideOnlineRetry();
            SetOnlineBusy(true);
        }

        private void EndOnlineRequest()
        {
            _onlineRequest = OnlineRequestKind.None;
            SetOnlineBusy(false);
        }

        private void SetOnlineBusy(bool busy)
        {
            if (_joinButton != null)
            {
                _joinButton.SetEnabled(!busy);
            }

            if (_hostButton != null)
            {
                _hostButton.SetEnabled(!busy);
            }

            if (_startButton != null)
            {
                _startButton.SetEnabled(!busy);
            }

            if (_onlineSpinner == null)
            {
                return;
            }

            _onlineSpinner.EnableInClassList("spinner--hidden", !busy);
            if (busy)
            {
                if (_spinnerTicker == null)
                {
                    _spinnerTicker = _onlineSpinner.schedule.Execute(TickOnlineSpinner).Every(140);
                }

                if (_profile != null && _profile.ReduceMotion)
                {
                    _spinnerTicker.Pause();
                    SetSpinnerStep(0);
                }
                else
                {
                    _spinnerTicker.Resume();
                    TickOnlineSpinner();
                }

                return;
            }

            if (_spinnerTicker != null)
            {
                _spinnerTicker.Pause();
            }
        }

        private void TickOnlineSpinner()
        {
            SetSpinnerStep(_spinnerStep + 1);
        }

        private void SetSpinnerStep(int step)
        {
            _spinnerStep = step;
            if (_onlineSpinner == null)
            {
                return;
            }

            int active = ((step % 3) + 3) % 3;
            for (int i = 0; i < _onlineSpinner.childCount; i++)
            {
                _onlineSpinner.ElementAt(i).EnableInClassList("spinner__dot--on", i == active);
            }
        }

        private void ShowOnlineRetry()
        {
            if (_onlineRetryButton != null)
            {
                _onlineRetryButton.EnableInClassList("online-retry--hidden", false);
            }
        }

        private void HideOnlineRetry()
        {
            if (_onlineRetryButton != null)
            {
                _onlineRetryButton.EnableInClassList("online-retry--hidden", true);
            }
        }

        private void ClearOnlineFailure()
        {
            _retryKind = OnlineRequestKind.None;
            HideOnlineRetry();
        }

        private void HideLobbyPanels()
        {
            if (_hostPanel != null)
            {
                _hostPanel.style.display = DisplayStyle.None;
            }

            if (_lobbyPanel != null)
            {
                _lobbyPanel.EnableInClassList("lobby-panel--hidden", true);
            }

            if (_onlineEntry != null)
            {
                _onlineEntry.style.display = DisplayStyle.Flex;
            }
        }

        private void EnsureRemote()
        {
            if (_remote != null)
            {
                return;
            }

            _remote = gameObject.AddComponent<RemoteBackend>();
            _remote.Configure(ResolveServerUrl());
        }

        private void SetOnlineStatus(string message)
        {
            _onlineStatusBase = message ?? string.Empty;
            if (_onlineStatus != null)
            {
                _onlineStatus.text = _onlineStatusBase;
            }
        }

        /// <summary>
        /// Explains a slow join instead of leaving the player staring at a spinner. Only the
        /// join and host request qualify: a slow sync during a hunt has its own connection copy.
        /// </summary>
        private void UpdateServerWakingNotice()
        {
            if (_onlineStatus == null)
            {
                return;
            }

            bool waking = _onlineRequest != OnlineRequestKind.None &&
                _remote != null &&
                _remote.IsServerWaking;
            string wanted = waking ? ServerWakingMessage : _onlineStatusBase;
            if (_onlineStatus.text != wanted)
            {
                _onlineStatus.text = wanted;
            }
        }

        // ------------------------------------------------------------------ profile and sheets

        private void LoadProfile()
        {
            _profileStore = new PlayerPrefsStore();
            _profile = PlayerProfile.Load(_profileStore);

            if (_nameField != null)
            {
                _nameField.SetValueWithoutNotify(_profile.DisplayName);
            }

            if (_codeField != null)
            {
                _codeField.SetValueWithoutNotify(_profile.LastSessionCode);
            }

            RefreshSettingsFields();
            ApplyProfileToUi();
        }

        /// <summary>
        /// Pushes the stored preferences into the running app: haptics, motion, contrast and
        /// the compass animation. Safe to call whenever a preference changes.
        /// </summary>
        private void ApplyProfileToUi()
        {
            if (_profile == null)
            {
                return;
            }

            HapticFeedback.Enabled = _profile.HapticsEnabled;

            if (_root != null)
            {
                _root.EnableInClassList("reduce-motion", _profile.ReduceMotion);
                _root.EnableInClassList("high-contrast", _profile.HighContrast);
            }

            if (_compass != null)
            {
                _compass.ReduceMotion = _profile.ReduceMotion;
            }

            SetChoice(_settingsHaptics, _profile.HapticsEnabled);
            SetChoice(_settingsReduceMotion, _profile.ReduceMotion);
            SetChoice(_settingsHighContrast, _profile.HighContrast);
        }

        private static void SetChoice(Button button, bool enabled)
        {
            if (button == null)
            {
                return;
            }

            button.text = enabled ? "On" : "Off";
            button.EnableInClassList("settings__choice--on", enabled);
        }

        /// <summary>Shows the saved values, discarding anything typed but never applied.</summary>
        private void RefreshSettingsFields()
        {
            if (_profile == null)
            {
                return;
            }

            if (_settingsNameField != null)
            {
                _settingsNameField.SetValueWithoutNotify(_profile.DisplayName);
            }

            if (_settingsServerField != null)
            {
                _settingsServerField.SetValueWithoutNotify(_profile.ServerUrlOverride);
            }

            if (_settingsServerHint != null)
            {
                _settingsServerHint.text = "Leave blank to use " + ResolveServerUrl() + ".";
            }

            if (_settingsStatus != null)
            {
                _settingsStatus.text = string.Empty;
            }
        }

        /// <summary>The saved override, then the inspector override, then the build default.</summary>
        private string ResolveServerUrl()
        {
            if (_profile != null && !string.IsNullOrEmpty(_profile.ServerUrlOverride))
            {
                return _profile.ServerUrlOverride;
            }

            return string.IsNullOrEmpty(_serverUrlOverride) ? GameConfig.ServerUrl : _serverUrlOverride;
        }

        private void OnSettingsClicked()
        {
            if (_settingsScreen == null)
            {
                return;
            }

            RefreshSettingsFields();
            _modalScreen = _settingsScreen;
            ShowScreen(_settingsScreen);
        }

        private void OnSettingsBackClicked()
        {
            if (!CommitSettings())
            {
                return;
            }

            _modalScreen = null;
            ShowScreen(_homeScreen);
        }

        private void OnToggleHaptics()
        {
            if (_profile == null)
            {
                return;
            }

            _profile.HapticsEnabled = !_profile.HapticsEnabled;
            SavePreferences("Haptics updated.");
        }

        private void OnToggleReduceMotion()
        {
            if (_profile == null)
            {
                return;
            }

            _profile.ReduceMotion = !_profile.ReduceMotion;
            SavePreferences("Motion updated.");
        }

        private void OnToggleHighContrast()
        {
            if (_profile == null)
            {
                return;
            }

            _profile.HighContrast = !_profile.HighContrast;
            SavePreferences("Contrast updated.");
        }

        private void SavePreferences(string message)
        {
            _profile.Save(_profileStore);
            ApplyProfileToUi();
            if (_settingsStatus != null)
            {
                _settingsStatus.text = message;
            }
        }

        /// <summary>
        /// Validates and stores the name and server address. A bad address keeps the sheet
        /// open with a reason rather than silently pointing the next session at nothing.
        /// </summary>
        private bool CommitSettings()
        {
            if (_profile == null || _profileStore == null)
            {
                return true;
            }

            string displayName = PlayerProfile.SanitiseName(
                _settingsNameField != null ? _settingsNameField.value : _profile.DisplayName);
            string rawServerUrl = _settingsServerField != null
                ? _settingsServerField.value
                : _profile.ServerUrlOverride;

            if (!PlayerProfile.TrySanitiseServerUrl(rawServerUrl, out string serverUrl))
            {
                if (_settingsStatus != null)
                {
                    _settingsStatus.text = "Use a full http:// or https:// address, with no query or fragment.";
                }

                return false;
            }

            bool serverChanged = !string.Equals(
                serverUrl,
                _profile.ServerUrlOverride,
                System.StringComparison.Ordinal);

            if (serverChanged && _remote != null && object.ReferenceEquals(_backend, _remote) &&
                _backend.View.Phase == SessionPhase.Running)
            {
                if (_settingsStatus != null)
                {
                    _settingsStatus.text = "End the hunt before changing the server.";
                }

                return false;
            }

            _profile.DisplayName = displayName;
            _profile.ServerUrlOverride = serverUrl;
            _profile.Save(_profileStore);

            if (_nameField != null)
            {
                _nameField.SetValueWithoutNotify(displayName);
            }

            if (_settingsNameField != null)
            {
                _settingsNameField.SetValueWithoutNotify(displayName);
            }

            if (_settingsServerField != null)
            {
                _settingsServerField.SetValueWithoutNotify(serverUrl);
            }

            if (serverChanged)
            {
                ResetRemote();
            }

            ApplyProfileToUi();
            if (_settingsServerHint != null)
            {
                _settingsServerHint.text = "Leave blank to use " + ResolveServerUrl() + ".";
            }

            if (_settingsStatus != null)
            {
                _settingsStatus.text = "Saved on this phone.";
            }

            return true;
        }

        private void OnSettingsResetClicked()
        {
            if (_settingsResetConfirm == null)
            {
                return;
            }

            _settingsResetConfirm.EnableInClassList("confirm--hidden", false);
            _settingsResetConfirm.BringToFront();
        }

        private void HideSettingsResetConfirmation()
        {
            if (_settingsResetConfirm != null)
            {
                _settingsResetConfirm.EnableInClassList("confirm--hidden", true);
            }
        }

        private void OnSettingsResetConfirmed()
        {
            HideSettingsResetConfirmation();
            if (_profile == null || _profileStore == null)
            {
                return;
            }

            _profile.Clear(_profileStore);
            if (_nameField != null)
            {
                _nameField.SetValueWithoutNotify(string.Empty);
            }

            if (_codeField != null)
            {
                _codeField.SetValueWithoutNotify(string.Empty);
            }

            ResetRemote();
            RefreshSettingsFields();
            ApplyProfileToUi();
            if (_settingsStatus != null)
            {
                _settingsStatus.text = "Profile reset.";
            }
        }

        /// <summary>
        /// Drops a configured backend so the next online action picks up the current server
        /// address. Never called while a hunt is running.
        /// </summary>
        private void ResetRemote()
        {
            if (_remote == null)
            {
                return;
            }

            if (object.ReferenceEquals(_backend, _remote))
            {
                UseBackend(_demoBackend);
            }

            Destroy(_remote);
            _remote = null;
            _hosting = false;
            if (_hostPanel != null)
            {
                _hostPanel.style.display = DisplayStyle.None;
            }
        }

        /// <summary>
        /// Remembers the name and last session code so a returning player does not retype them
        /// on a phone keyboard. Written before the network call, so a failed join still
        /// remembers what was typed.
        /// </summary>
        private void RememberIdentity(string displayName, string sessionCode)
        {
            if (_profile == null || _profileStore == null)
            {
                return;
            }

            _profile.DisplayName = displayName;
            if (!string.IsNullOrEmpty(sessionCode))
            {
                _profile.LastSessionCode = sessionCode;
            }

            _profile.Save(_profileStore);
        }

        private void OnHowToPlayClicked()
        {
            if (_helpScreen == null)
            {
                return;
            }

            _modalScreen = _helpScreen;
            ShowScreen(_helpScreen);
        }

        private void OnHelpBackClicked()
        {
            _modalScreen = null;
            ShowScreen(_homeScreen);
        }

        private void OnLocationHelpClicked()
        {
            if (_locationScreen == null)
            {
                return;
            }

            LocationStatus status = default;
            if (TryGetLocationStatus(out LocationStatus live))
            {
                status = live;
            }

            if (_locationTitle != null)
            {
                _locationTitle.text = LocationPresentation.Heading(status);
            }

            if (_locationBody != null)
            {
                _locationBody.text = LocationPresentation.Guidance(status);
            }

            _modalScreen = _locationScreen;
            ShowScreen(_locationScreen);
        }

        private void OnLocationOpenSettingsClicked()
        {
            LocationSettings.Open();
        }

        private void OnLocationRetryClicked()
        {
            if (_remote != null && _remote.HasJoined)
            {
                _remote.Location.Restart();
            }

            CloseLocationHelp();
        }

        private void OnLocationBackClicked()
        {
            CloseLocationHelp();
        }

        /// <summary>Closes location help and returns to whichever live screen is underneath.</summary>
        private void CloseLocationHelp()
        {
            _modalScreen = null;
            ShowLiveScreen();
        }

        private void ShowLiveScreen()
        {
            if (_backend == null || _backend.View == null)
            {
                ShowScreen(_homeScreen);
                return;
            }

            switch (_backend.View.Phase)
            {
                case SessionPhase.Running:
                case SessionPhase.Ended:
                    if (_backend.View.Phase == SessionPhase.Ended)
                    {
                        ShowScreen(_endScreen);
                    }
                    else
                    {
                        ShowScreen(_hudScreen);
                    }

                    break;

                default:
                    ShowScreen(_homeScreen);
                    break;
            }
        }

        private void OnCopyCodeClicked()
        {
            string code = _remote != null ? _remote.SessionCode : string.Empty;
            if (string.IsNullOrEmpty(code))
            {
                return;
            }

            GUIUtility.systemCopyBuffer = code;
            SetOnlineStatus("Code " + code + " copied.");
        }

        /// <summary>
        /// One short buzz when a reveal lands or when the local player is caught, so those
        /// moments register without staring at the screen. A cue only: it never changes state.
        /// </summary>
        private void UpdateHapticCues(SessionView view, PlayerView? local)
        {
            bool captured = local.HasValue && local.Value.IsCaptured;

            if (!_cueStateInitialised)
            {
                _cueStateInitialised = true;
                _lastRevealsPublished = view.RevealsPublished;
                _lastCaptured = captured;
                _lastAlertIssuedCount = view.AlertIssuedCount;
                return;
            }

            if (captured && !_lastCaptured)
            {
                _capturedAtSeconds = view.ElapsedSeconds;
                HapticFeedback.Pulse();
                if (view.Phase == SessionPhase.Running)
                {
                    ShowCaptureBanner(local.Value);
                }
            }
            else if (view.RevealsPublished > _lastRevealsPublished)
            {
                HapticFeedback.Pulse();
                FlashRevealStat();
            }
            else if (view.AlertIssuedCount > _lastAlertIssuedCount)
            {
                // A fresh warning from the server: one pulse, like the other cues.
                HapticFeedback.Pulse();
            }

            _lastRevealsPublished = view.RevealsPublished;
            _lastCaptured = captured;
            _lastAlertIssuedCount = view.AlertIssuedCount;
        }

        /// <summary>Highlights the reveal stat so a new reveal is noticed at a glance.</summary>
        private void FlashRevealStat()
        {
            if (_statReveal == null)
            {
                return;
            }

            _statReveal.AddToClassList("stat__value--flash");
            _revealFlashUntil = Time.realtimeSinceStartup + RevealFlashSeconds;
        }

        /// <summary>
        /// Raises the capture banner for a player who has just been caught. The copy comes from
        /// SessionPresentation so the banner and the role brief cannot disagree.
        /// </summary>
        private void ShowCaptureBanner(PlayerView local)
        {
            if (_captureBanner == null)
            {
                return;
            }

            if (_captureDetail != null)
            {
                _captureDetail.text = SessionPresentation.CaptureDetail(local);
            }

            _captureBanner.style.display = DisplayStyle.Flex;
            _captureBannerHideAt = Time.realtimeSinceStartup + CaptureBannerSeconds;
        }

        /// <summary>Hides the capture banner and cancels its self-dismiss timer.</summary>
        private void HideCaptureBanner()
        {
            _captureBannerHideAt = 0f;
            if (_captureBanner != null)
            {
                _captureBanner.style.display = DisplayStyle.None;
            }
        }

        /// <summary>
        /// States the link honestly in the HUD: live only while syncs are succeeding, and
        /// hidden entirely for the offline demo, which has no link to describe.
        /// </summary>
        private void RenderConnection()
        {
            if (_hudConnection == null)
            {
                return;
            }

            bool online = _remote != null && object.ReferenceEquals(_backend, _remote) && _remote.HasJoined;
            _hudConnection.style.display = online ? DisplayStyle.Flex : DisplayStyle.None;
            if (!online)
            {
                return;
            }

            ConnectionState state = _remote.Connection;
            _hudConnection.text = ConnectionStatus.ShortLabel(state);
            _hudConnection.EnableInClassList("hud__connection--live", state == ConnectionState.Live);
            _hudConnection.EnableInClassList("hud__connection--reconnecting", state == ConnectionState.Reconnecting);
            _hudConnection.EnableInClassList("hud__connection--offline", state == ConnectionState.Offline);
        }

        /// <summary>
        /// Shows how precise the current fix is. An honest readout matters more than a pretty
        /// one: a player needs to know whether their position is good enough to be played on
        /// before a capture is decided by it.
        /// </summary>
        private void UpdateGpsStatus()
        {
            if (_gpsStatus == null)
            {
                return;
            }

            if (!TryGetLocationStatus(out LocationStatus status))
            {
                SetGpsStatus(string.Empty, LocationTone.Neutral);
                return;
            }

            SetGpsStatus(LocationPresentation.Describe(status), LocationPresentation.Tone(status));
        }

        /// <summary>
        /// Shows an actionable location warning on the home screen and beside the HUD readout,
        /// but only when the player can change something. A healthy fix leaves the HUD quiet.
        /// </summary>
        private void UpdateLocationGuidance()
        {
            bool hasStatus = TryGetLocationStatus(out LocationStatus status);
            bool needsAction = hasStatus && LocationPresentation.RequiresAction(status);

            if (_homeLocationAlert != null)
            {
                _homeLocationAlert.style.display = needsAction ? DisplayStyle.Flex : DisplayStyle.None;
            }

            if (needsAction && _homeLocationText != null)
            {
                _homeLocationText.text = LocationPresentation.Describe(status);
            }

            if (_gpsHelpButton != null)
            {
                _gpsHelpButton.EnableInClassList("hud__gps-help--hidden", !needsAction);
            }
        }

        private bool TryGetLocationStatus(out LocationStatus status)
        {
            if (_remote == null || !_remote.HasJoined)
            {
                status = default;
                return false;
            }

            status = _remote.Location.Status;
            return true;
        }

        private void SetGpsStatus(string text, LocationTone tone)
        {
            if (_gpsSet && _gpsText == text && _gpsTone == tone)
            {
                return;
            }

            _gpsSet = true;
            _gpsText = text;
            _gpsTone = tone;

            _gpsStatus.text = text;
            _gpsStatus.style.display = string.IsNullOrEmpty(text) ? DisplayStyle.None : DisplayStyle.Flex;
            _gpsStatus.EnableInClassList("hud__gps--good", tone == LocationTone.Good);
            _gpsStatus.EnableInClassList("hud__gps--caution", tone == LocationTone.Caution);
            _gpsStatus.EnableInClassList("hud__gps--bad", tone == LocationTone.Bad);
        }

        // ------------------------------------------------------------------ rendering

        private void OnViewChanged(SessionView view)
        {
            Render(view);
        }

        /// <summary>Switches which backend drives the UI, keeping a single subscription.</summary>
        private void UseBackend(IGameBackend backend)
        {
            if (backend == null || object.ReferenceEquals(backend, _backend))
            {
                return;
            }

            if (_backend != null)
            {
                _backend.ViewChanged -= OnViewChanged;
            }

            _backend = backend;
            _backend.ViewChanged += OnViewChanged;
            Render(_backend.View);
        }

        private void Render(SessionView view)
        {
            // The confirmation only belongs over a running hunt; never let it survive a
            // phase change and block the screen underneath.
            if (view.Phase != SessionPhase.Running)
            {
                HideEndConfirmation();
            }

            if (view.Phase != SessionPhase.Ended && (_playAgainPending || _playAgainNote.Length > 0))
            {
                _playAgainPending = false;
                SetPlayAgainNote(string.Empty);
            }

            // A sheet such as How to play owns the screen while it is open. The data below it
            // keeps updating, but the panel switch waits until the player dismisses it.
            bool canSwitch = _modalScreen == null;

            switch (view.Phase)
            {
                case SessionPhase.Lobby:
                    RenderLobby(view);
                    if (canSwitch)
                    {
                        ShowScreen(_homeScreen);
                    }

                    break;

                case SessionPhase.Running:
                    RenderHud(view);
                    if (canSwitch)
                    {
                        ShowScreen(_hudScreen);
                    }

                    break;

                case SessionPhase.Ended:
                    RenderHud(view);
                    RenderEnd(view);
                    if (canSwitch)
                    {
                        ShowScreen(_endScreen);
                    }

                    break;
            }
        }

        private void RenderLobby(SessionView view)
        {
            _statusLabel.RemoveFromClassList("status-card__value--started");
            _cueStateInitialised = false;
            _capturedAtSeconds = -1f;

            bool online = _remote != null && _remote.HasJoined && object.ReferenceEquals(_backend, _remote);
            if (!online)
            {
                _statusLabel.text = LobbyPresentation.HomeStatus(_profile);
                _startButton.SetEnabled(true);
                HideLobbyPanels();
                return;
            }

            _statusLabel.text = "Online";
            _startButton.SetEnabled(false);

            if (_onlineEntry != null)
            {
                _onlineEntry.style.display = DisplayStyle.None;
            }

            if (_lobbyPanel != null)
            {
                _lobbyPanel.EnableInClassList("lobby-panel--hidden", false);
            }

            string status = _remote.StatusMessage;
            if (string.IsNullOrEmpty(status))
            {
                status = "Waiting for players (" + view.Players.Count + " in the lobby).";
            }

            SetOnlineStatus(status);
            RenderLobbyRoster(view);

            bool isOrganiser = _hosting && _remote.IsOrganiser;
            if (_hostPanel != null)
            {
                _hostPanel.style.display = isOrganiser ? DisplayStyle.Flex : DisplayStyle.None;
                if (isOrganiser && _hostCode != null)
                {
                    _hostCode.text = _remote.SessionCode;
                }
            }

            if (_lobbyWaiting != null)
            {
                _lobbyWaiting.text = LobbyPresentation.WaitingMessage(isOrganiser);
                _lobbyWaiting.style.display = string.IsNullOrEmpty(_lobbyWaiting.text)
                    ? DisplayStyle.None
                    : DisplayStyle.Flex;
            }
        }

        private void RenderLobbyRoster(SessionView view)
        {
            if (_lobbyRoster == null)
            {
                return;
            }

            string signature = LobbyPresentation.RosterSignature(view.Players);
            if (string.Equals(signature, _lobbySignature, System.StringComparison.Ordinal))
            {
                return;
            }

            _lobbySignature = signature;
            _lobbyRoster.Clear();

            List<PlayerView> ordered = LobbyPresentation.Ordered(view.Players);
            for (int i = 0; i < ordered.Count; i++)
            {
                PlayerView player = ordered[i];
                var row = new Label(LobbyPresentation.RosterLine(player));
                row.AddToClassList("lobby-roster__row");
                row.EnableInClassList("lobby-roster__row--local", player.IsLocalPlayer);
                _lobbyRoster.Add(row);
            }

            if (_lobbyCount != null)
            {
                _lobbyCount.text = LobbyPresentation.CountText(view.Players.Count);
            }
        }

        private void RenderHud(SessionView view)
        {
            PlayerView? local = view.LocalPlayer;

            if (view.Phase != SessionPhase.Running)
            {
                HideCaptureBanner();
            }

            if (_hudRole != null)
            {
                _hudRole.text = local.HasValue
                    ? "You are a " + SessionPresentation.RoleLabel(local.Value.Role)
                    : "You are watching";
            }

            if (_hudDemo != null)
            {
                bool demo = object.ReferenceEquals(_backend, _demoBackend);
                _hudDemo.EnableInClassList("hud__demo--hidden", !demo);
            }

            if (_hudBrief != null)
            {
                _hudBrief.text = SessionPresentation.RoleBrief(view);
            }

            if (_hudAlert != null)
            {
                string alert = SessionPresentation.AlertText(view);
                _hudAlert.text = alert;
                _hudAlert.EnableInClassList("hud__alert--hidden", alert.Length == 0);
            }

            if (_hudPhase != null)
            {
                _hudPhase.text = SessionPresentation.PhaseLabel(view.Phase);
            }

            UpdateGpsStatus();
            RenderConnection();
            UpdateHapticCues(view, local);

            if (_hudTimer != null)
            {
                _hudTimer.text = LocalDemoBackend.FormatClock(view.RemainingSeconds);
                _hudTimer.EnableInClassList("hud__timer--urgent", view.RemainingSeconds <= 30f && view.Phase == SessionPhase.Running);

                bool critical = view.Phase == SessionPhase.Running && view.RemainingSeconds <= 10f;
                bool blinkOn = critical && Mathf.CeilToInt(view.RemainingSeconds) % 2 == 0;
                _hudTimer.EnableInClassList("hud__timer--critical", blinkOn);
            }

            if (_statRunners != null)
            {
                _statRunners.text = view.CountRole(PlayerRole.Runner).ToString();
            }

            if (_statHunters != null)
            {
                _statHunters.text = view.CountRole(PlayerRole.Hunter).ToString();
            }

            if (_statReveal != null)
            {
                _statReveal.text = Mathf.CeilToInt(view.SecondsUntilNextReveal) + " s";
            }

            if (_radar != null)
            {
                float revealInterval = _remote != null && object.ReferenceEquals(_backend, _remote)
                    ? _remote.RevealIntervalSeconds
                    : _demoConfig.RevealIntervalSeconds;
                _radar.SetView(view, revealInterval);
            }

            if (_compass != null)
            {
                _compass.SetView(view);
            }

            RenderHudRoster(view);
            RenderEventLog(view);
        }

        private void RenderHudRoster(SessionView view)
        {
            if (_hudRoster == null)
            {
                return;
            }

            string signature = SessionPresentation.RosterSignature(view);
            if (string.Equals(signature, _hudRosterSignature, System.StringComparison.Ordinal))
            {
                return;
            }

            _hudRosterSignature = signature;
            _hudRoster.Clear();

            List<PlayerView> roster = SessionPresentation.BuildRoster(view);
            for (int i = 0; i < roster.Count; i++)
            {
                PlayerView player = roster[i];
                var label = new Label(SessionPresentation.HudRosterLine(player));
                label.AddToClassList("hud-roster__row");
                label.EnableInClassList("hud-roster__row--local", player.IsLocalPlayer);
                _hudRoster.Add(label);
            }
        }

        private void RenderEventLog(SessionView view)
        {
            if (_eventLog == null)
            {
                return;
            }

            // Reuse existing labels to avoid allocations every frame.
            while (_eventLog.childCount < view.RecentEvents.Count)
            {
                var label = new Label();
                label.AddToClassList("event-log__line");
                _eventLog.Add(label);
            }

            while (_eventLog.childCount > view.RecentEvents.Count)
            {
                _eventLog.RemoveAt(_eventLog.childCount - 1);
            }

            for (int i = 0; i < view.RecentEvents.Count; i++)
            {
                var label = (Label)_eventLog[i];
                if (label.text != view.RecentEvents[i])
                {
                    label.text = view.RecentEvents[i];
                }

                label.EnableInClassList("event-log__line--latest", i == 0);
            }
        }

        private void RenderEnd(SessionView view)
        {
            RenderPlayAgain(view);

            if (_endResult == null || _endSummary == null)
            {
                return;
            }

            _endResult.text = SessionPresentation.OutcomeHeadline(view.Outcome);

            int captured = 0;
            for (int i = 0; i < view.Players.Count; i++)
            {
                if (view.Players[i].IsCaptured)
                {
                    captured++;
                }
            }

            _endSummary.text =
                LocalDemoBackend.FormatClock(view.ElapsedSeconds) + " played  ·  " +
                captured + " captured  ·  " +
                view.CountRole(PlayerRole.Runner) + " still free  ·  " +
                view.RevealsPublished + " reveals";

            if (_endPersonal != null)
            {
                string caughtAt = _capturedAtSeconds >= 0f
                    ? LocalDemoBackend.FormatClock(_capturedAtSeconds)
                    : string.Empty;
                _endPersonal.text = SessionPresentation.PersonalResult(view, caughtAt);
            }

            string bestZombie = string.Empty;
            string lastSurvivor = string.Empty;
            List<string> awards = SessionPresentation.AwardLines(view);
            for (int i = 0; i < awards.Count; i++)
            {
                if (awards[i].StartsWith("Best zombie:", System.StringComparison.Ordinal))
                {
                    bestZombie = awards[i];
                }
                else
                {
                    lastSurvivor = awards[i];
                }
            }

            SetEndAward(_endBestZombie, bestZombie);
            SetEndAward(_endLastSurvivor, lastSurvivor);
            RenderRoster(view);
        }

        /// <summary>
        /// Shows a trophy only when somebody earned it, so an empty line never takes up space
        /// between the personal result and the roster.
        /// </summary>
        private static void SetEndAward(Label label, string text)
        {
            if (label == null)
            {
                return;
            }

            bool show = !string.IsNullOrEmpty(text);
            label.text = show ? text : string.Empty;
            label.EnableInClassList("end__award--hidden", !show);
        }

        /// <summary>
        /// Rebuilds the results roster only when the players or their states change, so the
        /// end screen is not reallocating rows every frame.
        /// </summary>
        private void RenderRoster(SessionView view)
        {
            if (_endRoster == null)
            {
                return;
            }

            string signature = SessionPresentation.RosterSignature(view);
            if (signature == _rosterSignature)
            {
                return;
            }

            _rosterSignature = signature;
            VisualElement content = _endRoster.contentContainer;
            content.Clear();

            List<PlayerView> roster = SessionPresentation.BuildRoster(view);
            for (int i = 0; i < roster.Count; i++)
            {
                PlayerView player = roster[i];

                var row = new VisualElement();
                row.AddToClassList("end-roster__row");
                if (player.IsLocalPlayer)
                {
                    row.AddToClassList("end-roster__row--local");
                }

                var name = new Label(player.DisplayName);
                name.AddToClassList("end-roster__name");

                var state = new Label(SessionPresentation.RosterState(player));
                state.AddToClassList("end-roster__state");

                row.Add(name);
                row.Add(state);
                content.Add(row);
            }
        }

        // ------------------------------------------------------------------ safe area

        private void ApplySafeAreaIfChanged()
        {
            if (_safeArea == null)
            {
                return;
            }

            var size = new Vector2Int(Screen.width, Screen.height);
            if (size == _lastScreenSize)
            {
                return;
            }

            float panelWidth = _root.resolvedStyle.width;
            float panelHeight = _root.resolvedStyle.height;
            if (panelWidth <= 0f || panelHeight <= 0f || size.x <= 0 || size.y <= 0)
            {
                return; // Layout not ready yet; try again next frame.
            }

            _lastScreenSize = size;

            Rect safe = Screen.safeArea;
            float scaleX = panelWidth / size.x;
            float scaleY = panelHeight / size.y;

            _safeArea.style.paddingLeft = safe.xMin * scaleX;
            _safeArea.style.paddingRight = (size.x - safe.xMax) * scaleX;
            _safeArea.style.paddingTop = (size.y - safe.yMax) * scaleY;
            _safeArea.style.paddingBottom = safe.yMin * scaleY;
        }
    }
}
