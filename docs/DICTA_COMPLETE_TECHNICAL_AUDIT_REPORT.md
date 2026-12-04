# Dicta Complete Technical Audit Report

## Architecture

The browser captures mono PCM16 at 24 kHz and sends append/commit messages over the existing transcription WebSocket. The Railway FastAPI backend accumulates audio, applies VAD telemetry, sends each committed segment to Gemini Live (the only ASR provider), broadcasts transcription results, aligns speech to PostgreSQL session state and persists speech events.

## Findings

- The general synchronization and transcription channels had independent reconnection behavior.
- Transcription commits lacked stable replay identifiers.
- Audio blocks could be discarded while a WebSocket was disconnected.
- Portuguese ASR quality depended on provider-specific tuning; hallucination guards were not explicit.
- The frontend did not persist or flush an interrupted audio queue.
- Heartbeats were absent from the live transcription channel.

## Corrections

- Added stable `segment_id` and sequence fields to transcription append/commit messages.
- Added backend replay detection and cached final transcripts for duplicate commits.
- Added a bounded frontend pending-audio queue, persisted temporarily in browser storage.
- Replayed pending append/commit messages after WebSocket recovery.
- Added ASR WebSocket heartbeat (`ping`/`pong`) every 15 seconds.
- Added jittered exponential backoff to the synchronization WebSocket.
- Added VAD and segment-duration guards for Portuguese audio.

## Production

Railway and Netlify deployments remain separate. The correction is ready for deployment after source commits. No physical microphone, real presenter or external audio reference suite was available during automated validation.

## Tests

- Backend: 49 passed.
- Frontend: 53 passed.
- Frontend build: passed.
- Added stable segment replay/deduplication and heartbeat backend coverage.

## Remaining limitations

- WER/CER cannot be reported honestly without a controlled Portuguese reference corpus.
- Physical microphone behavior and cross-device network switching require manual production validation.
- Gemini Live is the sole ASR mechanism; real microphone and Portuguese corpus validation remain pending.
