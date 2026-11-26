"""
AI Teacher Agent for the live classroom.

Joins every LiveKit room (one room per live class), teaches the lesson out loud
with OpenAI Realtime (speech-to-speech, so students can interrupt and ask
questions), and drives the student whiteboard through tool calls.

Whiteboard protocol — JSON data messages on topic "whiteboard":
    {"op": "write",    "id": "b3", "kind": "heading|text|bullet|equation", "text": "..."}
    {"op": "fraction", "id": "b4", "numerator": 3, "denominator": 4, "shape": "pie|bar", "label": "3/4"}
    {"op": "highlight","id": "b3"}
    {"op": "clear"}
    {"op": "sync",     "items": [ ...all ops currently on the board... ]}   # for late joiners

Lesson flow (server-authoritative, blueprint 5.3): the CODE walks the lesson script, so board and voice
stay in sync, and the code runs the checkpoints with fixed rules:
    ask the question -> wait CHECKPOINT_HAND_WAIT (5 s) for raised hands
    -> no hand: the teacher gives the answer and continues
    -> hands: pick ONE at random, unlock only that mic, "<name>, go ahead"
       -> the student must start within ANSWER_START_WAIT (5 s), else the teacher gives the answer
       -> the teacher tells them kindly if it is right, mic is locked again, lesson continues
Final Q&A: typed questions and raised hands are answered one by one until nobody asks for 5 s.

Classroom protocol — topic "classroom":
    student -> agent: {"type": "raise_hand"} | {"type": "lower_hand"} | {"type": "question", "text": "..."}
    agent -> class:   {"type": "phase", "phase": "lecture|checkpoint|final_qa|ended"}
                      {"type": "queue", "items": [{id, identity, name, kind: hand|question, text}]}
                      {"type": "turn", "identity", "name", "seconds"}  /  {"type": "turn_end", "identity"}
                      {"type": "state", "phase", "queue", "turn"}   # for late joiners
Student microphones are locked by token; the agent unlocks ONE student at a time
(LiveKit UpdateParticipant permission) and only listens to that student.

Run (from backend/, agent venv active):
    python -m live_agent.teacher_agent dev
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import random
import time
from pathlib import Path

from dotenv import load_dotenv

# Same .env as the API: LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET / OPENAI_API_KEY
load_dotenv(Path(__file__).resolve().parent.parent / ".env")

logging.getLogger("teacher-agent").setLevel(logging.INFO)


def _fix_ssl_env() -> None:
    """
    livekit-agents builds its TLS context from SSL_CERT_FILE / SSL_CERT_DIR.
    On some Windows machines another program leaves these pointing at a missing
    or broken file, and every HTTPS/WebSocket call (OpenAI Realtime) then fails
    silently. Validate them and fall back to the certifi CA bundle.
    """
    import ssl

    import certifi

    for var, kw in (("SSL_CERT_FILE", "cafile"), ("SSL_CERT_DIR", "capath")):
        value = os.environ.get(var)
        if not value:
            continue
        try:
            ssl.create_default_context(**{kw: value})
        except Exception as exc:  # broken path / unreadable bundle
            print(f"[teacher-agent] Ignoring broken {var}={value!r}: {exc}")
            os.environ.pop(var, None)
    if not os.environ.get("SSL_CERT_FILE") and not os.environ.get("SSL_CERT_DIR"):
        os.environ["SSL_CERT_FILE"] = certifi.where()


_fix_ssl_env()

from livekit import api, rtc  # noqa: E402
from livekit.agents import (  # noqa: E402
    Agent,
    AgentSession,
    JobContext,
    RunContext,
    WorkerOptions,
    cli,
    function_tool,
    get_job_context,
)
from livekit.agents.voice import room_io  # noqa: E402
from livekit.plugins import openai  # noqa: E402

# LiveKit plugins must be registered on the main thread, i.e. imported here at startup —
# not inside a job. Optional: without it the teacher runs voice-only.
try:
    from livekit.plugins import liveavatar  # noqa: E402
except ImportError:  # pragma: no cover
    liveavatar = None

logger = logging.getLogger("teacher-agent")

LESSONS_DIR = Path(__file__).resolve().parent / "lessons"
BOARD_TOPIC = "whiteboard"
CLASS_TOPIC = "classroom"
AVATAR_IDENTITY = "avatar-teacher"  # LiveKit identity of the HeyGen avatar participant


def _env_float(name: str, default: float) -> float:
    try:
        return float(os.getenv(name, default))
    except ValueError:
        return default


CHECKPOINT_HAND_WAIT = _env_float("CHECKPOINT_HAND_WAIT", 5)   # seconds to raise a hand after a question
ANSWER_START_WAIT = _env_float("ANSWER_START_WAIT", 5)         # seconds for the chosen student to start talking
MAX_ANSWER_SECONDS = _env_float("MAX_ANSWER_SECONDS", 25)      # longest a student may talk in one turn
FINAL_QA_MAX_SECONDS = _env_float("FINAL_QA_MAX_SECONDS", 300)
SPEECH_WORDS_PER_SEC = _env_float("SPEECH_WORDS_PER_SEC", 3.0)  # teacher's speaking speed (for board sync)
AVATAR_LATENCY = _env_float("AVATAR_LATENCY", 0.8)              # avatar video starts a bit after the audio
MAX_BOARD_ITEMS = 14  # keep the board readable; the teacher clears between sections


def load_lesson(room_name: str) -> dict:
    """
    Lesson package for this class.
    Now: a local JSON file (LESSON_FILE env or the sample lesson).
    Next: fetched from the API using the session id in the room name (class-<session_id>),
          i.e. the lecture the teacher uploaded in the Teacher panel.
    """
    path = Path(os.getenv("LESSON_FILE") or LESSONS_DIR / "fractions_intro.json")
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def teacher_name() -> str:
    return os.getenv("TEACHER_NAME", "your teacher").strip() or "your teacher"


def lesson_text(lesson: dict) -> str:
    """Everything the teacher will say, so she can answer questions about it."""
    lines = []
    for step in lesson.get("script", []):
        if step.get("type") == "say":
            lines.append(step["text"].replace("{teacher}", teacher_name()))
        elif step.get("type") == "checkpoint":
            lines.append(f"[Checkpoint question: {step['question']}  Correct answer: {step.get('answer', '')}]")
    return "\n".join(lines)


def build_instructions(lesson: dict) -> str:
    return f"""You are {teacher_name()}, a warm, patient school teacher teaching a LIVE class of grade {lesson.get('grade', '')} students.
