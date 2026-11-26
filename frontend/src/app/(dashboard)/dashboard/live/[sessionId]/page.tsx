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
  useRoomContext,
  isTrackReference,
} from '@livekit/components-react';
import type { TrackReference, TrackReferenceOrPlaceholder } from '@livekit/components-react';
import { ConnectionState, Track, type Participant } from 'livekit-client';
import {
  ArrowLeftIcon,
  HandIcon,
  LockIcon,
  MaximizeIcon,
  MinimizeIcon,
  MessageSquareTextIcon,
  MicIcon,
  SendIcon,
  Loader2Icon,
  PhoneOffIcon,
  UsersIcon,
  WifiOffIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import { learningApi } from '@/utils/learningApi';
import { useClasses } from '@/contexts/ClassesContext';
import Whiteboard from '@/components/live/Whiteboard';
import TeacherCutout from '@/components/live/TeacherCutout';
import { useClassroom, type ClassPhase } from '@/components/live/useClassroom';

type JoinInfo = { room_url: string; token: string; is_host: boolean; provider?: string };

/** The HeyGen avatar joins as its own participant and publishes "on behalf of" the AI teacher agent. */
const ON_BEHALF = 'lk.publish_on_behalf';
const avatarOwner = (p: Participant): string | undefined => p.attributes?.[ON_BEHALF] || undefined;

function roleOf(p: Participant): 'teacher' | 'student' {
  if (avatarOwner(p)) return 'teacher';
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
      .catch((e: unknown) => {
        if (cancelled) return;
        const reason = e instanceof Error ? e.message : String(e);
        console.error('live_join_failed', reason);
        setError(`You can’t join this class right now. It may have ended or you may not be enrolled. (Reason: ${reason})`);
      });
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
      className="h-dvh w-full bg-[#e8dcc4]"
    >
      <Classroom title={cls?.title ?? 'Live class'} teacherName={cls?.teacher} />
      <RoomAudioRenderer />
    </LiveKitRoom>
  );
}

/* ----------------------------------------------------------------------- */

