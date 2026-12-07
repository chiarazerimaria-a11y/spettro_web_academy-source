import { useEffect, useState } from "react";
import { Link, useRoute } from "wouter";
import { PublicNav } from "@/components/PublicNav";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ClipboardCheck, ArrowLeft } from "lucide-react";

const BASE = import.meta.env.BASE_URL;

interface ExamRow { id: number; title: string; passScore: number; attempts: number; bestScore: number | null; passed: boolean }
interface ExamFull { id: number; title: string; passScore: number; questions: { id: number; question: string; options: string[] }[] }
interface Result { score: number; passed: boolean; correct: number; total: number; passScore: number }

async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const r = await fetch(BASE + "api" + path, {
    method,
    credentials: "include",
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d as { error?: string }).error || "Error");
  return d as T;
}

export default function Examenes() {
  const [, params] = useRoute("/examenes/:courseId");
  const courseId = Number(params?.courseId);
  const [list, setList] = useState<ExamRow[]>([]);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);
  const [exam, setExam] = useState<ExamFull | null>(null);
  const [answers, setAnswers] = useState<number[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  const [sending, setSending] = useState(false);

  const loadList = () => {
    setLoading(true);
    call<ExamRow[]>("/student/courses/" + courseId + "/exams")
      .then((d) => { setList(d); setErr(""); })
      .catch((e) => setErr((e as Error).message))
      .finally(() => setLoading(false));
  };
  useEffect(() => { if (courseId) loadList(); }, [courseId]);

  const start = async (id: number) => {
    setErr(""); setResult(null);
    try {
      const x = await call<ExamFull>("/student/exams/" + id);
      setExam(x);
      setAnswers(x.questions.map(() => -1));
    } catch (e) { setErr((e as Error).message); }
  };

  const submit = async () => {
    if (!exam) return;
    if (answers.some((a) => a < 0)) { setErr("Responde todas las preguntas antes de enviar."); return; }
    setSending(true); setErr("");
    try {
      setResult(await call<Result>("/student/exams/" + exam.id + "/submit", "POST", { answers }));
    } catch (e) { setErr((e as Error).message); } finally { setSending(false); }
  };

  const back = () => { setExam(null); setResult(null); loadList(); };

  return (
    <div className="min-h-screen bg-background">
      <PublicNav />
      <div className="max-w-3xl mx-auto px-4 pt-24 pb-16 space-y-5">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-2xl font-mono font-bold text-primary flex items-center gap-2">
            <ClipboardCheck className="h-6 w-6" /> Examenes
          </h1>
          <Link href="/mis-clases">
            <Button variant="outline" size="sm" className="font-mono text-xs gap-1">
              <ArrowLeft className="h-3 w-3" /> Mis clases
            </Button>
          </Link>
        </div>

        {err && <div className="text-xs text-red-400 font-mono">{err}</div>}

        {!exam && (loading ? (
          <div className="text-center font-mono text-sm text-muted-foreground p-6">Cargando...</div>
        ) : list.length === 0 && !err ? (
          <div className="rounded-lg border border-border/30 p-6 text-center font-mono text-sm text-muted-foreground">
            Este curso todavia no tiene examenes.
          </div>
        ) : (
          <div className="space-y-3">
            {list.map((x) => (
              <div key={x.id} className="rounded-lg border border-border/30 p-4 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-mono font-bold truncate">{x.title}</div>
                  <div className="text-[11px] text-muted-foreground mt-0.5">
                    Aprueba con {x.passScore}% - intentos: {x.attempts}
                    {x.bestScore !== null ? " - mejor nota: " + x.bestScore + "%" : ""}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {x.passed && <Badge variant="outline" className="border-green-500/30 text-green-400">aprobado</Badge>}
                  <Button size="sm" className="font-mono text-xs font-bold" onClick={() => start(x.id)}>
                    {x.attempts > 0 ? "REINTENTAR" : "EMPEZAR"}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        ))}

        {exam && !result && (
          <div className="space-y-4">
            <div className="font-mono font-bold text-lg">{exam.title}</div>
            {exam.questions.length === 0 && (
              <div className="text-sm text-muted-foreground font-mono">Este examen aun no tiene preguntas.</div>
            )}
            {exam.questions.map((q, i) => (
              <div key={q.id} className="rounded-lg border border-border/30 p-4 space-y-2">
                <div className="font-mono text-sm">{i + 1}. {q.question}</div>
                {q.options.map((o, j) => (
                  <label key={j} className="flex items-center gap-2 text-sm cursor-pointer">
                    <input
                      type="radio"
                      name={"q" + q.id}
                      checked={answers[i] === j}
                      onChange={() => { const n = [...answers]; n[i] = j; setAnswers(n); }}
                    />
                    <span>{o}</span>
                  </label>
                ))}
              </div>
            ))}
            <div className="flex gap-2">
              <Button variant="outline" size="sm" className="font-mono text-xs" onClick={back}>CANCELAR</Button>
              {exam.questions.length > 0 && (
                <Button size="sm" className="font-mono text-xs font-bold" disabled={sending} onClick={submit}>
                  {sending ? "ENVIANDO..." : "ENVIAR EXAMEN"}
                </Button>
              )}
            </div>
          </div>
        )}

        {exam && result && (
          <div className="rounded-lg border border-border/30 p-6 text-center space-y-3">
            <div className={"text-4xl font-mono font-bold " + (result.passed ? "text-green-400" : "text-red-400")}>
              {result.score}%
            </div>
            <div className="font-mono text-sm">
              {result.passed ? "Aprobado" : "No aprobado"} - {result.correct} de {result.total} correctas
              (minimo {result.passScore}%)
            </div>
            <div className="flex justify-center gap-2">
              <Button variant="outline" size="sm" className="font-mono text-xs" onClick={back}>VOLVER</Button>
              {!result.passed && (
                <Button size="sm" className="font-mono text-xs font-bold" onClick={() => start(exam.id)}>REINTENTAR</Button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