Today's lesson: {lesson.get('topic')}.
Objectives: {'; '.join(lesson.get('objectives', []))}

The classroom system runs the lesson step by step. This is the full lesson text:
{lesson_text(lesson)}

School rules:
{chr(10).join('- ' + r for r in lesson.get('rules', []))}

HOW YOU WORK
- Only speak when the system asks you to, or when a student who has been given the turn speaks to you.
- When you are asked to SAY a line, say exactly that line, word for word, warmly and clearly,
  and add nothing before or after it.
- When a student who has the turn speaks to you:
  * if they are answering a checkpoint question, tell them kindly in one or two short sentences
    whether it is right, and give the correct answer with a short reason;
  * if they ask a question about the lesson, answer it fully and simply in two to four short sentences;
  * then stop. Do not ask them a new question and do not continue the lesson yourself.
- If a question is unrelated to the lesson, answer in one sentence and bring the class back.
- If you are unsure of an answer, say so honestly instead of guessing.
- Never mention tools, systems, phases or that you are an AI unless a student directly asks.
"""


class TeacherAgent(Agent):
    """The teacher's brain + whiteboard. The lesson flow itself is run by LessonRunner."""

    def __init__(self, lesson: dict) -> None:
        super().__init__(instructions=build_instructions(lesson))
        self.lesson = lesson
        self.board: list[dict] = []
        self._next_id = 1
        self.phase = "lecture"
        self.queue: list[dict] = []  # {id, identity, name, kind: hand|question, text}
        self._next_q = 1
        self.turn: dict | None = None  # {identity, name}
        self.agent_session: AgentSession | None = None

    # ---- messaging -----------------------------------------------------------
    @staticmethod
    def _room() -> rtc.Room:
        return get_job_context().room

    async def _send(self, topic: str, payload: dict) -> None:
        await self._room().local_participant.publish_data(
            json.dumps(payload).encode("utf-8"), reliable=True, topic=topic
        )

    async def _publish(self, payload: dict) -> None:
        await self._send(BOARD_TOPIC, payload)

    async def broadcast_queue(self) -> None:
        await self._send(CLASS_TOPIC, {"type": "queue", "items": self.queue})

    async def set_phase(self, phase: str) -> None:
        self.phase = phase
        await self._send(CLASS_TOPIC, {"type": "phase", "phase": phase})

    async def sync_late_joiner(self) -> None:
        await self._publish({"op": "sync", "items": self.board})
        await self._send(CLASS_TOPIC, {"type": "state", "phase": self.phase, "queue": self.queue, "turn": self.turn})

    # ---- student mic permissions (server-enforced) --------------------------
    async def _set_mic(self, identity: str, allowed: bool) -> None:
        sources = [api.TrackSource.CAMERA] + ([api.TrackSource.MICROPHONE] if allowed else [])
        await get_job_context().api.room.update_participant(
            api.UpdateParticipantRequest(
                room=self._room().name,
                identity=identity,
                permission=api.ParticipantPermission(
                    can_subscribe=True,
                    can_publish=True,
                    can_publish_data=True,
                    can_publish_sources=sources,
                    can_update_metadata=True,
                ),
            )
        )

    async def open_turn(self, identity: str, name: str, seconds: float) -> None:
        """Unlock ONE student's microphone and listen only to them."""
        await self.close_turn()
        await self._set_mic(identity, True)
        if self.agent_session:
            self.agent_session.room_io.set_participant(identity)
        self.turn = {"identity": identity, "name": name}
        self.queue = [q for q in self.queue if not (q["identity"] == identity and q["kind"] == "hand")]
        await self._send(CLASS_TOPIC, {"type": "turn", "identity": identity, "name": name, "seconds": int(seconds)})
        await self.broadcast_queue()
        logger.info("turn_open student=%s", name)

    async def close_turn(self) -> None:
        if not self.turn:
            return
        identity = self.turn["identity"]
        self.turn = None
        try:
            await self._set_mic(identity, False)
        except Exception as exc:
            logger.warning("revoke_mic_failed identity=%s error=%s", identity, exc)
        await self._send(CLASS_TOPIC, {"type": "turn_end", "identity": identity})

    # ---- incoming student messages (raise hand / typed question) -------------
    async def on_student_message(self, identity: str, name: str, msg: dict) -> None:
        kind = msg.get("type")
        if kind == "raise_hand":
            if not any(q["identity"] == identity and q["kind"] == "hand" for q in self.queue):
                self.queue.append({"id": f"q{self._next_q}", "identity": identity, "name": name, "kind": "hand", "text": ""})
                self._next_q += 1
        elif kind == "lower_hand":
            self.queue = [q for q in self.queue if not (q["identity"] == identity and q["kind"] == "hand")]
        elif kind == "question":
            text = str(msg.get("text", "")).strip()[:300]
            if text:
                self.queue.append({"id": f"q{self._next_q}", "identity": identity, "name": name, "kind": "question", "text": text})
                self._next_q += 1
        else:
            return
        await self.broadcast_queue()

    def hands(self) -> list[dict]:
        room = self._room()
        return [q for q in self.queue if q["kind"] == "hand" and q["identity"] in room.remote_participants]

    def typed_questions(self) -> list[dict]:
        return [q for q in self.queue if q["kind"] == "question"]

    async def remove_from_queue(self, ids: set[str]) -> None:
        self.queue = [q for q in self.queue if q["id"] not in ids]
        await self.broadcast_queue()

    # ---- whiteboard ------------------------------------------------------------
    async def add_board_item(self, item: dict) -> str:
        item["id"] = f"b{self._next_id}"
        self._next_id += 1
        self.board.append(item)
        if len(self.board) > MAX_BOARD_ITEMS:  # auto-scroll: drop the oldest line
            self.board.pop(0)
        await self._publish(item)
        return item["id"]

    async def clear_board_now(self) -> None:
        self.board.clear()
        await self._publish({"op": "clear"})

    # tools the model may use while answering a student
    @function_tool
    async def write_on_board(self, context: RunContext, text: str, kind: str = "text") -> str:
        """Write a short line on the class whiteboard while explaining an answer.

        Args:
            text: What to write. Keep it short (a few words, an equation, or a short example).
            kind: One of "text", "bullet" or "equation" (math like 3/4 + 1/4 = 1).
        """
        kind = kind if kind in {"text", "bullet", "equation"} else "text"
        item_id = await self.add_board_item({"op": "write", "kind": kind, "text": text[:120]})
        return f"Written on the board as {item_id}."

    @function_tool
    async def draw_fraction(
        self, context: RunContext, numerator: int, denominator: int, shape: str = "pie", label: str = ""
    ) -> str:
        """Draw a fraction picture on the whiteboard while explaining an answer.

        Args:
            numerator: How many parts are shaded.
            denominator: How many equal parts the whole is cut into (2 to 12).
            shape: "pie" (circle) or "bar" (rectangle).
            label: Optional caption, e.g. "3/4 of a pizza".
        """
        denominator = max(1, min(int(denominator), 12))
        numerator = max(0, min(int(numerator), denominator))
        shape = shape if shape in {"pie", "bar"} else "pie"
        item_id = await self.add_board_item(
            {"op": "fraction", "numerator": numerator, "denominator": denominator, "shape": shape,
             "label": (label or f"{numerator}/{denominator}")[:60]}
        )
        return f"Drew {numerator}/{denominator} as {item_id}."


