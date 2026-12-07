import { Router, type Request } from "express";
import {
  db, usersTable, coursesTable, courseEnrollmentsTable,
  examsTable, examQuestionsTable, examAttemptsTable,
} from "@workspace/db";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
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
    res.json({
      id: exam.id, title: exam.title, passScore: exam.passScore, courseId: exam.courseId,
      questions: qs.map((q) => ({ id: q.id, question: q.question, options: parseOptions(q.options) })),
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
    const answers = Array.isArray(req.body?.answers) ? req.body.answers : [];
    let correct = 0;
    qs.forEach((q, i) => { if (Number(answers[i]) === q.correctIndex) correct++; });
    const score = Math.round((correct / qs.length) * 100);
    const passed = score >= exam.passScore;
    await db.insert(examAttemptsTable).values({ examId: exam.id, userId: a.uid, score, passed });
    res.json({ score, passed, correct, total: qs.length, passScore: exam.passScore });
  } catch (e) {
    req.log.error(e);
    res.status(500).json({ error: "Error interno" });
  }
});

export default router;
