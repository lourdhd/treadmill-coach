import type {
  RouteElevationPoint,
  RouteGuideMode,
  WorkoutStep,
} from '../types/workout';

export interface ParsedGpxRoute {
  name: string;
  totalDistanceKm: number;
  elevationGainM: number;
  elevationLossM: number;
  minEleM: number;
  maxEleM: number;
  maxGradePct: number;
  profile: RouteElevationPoint[];
}

export interface RouteBuildOptions {
  startKm: number;
  endKm: number;
  segmentLengthKm: number;
  guideMode: RouteGuideMode;
  basePaceSecPerKm: number;
  hrMinBpm: number;
  hrMaxBpm: number;
  hrZoneName: string;
  downhillMode: 'zero' | 'offset1';
  maxInclinePct: number;
}

export interface BuiltRouteResult {
  steps: WorkoutStep[];
  slicedProfile: RouteElevationPoint[];
  stats: {
    distanceKm: number;
    gainM: number;
    lossM: number;
    maxInclinePct: number;
    blockCount: number;
  };
}

const clamp = (val: number, min: number, max: number) => Math.max(min, Math.min(max, val));
const roundToHalf = (val: number) => Math.round(val * 2) / 2;

export const ROMA_OSTIA_2024_RAW_POINTS: Array<[number, number]> = [
  [0, 40.4], [0.2, 36.8], [0.4, 22.4], [0.6, 23.9], [0.8, 34.3], [1, 33.2],
  [1.2, 33], [1.4, 32], [1.6, 27.2], [1.8, 21.3], [2, 28], [2.2, 27.6],
  [2.4, 25.3], [2.6, 23.4], [2.8, 20], [3, 19.8], [3.2, 22.8], [3.4, 18.4],
  [3.6, 20.4], [3.8, 18.9], [4, 19.1], [4.2, 19.7], [4.4, 15], [4.6, 17.2],
  [4.8, 24.7], [5, 26.6], [5.2, 20.9], [5.4, 18.4], [5.6, 21], [5.8, 28.8],
  [6, 34], [6.2, 41.5], [6.4, 42], [6.6, 44.4], [6.8, 44.9], [7, 45.6],
  [7.2, 45.8], [7.4, 47.6], [7.6, 47], [7.8, 49], [8, 49.7], [8.2, 50.6],
  [8.4, 49.3], [8.6, 41.8], [8.8, 32.7], [9, 27.9], [9.2, 30.7], [9.4, 28.5],
  [9.6, 25.3], [9.8, 20.3], [10, 16.7], [10.2, 12.4], [10.4, 13.2], [10.6, 16.9],
  [10.8, 26.4], [11, 36.8], [11.2, 45], [11.4, 55.4], [11.6, 65.1], [11.8, 57.8],
  [12, 57.2], [12.2, 61.4], [12.4, 65.3], [12.6, 66.1], [12.8, 65.3], [13, 66.3],
  [13.2, 63.3], [13.4, 59.4], [13.6, 52.8], [13.8, 44.4], [14, 36.4], [14.2, 30.1],
  [14.4, 28.3], [14.6, 26.8], [14.8, 24], [15, 22.4], [15.2, 20.8], [15.4, 16],
  [15.6, 14.7], [15.8, 13.9], [16, 15.2], [16.2, 12.8], [16.4, 12.1], [16.6, 11.3],
  [16.8, 11.5], [17, 10.4], [17.2, 7.4], [17.4, 7.1], [17.6, 7], [17.8, 6],
  [18, 5.9], [18.2, 5.7], [18.4, 5.6], [18.6, 6.8], [18.8, 9.2], [19, 9],
  [19.2, 12], [19.4, 13.2], [19.6, 12.9], [19.8, 11.8], [20, 11.2], [20.2, 14.5],
  [20.4, 12.8], [20.6, 9.4], [20.8, 9.8], [21, 9.3], [21.17, 4.8],
];

