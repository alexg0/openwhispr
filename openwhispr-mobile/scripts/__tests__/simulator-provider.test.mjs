// Intent, from the request for simulator validation: a dictation's provider requests are
// captured by a local stand-in that answers them, and a key sent with them is never recorded.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { startStandInProvider } from '../simulator-provider.mjs';

const TRANSCRIPT = 'Send the quarterly numbers to Dana by Friday.';
const REPLY = 'Send the quarterly numbers to Dana by Friday!';
const KEY = 'sk-validation-key-that-must-not-be-logged';

/** One second of 16 kHz mono 16-bit PCM in a WAV container, the warm mic's WAV recording format. */
function wavRecording() {
  const samples = 16_000;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write('WAVEfmt ', 8, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16_000, 24);
  wav.writeUInt32LE(32_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i += 1) {
    wav.writeInt16LE(Math.round(8_000 * Math.sin((2 * Math.PI * 440 * i) / 16_000)), 44 + i * 2);
  }
  return wav;
}

/** The body the native transport writes (ProviderRequestTransport.multipartBodyFile). */
function nativeMultipart(boundary, parameters, listParameters, file) {
  const crlf = '\r\n';
  const fields = [
    ...Object.entries(parameters),
    ...Object.entries(listParameters).flatMap(([name, values]) =>
      values.map((value) => [`${name}[]`, value]),
    ),
  ];
  const parts = fields.map(
    ([name, value]) =>
      `--${boundary}${crlf}Content-Disposition: form-data; name="${name}"${crlf}${crlf}${value}${crlf}`,
  );
  const fileHeader =
    `--${boundary}${crlf}Content-Disposition: form-data; name="file"; filename="${file.name}"${crlf}` +
    `Content-Type: ${file.type}${crlf}${crlf}`;
  return Buffer.concat([
    Buffer.from(parts.join('') + fileHeader),
    file.content,
    Buffer.from(`${crlf}--${boundary}--${crlf}`),
  ]);
}

function logLines(log) {
  return readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}

let folder;
let standIn;
let log;
let audioDir;

before(async () => {
  folder = mkdtempSync(join(tmpdir(), 'stand-in-provider-'));
  log = join(folder, 'requests.jsonl');
  audioDir = join(folder, 'audio');
  standIn = await startStandInProvider({ transcript: TRANSCRIPT, reply: REPLY, log, audioDir });
});

after(async () => {
  await standIn.close();
  rmSync(folder, { recursive: true, force: true });
});

test('a transcription upload gets the transcript and is logged with its fields and audio', async () => {
  const audio = wavRecording();
  const boundary = `----OpenWhisprProviderBoundary${randomUUID().toUpperCase()}`;
  const response = await fetch(`${standIn.baseUrl}/audio/transcriptions`, {
    method: 'POST',
    headers: {
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      Authorization: `Bearer ${KEY}`,
    },
    body: nativeMultipart(
      boundary,
      { model: 'stand-in', language: 'en', prompt: 'Dana, quarterly' },
      { languages: ['en', 'fr'] },
      { name: 'recording.wav', type: 'audio/wav', content: audio },
    ),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text: TRANSCRIPT });

  const record = logLines(log).find((line) => line.path === '/v1/audio/transcriptions');
  assert.equal(record.method, 'POST');
  assert.equal(record.contentType, 'multipart/form-data');
  assert.equal(record.authorization, true);
  assert.deepEqual(record.fields, {
    model: 'stand-in',
    language: 'en',
    prompt: 'Dana, quarterly',
    'languages[]': ['en', 'fr'],
  });
  assert.equal(record.files.length, 1);
  const [file] = record.files;
  assert.equal(file.field, 'file');
  assert.equal(file.name, 'recording.wav');
  assert.equal(file.type, 'audio/wav');
  assert.equal(file.bytes, 32_044);
  assert.equal(file.sha256, createHash('sha256').update(audio).digest('hex'));
  assert.deepEqual(readFileSync(file.saved), audio);
});

test('a chat request gets the reply and is logged with its messages', async () => {
  const body = {
    model: 'stand-in',
    messages: [
      { role: 'system', content: 'Clean up the dictation. Tone: excited.' },
      { role: 'user', content: TRANSCRIPT },
    ],
    temperature: 0.3,
  };
  const response = await fetch(`${standIn.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.choices[0].message.content, REPLY);
  assert.equal(payload.choices[0].finish_reason, 'stop');

  const record = logLines(log).find((line) => line.path === '/v1/chat/completions');
  assert.equal(record.authorization, false);
  assert.deepEqual(record.json, body);
});

test('a chat request without a configured reply gets the transcript', async () => {
  const echoLog = join(folder, 'echo.jsonl');
  const echo = await startStandInProvider({ transcript: TRANSCRIPT, log: echoLog });
  try {
    const response = await fetch(`${echo.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'stand-in', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal((await response.json()).choices[0].message.content, TRANSCRIPT);
  } finally {
    await echo.close();
  }
});

test('the model list names the stand-in model', async () => {
  const response = await fetch(`${standIn.baseUrl}/models`);
  assert.equal(response.status, 200);
  assert.deepEqual(
    (await response.json()).data.map((model) => model.id),
    ['stand-in'],
  );
});

test('an unknown route answers 404 and is still logged', async () => {
  const response = await fetch(`${standIn.baseUrl}/responses`, { method: 'POST' });
  assert.equal(response.status, 404);
  const record = logLines(log).find((line) => line.path === '/v1/responses');
  assert.equal(record.status, 404);
});

test('a key sent with a request never reaches the log', () => {
  assert.ok(logLines(log).some((line) => line.authorization === true));
  assert.equal(readFileSync(log, 'utf8').includes(KEY), false);
});
