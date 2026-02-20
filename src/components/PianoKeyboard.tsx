import { useRef, useCallback, useEffect, useState } from 'react';

interface PianoKeyboardProps {
  onNoteOn: (note: string) => void;
  onNoteOff: (note: string) => void;
  disabled?: boolean;
}

const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const BLACK_INDICES = new Set([1, 3, 6, 8, 10]);
const OCTAVE_START = 3;
const OCTAVE_END = 5;

function buildKeys() {
  const keys: { note: string; isBlack: boolean; whiteIndex: number }[] = [];
  let whiteIdx = 0;
  for (let oct = OCTAVE_START; oct <= OCTAVE_END; oct++) {
    for (let i = 0; i < 12; i++) {
      const note = `${NOTES[i]}${oct}`;
      const isBlack = BLACK_INDICES.has(i);
      keys.push({ note, isBlack, whiteIndex: whiteIdx });
      if (!isBlack) whiteIdx++;
    }
  }
  return keys;
}

const ALL_KEYS = buildKeys();
const WHITE_KEYS = ALL_KEYS.filter((k) => !k.isBlack);
const BLACK_KEYS = ALL_KEYS.filter((k) => k.isBlack);
const TOTAL_WHITE = WHITE_KEYS.length;

export default function PianoKeyboard({
  onNoteOn,
  onNoteOff,
  disabled = false,
}: PianoKeyboardProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const activePointers = useRef<Map<number, string>>(new Map());
  const [activeNotes, setActiveNotes] = useState<Set<string>>(new Set());

  // Stable callback refs to avoid stale closures in pointer handlers
  const onNoteOnRef = useRef(onNoteOn);
  const onNoteOffRef = useRef(onNoteOff);
  useEffect(() => { onNoteOnRef.current = onNoteOn; }, [onNoteOn]);
  useEffect(() => { onNoteOffRef.current = onNoteOff; }, [onNoteOff]);

  const noteOn = useCallback((note: string) => {
    setActiveNotes((prev) => {
      if (prev.has(note)) return prev;
      const next = new Set(prev);
      next.add(note);
      return next;
    });
    onNoteOnRef.current(note);
  }, []);

  const noteOff = useCallback((note: string) => {
    setActiveNotes((prev) => {
      if (!prev.has(note)) return prev;
      const next = new Set(prev);
      next.delete(note);
      return next;
    });
    onNoteOffRef.current(note);
  }, []);

  const getNoteFromPoint = useCallback(
    (clientX: number, clientY: number): string | null => {
      const container = containerRef.current;
      if (!container) return null;

      const rect = container.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;

      if (x < 0 || x > rect.width || y < 0 || y > rect.height) return null;

      const whiteKeyWidth = rect.width / TOTAL_WHITE;
      const blackKeyHeight = rect.height * 0.6;

      // Check black keys first (on top)
      if (y < blackKeyHeight) {
        for (const key of BLACK_KEYS) {
          const noteIdx = NOTES.indexOf(key.note.replace(/\d/, ''));
          const octave = parseInt(key.note.slice(-1));
          const whitesBefore =
            (octave - OCTAVE_START) * 7 +
            NOTES.slice(0, noteIdx).filter((_, i) => !BLACK_INDICES.has(i))
              .length;
          const bkLeft = whitesBefore * whiteKeyWidth - whiteKeyWidth * 0.3;
          const bkRight = bkLeft + whiteKeyWidth * 0.6;

          if (x >= bkLeft && x <= bkRight) {
            return key.note;
          }
        }
      }

      const whiteIdx = Math.floor(x / whiteKeyWidth);
      if (whiteIdx >= 0 && whiteIdx < TOTAL_WHITE) {
        return WHITE_KEYS[whiteIdx].note;
      }

      return null;
    },
    []
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (disabled) return;
      e.preventDefault();
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      const note = getNoteFromPoint(e.clientX, e.clientY);
      if (note) {
        activePointers.current.set(e.pointerId, note);
        noteOn(note);
      }
    },
    [disabled, getNoteFromPoint, noteOn]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (disabled) return;
      if (!activePointers.current.has(e.pointerId)) return;
      const prevNote = activePointers.current.get(e.pointerId)!;
      const newNote = getNoteFromPoint(e.clientX, e.clientY);

      if (newNote !== prevNote) {
        activePointers.current.delete(e.pointerId);

        // Release old note only if no other pointer is holding it
        let otherHolds = false;
        activePointers.current.forEach((n) => {
          if (n === prevNote) otherHolds = true;
        });
        if (!otherHolds) noteOff(prevNote);

        if (newNote) {
          activePointers.current.set(e.pointerId, newNote);
          noteOn(newNote);
        }
      }
    },
    [disabled, getNoteFromPoint, noteOn, noteOff]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent) => {
      const note = activePointers.current.get(e.pointerId);
      activePointers.current.delete(e.pointerId);
      if (note) {
        let otherHolds = false;
        activePointers.current.forEach((n) => {
          if (n === note) otherHolds = true;
        });
        if (!otherHolds) noteOff(note);
      }
    },
    [noteOff]
  );

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      activePointers.current.forEach((note) => {
        onNoteOffRef.current(note);
      });
      activePointers.current.clear();
    };
  }, []);

  const whiteKeyWidth = 100 / TOTAL_WHITE;

  return (
    <div
      ref={containerRef}
      className={`piano-keyboard ${disabled ? 'piano-disabled' : ''}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onPointerLeave={handlePointerUp}
      style={{ touchAction: 'none' }}
    >
      {WHITE_KEYS.map((key, i) => {
        const isC = key.note.startsWith('C');
        return (
          <div
            key={key.note}
            className={`piano-key white-key ${activeNotes.has(key.note) ? 'active' : ''}`}
            style={{
              left: `${i * whiteKeyWidth}%`,
              width: `${whiteKeyWidth}%`,
            }}
            data-note={key.note}
          >
            {isC && <span className="key-label">{key.note}</span>}
          </div>
        );
      })}
      {BLACK_KEYS.map((key) => {
        const noteIdx = NOTES.indexOf(key.note.replace(/\d/, ''));
        const octave = parseInt(key.note.slice(-1));
        const whitesBefore =
          (octave - OCTAVE_START) * 7 +
          NOTES.slice(0, noteIdx).filter((_, i) => !BLACK_INDICES.has(i))
            .length;
        const left = whitesBefore * whiteKeyWidth - whiteKeyWidth * 0.3;

        return (
          <div
            key={key.note}
            className={`piano-key black-key ${activeNotes.has(key.note) ? 'active' : ''}`}
            style={{
              left: `${left}%`,
              width: `${whiteKeyWidth * 0.6}%`,
            }}
            data-note={key.note}
          />
        );
      })}
    </div>
  );
}
