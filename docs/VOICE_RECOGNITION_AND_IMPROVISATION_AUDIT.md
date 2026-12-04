# Voice Recognition and Improvisation Audit

## Original failure

The live client captures PCM independently from transcription. ASR commits open a short-lived Gemini Live session per segment, so a failure only affects that segment and never stops the microphone.

The improvisation comparison uses contextual alignment: only meaningful deviations are persisted, and low-confidence mismatches are not misclassified. Partial transcript updates update the existing event instead of creating duplicate rows.

## Capture findings

- Live capture uses `getUserMedia` and a browser `AudioContext`.
- The implementation resamples audio to 24 kHz and encodes mono 16-bit PCM.
- Pre-roll audio is preserved for 300 ms.
- Silence and 5-second progress intervals commit segments automatically.
- Microphone constraints now request mono, echo cancellation, noise suppression and gain control.
- Track termination stops the live session with an explicit status.
- Physical microphone behavior cannot be fully simulated in automated tests.

## ASR findings

- Gemini Live is the only ASR provider for both live and file transcription.
- The backend decodes uploaded files locally with PyAV before sending audio to Gemini.
- Microphone capture and the transcription WebSocket stay active when a segment fails.
- Scroll starts automatically only after a stable, high-confidence contextual match to the script.

## Corrections

- Added explicit Gemini-only engine status and removed the model selector.
- Added production-safe microphone constraints and disconnection handling.
- Isolated per-segment transcription failures without stopping capture.
- Fixed Gemini PCM conversion and SDK configuration compatibility.
- Improved contextual alignment for natural wording variation versus real additions.
- Gated automatic scroll start on stable, high-confidence matches.
- Changed persistence to store only meaningful deviation events:
  `improvisation`, `omission`, `repetition`, `page_change`, `story_change` and `resumption`.
- Added deduplicating updates for repeated or progressively updated segments.

## Deduplication

Recent events are matched by session, intent, story and page. Normalized transcript fingerprints are compared; overlapping partial updates update the existing row instead of creating a new one.

## Persistence

Speech events remain in the existing `teleprompter_speech_events` PostgreSQL table. The existing `/api/sessions/{sessionId}/events` and WebSocket alignment flow automatically refresh the operator interface.

## Validation

- Backend tests: 49 passed.
- Frontend tests: 53 passed.
- Frontend production build: passed.
- Gemini status endpoint reports the single Gemini engine in automated tests.
- No real Gemini transcription or physical-microphone audio test was possible here (`GEMINI_API_KEY` is absent in this environment).

## Pending validation

- A physical desktop/mobile microphone cannot be verified in this automated environment.
- Full real-audio improvisation and omission behavior requires a Portuguese recording that follows the exact loaded script.
