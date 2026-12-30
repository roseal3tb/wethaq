/**
 * useOperation (P0-19): one form's write. Keeps the Idempotency-Key (FDP-09), sends, follows a 202 through the
 * portal's event stream (with a slow poll as a fallback) and exposes what the OperationStatusCard shows.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { NetworkError, PortalApiError, call, portalApi, type PortalEvent } from './api';
import { OPEN_STATES, afterLostReply, keyForRequest, newIdempotencyKey, nextKey, outcomeUnknown, type ApiErrorBody, type OperationView, type Portal, type SentRequest } from './operation';

export interface OperationRun {
  key: string;
  sending: boolean;
  operation: OperationView | null;
  error: { status: number; body?: ApiErrorBody } | null;
  /** Sends (or re-sends with the same key while the outcome is open). */
  submit: (path: string, body: unknown, method?: 'POST' | 'PUT') => Promise<void>;
  /** The inputs changed: the next submit is a new operation. */
  inputsChanged: () => void;
  /** After rejected, failed or voided: start a new operation with the same inputs (a new key). */
  startNew: () => void;
}

export function useOperation(portal: Portal, events: { subscribe(fn: (e: PortalEvent) => void): () => void }): OperationRun {
  const [key, setKey] = useState(newIdempotencyKey);
  const [sending, setSending] = useState(false);
  const [operation, setOperation] = useState<OperationView | null>(null);
  const [error, setError] = useState<OperationRun['error']>(null);
  const inFlight = useRef(false);
  const lastSent = useRef<SentRequest | null>(null);

  // Follow an open operation: events first, then a poll every 5 s in case the stream is down.
  const openId = operation && OPEN_STATES.includes(operation.state) ? operation.operationId : operation?.state === 'committed' && operation.projectionStatus !== 'applied' ? operation.operationId : null;
  useEffect(() => {
    if (!openId) return;
    const refresh = () => portalApi.operation(portal, openId).then(setOperation).catch(() => undefined);
    const stop = events.subscribe(e => { if (e.operationId === openId) void refresh(); });
    const timer = setInterval(refresh, 5000);
    return () => { stop(); clearInterval(timer); };
  }, [openId, portal, events]);

  useEffect(() => {
    if (operation && ['rejected', 'failed', 'voided'].includes(operation.state)) setKey(k => nextKey(k, 'outcome', operation.state, newIdempotencyKey));
  }, [operation]);

  const submit = useCallback(async (path: string, body: unknown, method: 'POST' | 'PUT' = 'POST') => {
    if (inFlight.current) return;                         // double click: the button is disabled, and this guards it too
    inFlight.current = true; setSending(true); setError(null);
    const request = `${method} ${path} ${JSON.stringify(body)}`;
    const sendKey = keyForRequest(key, lastSent.current, request, newIdempotencyKey);
    if (sendKey !== key) { setKey(sendKey); setOperation(null); }   // a different request: the old result is not its result
    lastSent.current = { key: sendKey, request };
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          const r = await call<OperationView & { operationId: string }>(portal, path, { method, body, idempotencyKey: sendKey });
          setOperation(r.body);
          return;
        } catch (err) {
          // The request may have arrived: try again with the same key, which can never create a second operation.
          if (err instanceof NetworkError && attempt < 2) { await new Promise(r => setTimeout(r, 1000 * (attempt + 1))); continue; }
          if (err instanceof PortalApiError && !outcomeUnknown(err.status, err.body)) {
            setError({ status: err.status, body: err.body });
            if (err.body?.operationId && err.body.state) setOperation({ operationId: err.body.operationId, state: err.body.state, rule: err.body.rule, result: err.body.details });
            return;
          }
          const r = await afterLostReply(() => portalApi.operationByKey(portal, sendKey));
          if ('operation' in r) setOperation(r.operation); else setError(r.error);
          return;
        }
      }
    } finally { inFlight.current = false; setSending(false); }
  }, [key, portal]);

  return {
    key, sending, operation, error, submit,
    inputsChanged: () => { setKey(newIdempotencyKey()); setOperation(null); setError(null); },
    startNew: () => { setKey(newIdempotencyKey()); setOperation(null); setError(null); }
  };
}