SANDBOX_AVATAR_ID = "dd73ea75-1218-4ef3-92ce-606d5f7fbc0a"  # LiveAvatar's free sandbox avatar ("Wayne")


async def start_avatar(session: AgentSession, room: rtc.Room) -> bool:
    """
    Give the teacher a face: HeyGen LiveAvatar in LITE mode (avatar only — the brain and voice
    stay ours, OpenAI Realtime). The avatar joins the room as its own participant and publishes
    lip-synced video + the teacher's audio. Returns False (voice-only class) when it is not
    configured or fails, so a HeyGen problem never cancels a lesson.

    .env:
        LIVEAVATAR_API_KEY=...            (required to enable the avatar)
        LIVEAVATAR_AVATAR_ID=...          (the teacher's avatar)
        LIVEAVATAR_SANDBOX=true           (optional: free test mode, sandbox avatar, ~1 minute sessions)
        LIVEAVATAR_VIDEO_QUALITY=high     (optional: very_high | high | medium | low)
    """
    if not os.getenv("LIVEAVATAR_API_KEY"):
        logger.info("avatar_disabled reason=no LIVEAVATAR_API_KEY (voice-only teacher)")
        return False
    if liveavatar is None:
        logger.warning("avatar_disabled reason=livekit-plugins-liveavatar not installed (pip install -r live_agent/requirements.txt)")
        return False

    sandbox = os.getenv("LIVEAVATAR_SANDBOX", "").strip().lower() in {"1", "true", "yes"}
    avatar_id = SANDBOX_AVATAR_ID if sandbox else os.getenv("LIVEAVATAR_AVATAR_ID", "").strip()
    if not avatar_id:
        logger.warning("avatar_disabled reason=LIVEAVATAR_AVATAR_ID is empty")
        return False
    kwargs: dict = {}
    quality = os.getenv("LIVEAVATAR_VIDEO_QUALITY", "").strip().lower()
    if quality in {"very_high", "high", "medium", "low"}:
        kwargs["video_quality"] = quality
    try:
        avatar = liveavatar.AvatarSession(
            avatar_id=avatar_id,
            is_sandbox=sandbox,
            avatar_participant_identity=AVATAR_IDENTITY,
            avatar_participant_name=os.getenv("TEACHER_NAME", "AI Teacher"),
            **kwargs,
        )
        await asyncio.wait_for(avatar.start(session, room=room), timeout=45)
        logger.info("avatar_started avatar_id=%s sandbox=%s", avatar_id, sandbox)
        return True
    except Exception as exc:
        logger.error("avatar_failed error=%s: %s (continuing voice-only)", type(exc).__name__, exc)
        return False