function Classroom({ title, teacherName }: { title: string; teacherName?: string }) {
  const connection = useConnectionState();
  const allParticipants = useParticipants();
  // Teacher = AI agent (brain + whiteboard) + optional avatar (face + voice). Show them as ONE person.
  const hiddenAgents = new Set(allParticipants.map(avatarOwner).filter(Boolean) as string[]);
  const participants = allParticipants.filter((p) => !hiddenAgents.has(p.identity));
  const { localParticipant } = useLocalParticipant();
  const [showPeople, setShowPeople] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const { phase, queue, turn, myTurn, turnEndsAt, handUp, toggleHand, askQuestion } = useClassroom();

  const cameraTracks = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: true },
      { source: Track.Source.Unknown, withPlaceholder: false },
    ],
    { onlySubscribed: false },
  );

  const teacherTrack = useMemo<TrackReferenceOrPlaceholder | undefined>(
    () => cameraTracks.find((t) => roleOf(t.participant) === 'teacher' && isTrackReference(t) && t.publication.kind === Track.Kind.Video) ??
      cameraTracks.find((t) => roleOf(t.participant) === 'teacher'),
    [cameraTracks],
  );
  // every student whose camera is on (me first)
  const studentCams = cameraTracks
    .filter((t): t is TrackReference =>
      isTrackReference(t) && t.source === Track.Source.Camera && roleOf(t.participant) === 'student' && !t.publication.isMuted)
    .sort((a, b) => Number(b.participant.identity === localParticipant.identity) - Number(a.participant.identity === localParticipant.identity));
  const camByIdentity = new Map(studentCams.map((t) => [t.participant.identity, t] as const));

  const students = participants.filter((p) => roleOf(p) === 'student');
  const teacher = participants.find((p) => !!avatarOwner(p)) ?? participants.find((p) => roleOf(p) === 'teacher');

  const handsUp = new Set(queue.filter((q) => q.kind === 'hand').map((q) => q.identity));
  const myQuestions = queue.filter((q) => q.kind === 'question' && q.identity === localParticipant.identity);

  const submitQuestion = (e: React.FormEvent) => {
    e.preventDefault();
    if (askQuestion(draft)) {
      setDraft('');
      setAskOpen(false);
    }
  };

  const teacherVideo = teacherTrack && isTrackReference(teacherTrack) && teacherTrack.publication.kind === Track.Kind.Video ? teacherTrack : null;
  const handsCount = handsUp.size;

  return (
    <div className="classroom flex h-full flex-col text-[#2b2118]">
      {/* One slim top bar: title on the left, what's happening in the middle, controls on the right */}
      <header className="flex items-center gap-2 px-3 py-1.5 sm:gap-3 sm:px-5">
        <Link href="/dashboard/live" aria-label="Back to live classes" className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-black/5 hover:bg-black/10">
          <ArrowLeftIcon className="h-4 w-4" />
        </Link>
        <div className="min-w-0 shrink">
          <p className="truncate text-sm font-extrabold leading-tight sm:text-base">{title}</p>
          <p className="truncate text-[11px] font-semibold leading-tight text-[#2b2118]/60">{teacher?.name ? `with ${teacher.name}` : teacherName ? `with ${teacherName}` : 'Live classroom'}</p>
        </div>
        <div className="flex min-w-0 flex-1 justify-center">
          <PhasePill phase={phase} turnName={turn?.name} myTurn={myTurn} turnEndsAt={turnEndsAt} />
        </div>
        <FullscreenButton />
        <span className="hidden shrink-0 items-center gap-1.5 rounded-full bg-red-500 px-2.5 py-1 text-[11px] font-extrabold text-white sm:inline-flex">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" /> LIVE
        </span>
        <button
          type="button"
          onClick={() => setShowPeople((v) => !v)}
          className="relative inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-black/5 px-2.5 py-1.5 text-sm font-bold hover:bg-black/10"
          aria-pressed={showPeople}
          aria-label="People in class"
        >
          <UsersIcon className="h-4 w-4" /> {participants.length}
          {handsCount > 0 && (
            <span className="absolute -right-1.5 -top-1.5 inline-flex h-5 min-w-5 items-center justify-center gap-0.5 rounded-full bg-amber-400 px-1 text-[10px] font-black text-black">
              <HandIcon className="h-3 w-3" />{handsCount}
            </span>
          )}
        </button>
      </header>

      {connection === ConnectionState.Reconnecting && (
        <div className="flex items-center justify-center gap-2 bg-amber-500/90 px-4 py-2 text-sm font-bold text-black">
          <WifiOffIcon className="h-4 w-4" /> Connection lost — reconnecting…
        </div>
      )}


      {/* Main area: classroom scene on the left, classmates column on the right (like Zoom / Meet) */}
      <div className="flex min-h-0 flex-1 gap-3 px-2 pb-4 pt-1 sm:px-4 sm:pb-5 sm:pt-1.5">
      <main className="relative min-h-0 min-w-0 flex-1">
        <div className="relative h-full">
          <section aria-label="Chalkboard" className="absolute inset-0">
            <Whiteboard reserveRight={teacherVideo || teacher ? 'min(36%, 500px)' : '0%'} />
          </section>

          {/* Teacher */}
          <section aria-label="Teacher" className="pointer-events-none absolute -bottom-5 right-[0.5%] z-10 flex h-[96%] w-[min(46%,640px)] flex-col items-center justify-end sm:-bottom-7">
            {teacherVideo ? (
              <TeacherCutout trackRef={teacherVideo} className="h-full w-full origin-bottom scale-[1.35]" />
            ) : teacher ? (
              <div className="mb-10 grid place-items-center text-center">
                <div className="relative grid h-28 w-28 place-items-center sm:h-36 sm:w-36">
                  {teacher.isSpeaking && <span className="absolute inset-0 animate-ping rounded-full bg-amber-300/40" />}
                  <span className="relative grid h-full w-full place-items-center rounded-full border-4 border-white/80 bg-[#3b5a8a] text-4xl font-black text-white shadow-xl">
                    {(teacher.name || teacherName || 'T').replace(/^Ms\.?\s*/i, '').slice(0, 1).toUpperCase()}
                  </span>
                </div>
              </div>
            ) : (
              <div className="mb-10 grid place-items-center rounded-2xl bg-black/35 px-5 py-4 text-center text-white backdrop-blur">
                <Loader2Icon className="mx-auto h-7 w-7 animate-spin text-white/70" />
                <p className="mt-2 text-sm font-extrabold">Waiting for the teacher…</p>
                <p className="text-xs text-white/70">The class will start automatically.</p>
              </div>
            )}
            {(teacherVideo || teacher) && (
              <span className="absolute bottom-7 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-3 py-1 text-xs font-bold text-white backdrop-blur sm:bottom-9">
                {teacher?.name || teacherName || 'Teacher'}
              </span>
            )}
          </section>

        </div>
      </main>

      {/* Classmates column (desktop): every student — camera if on, otherwise their initial */}
      <aside aria-label="Classmates" className="hidden w-[190px] shrink-0 flex-col gap-2 overflow-y-auto pb-1 [scrollbar-width:thin] lg:flex xl:w-[230px]">
        <p className="px-1 text-[11px] font-extrabold uppercase tracking-wide text-[#2b2118]/60">Classmates · {students.length}</p>
        {students
          .slice()
          .sort((a, b) => Number(b.identity === localParticipant.identity) - Number(a.identity === localParticipant.identity))
          .map((p) => {
            const me = p.identity === localParticipant.identity;
            const cam = camByIdentity.get(p.identity);
            const first = (p.name || 'Student').split(' ')[0];
            return (
              <div
                key={p.identity}
                className={`relative aspect-video w-full shrink-0 overflow-hidden rounded-xl border-2 bg-[#3b2a1d] shadow-md ${
                  turn?.identity === p.identity ? 'border-emerald-400' : p.isSpeaking ? 'border-amber-300' : 'border-white/70'
                }`}
              >
                {cam ? (
                  <VideoTrack trackRef={cam} className={`h-full w-full object-cover ${me ? '-scale-x-100' : ''}`} />
                ) : (
                  <div className="grid h-full place-items-center">
                    <span className="grid h-11 w-11 place-items-center rounded-full bg-white/15 text-lg font-black text-white">
                      {first.slice(0, 1).toUpperCase()}
                    </span>
                  </div>
                )}
                <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/75 to-transparent px-2 pb-1 pt-3 text-[11px] font-bold text-white">
                  {me ? `${first} (you)` : first}
                </span>
                {handsUp.has(p.identity) && (
                  <span className="absolute right-1 top-1 grid h-6 w-6 place-items-center rounded-full bg-amber-400 text-black shadow"><HandIcon className="h-3.5 w-3.5" /></span>
                )}
                {turn?.identity === p.identity && (
                  <span className="absolute left-1 top-1 grid h-6 w-6 place-items-center rounded-full bg-emerald-500 text-white shadow"><MicIcon className="h-3.5 w-3.5" /></span>
                )}
              </div>
            );
          })}
      </aside>
      </div>

      {/* People drawer */}
      {showPeople && <button type="button" aria-label="Close" className="fixed inset-0 z-30 bg-black/30" onClick={() => setShowPeople(false)} />}
      <aside
        className={`fixed bottom-0 right-0 top-0 z-40 w-[min(320px,88vw)] overflow-y-auto bg-[#1b1510] p-5 text-white shadow-2xl transition-transform duration-200 ${showPeople ? 'translate-x-0' : 'translate-x-full'}`}
        aria-label="People in class"
        aria-hidden={!showPeople}
      >
        <div className="mb-4 flex items-center justify-between">
          <p className="text-sm font-extrabold text-white/80">In class · {participants.length}</p>
          <button type="button" onClick={() => setShowPeople(false)} className="rounded-lg px-2 py-1 text-sm font-bold text-white/60 hover:bg-white/10">Close</button>
        </div>
        <ul className="space-y-1.5">
          {participants
            .slice()
            .sort((a, b) => Number(roleOf(b) === 'teacher') - Number(roleOf(a) === 'teacher'))
            .map((p) => (
              <li key={p.identity} className="flex items-center gap-2.5 rounded-xl px-2 py-1.5">
                <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-full text-xs font-black ${roleOf(p) === 'teacher' ? 'bg-brand-500' : 'bg-white/10'}`}>
                  {(p.name || (roleOf(p) === 'teacher' ? 'T' : 'S')).replace(/^Ms\.?\s*/i, '').slice(0, 1).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm font-bold">
                  {p.name || (roleOf(p) === 'teacher' ? 'AI Teacher' : 'Student')}
                  {p.identity === localParticipant.identity && <span className="text-white/50"> (you)</span>}
                </span>
                {roleOf(p) === 'teacher' && <span className="text-[10px] font-extrabold uppercase text-brand-100">Teacher</span>}
                {handsUp.has(p.identity) && <HandIcon className="h-4 w-4 text-amber-300" aria-label="hand raised" />}
                {turn?.identity === p.identity && <MicIcon className="h-4 w-4 text-emerald-400" aria-label="has the turn" />}
                {p.isSpeaking && <span className="h-2 w-2 rounded-full bg-emerald-400" aria-label="speaking" />}
              </li>
            ))}
        </ul>
        {students.length === 0 && <p className="text-sm text-white/50">You’re the first one here.</p>}
        {myQuestions.length > 0 && (
          <div className="mt-5 border-t border-white/10 pt-4">
            <p className="mb-2 text-sm font-extrabold text-white/70">Your questions</p>
            <ul className="space-y-2">
              {myQuestions.map((q) => (
                <li key={q.id} className="rounded-xl bg-white/5 px-3 py-2 text-sm text-white/80">{q.text}</li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-white/50">The teacher will answer at the next pause.</p>
          </div>
        )}
      </aside>

      {/* Ask a question */}
      {askOpen && (
        <form onSubmit={submitQuestion} className="flex items-center gap-2 bg-[#2a1f16] px-4 py-3">
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={300}
            placeholder="Type your question for the teacher…"
            className="h-11 min-w-0 flex-1 rounded-xl border border-white/10 bg-white/5 px-4 text-sm text-white placeholder:text-white/40 focus:border-amber-300 focus:outline-none"
          />
          <button type="submit" className="lk-ctrl !h-11 !bg-brand-500" disabled={!draft.trim()}>
            <SendIcon className="h-4 w-4" /> <span className="hidden sm:inline">Send</span>
          </button>
        </form>
      )}

      {/* The student's desk: classmates' cameras on the left, controls on the right — no extra height */}
      <footer className="desk flex items-center gap-3 px-3 py-2 sm:px-5">
        <div aria-label="Classmates (mobile)" className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto [scrollbar-width:thin] lg:invisible">
          {studentCams.map((t) => {
            const me = t.participant.identity === localParticipant.identity;
            return (
              <div key={t.participant.identity} className="relative aspect-video h-11 shrink-0 overflow-hidden rounded-lg border-2 border-white/50 bg-black shadow sm:h-12">
                <VideoTrack trackRef={t} className={`h-full w-full object-cover ${me ? '-scale-x-100' : ''}`} />
                <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/75 to-transparent px-1 pt-2 text-[9px] font-bold leading-tight text-white">
                  {me ? 'You' : (t.participant.name || 'Student').split(' ')[0]}
                </span>
                {handsUp.has(t.participant.identity) && (
                  <span className="absolute right-0.5 top-0.5 grid h-4 w-4 place-items-center rounded-full bg-amber-400 text-black"><HandIcon className="h-2.5 w-2.5" /></span>
                )}
                {turn?.identity === t.participant.identity && (
                  <span className="absolute left-0.5 top-0.5 grid h-4 w-4 place-items-center rounded-full bg-emerald-500 text-white"><MicIcon className="h-2.5 w-2.5" /></span>
                )}
              </div>
            );
          })}
        </div>
        <div className="flex shrink-0 items-center gap-2 sm:gap-3">
        {myTurn ? (
          <TrackToggle source={Track.Source.Microphone} className="lk-ctrl !bg-emerald-500 !text-white" showIcon>
            <span className="hidden sm:inline">Your turn</span>
          </TrackToggle>
        ) : (
          <button type="button" disabled className="lk-ctrl cursor-not-allowed opacity-60" title="The teacher turns on your mic when it is your turn">
            <LockIcon className="h-5 w-5" /> <span className="hidden sm:inline">Mic locked</span>
          </button>
        )}
        <TrackToggle source={Track.Source.Camera} className="lk-ctrl" showIcon>
          <span className="hidden sm:inline">Camera</span>
        </TrackToggle>
        <button type="button" onClick={toggleHand} aria-pressed={handUp} className={`lk-ctrl ${handUp ? '!bg-amber-400 !text-black' : ''}`}>
          <HandIcon className="h-5 w-5" /> <span className="hidden sm:inline">{handUp ? 'Lower hand' : 'Raise hand'}</span>
        </button>
        <button type="button" onClick={() => setAskOpen((v) => !v)} aria-pressed={askOpen} className={`lk-ctrl ${askOpen ? '!bg-white/20' : ''}`}>
          <MessageSquareTextIcon className="h-5 w-5" /> <span className="hidden sm:inline">Ask</span>
        </button>
        <StartAudio label="Tap to hear the teacher" className="lk-ctrl !bg-brand-500" />
        <LeaveButton />
        </div>
        <div className="hidden min-w-0 flex-1 lg:block" aria-hidden="true" />
      </footer>

      <style>{`
        .classroom {
          background-color: #e8dcc4;
          background-image:
            radial-gradient(ellipse at 50% 0%, rgba(255,255,255,0.55), transparent 60%),
            linear-gradient(180deg, transparent 0 82%, rgba(110,80,50,0.18) 82% 83%, transparent 83%),
            repeating-linear-gradient(90deg, rgba(120,90,60,0.035) 0 1px, transparent 1px 90px);
        }
        .desk { background: linear-gradient(180deg, #6b4a2f, #4a321f); box-shadow: 0 -6px 18px rgba(0,0,0,0.25); }
        .lk-ctrl{display:inline-flex;align-items:center;gap:.5rem;height:2.6rem;padding:0 .9rem;border-radius:.85rem;
          background:rgba(255,255,255,.12);color:#fff;font-weight:800;font-size:.875rem;transition:background-color .15s}
        .lk-ctrl:hover{background:rgba(255,255,255,.2)}
        .lk-ctrl[data-lk-enabled="false"]{background:rgba(229,72,77,.25);color:#ffb3b5}
        .lk-ctrl svg{width:1.25rem;height:1.25rem}
      `}</style>
    </div>
  );
}

function PhasePill({ phase, turnName, myTurn, turnEndsAt }: { phase: ClassPhase; turnName?: string; myTurn: boolean; turnEndsAt: number | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!turnEndsAt) return;
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, [turnEndsAt]);

  const base = 'inline-flex max-w-full items-center gap-1.5 truncate rounded-full px-3 py-1 text-xs font-extrabold sm:text-sm';
  if (myTurn) {
    const left = turnEndsAt ? Math.max(0, Math.ceil((turnEndsAt - now) / 1000)) : null;
    return (
      <div className={`${base} animate-pulse bg-emerald-500 text-white shadow`} role="status">
        <MicIcon className="h-4 w-4 shrink-0" />
        <span className="truncate">Your turn — speak now!{left !== null && left > 0 ? ` (${left}s)` : ''}</span>
      </div>
    );
  }
  if (turnName) {
    return (
      <div className={`${base} bg-black/10 text-[#2b2118]`} role="status">
        <MicIcon className="h-4 w-4 shrink-0" /><span className="truncate">{turnName} is answering</span>
      </div>
    );
  }
  const text: Record<ClassPhase, string> = {
    lecture: 'Teacher is teaching · raise your hand or tap Ask',
    checkpoint: 'Question time! Raise your hand to answer',
    final_qa: 'Final Q&A — ask anything about today’s lesson',
    ended: 'Class has ended. Thanks for learning today!',
  };
  const tone = phase === 'lecture' || phase === 'ended' ? 'bg-black/5 text-[#2b2118]/75' : 'bg-amber-400 text-black shadow';
  return (
    <div className={`${base} ${tone}`} role="status">
      <span className="truncate">{text[phase]}</span>
    </div>
  );
}

/** Hides the browser's tabs and address bar so the classroom gets the whole screen. */
function FullscreenButton() {
  const [full, setFull] = useState(false);
  useEffect(() => {
    const onChange = () => setFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);
  const toggle = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {}
  };
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={full ? 'Exit full screen' : 'Full screen'}
      title={full ? 'Exit full screen' : 'Full screen'}
      className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-black/5 hover:bg-black/10"
    >
      {full ? <MinimizeIcon className="h-4 w-4" /> : <MaximizeIcon className="h-4 w-4" />}
    </button>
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
