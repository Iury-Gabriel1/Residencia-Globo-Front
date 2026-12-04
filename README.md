# Dicta — interface do operador e do apresentador

React + TypeScript + Vite com sincronização em tempo real pelo backend FastAPI em `../Residencia-Globo-Back`.

## Executar localmente

Em um terminal, inicie o backend conforme o README dele. Para execução rápida sem PostgreSQL:

```bash
cd ../Residencia-Globo-Back
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload --host 0.0.0.0 --port 8000
```

Em outro terminal, na raiz deste projeto:

```bash
npm install
npm run dev
```

Configure `.env.local` a partir de `.env.example`. Use o mesmo `?session=estudio-a` no operador e no apresentador. O padrão é `demo`.

## Teleprompter do apresentador

O celular abre diretamente na leitura quando a URL contém `?view=presenter`, quando há `?desktop` ou por detecção responsiva `(max-width: 760px), (pointer: coarse)`. O botão **Abrir teleprompter mobile** no painel preserva a sessão e troca apenas a visualização.

A tela do apresentador tem:

- fundo escuro, texto branco e alto contraste configurável;
- fonte, velocidade, espaçamento, margem, largura e direção vertical/horizontal ajustáveis;
- seleção de matéria/página, progresso, indicador de sincronização e revisão do roteiro;
- rolagem suave contínua no próprio aparelho, toque para revelar controles, ocultação automática após 6 s, tela cheia e Wake Lock real;
- posição recuperada por matéria, página, bloco e palavra — não apenas `scrollTop` — quando o operador edita e a revisão muda;
- microfone com acompanhamento por voz, avaliação de fala e botão para o operador assumir o controle.

Preferências visuais e estado de apresentação permanecem no dispositivo; roteiro, página e posição compartilhada vêm do backend.

## Fluxo do operador

- **Preparar roteiro**: valida e pré-visualiza JSON antes de importar.
- **Editor de roteiro**: marca-texto, sublinhado de nota coberta e edição de chamada/retranca/textos. HTML é sanitizado no front.
- **Operação ao vivo**: matéria, página, pausa/retomada, avanço/retorno, velocidade e fonte.
- **Improvisos**: eventos reais de fala com confiança, filtro por matéria, revisão e exportação.
- **Teleprompter**: leitura ampliada com atalhos de teclado.

O reconhecimento de voz usa exclusivamente o Gemini Live. O painel mostra o estado do provedor e mantém a captura do microfone ativa mesmo quando um trecho falha; a rolagem automática só começa após o backend confirmar um alinhamento contextual forte.

## Testes e build

```bash
npm run test
npm run build
```

Os testes cobrem edição e formatação, importação JSON, operação ao vivo, eventos de fala, abertura direta do modo apresentador, controles mobile, Wake Lock, rolagem, âncora de leitura, alto contraste, leitura horizontal e edição remota com preservação da posição.

## Deploy no Netlify

`netlify.toml` já define `npm ci && npm run build`, publicação de `dist` e fallback de SPA. Configure as variáveis do site com as URLs reais do backend:

```dotenv
VITE_API_URL=https://<backend-real>
VITE_WS_URL=wss://<backend-real>
```

Não publique com `localhost`. O backend precisa incluir o domínio Netlify em `CORS_ORIGINS`. Não há segredos neste repositório.

## Integração em outra máquina

1. Backend escutando em `0.0.0.0:8000`, com Postgres persistente.
2. Front com `VITE_API_URL` e `VITE_WS_URL` apontando para esse servidor.
3. Mesmo `?session=` nas duas telas.
4. HTTPS/WSS, CORS explícito e credenciais seguras em produção.

O backend é a fonte de verdade da sessão compartilhada; reconexões recuperam o último estado persistido. A lista de WebSockets é por processo, então use uma única instância até existir um broker pub/sub distribuído.
