'use client';

/**
 * Live classroom chalkboard — driven by the AI teacher agent over LiveKit data messages
 * (topic "whiteboard"). Text is TYPED onto the board letter by letter (with a blinking cursor),
 * drawings are sketched in chalk. Protocol: see backend/live_agent/teacher_agent.py.
 *
 * `reserveRight` keeps the right part of the board free for the teacher who stands in front of it.
 */

import React, { useEffect, useRef, useState } from 'react';
import { useDataChannel } from '@livekit/components-react';

type WriteItem = { op: 'write'; id: string; kind: 'heading' | 'text' | 'bullet' | 'equation'; text: string };
type FractionItem = { op: 'fraction'; id: string; numerator: number; denominator: number; shape: 'pie' | 'bar'; label?: string };
type BoardItem = WriteItem | FractionItem;
type BoardMsg = BoardItem | { op: 'highlight'; id: string } | { op: 'clear' } | { op: 'sync'; items: BoardItem[] };

const MAX_ITEMS = 14;
const CHALK = '#F4F1E8';
const CHALK_YELLOW = '#FDE68A';
const CHALK_PINK = '#FBB6B6';
const CHALK_FILL = 'rgba(253, 230, 138, 0.55)';
const FONT = "'Kalam', 'Comic Sans MS', cursive";
const TYPE_CPS = 24; // letters per second

export default function Whiteboard({ reserveRight = '0%' }: { reserveRight?: string }) {
  const [items, setItems] = useState<BoardItem[]>([]);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const [animated, setAnimated] = useState<Set<string>>(new Set()); // items that already finished typing
  const bottomRef = useRef<HTMLDivElement>(null);

  useDataChannel('whiteboard', (msg) => {
    let data: BoardMsg;
    try {
      data = JSON.parse(new TextDecoder().decode(msg.payload));
    } catch {
      return;
    }
    switch (data.op) {
      case 'write':
      case 'fraction':
        setItems((prev) => [...prev.filter((i) => i.id !== data.id), data].slice(-MAX_ITEMS));
        break;
      case 'sync': // late joiner: show the board instantly, no typing
        setItems((data.items || []).slice(-MAX_ITEMS));
        setAnimated(new Set((data.items || []).map((i) => i.id)));
        break;
      case 'clear':
        setItems([]);
        setHighlighted(null);
        break;
      case 'highlight':
        setHighlighted(data.id);
        window.setTimeout(() => setHighlighted((h) => (h === data.id ? null : h)), 4000);
        break;
    }
  });

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [items]);

  const done = (id: string) => setAnimated((s) => (s.has(id) ? s : new Set(s).add(id)));

  return (
    <div className="relative h-full">
      <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Kalam:wght@400;700&display=swap" />
      {/* wooden frame */}
      <div className="absolute inset-0 rounded-[18px] bg-[linear-gradient(135deg,#9a6a3c,#6f4524_45%,#8a5a30)] p-[10px] shadow-[0_24px_50px_-12px_rgba(0,0,0,0.55)] sm:p-[14px]">
        {/* slate */}
        <div className="chalkboard relative h-full overflow-hidden rounded-[8px]">
          {items.length === 0 ? (
            <div className="grid h-full place-items-center p-6 text-center" style={{ paddingRight: reserveRight, fontFamily: FONT }}>
              <div>
                <p className="text-3xl font-bold sm:text-4xl" style={{ color: CHALK_YELLOW }}>Welcome to class!</p>
                <p className="mt-2 text-lg sm:text-xl" style={{ color: CHALK }}>The lesson will start in a moment…</p>
              </div>
            </div>
          ) : (
            <div
              className="relative h-full overflow-y-auto py-5 pl-6 sm:py-8 sm:pl-10 [scrollbar-width:none]"
              style={{ paddingRight: `calc(${reserveRight} + 1.5rem)`, fontFamily: FONT, color: CHALK }}
            >
              <div className="flex flex-wrap items-start gap-x-10 gap-y-3">
                {items.map((item) => (
                  <BoardRow key={item.id} item={item} active={highlighted === item.id} instant={animated.has(item.id)} onDone={() => done(item.id)} />
                ))}
              </div>
              <div ref={bottomRef} />
            </div>
          )}
        </div>
      </div>
      {/* chalk tray */}
      <div className="absolute -bottom-2 left-[6%] right-[6%] h-3 rounded-b-md bg-[linear-gradient(#7a4f2a,#5a3a1e)] shadow-md sm:h-4">
        <span className="absolute -top-1 left-[12%] h-2 w-8 rounded-full bg-white/90" />
        <span className="absolute -top-1 left-[20%] h-2 w-5 rounded-full bg-yellow-200/90" />
        <span className="absolute -top-2 left-[30%] h-3 w-12 rounded-sm bg-[#3a3a3a]" />
      </div>

      <style>{`
        .chalkboard {
          background-color: #2f4a3a;
          background-image:
            radial-gradient(ellipse at 20% 10%, rgba(255,255,255,0.07), transparent 55%),
            radial-gradient(ellipse at 80% 90%, rgba(0,0,0,0.25), transparent 60%),
            radial-gradient(circle at 60% 30%, rgba(255,255,255,0.035), transparent 30%),
            repeating-linear-gradient(115deg, rgba(255,255,255,0.012) 0 2px, transparent 2px 7px);
          box-shadow: inset 0 0 60px rgba(0,0,0,0.45);
        }
        .chalk-text { text-shadow: 0 0 1px rgba(255,255,255,0.55), 0 0 6px rgba(255,255,255,0.12); }
        .chalk-caret { display: inline-block; width: 0.08em; height: 0.95em; margin-left: 2px; background: currentColor;
          vertical-align: -0.1em; animation: chalk-blink 0.8s steps(1) infinite; }
        @keyframes chalk-blink { 50% { opacity: 0; } }
        @keyframes wb-draw { to { stroke-dashoffset: 0; } }
        @keyframes wb-fill { from { opacity: 0; } to { opacity: 1; } }
        .wb-line { stroke-dasharray: 400; stroke-dashoffset: 400; animation: wb-draw 0.9s ease-out forwards; }
        .wb-fill { opacity: 0; animation: wb-fill 0.5s ease-out forwards; }
        .wb-hl { background: linear-gradient(transparent 62%, rgba(253, 230, 138, 0.35) 62%); border-radius: 4px; }
        @media (prefers-reduced-motion: reduce) { .wb-line, .wb-fill { animation: none; opacity: 1; stroke-dashoffset: 0; } .chalk-caret { display: none; } }
      `}</style>
    </div>
  );
}

