'use client';

/**
 * Student panel — Live AI Classroom
 *
 * Joins the LiveKit room for a live session:
 *   1. POST /live-sessions/{id}/join  → { room_url (LiveKit wss URL), token, provider }
 *   2. <LiveKitRoom> connects with that token.
 *
 * Layout: big teacher stage (AI teacher avatar / host video) with the
 * whiteboard area beside it, a class list, and a control bar (mic, camera,
 * raise hand, leave). Students join with mic + camera OFF.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import {
  LiveKitRoom,
  RoomAudioRenderer,
  StartAudio,
  TrackToggle,
  VideoTrack,
  useConnectionState,
  useLocalParticipant,
  useParticipants,
  useTracks,
  useDataChannel,
  useRoomContext,
  isTrackReference,
} from '@livekit/components-react';
import type { TrackReferenceOrPlaceholder } from '@livekit/components-react';
import { ConnectionState, Track, type Participant } from 'livekit-client';
import {
  ArrowLeftIcon,
  HandIcon,
  Loader2Icon,
  PenLineIcon,
  PhoneOffIcon,
  UsersIcon,
  WifiOffIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import { learningApi } from '@/utils/learningApi';
import { useClasses } from '@/contexts/ClassesContext';

type JoinInfo = { room_url: string; token: string; is_host: boolean; provider?: string };

function roleOf(p: Participant): 'teacher' | 'student' {
  if ((p as Participant & { isAgent?: boolean }).isAgent) return 'teacher';
  if (p.identity.startsWith('host-') || p.identity.startsWith('agent-') || p.identity.startsWith('avatar-')) return 'teacher';
  try {
    if (p.metadata && JSON.parse(p.metadata).role === 'host') return 'teacher';
  } catch {}
  return 'student';
}

export default function LiveClassroomPage() {
  const params = useParams<{ sessionId: string }>();
  const sessionId = params?.sessionId;
  const router = useRouter();
  const { classes } = useClasses();
  const cls = classes.find((c) => c.id === sessionId);

  const [join, setJoin] = useState<JoinInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    learningApi
      .joinLiveSession(sessionId)
      .then((data: JoinInfo) => {
        if (cancelled) return;
        if (data.provider && data.provider !== 'livekit') {
          setError('This class is not set up for the live classroom yet.');
          return;
        }
        if (!data.room_url || !data.token) {
          setError('Could not get a classroom pass. Please try again.');
          return;
        }
        setJoin(data);
      })
      .catch(() => !cancelled && setError('You can’t join this class right now. It may have ended or you may not be enrolled.'));
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  const leave = useCallback(() => router.push('/dashboard/live'), [router]);

  if (error) {
    return (
      <FullScreenMessage
        title="Can’t open the classroom"
        body={error}
        action={<Link href="/dashboard/live" className="rounded-2xl bg-white px-5 py-3 font-extrabold text-ink">Back to live classes</Link>}
      />
    );
  }

  if (!join) {
    return <FullScreenMessage title="Opening your classroom…" body="Getting your seat ready." spinner />;
  }

  return (
    <LiveKitRoom
      serverUrl={join.room_url}
      token={join.token}
      connect
      audio={false}
      video={false}
      onDisconnected={leave}
      onError={(e) => toast.error(e.message || 'Classroom connection problem')}
      className="h-dvh w-full bg-[#0F1117] text-white"
    >
      <Classroom title={cls?.title ?? 'Live class'} teacherName={cls?.teacher} />
      <RoomAudioRenderer />
    </LiveKitRoom>
  );
}

/* ----------------------------------------------------------------------- */

