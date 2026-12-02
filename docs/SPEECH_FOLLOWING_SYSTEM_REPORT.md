# Speech Following System Report

## Architecture

The live speech flow uses:

- Browser `getUserMedia` capture.
- Resampled mono PCM16 chunks.
- A WSS transcription endpoint on Railway.
- Faster Whisper, Nemotron or Gemini according to the selected model.
- WebSocket commits and progressive transcript events.
- Backend alignment, PPM metrics and persisted speech events.
- Existing adaptive scrolling and manual control logic.

## Problems found

- Live capture was usable but the interface did not expose a complete state machine.
- Pause and stop were handled as the same behavior.
- A WebSocket interruption did not consistently recover the captured context.
- The operator and presenter controls did not communicate one central state.
- Live status did not show PPM and the count of detected improvisations near the control.

## Corrections

- Added explicit live-follow states for initialization, waiting, listening, recognition, alignment, pause, reconnection and error.
- Added pause and resume actions that preserve context and transcript items.
- Added automatic WebSocket reconnection with exponential delay.
- Preserved the existing one-click button and integrated start, capture, ASR, alignment, events and metrics.
- Added PPM and improvisation count to the operator control.
- Preserved manual controls and automatic scrolling.
- Added stable segment IDs and replay deduplication.
- Added a pending-audio queue persisted temporarily in the browser during reconnection.
- Added ASR WebSocket heartbeat and jittered synchronization reconnection.

## Behavior

One activation starts microphone capture and ASR setup. Silence does not end the session. Audio is committed on pauses or 5-second progress intervals. Completed transcripts feed alignment and PPM calculations. Speech interruptions trigger reconnection rather than permanent shutdown.

## Tests

- Frontend suite: 46 tests passed before the UI state test addition.
- Backend suite: 30 passed, 1 skipped.
- Production Faster Whisper: HTTP 200 and real WSS partial/final events.
- Production health/database/ASR: ready.
- Automated browser tests cannot validate a physical microphone or a real presenter device.

## Production

- Frontend: `https://dictaa.netlify.app`
- Railway backend: `https://residencia-globo-back-production.up.railway.app`
- Faster Whisper is preloaded in production.
- WebSocket origin and CORS validation remain required for browser sessions.
