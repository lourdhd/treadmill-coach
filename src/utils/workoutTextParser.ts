import type { PhaseType, WorkoutStep } from '../types/workout';
import { formatPace } from '../services/hrController';

export interface TextParseError {
  line: number;
  text: string;
  message: string;
}

export interface TextParseResult {
  steps: WorkoutStep[];
  errors: TextParseError[];
  totalDistanceKm: number;
  estimatedDurationMin: number;
}

export const EXAMPLE_TEXT_400M = `Riscaldamento: 2km @ 6:10-6:25
Riposo: 90s @ camminata
5x (
  Ripetuta 400m: 400m @ 4:30-4:50
  Camminata riposo: 60s @ camminata
)
Riposo tra serie: 60s @ camminata
5x (
  Ripetuta 400m: 400m @ 4:30-4:50
  Camminata riposo: 60s @ camminata
)
Riposo finale: 60s @ camminata
Defaticamento: 1.5km @ 6:10-6:25`;

const DEFAULT_ZONE_RANGES: Record<number, { min: number; max: number; name: string }> = {
  1: { min: 125, max: 142, name: 'Zona 1' },
  2: { min: 143, max: 153, name: 'Zona 2' },
  3: { min: 154, max: 162, name: 'Zona 3' },
  4: { min: 163, max: 174, name: 'Zona 4' },
  5: { min: 175, max: 190, name: 'Zona 5' },
};

function parseDecimal(raw: string): number {
  return Number.parseFloat(raw.replace(',', '.'));
}

