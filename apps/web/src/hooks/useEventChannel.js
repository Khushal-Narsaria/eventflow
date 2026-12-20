import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { useQueryClient } from '@tanstack/react-query';
import { SOCKET_EVENTS } from '@eventflow/shared';
import { API_URL, getAccessToken, refreshSession } from '../api/client.js';

/**
 * Authenticated live channel for one event. The server authorizes every subscription.
 * On (re)connect we re-subscribe and invalidate the REST queries so missed messages are
 * covered by a fresh snapshot.
 */
export function useEventChannel(eventId, { onCheckin, onOccupancy, invalidate = [] } = {}) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState('connecting');
  const invalidateKey = JSON.stringify(invalidate);
  // Latest callbacks without reconnecting the socket.
  const onCheckinRef = useRef(onCheckin);
  const onOccupancyRef = useRef(onOccupancy);
  onCheckinRef.current = onCheckin;
  onOccupancyRef.current = onOccupancy;

  useEffect(() => {
    if (!eventId) return undefined;
    const socket = io(API_URL, {
      auth: (cb) => cb({ token: getAccessToken() }),
      transports: ['websocket'],
      reconnectionDelayMax: 10_000,
    });
    const keys = JSON.parse(invalidateKey);

    socket.on('connect', () => {
      socket.emit(SOCKET_EVENTS.SUBSCRIBE, { event_id: eventId }, (ack) => {
        setStatus(ack?.ok ? 'live' : 'denied');
        keys.forEach((k) => queryClient.invalidateQueries({ queryKey: k }));
      });
    });
    socket.on('disconnect', () => setStatus('reconnecting'));
    socket.on('connect_error', async (err) => {
      setStatus('reconnecting');
      if (err.message === 'UNAUTHENTICATED') {
        try {
          await refreshSession(); // new access token is picked up by the auth callback
        } catch {
          setStatus('offline');
          socket.disconnect();
        }
      }
    });
    socket.on(SOCKET_EVENTS.CHECKIN, (msg) => onCheckinRef.current?.(msg));
    socket.on(SOCKET_EVENTS.OCCUPANCY, (msg) => onOccupancyRef.current?.(msg));
    return () => {
      socket.emit(SOCKET_EVENTS.UNSUBSCRIBE, { event_id: eventId });
      socket.disconnect();
    };
  }, [eventId, invalidateKey, queryClient]);

  return status;
}
