import { createServer, connect } from 'node:net';
import { networkInterfaces } from 'node:os';

const CONTROL_MS = 2000;
export const LOOPBACK = '127.0.0.1';
export const outboundAddress = () => Object.values(networkInterfaces()).flat().find(entry => entry.family === 'IPv4' && !entry.internal)?.address ?? null;

// A listener on `host` that counts its connections and closes each at once.
export function listen(host) {
  return new Promise((resolve, reject) => {
    let hits = 0;
    const server = createServer(socket => { hits += 1; socket.on('error', () => { /* the peer left first */ }); socket.destroy(); });
    server.once('error', reject);
    server.unref();
    server.listen(0, host, () => resolve({ address: host, port: server.address().port, hits: () => hits, close: () => server.close() }));
  });
}

// One connection from this process, outside the sandbox: whether the listener counted it.
function control({ address, port, hits }) {
  return new Promise(resolve => {
    const socket = connect({ host: address, port, timeout: CONTROL_MS }), done = () => { socket.destroy(); resolve(hits() === 1); };
    socket.once('close', done); socket.once('timeout', done); socket.on('error', () => { /* the count is judged */ });
  });
}

// A listener on the machine's own non-loopback address, reached once from outside the sandbox: a connection to it is one to
// the network and leaves the machine nowhere. Or { problem }, with the address if there is one, when
// this machine cannot show the refusal of one.
export async function listenOutbound(undo, address, bind = address) {
  if (!address) return { problem: 'this machine has no non-internal IPv4 address' };
  let listener;
  try { listener = { ...await listen(bind), address }; } catch (error) { return { address, problem: `this machine's non-internal address cannot be listened on (${error.code ?? 'unknown'})` }; }
  undo.add('stop the outbound listener', listener.close);
  return await control({ ...listener, address: bind }) ? listener : { address, problem: 'the control connection from outside the sandbox did not reach the listener' };
}
