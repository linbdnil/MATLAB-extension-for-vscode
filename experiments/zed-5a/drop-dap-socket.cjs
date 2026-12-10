'use strict';

const net = require('node:net');
const readline = require('node:readline');

const host = '127.0.0.1';
const port = 47152;
const upstreamPort = 47151;
let active;

const relay = net.createServer(client => {
    if (active) {
        client.destroy();
        return;
    }
    const upstream = net.connect(upstreamPort, host);
    const pair = { client, upstream };
    active = pair;

    // Forward bytes unchanged. The relay never reads or records DAP payloads.
    client.pipe(upstream);
    upstream.pipe(client);
    for (const socket of [client, upstream]) {
        socket.on('error', error => {
            if (!pair.dropping) console.error(`Socket error: ${error.code ?? 'unknown'}`);
            socket.destroy();
        });
        socket.once('close', () => {
            if (!pair.dropping) {
                client.destroy();
                upstream.destroy();
            }
            pair.closed = (pair.closed ?? 0) + 1;
            if (pair.closed === 2 && active === pair) {
                active = undefined;
                console.log(`${new Date().toISOString()} ${pair.dropping ? 'DAP sockets reset' : 'DAP sockets closed'}. Ready for Attach.`);
            }
        });
    }
});

relay.once('error', error => {
    console.error(`Cannot start D1 relay: ${error.code ?? 'unknown'}`);
    process.exitCode = 1;
});
relay.listen(port, host, () => {
    console.log(`D1 relay listening on ${host}:${port} → ${host}:${upstreamPort}. Type drop at the breakpoint.`);
    const input = readline.createInterface({ input: process.stdin });
    input.on('line', line => {
        if (line.trim() !== 'drop') return;
        const pair = active;
        if (!pair || pair.dropping || pair.client.destroyed || pair.upstream.destroyed || pair.upstream.connecting) {
            console.error('Wait for an active DAP connection before typing drop.');
            return;
        }
        pair.dropping = true;
        pair.upstream.resetAndDestroy();
        pair.client.resetAndDestroy();
    });
    input.once('close', () => {
        active?.client.destroy();
        active?.upstream.destroy();
        relay.close();
    });
});
