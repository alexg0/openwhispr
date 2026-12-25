// A stand-in for an OpenAI-compatible provider, for simulator validation: a dictation profile
// whose Custom endpoint points here gets a fixed transcript and reply, and every request it sends
// is written to a JSON Lines log. Nothing leaves the Mac, and no key is needed or recorded.

import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';

export const STAND_IN_MODEL = 'stand-in';

function parseContentType(header = '') {
  const [type, ...parameters] = header.split(';').map((part) => part.trim());
  const boundary = parameters
    .map((parameter) => parameter.match(/^boundary="?([^"]+)"?$/i)?.[1])
    .find(Boolean);
  return { type: type.toLowerCase(), boundary };
}

function dispositionValue(disposition, name) {
  return disposition.match(new RegExp(`;\\s*${name}="([^"]*)"`, 'i'))?.[1];
}

/** Splits a multipart/form-data body into its fields and files. */
export function parseMultipart(body, boundary) {
  const fields = {};
  const files = [];
  const delimiter = Buffer.from(`--${boundary}`);
  let start = body.indexOf(delimiter);
  while (start !== -1) {
    const partStart = start + delimiter.length;
    if (body.subarray(partStart, partStart + 2).toString() === '--') {
      break;
    }
    const next = body.indexOf(delimiter, partStart);
    if (next === -1) {
      break;
    }
    // Each part sits between the CRLF after one delimiter and the CRLF before the next.
    const part = body.subarray(partStart + 2, next - 2);
    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd !== -1) {
      const headers = Object.fromEntries(
        part
          .subarray(0, headerEnd)
          .toString('utf8')
          .split('\r\n')
          .map((line) => {
            const colon = line.indexOf(':');
            return [line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()];
          }),
      );
      const disposition = headers['content-disposition'] ?? '';
      const name = dispositionValue(disposition, 'name');
      const fileName = dispositionValue(disposition, 'filename');
      const content = part.subarray(headerEnd + 4);
      if (fileName !== undefined) {
        files.push({ field: name, name: fileName, type: headers['content-type'], content });
      } else if (name !== undefined) {
        const value = content.toString('utf8');
        fields[name] = name in fields ? [fields[name]].flat().concat(value) : value;
      }
    }
    start = next;
  }
  return { fields, files };
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

function describeBody(body, contentType, audioDir, sequence) {
  const { type, boundary } = parseContentType(contentType);
  if (type === 'multipart/form-data' && boundary) {
    const { fields, files } = parseMultipart(body, boundary);
    return {
      fields,
      files: files.map((file, index) => {
        const described = {
          field: file.field,
          name: file.name,
          type: file.type,
          bytes: file.content.length,
          sha256: createHash('sha256').update(file.content).digest('hex'),
        };
        if (audioDir) {
          const saved = join(audioDir, `${sequence}-${index}-${file.name.replace(/[/\\]/g, '_')}`);
          writeFileSync(saved, file.content);
          described.saved = saved;
        }
        return described;
      }),
    };
  }
  if (type === 'application/json') {
    try {
      return { json: JSON.parse(body.toString('utf8')) };
    } catch {
      return { bytes: body.length, invalidJson: true };
    }
  }
  return body.length > 0 ? { bytes: body.length } : {};
}

/**
 * Starts the stand-in on `host`:`port` (0 picks a free port) and resolves once it listens.
 * `transcript` answers every transcription and `reply` every chat request (the transcript when
 * unset). Each request appends one line to `log`; with `audioDir`, uploaded files are kept there.
 */
export function startStandInProvider({
  host = '127.0.0.1',
  port = 0,
  transcript,
  reply: chatReply = transcript,
  log,
  audioDir,
}) {
  mkdirSync(dirname(log), { recursive: true });
  if (audioDir) {
    mkdirSync(audioDir, { recursive: true });
  }
  const answer = (method, path, record) => {
    if (method === 'GET' && path.endsWith('/models')) {
      return [
        200,
        { object: 'list', data: [{ id: STAND_IN_MODEL, object: 'model', owned_by: 'stand-in' }] },
      ];
    }
    if (method === 'POST' && path.endsWith('/audio/transcriptions')) {
      return [200, { text: transcript }];
    }
    if (method === 'POST' && path.endsWith('/chat/completions')) {
      return [
        200,
        {
          id: `chatcmpl-stand-in-${record.sequence}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: record.json?.model ?? STAND_IN_MODEL,
          choices: [
            { index: 0, message: { role: 'assistant', content: chatReply }, finish_reason: 'stop' },
          ],
        },
      ];
    }
    return [404, { error: { message: `The stand-in has no ${method} ${path}.` } }];
  };
  let sequence = 0;
  const server = createServer(async (request, response) => {
    sequence += 1;
    const path = new URL(request.url, 'http://stand-in').pathname;
    const record = {
      sequence,
      receivedAt: new Date().toISOString(),
      method: request.method,
      path,
      contentType: parseContentType(request.headers['content-type']).type || undefined,
      // Only whether a key came, never the key.
      authorization: request.headers.authorization !== undefined,
    };
    let status;
    let payload;
    try {
      const body = await readBody(request);
      Object.assign(
        record,
        describeBody(body, request.headers['content-type'], audioDir, sequence),
      );
      [status, payload] = answer(request.method, path, record);
    } catch (error) {
      record.error = error.message;
      [status, payload] = [500, { error: { message: 'The stand-in failed to read the request.' } }];
    }
    record.status = status;
    // Logged before the answer goes out, so the line is there once the client has its response.
    appendFileSync(log, `${JSON.stringify(record)}\n`);
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(payload));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      const { port: bound } = server.address();
      resolve({
        server,
        baseUrl: `http://${host}:${bound}/v1`,
        close: () =>
          new Promise((done) => {
            server.close(done);
            // Clients keep connections open between requests, which close() alone waits out.
            server.closeAllConnections();
          }),
      });
    });
  });
}
