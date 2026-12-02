# Matriz de Preservacao Funcional

| Area | Funcionalidade preservada | Evidencia |
|---|---|---|
| Operador | Preparacao/importacao de roteiro | Persistencia JSON e testes de rundown |
| Operador | Editor, marca-texto, HTML sanitizado e metadados | `ScriptText.tsx`, testes frontend |
| Operador | Operacao ao vivo, pausa, navegacao e ajustes | `App.tsx`, testes App |
| Apresentador | Layout mobile, preferencias, tela cheia e Wake Lock | `MobileTeleprompter.tsx`, testes mobile |
| Leitura | Rolagem suave, ancoragem por bloco/palavra e retomada | `adaptiveScroll.ts`, `readingAnchor.ts` |
| Tempo real | Estado compartilhado, revisao, dedupe e reconexao | WebSocket backend/frontend |
| ASR | Nemotron, Faster-Whisper e Gemini opcional | Engines modulares e status observavel |
| Reconexao | Heartbeat, fila limitada, segmentos idempotentes e reconexao com jitter | Backend/main.py e frontend/App.tsx |
| Precisao ASR | Faster-Whisper em portugues com thresholds de fala/silencio | `transcription/faster_whisper_engine.py` |
| Navegacao | Busca global por palavra distintiva e troca estabilizada de materia/pagina | `App.tsx` |
| Organizacao | Reordenacao de materias e paginas por arraste e botoes acessiveis | `App.tsx`, `pageOrder.ts` |
| Improvisos | Texto original, fala reconhecida e status em historico persistente | `main.py`, `database.py`, `App.tsx` |
| Editor | Limpar marcação selecionada, pagina, materia ou roteiro preservando texto e formatacao legitima | `ScriptText.tsx`, `App.tsx`, testes de sanitizacao |
| Gemini | Gemini selecionavel no streaming; fallback local preservado | `transcription/transcription_service.py`, `gemini_engine.py` |
| Improvisos compartilhados | Exclusao persistente, broadcast realtime e tombstone contra reaparecimento | `database.py`, `main.py`, `useTeleprompterSync.ts` |
| Controle | Override manual e retorno explicito da IA | Comandos `take_control` e `resume_ai` |
| Banco | PostgreSQL em producao e SQLite em testes | `database.py` |
| Historico | Eventos, metricas, historico paginado e exportacao | API e testes backend |
