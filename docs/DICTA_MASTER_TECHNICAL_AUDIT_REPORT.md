# Dicta Master Technical Audit Report

## Architecture

Dicta uses React/Vite on Netlify and FastAPI/PostgreSQL on Railway. Live audio is transported by WebSocket to Faster Whisper, Nemotron or Gemini, with session state and speech events persisted on the backend.

## Corrections implemented

- Stable transcription segment IDs and replay deduplication.
- Heartbeat and pending-audio recovery.
- Jittered synchronization reconnection.
- Faster Whisper Portuguese thresholds.
- Global page matching for distinctive words.
- Reordering of complete stories, internal pages and stable page anchors.
- Persisted speech event data now includes original text and recognized spoken text in metrics.
- Visual review now displays original and spoken excerpts.
- Gemini live/segment selection now initializes the Gemini engine for live WebSocket commits.
- Improvisation markers are annotated in the script as non-text span markers.
- Speech events support confirmed shared deletion and persistent tombstones.

## Navigation

The live alignment now searches all pages for a distinctive, long and globally unique word. Ambiguous common words are excluded. Matching remains constrained to the complete loaded rundown.

## Organization

Story and page controls support both drag and drop and accessible up/down buttons. Reordering preserves stable IDs and the currently anchored story/page.

## Persisted improvisations

The existing PostgreSQL speech-event table remains authoritative. Events expose original text, spoken text and saved status through existing metrics compatibility fields.

## Tests

- Backend: 32 passed, 1 skipped.
- Frontend: 49 passed.
- Frontend production build: passed.
- A known aiosqlite thread warning remains in one test but does not fail the suite.

## Production limitations

- Physical microphone and regional Portuguese recordings were not available for full E2E validation.
- WER/CER require a documented reference corpus and are not claimed.
- Railway and Netlify deployment is pending the source commits in this turn.
