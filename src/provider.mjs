import http from 'node:http';

/**
 * A tiny, simulated payment provider. It is NOT Stripe. It models three
 * behaviours that matter for retries:
 *   - an optional Idempotency-Key header that replays the first result
 *   - a lost response (the charge is recorded, then the socket is destroyed)
 *   - temporary 503 errors and permanent 402 declines
 * Its ledger is the source of truth for "how many times was Maya charged?".
 */
export function createProvider(port) {
  const freshState = () => ({
    charges: [],
    requests: [],
    byKey: new Map(),
    perOrder: new Map(),
    dropped: new Set(),
    mode: {
      honorKeys: true,
      dropFirstResponse: false,
      failFirstFor: {}, // { orderId: number of 503s to return first }
      decline: new Set(), // orderIds that get a 402
    },
  });

  let state = freshState();

  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/charges') {
      res.writeHead(404).end();
      return;
    }

    let raw = '';
    for await (const chunk of req) raw += chunk;
    const { orderId, amount } = JSON.parse(raw);

    const n = (state.perOrder.get(orderId) ?? 0) + 1;
    state.perOrder.set(orderId, n);
    state.requests.push({ at: Date.now(), orderId, n });

    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if (n <= (state.mode.failFirstFor[orderId] ?? 0)) {
      return send(503, { error: 'temporarily_unavailable' });
    }
    if (state.mode.decline.has(orderId)) {
      return send(402, { error: 'card_declined' });
    }

    const key = req.headers['idempotency-key'];
    if (state.mode.honorKeys && key && state.byKey.has(key)) {
      const saved = state.byKey.get(key);
      return send(saved.status, { ...saved.body, replayed: true });
    }

    const charge = {
      id: `ch_${state.charges.length + 1}`,
      orderId,
      amount,
      key: key ?? null,
      at: Date.now(),
    };
    state.charges.push(charge);
    if (state.mode.honorKeys && key) {
      state.byKey.set(key, { status: 200, body: charge });
    }

    if (state.mode.dropFirstResponse && !state.dropped.has(orderId)) {
      state.dropped.add(orderId);
      req.socket.destroy(); // the money moved, the answer never arrives
      return;
    }

    send(200, charge);
  });

  return {
    start: () => new Promise((resolve) => server.listen(port, '127.0.0.1', resolve)),
    stop: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
    reset: (mode = {}) => {
      state = freshState();
      Object.assign(state.mode, mode);
    },
    charges: () => state.charges,
    requests: () => state.requests,
    chargesFor: (orderId) => state.charges.filter((c) => c.orderId === orderId).length,
  };
}
