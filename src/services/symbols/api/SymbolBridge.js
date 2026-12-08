'use strict';

const http = require('node:http');
const { randomBytes, timingSafeEqual } = require('node:crypto');

// Private local transport between the stdio MCP process and this particular extension host.
// It exposes only symbol resolution, never command execution or arbitrary MATLAB evaluation.
class SymbolBridge {
  constructor (resolveSymbol) { this.resolveSymbol = resolveSymbol; }

  start () {
    if (this.disposed) return Promise.reject(new Error('Bridge is disposed'));
    if (this.starting) return this.starting;
    const secret = randomBytes(32).toString('hex');
    const expected = Buffer.from('Bearer ' + secret);
    this.server = http.createServer(async (req, res) => {
      const send = (status, value) => {
        if (!res.destroyed) res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
      };
      const authorization = Buffer.from(req.headers.authorization ?? '');
      if (req.headers.origin || authorization.length !== expected.length || !timingSafeEqual(authorization, expected)) {
        send(403, { error: 'Forbidden' }); return;
      }
      if (req.method !== 'POST' || req.url !== '/resolve') { send(404, { error: 'Not found' }); return; }
      if (this.busy) { send(429, { error: 'Resolver busy; retry later' }); return; }
      let size = 0;
      const chunks = [];
      try {
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 16384) { send(413, { error: 'Request too large' }); return; }
          chunks.push(chunk);
        }
        let input;
        try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { send(400, { error: 'Invalid JSON' }); return; }
        // Check after reading too: two clients may finish sending at the same time.
        if (this.busy) { send(429, { error: 'Resolver busy; retry later' }); return; }
        this.busy = true;
        const cancellation = new AbortController();
        const cancel = () => cancellation.abort();
        res.once('close', cancel);
        const token = {
          get isCancellationRequested () { return cancellation.signal.aborted; },
          onCancellationRequested (listener) {
            const notify = () => listener();
            cancellation.signal.addEventListener('abort', notify, { once: true });
            return { dispose: () => cancellation.signal.removeEventListener('abort', notify) };
          }
        };
        const timeout = setTimeout(() => res.destroy(), 30000);
        try { send(200, await this.resolveSymbol(input, token)); }
        finally {
          clearTimeout(timeout);
          res.off('close', cancel);
          this.busy = false;
        }
      } catch { send(500, { error: 'Symbol resolution failed' }); }
    });
    this.server.requestTimeout = 10000;
    this.server.headersTimeout = 10000;
    const server = this.server;
    this.starting = new Promise((resolve, reject) => {
      server.once('error', reject);
      server.once('close', () => reject(new Error('Bridge stopped')));
      server.listen(0, '127.0.0.1', () => {
        if (this.server !== server) { server.close(); reject(new Error('Bridge stopped')); return; }
        resolve({ endpoint: `http://127.0.0.1:${server.address().port}/resolve`, token: secret });
      });
    }).catch(error => { if (this.server === server) this.starting = undefined; throw error; });
    return this.starting;
  }

  stop () {
    this.server?.close();
    this.server?.closeAllConnections?.();
    this.server = undefined;
    this.starting = undefined;
  }

  dispose () { this.disposed = true; this.stop(); }
}

module.exports = { SymbolBridge };
