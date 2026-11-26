'use client';

/**
 * The AI teacher's video with the room background removed, so she can stand "in front of" the board.
 *
 * Runs Google MediaPipe's selfie segmentation in the student's browser:
 *   avatar video -> small 320px frame -> person mask -> soft, temporally smoothed alpha
 *   -> full-resolution video drawn through the mask onto a transparent canvas.
 * The background is NEVER shown while the cut-out is running: until the first mask is ready the
 * teacher is hidden, on slow devices fewer frames are processed (instead of falling back), and a
 * frame whose mask suddenly collapses is ignored (keeps the previous good mask).
 * Only if the model cannot load at all do we show the plain video.
 */

import React, { useEffect, useRef, useState } from 'react';
import type { TrackReference } from '@livekit/components-react';
import type { ImageSegmenter } from '@mediapipe/tasks-vision';

const MP_VERSION = '1.1.1'; // keep in sync with package.json
const WASM_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/wasm`;
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter_landscape/float16/latest/selfie_segmenter_landscape.tflite';
const SEG_WIDTH = 320; // segmentation resolution (cheap); the mask is upscaled smoothly
const MIN_FRAME_GAP_MS = 33; // ~30 fps at best; slowed down automatically on slow devices

let segmenterPromise: Promise<ImageSegmenter> | null = null;
function getSegmenter(): Promise<ImageSegmenter> {
  if (!segmenterPromise) {
    segmenterPromise = (async () => {
      const { FilesetResolver, ImageSegmenter } = await import('@mediapipe/tasks-vision');
      const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
      const make = (delegate: 'GPU' | 'CPU') =>
        ImageSegmenter.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: MODEL_URL, delegate },
          runningMode: 'VIDEO',
          outputConfidenceMasks: true,
          outputCategoryMask: false,
        });
      try {
        return await make('GPU');
      } catch {
        return await make('CPU');
      }
    })();
    segmenterPromise.catch(() => {
      segmenterPromise = null;
    });
  }
  return segmenterPromise;
}

export default function TeacherCutout({ trackRef, className = '' }: { trackRef: TrackReference; className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [mode, setMode] = useState<'loading' | 'cutout' | 'plain'>('loading');

  // attach the LiveKit track to our own (hidden) video element
  useEffect(() => {
    const track = trackRef.publication.track;
    const el = videoRef.current;
    if (!track || !el) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [trackRef.publication.track]);

  useEffect(() => {
    let stopped = false;
    let raf = 0;
    const video = videoRef.current!;
    const out = canvasRef.current!;
    const small = document.createElement('canvas');
    const mask = document.createElement('canvas');
    const smallCtx = small.getContext('2d', { willReadFrequently: false })!;
    const maskCtx = mask.getContext('2d')!;
    const outCtx = out.getContext('2d')!;
    let prevAlpha: Float32Array | null = null;
    let prevCoverage = 0;
    let lastTs = -1;
    let frameGap = MIN_FRAME_GAP_MS;
    let firstMaskDrawn = false;

    getSegmenter()
      .then((seg) => {
        if (stopped) return;
        const loop = () => {
          if (stopped) return;
          raf = requestAnimationFrame(loop);
          if (video.readyState < 2 || !video.videoWidth) return;
          const now = performance.now();
          if (now - lastTs < frameGap) return;
          lastTs = now;

          const vw = video.videoWidth;
          const vh = video.videoHeight;
          const sw = SEG_WIDTH;
          const sh = Math.round((SEG_WIDTH * vh) / vw);
          if (small.width !== sw || small.height !== sh) {
            small.width = mask.width = sw;
            small.height = mask.height = sh;
            prevAlpha = null;
          }
          if (out.width !== vw || out.height !== vh) {
            out.width = vw;
            out.height = vh;
          }
          smallCtx.drawImage(video, 0, 0, sw, sh);

          const t0 = performance.now();
          const result = seg.segmentForVideo(small, now);
          const conf = result.confidenceMasks?.[0];
          if (!conf) return;
          const values = conf.getAsFloat32Array();
          // how much of the frame is "person"? A sudden collapse/explosion is a bad mask -> skip it
          let coverage = 0;
          for (let i = 0; i < values.length; i++) coverage += values[i] > 0.5 ? 1 : 0;
          coverage /= values.length;
          const glitch = prevAlpha && prevCoverage > 0.02 && (coverage < prevCoverage * 0.6 || coverage > prevCoverage * 1.6);
          if (glitch || coverage < 0.01) {
            result.close();
            prevCoverage = prevCoverage * 0.9 + coverage * 0.1; // adapt slowly if the change is real
            return; // keep showing the previous good frame
          }
          prevCoverage = coverage;
          const img = maskCtx.createImageData(sw, sh);
          const alpha = prevAlpha && prevAlpha.length === values.length ? prevAlpha : new Float32Array(values.length);
          for (let i = 0; i < values.length; i++) {
            // tight soft threshold (no background halo) + temporal smoothing (no edge flicker)
            const a = Math.min(1, Math.max(0, (values[i] - 0.5) / 0.3));
            alpha[i] = prevAlpha ? alpha[i] * 0.6 + a * 0.4 : a;
            const v = alpha[i] < 0.12 ? 0 : alpha[i]; // nothing faint survives -> background fully gone
            img.data[i * 4 + 3] = v * 255;
          }
          prevAlpha = alpha;
          result.close();
          maskCtx.putImageData(img, 0, 0);

          outCtx.globalCompositeOperation = 'source-over';
          outCtx.clearRect(0, 0, vw, vh);
          outCtx.drawImage(video, 0, 0, vw, vh);
          outCtx.globalCompositeOperation = 'destination-in';
          outCtx.imageSmoothingQuality = 'high';
          outCtx.drawImage(mask, 0, 0, vw, vh);
          outCtx.globalCompositeOperation = 'source-over';
          if (!firstMaskDrawn) {
            firstMaskDrawn = true;
            setMode('cutout'); // only now show the teacher — never with her background
          }

          // slow device: process fewer frames instead of ever showing the background
          const took = performance.now() - t0;
          frameGap = Math.min(120, Math.max(MIN_FRAME_GAP_MS, took * 1.6));
        };
        loop();
      })
      .catch(() => !stopped && setMode('plain'));

    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <div className={`relative ${className}`}>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className={
          mode === 'plain'
            ? 'h-full w-full rounded-[28px] object-cover object-top shadow-2xl ring-4 ring-black/20'
            : 'pointer-events-none absolute h-px w-px opacity-0'
        }
      />
      <canvas
        ref={canvasRef}
        className={mode === 'cutout' ? 'h-full w-full object-contain object-bottom drop-shadow-[0_18px_24px_rgba(0,0,0,0.45)]' : 'hidden'}
      />
      {mode === 'loading' && (
        <div className="absolute inset-x-0 bottom-12 mx-auto w-fit rounded-full bg-black/40 px-4 py-2 text-xs font-bold text-white backdrop-blur">
          Teacher is arriving…
        </div>
      )}
    </div>
  );
}
