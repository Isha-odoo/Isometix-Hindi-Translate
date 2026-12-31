const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');

const { GEMINI_API_KEY, APP_PASSWORD, PORT = 3000 } = process.env;
const MODEL = process.env.GEMINI_MODEL || 'gemini-4-live-translate';
const UPSTREAM = process.env.GEMINI_WS_URL ||
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

if (!GEMINI_API_KEY || !APP_PASSWORD) {
  console.error('Set GEMINI_API_KEY and APP_PASSWORD environment variables.');
  process.exit(1);
}

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_req, res) => res.send('ok'));
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });

const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();
const passwordOk = (p) => crypto.timingSafeEqual(digest(p), digest(APP_PASSWORD));

wss.on('connection', (client) => {
  let upstream = null;
  let ready = false;
  let authed = false;
  let failures = 0;

  const tell = (msg) => client.readyState === WebSocket.OPEN && client.send(JSON.stringify(msg));
  const authTimer = setTimeout(() => !authed && client.close(), 10000);

  function connect() {
    ready = false;
    const ws = new WebSocket(`${UPSTREAM}?key=${encodeURIComponent(GEMINI_API_KEY)}`);
    upstream = ws;

    ws.on('open', () => ws.send(JSON.stringify({
      setup: {
        model: `models/${MODEL}`,
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        generationConfig: {
          responseModalities: ['AUDIO'],
          translationConfig: { targetLanguageCode: 'hi', echoTargetLanguage: true },
        },
      },
    })));

    ws.on('message', (raw) => {
      if (ws !== upstream) return;
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (m.setupComplete) { ready = true; failures = 0; tell({ type: 'ready' }); }
      const c = m.serverContent;
      if (c?.outputTranscription?.text) tell({ type: 'hi', text: c.outputTranscription.text });
      if (c?.inputTranscription?.text) tell({ type: 'gu', text: c.inputTranscription.text });
      // Translated audio is ignored: only subtitles are shown.
      if (m.goAway) { ws.close(); connect(); } // sessions are time limited
    });

    ws.on('error', (e) => console.error('Gemini error:', e.message));
    ws.on('close', (code, reason) => {
      if (ws !== upstream || client.readyState !== WebSocket.OPEN) return;
      console.error('Gemini closed:', code, String(reason));
      if (++failures > 3) {
        tell({ type: 'error', text: `Translation service closed: ${reason || code}` });
        return client.close();
      }
      tell({ type: 'status', text: 'Reconnecting...' });
      setTimeout(() => client.readyState === WebSocket.OPEN && connect(), 1000 * failures);
    });
  }

  client.on('message', (data, isBinary) => {
    if (!authed) {
      let m;
      try { m = JSON.parse(data); } catch { return client.close(); }
      if (!passwordOk(m.password)) {
        tell({ type: 'error', text: 'Wrong password' });
        return client.close();
      }
      authed = true;
      clearTimeout(authTimer);
      return connect();
    }
    if (isBinary && ready && upstream.readyState === WebSocket.OPEN) {
      upstream.send(JSON.stringify({
        realtimeInput: { audio: { data: data.toString('base64'), mimeType: 'audio/pcm;rate=16000' } },
      }));
    }
  });

  client.on('close', () => { clearTimeout(authTimer); upstream?.close(); });
});

server.listen(PORT, () => console.log(`Listening on ${PORT}`));
