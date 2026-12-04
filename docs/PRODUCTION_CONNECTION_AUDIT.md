# Production Connection Audit

## Identified environments

- Railway project: `artistic-enjoyment` (`7e26d71a-6324-43df-9d77-74d965269ff5`)
- Railway service: `Residencia-Globo-Back` (`dbc219c0-5702-4dbd-b05a-095478c4374f`)
- Railway environment: `production` (`d3bbeda5-aa97-4aad-9aa1-1519a9b574d0`)
- Railway backend: `https://residencia-globo-back-production.up.railway.app`
- Netlify site: `dictaa` (`0dca09e4-a0b5-44e9-8f44-693aeef9be17`)
- Netlify frontend: `https://dictaa.netlify.app`
- GitHub frontend repository: `Iury-Gabriel1/Residencia-Globo-Front`
- Production branch: `main`

## Architecture

The frontend is React 19 and Vite. The backend is FastAPI with PostgreSQL support and also exposes session and live transcription WebSockets. The frontend uses `VITE_API_URL` and `VITE_WS_URL`; both now have the confirmed Railway production domain as a safe fallback.

The backend exposes `/api/health`, session state and rundown APIs, ASR status and transcription APIs, and WebSocket endpoints for session synchronization and live transcription.

## Railway audit

The active backend deployment was successful and the public domain is `residencia-globo-back-production.up.railway.app`. The service uses PostgreSQL and a persistent PostgreSQL volume. The health endpoint reports HTTP 200 and database status `ok`.

The only supported ASR provider is Gemini Live (`gemini-4-live`). It is configured through `GEMINI_API_KEY`, which is a sealed Railway variable. When the key is absent the transcription endpoints report an observable unavailable state; session synchronization is unaffected. The previous `gemini-3.5-transcribe-live` model ID is not a valid Gemini Live model; the backend now migrates that legacy setting to `gemini-4-live`.

## Configuration corrections

- Added `https://dictaa.netlify.app` to `CORS_ORIGINS`.
- Preserved the previously configured Netlify origin and localhost origins.
- Confirmed CORS preflight now returns `200` and allows `dictaa` as an explicit origin.
- Added the confirmed Railway HTTPS and WSS domains as frontend fallbacks.
- Removed the production risk of relying on `localhost` when Netlify build variables are unavailable.
- Configured `GEMINI_API_KEY` as a sealed Railway variable.
- Set the Railway variable `GEMINI_MODEL=gemini-4-live` when deploying this update; the backend also migrates the previous model ID automatically.
- Fixed Gemini PCM conversion and removed an SDK-incompatible language configuration.

No secret values are stored or documented here.

## Netlify audit

The published site is `dictaa`, linked to `Iury-Gabriel1/Residencia-Globo-Front` on `main`. The published deployment was confirmed as ready and HTTPS is active. Direct Netlify CLI deployment and environment-variable writes could not be completed from the authenticated account because the site belongs to another Netlify team and the API returned `404` for write operations.

## Validation

- Backend health: HTTP 200.
- PostgreSQL health: `ok`.
- CORS preflight for `https://dictaa.netlify.app`: HTTP 200 with explicit allowed origin.
- Frontend tests: 53 passed.
- Backend tests: 49 passed.
- Production frontend build: successful.
- Production bundle: contains the Railway domain fallback and no production `localhost` or loopback URL.
- Netlify public page: HTTP 200 and HTTPS.
- Gemini ASR status reports the engine available.
- A production Gemini transcription request returned HTTP 200; the fixture produced an empty transcription result.

## Pending external action

A source commit/push may trigger the Netlify production deployment if GitHub integration remains active. Direct deployment could not be completed with the currently authenticated Netlify account. Netlify build variables should also be set by a team owner with write permission:

- `VITE_API_URL=https://residencia-globo-back-production.up.railway.app`
- `VITE_WS_URL=wss://residencia-globo-back-production.up.railway.app`