function Classroom({ title, teacherName }: { title: string; teacherName?: string }) {
  const connection = useConnectionState();
  const participants = useParticipants();
  const { localParticipant } = useLocalParticipant();
  const [showPeople, setShowPeople] = useState(false);
  const [handUp, setHandUp] = useState(false);

  const cameraTracks = useTracks([{ source: Track.Source.Camera, withPlaceholder: true }], { onlySubscribed: false });

  const teacherTrack = useMemo<TrackReferenceOrPlaceholder | undefined>(
    () => cameraTracks.find((t) => roleOf(t.participant) === 'teacher' && isTrackReference(t)) ??
      cameraTracks.find((t) => roleOf(t.participant) === 'teacher'),
    [cameraTracks],
  );
  const myTrack = cameraTracks.find((t) => t.participant.identity === localParticipant.identity);

  const students = participants.filter((p) => roleOf(p) === 'student');
  const teacherPresent = participants.some((p) => roleOf(p) === 'teacher');

  const { send } = useDataChannel('classroom', (msg) => {
    try {
      const data = JSON.parse(new TextDecoder().decode(msg.payload));
      if (data.type === 'notice' && typeof data.text === 'string') toast(data.text);
    } catch {}
  });

  const toggleHand = () => {
    const next = !handUp;
    setHandUp(next);
    send(new TextEncoder().encode(JSON.stringify({ type: next ? 'raise_hand' : 'lower_hand', name: localParticipant.name })), {
      reliable: true,
    });
    if (next) toast.success('Your hand is up. The teacher will come to you.');
  };

  return (
    <div className="flex h-full flex-col">
      {/* Top bar */}
      <header className="flex items-center gap-3 border-b border-white/10 px-4 py-3 sm:px-6">
        <Link href="/dashboard/live" aria-label="Back to live classes" className="grid h-10 w-10 place-items-center rounded-xl bg-white/5 hover:bg-white/10">
          <ArrowLeftIcon className="h-5 w-5" />
        </Link>
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-extrabold sm:text-lg">{title}</p>
          <p className="text-xs text-white/60">{teacherName ? `with ${teacherName}` : 'Live classroom'}</p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-red-500 px-3 py-1 text-xs font-extrabold">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" /> LIVE
        </span>
        <button
          type="button"
          onClick={() => setShowPeople((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-white/5 px-3 py-2 text-sm font-bold hover:bg-white/10 lg:hidden"
          aria-pressed={showPeople}
        >
          <UsersIcon className="h-4 w-4" /> {participants.length}
        </button>
      </header>

      {connection === ConnectionState.Reconnecting && (
        <div className="flex items-center justify-center gap-2 bg-amber-500/90 px-4 py-2 text-sm font-bold text-black">
          <WifiOffIcon className="h-4 w-4" /> Connection lost — reconnecting…
        </div>
      )}

      {/* Main area */}
      <div className="flex min-h-0 flex-1 gap-4 p-3 sm:p-4">
        <main className="flex min-w-0 flex-1 flex-col gap-4 lg:flex-row">
          {/* Whiteboard (driven by the AI teacher in the next phase) */}
          <section aria-label="Whiteboard" className="relative order-2 min-h-[220px] flex-1 overflow-hidden rounded-3xl bg-[#FBFAF6] text-ink lg:order-1">
            <div className="absolute inset-0 opacity-[0.35] [background-image:linear-gradient(#e7e3d6_1px,transparent_1px)] [background-size:100%_36px]" />
            <div className="relative grid h-full place-items-center p-6 text-center">
              <div>
                <PenLineIcon className="mx-auto h-8 w-8 text-ink-muted" />
                <p className="mt-3 text-lg font-black">Whiteboard</p>
                <p className="mt-1 text-sm text-ink-soft">Your teacher will write and draw here during the lesson.</p>
              </div>
            </div>
          </section>

          {/* Teacher stage */}
          <section aria-label="Teacher" className="relative order-1 aspect-video w-full overflow-hidden rounded-3xl bg-black lg:order-2 lg:aspect-auto lg:w-[38%] lg:max-w-[520px]">
            {teacherTrack && isTrackReference(teacherTrack) ? (
              <VideoTrack trackRef={teacherTrack} className="h-full w-full object-cover" />
            ) : (
              <div className="grid h-full place-items-center p-6 text-center">
                <div>
                  <Loader2Icon className="mx-auto h-8 w-8 animate-spin text-white/50" />
                  <p className="mt-3 font-extrabold">{teacherPresent ? 'Teacher’s camera is starting…' : 'Waiting for the teacher to join…'}</p>
                  <p className="mt-1 text-sm text-white/60">Stay here — the class will start automatically.</p>
                </div>
              </div>
            )}
            <span className="absolute bottom-3 left-3 rounded-lg bg-black/60 px-2.5 py-1 text-xs font-bold">{teacherName ?? 'Teacher'}</span>

            {/* Student self-view */}
            {myTrack && isTrackReference(myTrack) && !myTrack.publication.isMuted && (
              <div className="absolute right-3 top-3 aspect-video w-28 overflow-hidden rounded-xl border-2 border-white/20 bg-black sm:w-36">
                <VideoTrack trackRef={myTrack} className="h-full w-full -scale-x-100 object-cover" />
              </div>
            )}
          </section>
        </main>

        {/* Class list */}
        <aside
          className={`${showPeople ? 'fixed inset-x-3 bottom-24 top-20 z-20 block' : 'hidden'} w-auto overflow-y-auto rounded-3xl bg-[#171A22] p-4 lg:static lg:block lg:w-64`}
          aria-label="People in class"
        >
          <p className="mb-3 text-sm font-extrabold text-white/70">In class · {participants.length}</p>
          <ul className="space-y-1.5">
            {participants
              .slice()
              .sort((a, b) => Number(roleOf(b) === 'teacher') - Number(roleOf(a) === 'teacher'))
              .map((p) => (
                <li key={p.identity} className="flex items-center gap-2.5 rounded-xl px-2 py-1.5">
                  <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-full text-xs font-black ${roleOf(p) === 'teacher' ? 'bg-brand-500' : 'bg-white/10'}`}>
                    {(p.name || '?').slice(0, 1).toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm font-bold">
                    {p.name || 'Student'}
                    {p.identity === localParticipant.identity && <span className="text-white/50"> (you)</span>}
                  </span>
                  {roleOf(p) === 'teacher' && <span className="text-[10px] font-extrabold uppercase text-brand-100">Teacher</span>}
                  {p.isSpeaking && <span className="h-2 w-2 rounded-full bg-emerald-400" aria-label="speaking" />}
                </li>
              ))}
          </ul>
          {students.length === 0 && <p className="text-sm text-white/50">You’re the first one here.</p>}
        </aside>
      </div>

      {/* Controls */}
      <footer className="flex items-center justify-center gap-2 border-t border-white/10 px-4 py-3 sm:gap-3">
        <TrackToggle source={Track.Source.Microphone} className="lk-ctrl" showIcon>
          <span className="hidden sm:inline">Mic</span>
        </TrackToggle>
        <TrackToggle source={Track.Source.Camera} className="lk-ctrl" showIcon>
          <span className="hidden sm:inline">Camera</span>
        </TrackToggle>
        <button type="button" onClick={toggleHand} aria-pressed={handUp} className={`lk-ctrl ${handUp ? '!bg-amber-400 !text-black' : ''}`}>
          <HandIcon className="h-5 w-5" /> <span className="hidden sm:inline">{handUp ? 'Lower hand' : 'Raise hand'}</span>
        </button>
        <StartAudio label="Tap to hear the teacher" className="lk-ctrl !bg-brand-500" />
        <LeaveButton />
      </footer>

      <style>{`
        .lk-ctrl{display:inline-flex;align-items:center;gap:.5rem;height:3rem;padding:0 1rem;border-radius:1rem;
          background:rgba(255,255,255,.08);color:#fff;font-weight:800;font-size:.875rem;transition:background-color .15s}
        .lk-ctrl:hover{background:rgba(255,255,255,.14)}
        .lk-ctrl[data-lk-enabled="false"]{background:rgba(229,72,77,.18);color:#ff9a9d}
        .lk-ctrl svg{width:1.25rem;height:1.25rem}
      `}</style>
    </div>
  );
}

function LeaveButton() {
  const router = useRouter();
  const room = useRoomContext();
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await room.disconnect();
        } catch {}
        router.push('/dashboard/live');
      }}
      className="lk-ctrl !bg-red-500 hover:!bg-red-600"
    >
      <PhoneOffIcon className="h-5 w-5" /> <span className="hidden sm:inline">Leave</span>
    </button>
  );
}

function FullScreenMessage({ title, body, action, spinner }: { title: string; body: string; action?: React.ReactNode; spinner?: boolean }) {
  return (
    <div className="grid h-dvh place-items-center bg-[#0F1117] p-6 text-center text-white">
      <div className="max-w-sm">
        {spinner && <Loader2Icon className="mx-auto mb-4 h-8 w-8 animate-spin text-white/60" />}
        <h1 className="text-2xl font-black">{title}</h1>
        <p className="mt-2 text-white/70">{body}</p>
        {action && <div className="mt-6">{action}</div>}
      </div>
    </div>
  );
}