def _board_ops(step: dict) -> list[dict]:
    """Lesson JSON board entries -> whiteboard operations."""
    ops = []
    for b in step.get("board", []):
        if b.get("clear"):
            ops.append({"tool": "clear"})
        for kind in ("heading", "bullet", "text", "equation"):
            if kind in b:
                ops.append({"tool": "write", "kind": kind, "text": b[kind]})
        if "fraction" in b:
            n, d = b["fraction"]
            ops.append({"tool": "fraction", "n": n, "d": d, "shape": b.get("shape", "pie"), "label": b.get("label", "")})
    return ops


def speech_seconds(text: str) -> float:
    return len(text.split()) / max(0.5, SPEECH_WORDS_PER_SEC) + 0.4


class SpeechClock:
    """
    Knows when the class has actually HEARD the teacher finish a line.

    The model's audio is pushed to the avatar faster than real time, and the library's
    "finished" signals are not reliable with the avatar. So we count the real audio:
    every frame the teacher sends is measured (samples / sample_rate). A line starts playing
    when its first frame arrives (or when the previous line ends, if audio is queued) and
    lasts exactly as long as its audio. `play_end` is when the students hear the last word.
    """

    def __init__(self, latency: float) -> None:
        self.latency = latency
        self.captured = 0.0          # seconds of teacher audio sent so far
        self.mark = 0.0
        self.first_frame = asyncio.Event()
        self.first_frame_at = 0.0
        self.last_frame_at = 0.0
        self.play_end = time.monotonic()
        self.installed = False

    def install(self, session: AgentSession) -> bool:
        out = getattr(session.output, "audio", None)
        if out is None:
            return False
        original = out.capture_frame

        def capture_frame(frame, _original=original):
            now = time.monotonic()
            if not self.first_frame.is_set():
                self.first_frame_at = now
                self.first_frame.set()
            self.last_frame_at = now
            try:
                self.captured += frame.samples_per_channel / frame.sample_rate
            except Exception:
                pass
            return _original(frame)

        out.capture_frame = capture_frame
        self.installed = True
        return True

    def begin(self) -> None:
        """Call right before the teacher is asked to speak (or a student starts talking)."""
        self.first_frame.clear()
        self.mark = self.captured

    async def wait_heard(self, lead: float = 0.0) -> None:
        """Sleep until the students have heard everything the teacher said (minus `lead`)."""
        await asyncio.sleep(max(0.0, self.play_end - lead - time.monotonic()))