function parsePaceToken(token: string): number | null {
  const m = token.trim().match(/^(\d{1,2})\s*[:']\s*(\d{2})(?:["″])?$/);
  if (!m) return null;
  const min = Number.parseInt(m[1], 10);
  const sec = Number.parseInt(m[2], 10);
  if (sec >= 60) return null;
  const total = min * 60 + sec;
  if (total < 120 || total > 1500) return null;
  return total;
}

function inferPhaseType(label: string, isWalk: boolean): PhaseType {
  const low = label.toLowerCase();
  if (/riscald|warm/.test(low)) return 'warmup';
  if (/defatic|cool/.test(low)) return 'cooldown';
  if (/recuper|recov/.test(low)) return 'recovery';
  if (isWalk || /riposo|cammin|rest|walk|pausa/.test(low)) return 'rest';
  return 'run';
}

function parseDurationPart(
  raw: string,
): { durationType: 'distance' | 'time'; durationValue: number } | null {
  const s = raw.trim();
  if (!s) return null;

  // Distance: km
  const kmMatch = s.match(/(\d+(?:[.,]\d+)?)\s*km\b/i);
  if (kmMatch) {
    const val = parseDecimal(kmMatch[1]);
    if (val > 0) return { durationType: 'distance', durationValue: Math.round(val * 1000) / 1000 };
  }

  // Distance: meters (m, mt, metri — exclude min)
  const mMatch = s.match(/(\d+(?:[.,]\d+)?)\s*(?:metri|mt|m)\b(?!in)/i);
  if (mMatch) {
    const val = parseDecimal(mMatch[1]);
    if (val > 0) return { durationType: 'distance', durationValue: Math.round((val / 1000) * 1000) / 1000 };
  }

  // Time: mm:ss
  const mmssMatch = s.match(/(\d{1,3})\s*:\s*(\d{2})\b/);
  if (mmssMatch) {
    const min = Number.parseInt(mmssMatch[1], 10);
    const sec = Number.parseInt(mmssMatch[2], 10);
    if (sec < 60 && min * 60 + sec > 0) {
      return { durationType: 'time', durationValue: min * 60 + sec };
    }
  }

  // Time: minutes (min, minuti, ')
  const minMatch = s.match(/(\d+(?:[.,]\d+)?)\s*(?:minuti|min|')\b/i);
  if (minMatch) {
    const val = parseDecimal(minMatch[1]);
    if (val > 0) return { durationType: 'time', durationValue: Math.round(val * 60) };
  }

  // Time: seconds (s, sec, secondi)
  const secMatch = s.match(/(\d+(?:[.,]\d+)?)\s*(?:secondi|sec|s)\b/i);
  if (secMatch) {
    const val = parseDecimal(secMatch[1]);
    if (val > 0) return { durationType: 'time', durationValue: Math.round(val) };
  }

  return null;
}

function parseTargetPart(raw: string): {
  targetType: 'pace' | 'hr_zone';
  targetMin: number;
  targetMax: number;
  zoneName?: string;
  isWalk: boolean;
} | null {
  const s = raw.trim();
  if (!s) return null;

  if (/cammin|walk|riposo|rest|recupero\s*attivo/i.test(s) && !/\d+\s*:\s*\d{2}|\d+\s*km\/h|z[1-5]/i.test(s)) {
    return { targetType: 'pace', targetMin: 720, targetMax: 720, isWalk: true };
  }

  // HR Zone: e.g. "Z2", "Zona 2", "Z2 143-153", "143-153 bpm"
  const zMatch = s.match(/\b(?:zona|z)\s*([1-5])\b/i);
  const bpmRangeMatch = s.match(/(\d{2,3})\s*[-–]\s*(\d{2,3})(?:\s*bpm)?/i);
  const singleBpmMatch = s.match(/(\d{2,3})\s*bpm\b/i);

  if (zMatch || /bpm/i.test(s)) {
    if (bpmRangeMatch) {
      const a = Number.parseInt(bpmRangeMatch[1], 10);
      const b = Number.parseInt(bpmRangeMatch[2], 10);
      const zNum = zMatch ? Number.parseInt(zMatch[1], 10) : undefined;
      return {
        targetType: 'hr_zone',
        targetMin: Math.min(a, b),
        targetMax: Math.max(a, b),
        zoneName: zNum ? `Zona ${zNum}` : undefined,
        isWalk: false,
      };
    }
    if (zMatch) {
      const zNum = Number.parseInt(zMatch[1], 10);
      const def = DEFAULT_ZONE_RANGES[zNum];
      return {
        targetType: 'hr_zone',
        targetMin: def.min,
        targetMax: def.max,
        zoneName: def.name,
        isWalk: false,
      };
    }
    if (singleBpmMatch) {
      const bpm = Number.parseInt(singleBpmMatch[1], 10);
      return {
        targetType: 'hr_zone',
        targetMin: Math.max(80, bpm - 5),
        targetMax: Math.min(210, bpm + 5),
        isWalk: false,
      };
    }
  }

  // Speed km/h
  const speedRangeMatch = s.match(/(\d+(?:[.,]\d+)?)(?:\s*[-–]\s*(\d+(?:[.,]\d+)?))?\s*km\/h\b/i);
  if (speedRangeMatch) {
    const v1 = parseDecimal(speedRangeMatch[1]);
    const v2 = speedRangeMatch[2] ? parseDecimal(speedRangeMatch[2]) : v1;
    const fastKmh = Math.max(v1, v2);
    const slowKmh = Math.min(v1, v2);
    if (fastKmh > 0 && slowKmh > 0) {
      return {
        targetType: 'pace',
        targetMin: Math.round(3600 / fastKmh),
        targetMax: Math.round(3600 / slowKmh),
        isWalk: false,
      };
    }
  }

  // Pace range or single pace: e.g. "4:30-4:50", "4'40\"/km", "6:10 - 6:25 /km"
  const cleanedPace = s.replace(/\/km\b/gi, '').trim();
  const rangeMatch = cleanedPace.match(
    /(\d{1,2}\s*[:']\s*\d{2}(?:["″])?)\s*[-–]\s*(\d{1,2}\s*[:']\s*\d{2}(?:["″])?)/,
  );
  if (rangeMatch) {
    const p1 = parsePaceToken(rangeMatch[1]);
    const p2 = parsePaceToken(rangeMatch[2]);
    if (p1 !== null && p2 !== null) {
      return {
        targetType: 'pace',
        targetMin: Math.min(p1, p2),
        targetMax: Math.max(p1, p2),
        isWalk: false,
      };
    }
  }

  const singlePaceMatch = cleanedPace.match(/(\d{1,2}\s*[:']\s*\d{2}(?:["″])?)/);
  if (singlePaceMatch) {
    const p = parsePaceToken(singlePaceMatch[1]);
    if (p !== null) {
      return {
        targetType: 'pace',
        targetMin: p,
        targetMax: p,
        isWalk: false,
      };
    }
  }

  return null;
}

function parseSingleStepLine(
  lineText: string,
  lineNum: number,
  stepCounter: { n: number },
): { step?: WorkoutStep; error?: TextParseError } {
  let work = lineText.trim();

  // Extract optional incline: e.g. "+1.5%", "pendenza 2%", "inc 1.5%"
  let inclinePct: number | undefined;
  const incKeywordMatch = work.match(/\b(?:pendenza|inc(?:line)?)\s*([+-]?\d+(?:[.,]\d+)?)\s*%?/i);
  if (incKeywordMatch) {
    const v = parseDecimal(incKeywordMatch[1]);
    if (Number.isFinite(v)) inclinePct = Math.max(0, Math.min(15, v));
    work = work.replace(incKeywordMatch[0], ' ').trim();
  } else {
    const pctMatch = work.match(/([+-]?\d+(?:[.,]\d+)?)\s*%/);
    if (pctMatch) {
      const v = parseDecimal(pctMatch[1]);
      if (Number.isFinite(v)) inclinePct = Math.max(0, Math.min(15, v));
      work = work.replace(pctMatch[0], ' ').trim();
    }
  }

  // Optional Label: rest (only when ':' is not part of a time/pace like 4:40 or 1:30)
  let label = '';
  const labelMatch = work.match(/^([^:@0-9][^:@]{0,42}?):\s+(.+)$/);
  if (labelMatch) {
    label = labelMatch[1].trim();
    work = labelMatch[2].trim();
  }

  const atIdx = work.indexOf('@');
  let durationPart = '';
  let targetPart = '';

  if (atIdx !== -1) {
    durationPart = work.slice(0, atIdx).trim();
    targetPart = work.slice(atIdx + 1).trim();
  } else {
    durationPart = work;
    if (/cammin|walk|riposo|rest/i.test(work) || /cammin|walk|riposo|rest/i.test(label)) {
      targetPart = 'camminata';
    } else {
      return {
        error: {
          line: lineNum,
          text: lineText,
          message: 'Manca il target dopo "@" (es. @ 4:40, @ Z2 143-153 bpm, o @ camminata).',
        },
      };
    }
  }

  const dur = parseDurationPart(durationPart);
  if (!dur) {
    return {
      error: {
        line: lineNum,
        text: lineText,
        message: 'Durata non riconosciuta (usa es. 2km, 400m, 90s, 10min).',
      },
    };
  }

  const tgt = parseTargetPart(targetPart);
  if (!tgt) {
    return {
      error: {
        line: lineNum,
        text: lineText,
        message: 'Target non riconosciuto (usa es. 4:40, 4:30-4:50, 12.5 km/h, Z2 143-153, camminata).',
      },
    };
  }

  const phaseType = inferPhaseType(label || durationPart, tgt.isWalk);
  const finalLabel =
    label ||
    (phaseType === 'warmup'
      ? 'Riscaldamento'
      : phaseType === 'cooldown'
        ? 'Defaticamento'
        : phaseType === 'rest'
          ? 'Camminata riposo'
          : phaseType === 'recovery'
            ? 'Recupero'
            : tgt.targetType === 'hr_zone'
              ? `Corsa (${tgt.zoneName || 'Zona FC'})`
              : 'Corsa');

  stepCounter.n += 1;
  return {
    step: {
      id: `txt-${Date.now()}-${stepCounter.n}`,
      phaseType,
      label: finalLabel,
      durationType: dur.durationType,
      durationValue: dur.durationValue,
      targetType: tgt.targetType,
      targetMin: tgt.targetMin,
      targetMax: tgt.targetMax,
      ...(tgt.zoneName ? { zoneName: tgt.zoneName } : {}),
      ...(inclinePct !== undefined ? { inclinePct } : { inclinePct: 0 }),
    },
  };
}

interface ParsedNode {
  kind: 'step' | 'repeat';
  line: number;
  raw: string;
  count?: number;
  children?: ParsedNode[];
}

export function parseWorkoutText(raw: string): TextParseResult {
  const lines = raw.split(/\r?\n/);
  const errors: TextParseError[] = [];
  const rootNodes: ParsedNode[] = [];
  const stack: Array<{ count: number; line: number; raw: string; children: ParsedNode[] }> = [];

  const targetList = () => (stack.length > 0 ? stack[stack.length - 1].children : rootNodes);

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1;
    const trimmed = lines[idx].trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;

    // Closing repeat block: ) or }
    if (/^[)}]$/.test(trimmed)) {
      if (stack.length === 0) {
        errors.push({ line: lineNum, text: trimmed, message: 'Parentesi di chiusura inattesa.' });
      } else {
        const closed = stack.pop()!;
        targetList().push({
          kind: 'repeat',
          line: closed.line,
          raw: closed.raw,
          count: closed.count,
          children: closed.children,
        });
      }
      continue;
    }

    // Opening multi-line repeat block: 5x ( or Ripeti 5x { or x5 (
    const openMatch = trimmed.match(/^(?:ripeti\s+)?(?:x\s*(\d+)|(\d+)\s*x)\s*[({]$/i);
    if (openMatch) {
      const count = Math.max(1, Math.min(50, Number.parseInt(openMatch[1] || openMatch[2], 10)));
      stack.push({ count, line: lineNum, raw: trimmed, children: [] });
      continue;
    }

    // Inline repeat line: 5x [400m @ 4:40 + 60s @ camminata]
    const inlineMatch = trimmed.match(/^(?:ripeti\s+)?(?:x\s*(\d+)|(\d+)\s*x)\s*\[(.+)\]$/i);
    if (inlineMatch) {
      const count = Math.max(1, Math.min(50, Number.parseInt(inlineMatch[1] || inlineMatch[2], 10)));
      const parts = inlineMatch[3]
        .split(/[+;]/)
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length === 0) {
        errors.push({ line: lineNum, text: trimmed, message: 'Blocco ripetuto inline vuoto.' });
      } else {
        targetList().push({
          kind: 'repeat',
          line: lineNum,
          raw: trimmed,
          count,
          children: parts.map((p) => ({ kind: 'step', line: lineNum, raw: p })),
        });
      }
      continue;
    }

    targetList().push({ kind: 'step', line: lineNum, raw: trimmed });
  }

  while (stack.length > 0) {
    const unclosed = stack.pop()!;
    errors.push({
      line: unclosed.line,
      text: unclosed.raw,
      message: 'Blocco ripetuto aperto ma non chiuso con ")".',
    });
  }

  const steps: WorkoutStep[] = [];
  const stepCounter = { n: 0 };

  const expandNodes = (nodes: ParsedNode[], repeatTag?: { repIdx: number; repTotal: number }) => {
    for (const node of nodes) {
      if (node.kind === 'repeat') {
        const count = node.count || 1;
        for (let r = 1; r <= count; r++) {
          expandNodes(node.children || [], { repIdx: r, repTotal: count });
        }
      } else {
        const res = parseSingleStepLine(node.raw, node.line, stepCounter);
        if (res.error) {
          errors.push(res.error);
        } else if (res.step) {
          const st = res.step;
          if (repeatTag && repeatTag.repTotal > 1) {
            st.label = `${st.label} (${repeatTag.repIdx}/${repeatTag.repTotal})`;
          }
          steps.push(st);
        }
      }
    }
  };

  expandNodes(rootNodes);

  let totalDistanceKm = 0;
  let estimatedSec = 0;
  for (const s of steps) {
    const avgPace =
      s.targetType === 'pace' ? (s.targetMin + s.targetMax) / 2 : 360;
    if (s.durationType === 'distance') {
      totalDistanceKm += s.durationValue;
      estimatedSec += s.durationValue * avgPace;
    } else {
      estimatedSec += s.durationValue;
      totalDistanceKm += s.durationValue / Math.max(180, avgPace);
    }
  }

  return {
    steps,
    errors,
    totalDistanceKm: Math.round(totalDistanceKm * 100) / 100,
    estimatedDurationMin: Math.max(1, Math.round(estimatedSec / 60)),
  };
}

export function formatWorkoutToText(steps: WorkoutStep[]): string {
  return steps
    .map((s) => {
      const dur =
        s.durationType === 'distance'
          ? s.durationValue < 1
            ? `${Math.round(s.durationValue * 1000)}m`
            : `${s.durationValue}km`
          : s.durationValue >= 60 && s.durationValue % 60 === 0
            ? `${s.durationValue / 60}min`
            : `${s.durationValue}s`;

      let tgt = '';
      if (s.targetType === 'hr_zone') {
        const z = s.zoneName ? `${s.zoneName.replace(/zona\s*/i, 'Z')} ` : '';
        tgt = `${z}${s.targetMin}-${s.targetMax} bpm`;
      } else if (s.targetMin >= 700 && s.phaseType === 'rest') {
        tgt = 'camminata';
      } else {
        const pMin = formatPace(s.targetMin).replace("'", ':').replace('"', '');
        const pMax = formatPace(s.targetMax).replace("'", ':').replace('"', '');
        tgt = s.targetMin === s.targetMax ? pMin : `${pMin}-${pMax}`;
      }

      const inc = s.inclinePct && s.inclinePct > 0 ? ` +${s.inclinePct}%` : '';
      return `${s.label}: ${dur} @ ${tgt}${inc}`;
    })
    .join('\n');
}
