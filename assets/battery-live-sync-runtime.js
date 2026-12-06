function batteryRuntimeError(error) {
    if (error?.name==='AbortError' || ['REQUEST_ABORTED','ABORT_ERR','FARM_PREPARATION_PAUSED','DATASET_READ_SCOPE_CHANGED'].includes(error?.code)) return;
    globalThis.reportHandledRuntimeIssue?.('battery_live_sync', isRetryableFarmReadTransport(error) || [502,503,504].includes(Number(error?.status)) ? 'READ_FAILED' : error?.code || 'READ_FAILED');
}

/** @param {object} constraints Media constraints. @returns {Promise<MediaStream>} A stream owned by the visible session. */
async function requestBatteryMediaStream(constraints) {
    const governor = window.BloomscapesBatteryGovernor;
    const signal = governor.signal();
    if (!governor.visible()) throw new DOMException('Recording paused while hidden.', 'AbortError');
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    if (signal.aborted || !governor.visible()) {
        stream.getTracks().forEach(track => track.stop());
        throw new DOMException('Recording paused while hidden.', 'AbortError');
    }
    return stream;
}

async function checkBatteryActiveView({ signal }) {
    if (!currentUser || signal.aborted || !window.BloomscapesBatteryGovernor.visible()) return false;
    return runBatteryRevisionSync(signal);
}

function pauseBatteryMedia() {
    stopBloomscapesWalkie(true);
    for (const capture of [...bloomscapesRadioCaptures]) endBloomscapesTransmission(capture);
    void stopChatVoiceRecorderStream().catch(batteryRuntimeError);
    stopGrowerScoutRecorderStream();
    cancelInventoryGalleryFocus();
    clearTimeout(appSessionHousekeepingTimer);
    appSessionHousekeepingTimer = null;
    releaseBloomscapesCommAudio();
    suspendBloomscapesCommChirps();
    pauseBloomscapesCommunicationChannels();
}

async function resumeBatteryAuthRefresh() {
    if (!window.BloomscapesBatteryGovernor.visible()) return;
    const auth = getSupabaseBrowserClient()?.auth;
    await auth?.startAutoRefresh();
    if (!window.BloomscapesBatteryGovernor.visible()) await auth?.stopAutoRefresh();
}

function resumeBatteryMedia() {
    void resumeBatteryAuthRefresh().catch(batteryRuntimeError);
    connectBatteryRealtime();
    if (nativeAuthSessionActive && currentUser) void connectBloomscapesRadioInbox(false).catch(batteryRuntimeError);
}

/** @returns {void} Registers the shared battery and realtime lifecycle. */
function installBatteryLiveSyncRuntime() {
    const governor = window.BloomscapesBatteryGovernor;
    governor.setWakeHandler(checkBatteryActiveView);
    subscribeBatteryRealtime('revision-pulse', queueBatteryRevisionEvents);
    installMandatoryWalkiePush();
    window.AgMetricLifecycle.subscribe(({type}) => { if (type === 'view') releaseSavedDetailPreviewUrls(); });
    governor.register('media', { pause: pauseBatteryMedia, resume: resumeBatteryMedia });
    governor.schedule('active-revision', signal => checkBatteryActiveView({ signal, reason: 'tick' }));
    window.addEventListener('gnc-user-access-change', () => void governor.wake('access'));
}