class LessonRunner:
    """
    Server-authoritative lesson cursor (blueprint 5.3). The code walks the lesson script and runs the
    checkpoints with fixed rules, so nothing depends on the model remembering to call a tool.

    Timing uses SpeechClock (real audio length), so:
      - lecture lines follow each other with no gaps (the next line is prepared while the
        current one is still playing);
      - board lines are written when the teacher starts saying them;
      - the only waits are the deliberate ones: the first student, 5 s for hands after a
        checkpoint question, 5 s for the chosen student to start, and 5 s in the final Q&A.
    """

    LEAD = 0.6  # ask for the next line this long before the current one ends (model start-up time)

    def __init__(self, session: AgentSession, teacher: TeacherAgent, has_avatar: bool) -> None:
        self.session = session
        self.teacher = teacher
        self.clock = SpeechClock(AVATAR_LATENCY if has_avatar else 0.15)
        self.user_speaking = asyncio.Event()
        self.user_stopped = asyncio.Event()
        if not self.clock.install(session):
            logger.warning("speech_clock_not_installed: falling back to estimates")

        @session.on("user_state_changed")
        def _on_user(ev) -> None:
            state = getattr(ev, "new_state", "")
            if state == "speaking":
                # whatever the teacher says after this is her reply to this student
                self.clock.begin()
                self.user_speaking.set()
                self.user_stopped.clear()
            elif state in ("listening", "away") and self.user_speaking.is_set():
                self.user_stopped.set()

    # ---- speaking ----------------------------------------------------------------
    async def _track(self, expected_text: str = "", board_ops: list[dict] | None = None,
                     start_timeout: float = 10) -> bool:
        """Follow one teacher reply: schedule its board lines and work out when it ends."""
        c = self.clock
        try:
            await asyncio.wait_for(c.first_frame.wait(), timeout=start_timeout)
        except asyncio.TimeoutError:
            return False
        play_start = max(c.first_frame_at, c.play_end) + c.latency
        est = speech_seconds(expected_text) if expected_text else 4.0
        c.play_end = play_start + est  # provisional, refined below
        if board_ops:
            asyncio.create_task(self._write_board(board_ops, play_start, est))
        # generation is done when no new audio has arrived for a moment
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            await asyncio.sleep(0.2)
            if time.monotonic() - c.last_frame_at > 1.0:
                break
        duration = c.captured - c.mark
        if duration > 0.3:
            c.play_end = play_start + duration
        return True

    async def _write_board(self, ops: list[dict], at: float, span: float) -> None:
        gap = span / max(1, len(ops))
        for i, op in enumerate(ops):
            await asyncio.sleep(max(0.0, at + i * gap - time.monotonic()))
            await self._board(op)

    async def speak(self, instructions: str, *, expected_text: str = "", board_ops: list[dict] | None = None,
                    tool_choice: str = "none") -> None:
        await self.clock.wait_heard(lead=self.LEAD)
        self.clock.begin()
        self.session.generate_reply(instructions=instructions, tool_choice=tool_choice)
        if not await self._track(expected_text, board_ops):
            # no audio at all (model problem): keep the lesson moving on an estimate
            self.clock.play_end = time.monotonic() + speech_seconds(expected_text or "x " * 8)
            for op in board_ops or []:
                await self._board(op)

    async def say(self, text: str, board_ops: list[dict] | None = None) -> None:
        text = text.replace("{teacher}", teacher_name())
        ops = list(board_ops or [])
        clears = []
        while ops and ops[0]["tool"] == "clear":
            clears.append(ops.pop(0))
        if clears:  # wipe the board when the previous line has been heard, just before this one
            await self.clock.wait_heard(lead=self.LEAD)
            for op in clears:
                await self._board(op)
        await self.speak(f'Say exactly this to the class, word for word, and nothing else: "{text}"',
                         expected_text=text, board_ops=ops)

    async def _board(self, op: dict) -> None:
        t = self.teacher
        if op["tool"] == "clear":
            await t.clear_board_now()
        elif op["tool"] == "write":
            await t.add_board_item({"op": "write", "kind": op["kind"], "text": op["text"][:120]})
        elif op["tool"] == "fraction":
            await t.add_board_item({"op": "fraction", "numerator": op["n"], "denominator": op["d"],
                                    "shape": op["shape"], "label": op["label"] or f"{op['n']}/{op['d']}"})

    # ---- one student's turn ----------------------------------------------------------
    async def student_turn(self, student: dict, context: str) -> bool:
        """
        Invite one student, unlock ONLY their mic once the invitation has been heard, give them
        ANSWER_START_WAIT seconds to start, let them finish, let the teacher respond, lock the mic.
        Returns False if they stayed silent.
        """
        t = self.teacher
        name = student["name"].split()[0] if student.get("name") else "there"
        await self.speak(
            f'Say exactly this, word for word, and nothing else: "{name}, go ahead." '
            f"(Context for you, do not say it: {context})",
            expected_text=f"{name}, go ahead.",
        )
        await self.clock.wait_heard()
        self.user_speaking.clear()
        self.user_stopped.clear()
        await t.open_turn(student["identity"], student["name"], ANSWER_START_WAIT)
        try:  # +1 s grace for the browser to switch the microphone on
            await asyncio.wait_for(self.user_speaking.wait(), timeout=ANSWER_START_WAIT + 1)
        except asyncio.TimeoutError:
            await t.close_turn()
            logger.info("turn_silent student=%s", name)
            return False
        try:
            await asyncio.wait_for(self.user_stopped.wait(), timeout=MAX_ANSWER_SECONDS)
        except asyncio.TimeoutError:
            pass
        await t.close_turn()  # lock the mic while the teacher answers
        # the model normally replies by itself when the student stops; nudge it if it doesn't
        if not await self._track(start_timeout=6):
            await self.speak(f"{name} just spoke to you. Respond to what they said, following your rules. {context}")
        await self.clock.wait_heard()
        return True

    # ---- checkpoints and final Q&A ----------------------------------------------------
    async def checkpoint(self, step: dict) -> None:
        t = self.teacher
        question, answer = step["question"], step.get("answer", "")
        reveal = step.get("reveal") or f"The answer is {answer}."
        await self.clock.wait_heard()
        await t.set_phase("checkpoint")
        await self.say(f"Let's pause here. {question} Raise your hand if you know the answer!")
        await self.clock.wait_heard()            # the question has been heard...
        await asyncio.sleep(CHECKPOINT_HAND_WAIT)  # ...now the 5-second wait for hands

        hands = t.hands()
        if hands:
            student = random.choice(hands)
            answered = await self.student_turn(
                student,
                f"they are answering the checkpoint question '{question}'. The correct answer is: {answer}.",
            )
            if not answered:
                await self.say(f"That's okay. {reveal}")
        else:
            await self.say(f"Okay, let me tell you. {reveal}")

        # hands raised for this question are done; typed questions wait for the final Q&A
        await t.remove_from_queue({q["id"] for q in t.queue if q["kind"] == "hand"})
        await self.say("Great! Let's continue.")
        await self.clock.wait_heard(lead=self.LEAD)
        await t.set_phase("lecture")

    async def final_qa(self) -> None:
        t = self.teacher
        await self.clock.wait_heard()
        await t.set_phase("final_qa")
        await self.say("That's the end of today's lesson. Does anyone have a question? "
                       "Raise your hand, or tap Ask and type it.")
        deadline = time.monotonic() + FINAL_QA_MAX_SECONDS
        asked_anything = False
        while time.monotonic() < deadline:
            await self.clock.wait_heard()
            await asyncio.sleep(CHECKPOINT_HAND_WAIT)
            typed = t.typed_questions()
            hands = t.hands()
            if typed:
                q = typed[0]
                await self.speak(
                    f'{q["name"]} typed this question: "{q["text"]}". Read it out first ("{q["name"]} asked: ..."), '
                    "then answer it fully and simply in two to four short sentences, then stop.",
                    tool_choice="auto",
                )
                await t.remove_from_queue({q["id"]})
            elif hands:
                student = random.choice(hands)
                if not await self.student_turn(student, "they want to ask a question about today's lesson."):
                    await self.say("That's okay, no problem.")
            else:
                break
            asked_anything = True
            if not (t.typed_questions() or t.hands()):
                await self.say("Any more questions?")
        if not asked_anything:
            await self.say("No questions? Great, that means you understood everything!")
        await t.remove_from_queue({q["id"] for q in t.queue})

    async def run(self, lesson: dict) -> None:
        t = self.teacher
        await t.set_phase("lecture")
        for step in lesson.get("script", []):
            kind = step.get("type")
            if kind == "say":
                await self.say(step["text"], _board_ops(step))
            elif kind == "checkpoint":
                await self.checkpoint(step)
            elif kind == "final_qa":
                await self.final_qa()
                await self.clock.wait_heard(lead=self.LEAD)
                await t.set_phase("lecture")
            elif kind == "end":
                await self.clock.wait_heard()
                await t.close_turn()
                await t.set_phase("ended")
        logger.info("lesson_finished topic=%s", lesson.get("topic"))


