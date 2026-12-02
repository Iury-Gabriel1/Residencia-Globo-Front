# Voice Recognition and Improvisation Audit

## Original failure

The live client captured PCM correctly only after the WebSocket session was initialized, but the default production ASR path depended on a model that was not preloaded. ASR commits could therefore be slow or unavailable on the first attempt. The frontend also did not expose Gemini as a live option and did not distinguish all ASR states.

The improvisation comparison was too coarse: every recognized segment could be persisted, and low-confidence mismatches could be misclassified. Partial transcript updates could also create duplicate event rows.

## Capture findings

- Live capture uses `getUserMedia` and a browser `AudioContext`.
- The implementation resamples audio to 24 kHz and encodes mono 16-bit PCM.
- Pre-roll audio is preserved for 300 ms.
- Silence and 5-second progress intervals commit segments automatically.
- Microphone constraints now request mono, echo cancellation, noise suppression and gain control.
- Track termination stops the live session with an explicit status.
- Physical microphone behavior cannot be fully simulated in automated tests.

## ASR findings

- Faster Whisper is effective on Railway with a real Portuguese audio fixture.
- Faster Whisper is now preloaded through `ASR_PRELOAD=1`.
- Gemini is available as an explicit live/file model.
- Nemotron remains available only when local weights are complete.
- ASR failures are reported as errors and do not create improvisation events.

## Corrections

- Added explicit Gemini model selection in the frontend.
- Added production-safe microphone constraints and disconnection handling.
- Enabled Faster Whisper preload on Railway.
- Fixed Gemini PCM conversion and SDK configuration compatibility.
- Improved contextual alignment for natural wording variation versus real additions.
- Changed persistence to store only meaningful deviation events:
  `improvisation`, `omission`, `repetition`, `page_change`, `story_change` and `resumption`.
- Added deduplicating updates for repeated or progressively updated segments.

## Deduplication

Recent events are matched by session, intent, story and page. Normalized transcript fingerprints are compared; overlapping partial updates update the existing row instead of creating a new one.

## Persistence

Speech events remain in the existing `teleprompter_speech_events` PostgreSQL table. The existing `/api/sessions/{sessionId}/events` and WebSocket alignment flow automatically refresh the operator interface.

## Validation

- Backend tests: 30 passed, 1 skipped.
- Frontend tests: 46 passed.
- Frontend production build: passed.
- Real Faster Whisper audio test: HTTP 200 with recognized Portuguese text.
- Gemini status: available with HTTP 200 transcription call on a production fixture.
- CORS and WSS integration: confirmed.

## Pending validation

- A physical desktop/mobile microphone cannot be verified in this automated environment.
- Full real-audio improvisation and omission behavior requires a Portuguese recording that follows the exact loaded script.