/** Types `text` letter by letter (blinking cursor while typing). */
function TypeText({ text, instant, onDone }: { text: string; instant: boolean; onDone: () => void }) {
  const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const [n, setN] = useState(instant || reduce ? text.length : 0);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  useEffect(() => {
    if (n >= text.length) {
      doneRef.current();
      return;
    }
    const start = performance.now() - (n / TYPE_CPS) * 1000;
    let raf = 0;
    const tick = () => {
      const next = Math.min(text.length, Math.floor(((performance.now() - start) / 1000) * TYPE_CPS));
      setN(next);
      if (next < text.length) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  useEffect(() => {
    if (n >= text.length) doneRef.current();
  }, [n, text.length]);

  return (
    <>
      <FractionText text={text.slice(0, n)} />
      {n < text.length && <span className="chalk-caret" aria-hidden="true" />}
    </>
  );
}

function BoardRow({ item, active, instant, onDone }: { item: BoardItem; active: boolean; instant: boolean; onDone: () => void }) {
  const hl = active ? 'wb-hl' : '';
  if (item.op === 'fraction') {
    return (
      <figure className={`my-1 flex flex-col items-center ${hl}`}>
        {item.shape === 'bar' ? <FractionBar n={item.numerator} d={item.denominator} /> : <FractionPie n={item.numerator} d={item.denominator} />}
        {item.label && (
          <figcaption className="chalk-text mt-1 text-xl font-bold sm:text-2xl" style={{ color: CHALK_YELLOW }}>
            <TypeText text={item.label} instant={instant} onDone={onDone} />
          </figcaption>
        )}
      </figure>
    );
  }
  const typed = <TypeText text={item.text} instant={instant} onDone={onDone} />;
  if (item.kind === 'heading') {
    return (
      <h3 className={`chalk-text mt-1 w-full border-b-2 border-dashed border-white/30 pb-1 text-3xl font-bold sm:text-[2.6rem] sm:leading-tight ${hl}`} style={{ color: CHALK_YELLOW }}>
        {typed}
      </h3>
    );
  }
  if (item.kind === 'equation') {
    return (
      <p className={`chalk-text w-full text-center text-3xl font-bold tracking-wide sm:text-4xl ${hl}`} style={{ color: CHALK_PINK }}>
        {typed}
      </p>
    );
  }
  if (item.kind === 'bullet') {
    return (
      <p className={`chalk-text w-full pl-7 text-2xl leading-snug sm:text-[1.7rem] ${hl}`}>
        <span className="-ml-7 inline-block w-7" style={{ color: CHALK_YELLOW }}>•</span>
        {typed}
      </p>
    );
  }
  return <p className={`chalk-text w-full text-2xl leading-snug sm:text-[1.7rem] ${hl}`}>{typed}</p>;
}

/** Renders "3/4" as a stacked fraction inside board text. */
function FractionText({ text }: { text: string }) {
  const parts = text.split(/(\b\d{1,3}\/\d{1,3}\b)/g);
  return (
    <>
      {parts.map((p, i) => {
        const m = p.match(/^(\d{1,3})\/(\d{1,3})$/);
        if (!m) return <React.Fragment key={i}>{p}</React.Fragment>;
        return (
          <span key={i} className="mx-0.5 inline-flex flex-col items-center align-middle text-[0.75em] leading-none">
            <span>{m[1]}</span>
            <span className="my-0.5 h-[2px] w-full min-w-[1.1em] bg-current" />
            <span>{m[2]}</span>
          </span>
        );
      })}
    </>
  );
}

function FractionPie({ n, d }: { n: number; d: number }) {
  const r = 52;
  const cx = 60;
  const cy = 60;
  const slices = Array.from({ length: d }, (_, i) => {
    const a0 = (i / d) * 2 * Math.PI - Math.PI / 2;
    const a1 = ((i + 1) / d) * 2 * Math.PI - Math.PI / 2;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const path =
      d === 1
        ? `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx - 0.01} ${cy - r} Z`
        : `M ${cx} ${cy} L ${cx + r * Math.cos(a0)} ${cy + r * Math.sin(a0)} A ${r} ${r} 0 ${large} 1 ${cx + r * Math.cos(a1)} ${cy + r * Math.sin(a1)} Z`;
    return { path, shaded: i < n };
  });
  return (
    <svg viewBox="0 0 120 120" className="h-28 w-28 sm:h-36 sm:w-36" aria-label={`${n} out of ${d} parts shaded`}>
      {slices.map((s, i) =>
        s.shaded ? <path key={`f${i}`} d={s.path} fill={CHALK_FILL} className="wb-fill" style={{ animationDelay: `${0.9 + i * 0.15}s` }} /> : null,
      )}
      {slices.map((s, i) => (
        <path key={`l${i}`} d={s.path} fill="none" stroke={CHALK} strokeWidth={2.6} strokeLinejoin="round" strokeLinecap="round" className="wb-line" pathLength={400} />
      ))}
    </svg>
  );
}

function FractionBar({ n, d }: { n: number; d: number }) {
  const w = 220;
  const h = 56;
  const cell = w / d;
  return (
    <svg viewBox={`0 0 ${w + 8} ${h + 8}`} className="h-16 w-60 sm:h-20 sm:w-72" aria-label={`${n} out of ${d} parts shaded`}>
      <g transform="translate(4 4)">
        {Array.from({ length: d }, (_, i) => (
          <React.Fragment key={i}>
            {i < n && <rect x={i * cell} y={0} width={cell} height={h} fill={CHALK_FILL} className="wb-fill" style={{ animationDelay: `${0.9 + i * 0.12}s` }} />}
            <rect x={i * cell} y={0} width={cell} height={h} fill="none" stroke={CHALK} strokeWidth={2.6} className="wb-line" pathLength={400} />
          </React.Fragment>
        ))}
      </g>
    </svg>
  );
}