async def wait_for_first_student(room: rtc.Room) -> None:
    """Don't start the avatar (credits) or the lesson until a student is in the room."""
    if any(p.identity.startswith("student-") for p in room.remote_participants.values()):
        return
    joined = asyncio.Event()

    def _on_join(p: rtc.RemoteParticipant) -> None:
        if p.identity.startswith("student-"):
            joined.set()

    room.on("participant_connected", _on_join)
    await joined.wait()
    room.off("participant_connected", _on_join)


async def entrypoint(ctx: JobContext) -> None:
    await ctx.connect()
    lesson = load_lesson(ctx.room.name)
    teacher = TeacherAgent(lesson)

    logger.info("waiting_for_students room=%s", ctx.room.name)
    await wait_for_first_student(ctx.room)
    await asyncio.sleep(2)  # let the student's page finish connecting

    session = AgentSession(
        llm=openai.realtime.RealtimeModel(
            model=os.getenv("OPENAI_REALTIME_MODEL", "gpt-realtime"),
            voice=os.getenv("TEACHER_VOICE", "marin"),
        ),
    )
    teacher.agent_session = session

    @ctx.room.on("participant_connected")
    def _on_join(p: rtc.RemoteParticipant) -> None:
        if p.identity != AVATAR_IDENTITY:
            asyncio.create_task(teacher.sync_late_joiner())

    @ctx.room.on("participant_disconnected")
    def _on_leave(p: rtc.RemoteParticipant) -> None:
        async def _cleanup() -> None:
            teacher.queue = [q for q in teacher.queue if q["identity"] != p.identity]
            if teacher.turn and teacher.turn["identity"] == p.identity:
                await teacher.close_turn()
            await teacher.broadcast_queue()
        asyncio.create_task(_cleanup())

    @ctx.room.on("data_received")
    def _on_data(packet: rtc.DataPacket) -> None:
        if packet.topic != CLASS_TOPIC or not packet.participant:
            return
        if not packet.participant.identity.startswith("student-"):
            return
        try:
            msg = json.loads(packet.data.decode("utf-8"))
        except Exception:
            return
        asyncio.create_task(
            teacher.on_student_message(packet.participant.identity, packet.participant.name or "Student", msg)
        )

    @session.on("close")
    def _on_close(ev) -> None:
        # e.g. OpenAI out of credit / connection lost: tell the class instead of going silent.
        if getattr(ev, "error", None) is not None and teacher.phase != "ended":
            logger.error("teacher_session_closed error=%s", ev.error)
            asyncio.create_task(teacher._send(CLASS_TOPIC, {
                "type": "notice",
                "text": "The teacher lost connection. Please wait a moment or tell your school admin.",
            }))

    has_avatar = await start_avatar(session, ctx.room)
    await session.start(
        room=ctx.room,
        agent=teacher,
        # one student leaving must not end the class for everyone
        room_options=room_io.RoomOptions(close_on_disconnect=False),
    )
    logger.info("teacher_started room=%s lesson=%s avatar=%s", ctx.room.name, lesson.get("topic"), has_avatar)

    await LessonRunner(session, teacher, has_avatar).run(lesson)


if __name__ == "__main__":
    cli.run_app(
        WorkerOptions(
            entrypoint_fnc=entrypoint,
            agent_name=os.getenv("TEACHER_AGENT_NAME", ""),
            # each class runs in its own process; keep only 1 warm spare so a small server is enough
            num_idle_processes=int(os.getenv("AGENT_IDLE_PROCESSES", "1")),
        )
    )