export function buildParsedRouteFromProfile(
  name: string,
  profile: RouteElevationPoint[],
): ParsedGpxRoute {
  if (profile.length < 2) {
    throw new Error('Profilo altimetrico insufficiente (almeno 2 punti richiesti).');
  }

  let elevationGainM = 0;
  let elevationLossM = 0;
  let minEleM = profile[0].eleM;
  let maxEleM = profile[0].eleM;
  let maxGradePct = 0;

  for (let i = 0; i < profile.length; i += 1) {
    const pt = profile[i];
    if (pt.eleM < minEleM) minEleM = pt.eleM;
    if (pt.eleM > maxEleM) maxEleM = pt.eleM;
    if (i > 0) {
      const prev = profile[i - 1];
      const de = pt.eleM - prev.eleM;
      const ddM = (pt.distKm - prev.distKm) * 1000;
      if (de > 0) elevationGainM += de;
      else elevationLossM += -de;
      if (ddM > 5) {
        const g = (de / ddM) * 100;
        if (g > maxGradePct) maxGradePct = g;
      }
    }
  }

  return {
    name,
    totalDistanceKm: Math.round(profile[profile.length - 1].distKm * 100) / 100,
    elevationGainM: Math.round(elevationGainM),
    elevationLossM: Math.round(elevationLossM),
    minEleM: Math.round(minEleM * 10) / 10,
    maxEleM: Math.round(maxEleM * 10) / 10,
    maxGradePct: Math.round(maxGradePct * 10) / 10,
    profile,
  };
}

export const ROMA_OSTIA_2024_ROUTE: ParsedGpxRoute = buildParsedRouteFromProfile(
  'Roma-Ostia 2024',
  ROMA_OSTIA_2024_RAW_POINTS.map(([distKm, eleM]) => ({ distKm, eleM })),
);

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

