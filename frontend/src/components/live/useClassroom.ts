'use client';

/**
 * Classroom state shared with the AI teacher (topic "classroom").
 * Question policy (blueprint): no open mics — students raise a hand or type a
 * question; the teacher takes them at checkpoints and in the final Q&A and
 * unlocks ONE student's microphone at a time.
 * Protocol: see backend/live_agent/teacher_agent.py.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useDataChannel, useLocalParticipant } from '@livekit/components-react';
import { toast } from 'sonner';

export type ClassPhase = 'lecture' | 'checkpoint' | 'final_qa' | 'ended';
export type QueueItem = { id: string; identity: string; name: string; kind: 'hand' | 'question'; text: string };
export type Turn = { identity: string; name: string } | null;

type ClassMsg =
  | { type: 'phase'; phase: ClassPhase }
  | { type: 'queue'; items: QueueItem[] }
  | { type: 'turn'; identity: string; name: string; seconds?: number }
  | { type: 'turn_end'; identity: string }
  | { type: 'state'; phase: ClassPhase; queue: QueueItem[]; turn: Turn }
  | { type: 'notice'; text: string };

const enc = new TextEncoder();
const dec = new TextDecoder();

export function useClassroom() {
  const { localParticipant } = useLocalParticipant();
  const me = localParticipant.identity;
  const [phase, setPhase] = useState<ClassPhase>('lecture');
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [turn, setTurn] = useState<Turn>(null);
  const [turnEndsAt, setTurnEndsAt] = useState<number | null>(null);
  const micRetry = useRef<number | null>(null);

  const { send } = useDataChannel('classroom', (msg) => {
    let data: ClassMsg;
    try {
      data = JSON.parse(dec.decode(msg.payload));
    } catch {
      return;
    }
    switch (data.type) {
      case 'phase':
        setPhase(data.phase);
        if (data.phase === 'checkpoint') toast('Question time! Raise your hand to answer or ask.');
        if (data.phase === 'final_qa') toast('Final Q&A — ask anything about today’s lesson.');
        break;
      case 'queue':
        setQueue(data.items || []);
        break;
      case 'turn':
        setTurn({ identity: data.identity, name: data.name });
        setTurnEndsAt(data.identity === me ? Date.now() + (data.seconds ?? 20) * 1000 : null);
        break;
      case 'turn_end':
        setTurn((t) => (t && t.identity === data.identity ? null : t));
        setTurnEndsAt(null);
        break;
      case 'state':
        setPhase(data.phase);
        setQueue(data.queue || []);
        setTurn(data.turn || null);
        break;
      case 'notice':
        toast(data.text);
        break;
    }
  });

  const myTurn = !!turn && turn.identity === me;

  // Turn the mic on when the teacher gives me the turn, off when it ends.
  // The server unlocks the mic a moment after the "turn" message, so retry briefly.
  useEffect(() => {
    let cancelled = false;
    if (micRetry.current) window.clearTimeout(micRetry.current);
    if (myTurn) {
      toast.success('It’s your turn — speak now!');
      let attempts = 0;
      const tryEnable = async () => {
        if (cancelled) return;
        try {
          await localParticipant.setMicrophoneEnabled(true);
        } catch {
          if (++attempts < 8) micRetry.current = window.setTimeout(tryEnable, 400);
          else toast.error('Could not turn on your microphone. Check the browser permission.');
        }
      };
      tryEnable();
    } else if (localParticipant.isMicrophoneEnabled) {
      localParticipant.setMicrophoneEnabled(false).catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [myTurn, localParticipant]);

  const sendMsg = useCallback(
    (payload: object) => send(enc.encode(JSON.stringify(payload)), { reliable: true }),
    [send],
  );

  const handUp = queue.some((q) => q.identity === me && q.kind === 'hand');
  const toggleHand = useCallback(() => {
    sendMsg({ type: handUp ? 'lower_hand' : 'raise_hand' });
    if (!handUp) toast.success(phase === 'lecture' ? 'Hand raised. The teacher will call on you at the next pause.' : 'Hand raised!');
  }, [handUp, phase, sendMsg]);

  const askQuestion = useCallback(
    (text: string) => {
      const t = text.trim();
      if (!t) return false;
      sendMsg({ type: 'question', text: t.slice(0, 300) });
      toast.success(phase === 'lecture' ? 'Question sent. The teacher will answer it at the next pause.' : 'Question sent!');
      return true;
    },
    [phase, sendMsg],
  );

  return { phase, queue, turn, myTurn, turnEndsAt, handUp, toggleHand, askQuestion, me };
}
