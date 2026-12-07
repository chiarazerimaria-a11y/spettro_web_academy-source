import { Router, type Request } from "express";
import {
  db, usersTable, coursesTable, courseEnrollmentsTable,
  examsTable, examQuestionsTable, examAttemptsTable,
} from "@workspace/db";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { questionMeta } from "./questionMeta";
import { getSessionUserId } from "../middleware/requireUser";

const router = Router();

type Access = { ok: true; uid: number } | { ok: false; status: number; error: string };

async function checkAccess(req: Request, courseId: number): Promise<Access> {
  const uid = getSessionUserId(req);
  if (!uid) return { ok: false, status: 401, error: "Inicia sesion de nuevo" };
  if (!Number.isInteger(courseId) || courseId <= 0) return { ok: false, status: 404, error: "Curso no encontrado" };
  const [course] = await db.select().from(coursesTable).where(eq(coursesTable.id, courseId)).limit(1);
  if (!course) return { ok: false, status: 404, error: "Curso no encontrado" };
  const [enr] = await db.select({ id: courseEnrollmentsTable.id }).from(courseEnrollmentsTable)
    .where(and(eq(courseEnrollmentsTable.userId, uid), eq(courseEnrollmentsTable.courseId, courseId)))
    .limit(1);
  if (!enr) return { ok: false, status: 403, error: "Inscribete en el curso para ver sus examenes" };
  if (course.isPremium) {
    const [u] = await db.select({ tier: usersTable.subscriptionTier, exp: usersTable.subscriptionExpiresAt })
      .from(usersTable).where(eq(usersTable.id, uid)).limit(1);
    const expired = !!u?.exp && u.exp.getTime() < Date.now();
    if (!u || u.tier === "libre" || expired) {
      return { ok: false, status: 403, error: "Este curso requiere una suscripcion activa" };
    }
  }
  return { ok: true, uid };
}

async function loadExam(id: number) {
  if (!Number.isInteger(id) || id <= 0) return null;
  const [x] = await db.select().from(examsTable).where(eq(examsTable.id, id)).limit(1);
  return x ?? null;
}

function parseOptions(raw: string): string[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map(String) : [];
  } catch { return []; }
}

router.get("/student/courses/:id/exams", async (req, res) => {
  try {
    const courseId = Number(req.params.id);
    const a = await checkAccess(req, courseId);
    if (!a.ok) { res.status(a.status).json({ error: a.error }); return; }
    const exams = await db.select().from(examsTable)
      .where(eq(examsTable.courseId, courseId)).orderBy(asc(examsTable.id));
    const ids = exams.map((x) => x.id);
    const attempts = ids.length
      ? await db.select().from(examAttemptsTable)
          .where(and(eq(examAttemptsTable.userId, a.uid), inArray(examAttemptsTable.examId, ids)))
          .orderBy(desc(examAttemptsTable.createdAt))
      : [];
    res.json(exams.map((x) => {
      const mine = attempts.filter((t) => t.examId === x.id);
      return {
        id: x.id, title: x.title, passScore: x.passScore,
        attempts: mine.length,
        bestScore: mine.length ? Math.max(...mine.map((t) => t.score)) : null,
        passed: mine.some((t) => t.passed),
      };
    }));
  } catch (e) {
    req.log.error(e);
    res.status(500).json({ error: "Error interno" });
  }
});

router.get("/student/exams/:id", async (req, res) => {
  try {
    const exam = await loadExam(Number(req.params.id));
    if (!exam) { res.status(404).json({ error: "Examen no encontrado" }); return; }
    const a = await checkAccess(req, exam.courseId);
    if (!a.ok) { res.status(a.status).json({ error: a.error }); return; }
    const qs = await db.select().from(examQuestionsTable)
      .where(eq(examQuestionsTable.examId, exam.id))
      .orderBy(asc(examQuestionsTable.position), asc(examQuestionsTable.id));
    const meta = await questionMeta(exam.id);
    res.json({
      id: exam.id, title: exam.title, passScore: exam.passScore, courseId: exam.courseId,
      questions: qs.map((q) => {
        const m = meta.get(q.id);
        const qtype = m?.qtype ?? "multiple";
        return {
          id: q.id, question: q.question, qtype, code: m?.code ?? null,
          options: qtype === "multiple" ? parseOptions(q.options) : [],
          blanks: qtype === "blank" ? (m?.code ?? "").split("___").length - 1 : 0,
        };
      }),
    });
  } catch (e) {
    req.log.error(e);
    res.status(500).json({ error: "Error interno" });
  }
});

router.post("/student/exams/:id/submit", async (req, res) => {
  try {
    const exam = await loadExam(Number(req.params.id));
    if (!exam) { res.status(404).json({ error: "Examen no encontrado" }); return; }
    const a = await checkAccess(req, exam.courseId);
    if (!a.ok) { res.status(a.status).json({ error: a.error }); return; }
    const qs = await db.select().from(examQuestionsTable)
      .where(eq(examQuestionsTable.examId, exam.id))
      .orderBy(asc(examQuestionsTable.position), asc(examQuestionsTable.id));
    if (qs.length === 0) { res.status(400).json({ error: "Este examen aun no tiene preguntas" }); return; }
    const meta = await questionMeta(exam.id);
    const answers = Array.isArray(req.body?.answers) ? req.body.answers : [];
    const norm = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
    let correct = 0;
    let graded = 0;
    const opens: { qid: number; text: string }[] = [];
    qs.forEach((q, i) => {
      const t = meta.get(q.id)?.qtype ?? "multiple";
      const ans = answers[i];
      if (t === "open") { opens.push({ qid: q.id, text: String(ans ?? "").slice(0, 5000) }); return; }
      graded++;
      if (t === "blank") {
        const exp = parseOptions(q.options);
        const got = Array.isArray(ans) ? ans : [];
        if (exp.length > 0 && exp.every((e, k) => norm(e) === norm(got[k]))) correct++;
      } else if (ans !== null && ans !== undefined && Number(ans) === q.correctIndex) {
        correct++;
      }
    });
    const score = graded ? Math.round((correct / graded) * 100) : 0;
    const passed = graded > 0 && score >= exam.passScore;
    const [att] = await db.insert(examAttemptsTable).values({ examId: exam.id, userId: a.uid, score, passed })
      .returning({ id: examAttemptsTable.id });
    for (const o of opens) {
      await db.execute(sql`INSERT INTO exam_open_answers (exam_id, question_id, user_id, attempt_id, answer)
        VALUES (${exam.id}, ${o.qid}, ${a.uid}, ${att.id}, ${o.text})`);
    }
    res.json({ score, passed, correct, total: graded, passScore: exam.passScore, pendingReview: opens.length });
  } catch (e) {
    req.log.error(e);
    res.status(500).json({ error: "Error interno" });
  }
});

export default router;