export function parseGpxXml(xmlText: string, fallbackName = 'Percorso GPX'): ParsedGpxRoute {
  const trkNameMatch = xmlText.match(/<trk>[\s\S]*?<name>([^<]+)<\/name>/i);
  const metaNameMatch = xmlText.match(/<metadata>[\s\S]*?<name>([^<]+)<\/name>/i);
  const anyNameMatch = xmlText.match(/<name>([^<]+)<\/name>/i);
  const routeName = decodeXmlEntities(
    trkNameMatch?.[1] || metaNameMatch?.[1] || anyNameMatch?.[1] || fallbackName,
  );

  const ptRegex =
    /<(?:trkpt|rtept)\b[^>]*\blat=["']([^"']+)["'][^>]*\blon=["']([^"']+)["'][^>]*>([\s\S]*?)<\/(?:trkpt|rtept)>/gi;
  const ptRegexAlt =
    /<(?:trkpt|rtept)\b[^>]*\blon=["']([^"']+)["'][^>]*\blat=["']([^"']+)["'][^>]*>([\s\S]*?)<\/(?:trkpt|rtept)>/gi;

  interface RawPoint {
    lat: number;
    lon: number;
    ele: number;
    distM: number;
  }

  const rawPoints: RawPoint[] = [];
  const R = 6371000;
  let totalDistM = 0;

  const pushPoint = (lat: number, lon: number, innerXml: string) => {
    const eleMatch = innerXml.match(/<ele>\s*([^<\s]+)\s*<\/ele>/i);
    if (!eleMatch) return;
    const ele = Number.parseFloat(eleMatch[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(ele)) return;

    if (rawPoints.length > 0) {
      const prev = rawPoints[rawPoints.length - 1];
      const dLat = ((lat - prev.lat) * Math.PI) / 180;
      const dLon = ((lon - prev.lon) * Math.PI) / 180;
      const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos((prev.lat * Math.PI) / 180) *
          Math.cos((lat * Math.PI) / 180) *
          Math.sin(dLon / 2) ** 2;
      const stepM = 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
      totalDistM += stepM;
    }

    rawPoints.push({ lat, lon, ele, distM: totalDistM });
  };

  let match: RegExpExecArray | null;
  while ((match = ptRegex.exec(xmlText)) !== null) {
    pushPoint(Number.parseFloat(match[1]), Number.parseFloat(match[2]), match[3]);
  }
  if (rawPoints.length < 2) {
    rawPoints.length = 0;
    totalDistM = 0;
    while ((match = ptRegexAlt.exec(xmlText)) !== null) {
      pushPoint(Number.parseFloat(match[2]), Number.parseFloat(match[1]), match[3]);
    }
  }

  if (rawPoints.length < 2) {
    throw new Error(
      'File GPX non valido o privo di dati altimetrici (<ele>). Servono almeno 2 punti traccia con quota.',
    );
  }

  const finalDistM = rawPoints[rawPoints.length - 1].distM;
  if (finalDistM < 100) {
    throw new Error('Percorso GPX troppo breve (< 100 m).');
  }

  // Resample every 200m with a centered +-120m moving-average window to remove GPS jitter
  const profile: RouteElevationPoint[] = [];
  for (let d = 0; d <= finalDistM; d += 200) {
    let sumEle = 0;
    let count = 0;
    for (let i = 0; i < rawPoints.length; i += 1) {
      if (Math.abs(rawPoints[i].distM - d) <= 120) {
        sumEle += rawPoints[i].ele;
        count += 1;
      }
    }
    if (count === 0) {
      // Fallback to nearest point
      let nearest = rawPoints[0];
      let bestDiff = Math.abs(nearest.distM - d);
      for (let i = 1; i < rawPoints.length; i += 1) {
        const diff = Math.abs(rawPoints[i].distM - d);
        if (diff < bestDiff) {
          bestDiff = diff;
          nearest = rawPoints[i];
        }
      }
      sumEle = nearest.ele;
      count = 1;
    }
    profile.push({
      distKm: Math.round(d / 10) / 100,
      eleM: Math.round((sumEle / count) * 10) / 10,
    });
  }

  const finalDistKm = Math.round(finalDistM / 10) / 100;
  if (profile[profile.length - 1].distKm < finalDistKm - 0.02) {
    profile.push({
      distKm: finalDistKm,
      eleM: Math.round(rawPoints[rawPoints.length - 1].ele * 10) / 10,
    });
  }

  return buildParsedRouteFromProfile(routeName || fallbackName, profile);
}

export function interpolateElevation(profile: RouteElevationPoint[], distKm: number): number {
  if (profile.length === 0) return 0;
  if (distKm <= profile[0].distKm) return profile[0].eleM;
  const last = profile[profile.length - 1];
  if (distKm >= last.distKm) return last.eleM;

  for (let i = 1; i < profile.length; i += 1) {
    const prev = profile[i - 1];
    const curr = profile[i];
    if (distKm <= curr.distKm) {
      const span = curr.distKm - prev.distKm;
      if (span <= 0) return curr.eleM;
      const ratio = (distKm - prev.distKm) / span;
      return prev.eleM + ratio * (curr.eleM - prev.eleM);
    }
  }
  return last.eleM;
}

function mapGradeToIncline(
  rawGradePct: number,
  downhillMode: 'zero' | 'offset1',
  maxInclinePct: number,
): number {
  if (downhillMode === 'zero') {
    return clamp(roundToHalf(Math.max(0, rawGradePct)), 0, maxInclinePct);
  }
  if (rawGradePct <= -0.8) return 0;
  if (rawGradePct <= -0.3) return 0.5;
  return clamp(roundToHalf(1.0 + Math.max(0, rawGradePct)), 0, maxInclinePct);
}

function formatRouteSegmentLabel(
  startKm: number,
  endKm: number,
  rawGradePct: number,
): string {
  const range = `Km ${startKm.toFixed(1)}–${endKm.toFixed(1)}`;
  if (rawGradePct >= 1.2) {
    return `${range} · Salita +${rawGradePct.toFixed(1)}%`;
  }
  if (rawGradePct >= 0.4) {
    return `${range} · Falsopiano +${rawGradePct.toFixed(1)}%`;
  }
  if (rawGradePct <= -0.8) {
    return `${range} · Discesa`;
  }
  return `${range} · Piano`;
}

export function buildRouteWorkoutSteps(
  route: ParsedGpxRoute,
  opts: RouteBuildOptions,
): BuiltRouteResult {
  const totalKm = route.totalDistanceKm;
  const startKm = clamp(Math.round(opts.startKm * 100) / 100, 0, Math.max(0, totalKm - 0.2));
  const endKm = clamp(Math.round(opts.endKm * 100) / 100, startKm + 0.2, totalKm);
  const segLen = clamp(opts.segmentLengthKm, 0.2, 2.0);
  const maxIncline = clamp(opts.maxInclinePct, 1, 15);

  interface RawChunk {
    startKm: number;
    endKm: number;
    eleStart: number;
    eleEnd: number;
    rawGradePct: number;
    inclinePct: number;
  }

  const rawChunks: RawChunk[] = [];
  let cursor = startKm;
  while (cursor < endKm - 0.02) {
    const next = Math.min(endKm, Math.round((cursor + segLen) * 100) / 100);
    const lenKm = next - cursor;
    if (lenKm < 0.05 && rawChunks.length > 0) {
      // Absorb tiny trailing tail into previous chunk
      const prev = rawChunks[rawChunks.length - 1];
      prev.endKm = endKm;
      prev.eleEnd = interpolateElevation(route.profile, endKm);
      const ddM = (prev.endKm - prev.startKm) * 1000;
      prev.rawGradePct = ddM > 0 ? ((prev.eleEnd - prev.eleStart) / ddM) * 100 : 0;
      prev.inclinePct = mapGradeToIncline(prev.rawGradePct, opts.downhillMode, maxIncline);
      break;
    }
    const eleStart = interpolateElevation(route.profile, cursor);
    const eleEnd = interpolateElevation(route.profile, next);
    const ddM = lenKm * 1000;
    const rawGradePct = ddM > 0 ? ((eleEnd - eleStart) / ddM) * 100 : 0;
    const inclinePct = mapGradeToIncline(rawGradePct, opts.downhillMode, maxIncline);
    rawChunks.push({
      startKm: cursor,
      endKm: next,
      eleStart,
      eleEnd,
      rawGradePct,
      inclinePct,
    });
    cursor = next;
  }

  // Merge adjacent chunks that have the exact same mapped inclinePct (cap merged length at 2.0 km)
  const merged: RawChunk[] = [];
  for (const ch of rawChunks) {
    const last = merged[merged.length - 1];
    if (
      last &&
      last.inclinePct === ch.inclinePct &&
      ch.endKm - last.startKm <= 2.01
    ) {
      last.endKm = ch.endKm;
      last.eleEnd = ch.eleEnd;
      const ddM = (last.endKm - last.startKm) * 1000;
      last.rawGradePct = ddM > 0 ? ((last.eleEnd - last.eleStart) / ddM) * 100 : 0;
    } else {
      merged.push({ ...ch });
    }
  }

  const basePace = clamp(Math.round(opts.basePaceSecPerKm), 180, 660);
  const steps: WorkoutStep[] = merged.map((seg, idx) => {
    const distKm = Math.round((seg.endKm - seg.startKm) * 100) / 100;
    const roundedGrade = Math.round(seg.rawGradePct * 10) / 10;
    const eleStart = Math.round(seg.eleStart * 10) / 10;
    const eleEnd = Math.round(seg.eleEnd * 10) / 10;
    const label = formatRouteSegmentLabel(seg.startKm, seg.endKm, roundedGrade);

    let targetType: WorkoutStep['targetType'] = 'pace';
    let targetMin = basePace - 5;
    let targetMax = basePace + 5;
    let zoneName: string | undefined;
    let inclineOnly = false;

    if (opts.guideMode === 'gap_pace') {
      const deltaGrade = Math.max(0, seg.rawGradePct);
      const gapPace = clamp(Math.round(basePace + deltaGrade * 19), 180, 660);
      targetMin = gapPace - 5;
      targetMax = gapPace + 5;
    } else if (opts.guideMode === 'hr_zone') {
      targetType = 'hr_zone';
      targetMin = Math.min(opts.hrMinBpm, opts.hrMaxBpm);
      targetMax = Math.max(opts.hrMinBpm, opts.hrMaxBpm);
      zoneName = opts.hrZoneName || 'Zona 2';
    } else if (opts.guideMode === 'incline_only') {
      targetMin = basePace;
      targetMax = basePace;
      inclineOnly = true;
    }

    return {
      id: `route-${Date.now()}-${idx}`,
      phaseType: 'run',
      label,
      durationType: 'distance',
      durationValue: distKm,
      targetType,
      targetMin,
      targetMax,
      ...(zoneName ? { zoneName } : {}),
      inclinePct: seg.inclinePct,
      ...(inclineOnly ? { inclineOnly: true } : {}),
      elevationStartM: eleStart,
      elevationEndM: eleEnd,
      rawGradePct: roundedGrade,
    };
  });

  // Compute sliced elevation profile & summary stats
  const slicedProfile: RouteElevationPoint[] = [
    { distKm: startKm, eleM: Math.round(interpolateElevation(route.profile, startKm) * 10) / 10 },
    ...route.profile.filter((p) => p.distKm > startKm && p.distKm < endKm),
    { distKm: endKm, eleM: Math.round(interpolateElevation(route.profile, endKm) * 10) / 10 },
  ];

  let gainM = 0;
  let lossM = 0;
  for (let i = 1; i < slicedProfile.length; i += 1) {
    const de = slicedProfile[i].eleM - slicedProfile[i - 1].eleM;
    if (de > 0) gainM += de;
    else lossM += -de;
  }

  const maxInclineUsed = steps.reduce((mx, s) => Math.max(mx, s.inclinePct ?? 0), 0);

  return {
    steps,
    slicedProfile,
    stats: {
      distanceKm: Math.round((endKm - startKm) * 100) / 100,
      gainM: Math.round(gainM),
      lossM: Math.round(lossM),
      maxInclinePct: maxInclineUsed,
      blockCount: steps.length,
    },
  };
}
