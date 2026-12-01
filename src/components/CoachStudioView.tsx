import { useState } from 'react';
import {
  Bot,
  Copy,
  Download,
  FileJson,
  FileSpreadsheet,
  Flame,
  Heart,
  Sparkles,
  Trash2,
  Trophy,
} from 'lucide-react';
import type { AiSettings, CoachAiAnalysis, WorkoutSessionRecord } from '../types/workout';
import {
  analyzeSessionWithCoachAi,
  buildCoachAiPromptText,
  exportSessionCsv,
  exportSessionJson,
  exportSessionTcx,
} from '../services/coachAnalyzer';
import { formatDuration, formatPace } from '../services/hrController';
import { LiveTelemetryChart } from './LiveVisuals';

interface CoachStudioViewProps {
  sessions: WorkoutSessionRecord[];
  selectedSessionId: string | null;
  onSelectSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onGenerateDemoSession: () => void;
  onSaveAnalysis: (sessionId: string, analysis: CoachAiAnalysis) => void;
  aiSettings: AiSettings;
  onGoToSettings: () => void;
}

export function CoachStudioView({
  sessions,
  selectedSessionId,
  onSelectSession,
  onDeleteSession,
  onGenerateDemoSession,
  onSaveAnalysis,
  aiSettings,
  onGoToSettings,
}: CoachStudioViewProps) {
  const [analyzing, setAnalyzing] = useState(false);
  const [coachMsg, setCoachMsg] = useState<string | null>(null);

  const selected =
    sessions.find((s) => s.id === selectedSessionId) || sessions[0] || null;

  const avgPaceLabel =
    selected && selected.avgSpeedKmh > 0.3
      ? `${formatPace(3600 / selected.avgSpeedKmh)} /km`
      : '--';

  return (
    <>
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">
            <span className="icon-chip cyan">
              <Trophy size={16} />
            </span>
            Sessioni Registrate &amp; Esportazione ({sessions.length})
          </h2>
          <button className="btn btn-secondary btn-sm" onClick={onGenerateDemoSession}>
            <Flame size={14} /> Crea demo da Simulazione
          </button>
        </div>

        {sessions.length === 0 ? (
          <div className="alert alert-info">
            Nessuna corsa salvata ancora. Avvia un allenamento in <strong>Corsa Live</strong> (con
            il tapis o col Simulatore) e premi <strong>Stop</strong> o completalo per registrarlo
            qui, oppure clicca <strong>Crea demo da Simulazione</strong> per provare subito Export e
            Coach AI.
          </div>
        ) : (
          <div className="session-list">
            {sessions.map((s) => {
              const isSelected = selected?.id === s.id;
              return (
                <div
                  key={s.id}
                  className={`session-item ${isSelected ? 'selected' : ''}`}
                  onClick={() => {
                    onSelectSession(s.id);
                    setCoachMsg(null);
                  }}
                  role="button"
                  tabIndex={0}
                >
                  <div style={{ minWidth: 0 }}>
                    <div className="session-title">
                      {new Date(s.startedAt).toLocaleString('it-IT', {
                        day: '2-digit',
                        month: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}{' '}
                      · {s.distanceKm.toFixed(2)} km · {formatDuration(s.durationSec)}
                    </div>
                    <div className="session-sub">
                      {s.deviceName} · FC {s.avgHrBpm || '--'} bpm · In zona {s.hrTimeInZonePct}%
                      {s.aiAnalysis ? ` · Voto AI ${s.aiAnalysis.score}/100` : ''}
                    </div>
                  </div>
                  <button
                    className="btn btn-danger btn-sm"
                    title="Elimina sessione"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteSession(s.id);
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {selected && (
        <>
          <section className="card">
            <div className="card-header">
              <h2 className="card-title">
                <span className="icon-chip rose">
                  <Heart size={16} />
                </span>
                Telemetria &amp; Esportazione
              </h2>
              <span className="badge">{selected.samples.length} campioni</span>
            </div>

            <div className="kpi-grid" style={{ marginBottom: 12 }}>
              <div className="kpi-card">
                <span className="kpi-label">Distanza · Tempo</span>
                <div className="kpi-values">
                  <span className="kpi-smart">{selected.distanceKm.toFixed(2)} km</span>
                  <span className="kpi-legacy">{formatDuration(selected.durationSec)}</span>
                </div>
              </div>
              <div className="kpi-card rose">
                <span className="kpi-label">FC Media / Max</span>
                <div className="kpi-values">
                  <span className="kpi-smart" style={{ color: '#fb7185' }}>
                    {selected.avgHrBpm || '--'} bpm
                  </span>
                  <span className="kpi-legacy">
                    max {selected.maxHrBpm || '--'} · {selected.hrTimeInZonePct}% zona
                  </span>
                </div>
              </div>
              <div className="kpi-card cyan">
                <span className="kpi-label">Passo &amp; Velocità</span>
                <div className="kpi-values">
                  <span className="kpi-smart" style={{ color: '#38bdf8' }}>
                    {avgPaceLabel}
                  </span>
                  <span className="kpi-legacy">{selected.avgSpeedKmh.toFixed(1)} km/h</span>
                </div>
              </div>
              <div className="kpi-card amber">
                <span className="kpi-label">Pendenza Max</span>
                <div className="kpi-values">
                  <span className="kpi-smart" style={{ color: 'var(--amber)' }}>
                    {selected.maxInclinePct.toFixed(1)}%
                  </span>
                  <span className="kpi-legacy">
                    {selected.completed ? 'Completata' : 'Parziale'}
                  </span>
                </div>
              </div>
            </div>

            <LiveTelemetryChart samples={selected.samples} />

            <div className="export-grid" style={{ marginTop: 12 }}>
              <button
                className="btn btn-primary btn-sm"
                onClick={() => {
                  exportSessionTcx(selected);
                  setCoachMsg('File TCX scaricato (pronto per Strava / Garmin Connect).');
                }}
              >
                <Download size={14} /> Scarica TCX
              </button>
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  exportSessionCsv(selected);
                  setCoachMsg('File CSV scaricato.');
                }}
              >
                <FileSpreadsheet size={14} /> Scarica CSV
              </button>
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  exportSessionJson(selected);
                  setCoachMsg('File JSON completo scaricato.');
                }}
              >
                <FileJson size={14} /> Scarica JSON
              </button>
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  const text = buildCoachAiPromptText(selected);
                  navigator.clipboard
                    ?.writeText(text)
                    .then(() =>
                      setCoachMsg(
                        'Prompt completo copiato! Incollalo in qualsiasi chat AI esterna se vuoi.',
                      ),
                    )
                    .catch(() => setCoachMsg('Impossibile copiare negli appunti.'));
                }}
              >
                <Copy size={14} /> Copia Prompt AI
              </button>
            </div>

            {coachMsg && (
              <div className="alert alert-info" style={{ marginTop: 10 }}>
                {coachMsg}
              </div>
            )}
          </section>

          <section className="card">
            <div className="card-header">
              <h2 className="card-title">
                <span className="icon-chip green">
                  <Bot size={16} />
                </span>
                Analisi Coach AI ({aiSettings.provider.toUpperCase()})
              </h2>
              <button
                className="btn btn-primary btn-sm"
                disabled={analyzing || !aiSettings.apiKey.trim()}
                onClick={async () => {
                  setAnalyzing(true);
                  setCoachMsg(null);
                  try {
                    const analysis = await analyzeSessionWithCoachAi(selected, aiSettings);
                    onSaveAnalysis(selected.id, analysis);
                  } catch (err) {
                    setCoachMsg((err as Error).message);
                  } finally {
                    setAnalyzing(false);
                  }
                }}
              >
                <Sparkles size={14} />
                {analyzing
                  ? 'Analisi in corso...'
                  : selected.aiAnalysis
                    ? 'Rianalizza con Coach AI'
                    : 'Analizza con Coach AI'}
              </button>
            </div>

            {!aiSettings.apiKey.trim() && (
              <div className="alert alert-warn" style={{ marginBottom: 12 }}>
                Per l&apos;analisi automatica inserisci la tua API Key Gemini o OpenAI in{' '}
                <strong
                  style={{ cursor: 'pointer', textDecoration: 'underline' }}
                  onClick={onGoToSettings}
                >
                  Impostazioni
                </strong>{' '}
                (oppure usa <strong>Copia Prompt AI</strong> qui sopra).
              </div>
            )}

            {selected.aiAnalysis ? (
              <div className="coach-report">
                <div className="coach-score-row">
                  <div className="coach-score-badge">
                    <strong>{selected.aiAnalysis.score}</strong>
                    <span>/100</span>
                  </div>
                  <div>
                    <h3 className="coach-headline">{selected.aiAnalysis.headline}</h3>
                    <div className="coach-meta">
                      {selected.aiAnalysis.provider.toUpperCase()} · {selected.aiAnalysis.model} ·{' '}
                      {new Date(selected.aiAnalysis.analyzedAt).toLocaleString('it-IT')}
                    </div>
                  </div>
                </div>

                <p className="coach-para">{selected.aiAnalysis.summary}</p>

                <div className="coach-grid-2">
                  <div className="coach-box">
                    <h4>Risposta Cardiaca &amp; Zone</h4>
                    <p>{selected.aiAnalysis.hrZoneAnalysis}</p>
                  </div>
                  <div className="coach-box">
                    <h4>Passo, Velocità &amp; Pendenza</h4>
                    <p>{selected.aiAnalysis.paceInclineAnalysis}</p>
                  </div>
                </div>

                {selected.aiAnalysis.tips.length > 0 && (
                  <div className="coach-box" style={{ marginTop: 10 }}>
                    <h4>Consigli per il prossimo allenamento</h4>
                    <ul className="coach-tips">
                      {selected.aiAnalysis.tips.map((tip, i) => (
                        <li key={i}>{tip}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : (
              <p style={{ fontSize: '0.84rem', color: 'var(--muted)', margin: 0 }}>
                Premi <strong>Analizza con Coach AI</strong> per ottenere valutazione tecnica,
                analisi della deriva cardiaca, gestione ritmo/pendenza e 3 consigli mirati.
              </p>
            )}
          </section>
        </>
      )}
    </>
  );
}
