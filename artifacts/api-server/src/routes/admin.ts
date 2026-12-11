import { sql as sqlRole } from "drizzle-orm";
import { Router, type IRouter } from "express";
import { db, subscribersTable, coursesTable, paymentsTable, machinesTable, affiliatesTable, usersTable, applicationsTable, courseSubmissionsTable, labMachinesTable, ctfMissionsTable, squadsTable, tournamentRoomsTable, spettroWalletsTable, spettroTransactionsTable, ghcTransactionsTable, machinePurchasesTable, courseLessonsTable, examsTable, examQuestionsTable, examAttemptsTable } from "@workspace/db";
import { eq, desc, sql, asc, and, like } from "drizzle-orm";
import { sanitizeStr } from "../middleware/sanitize";
import { notifyEmail } from "./subscriptions";
import { creditGhc } from "../ghc";
import {
  CreateSubscriberBody, UpdateSubscriberBody,
  CreateCourseBody, UpdateCourseBody,
  CreatePaymentBody, UpdatePaymentBody,
  CreateMachineBody, UpdateMachineBody,
} from "@workspace/api-zod";

const router: IRouter = Router();

const toSubscriber = (r: typeof subscribersTable.$inferSelect) => ({
  id: r.id,
  name: r.name,
  email: r.email,
  status: r.status,
  plan: r.plan,
  notes: r.notes,
  joinedAt: r.joinedAt.toISOString(),
});
const toCourse = (r: typeof coursesTable.$inferSelect) => ({
  id: r.id,
  title: r.title,
  description: r.description,
  price: Number(r.price),
  level: r.level,
  durationHours: r.durationHours,
  videoUrl: r.videoUrl,
  published: r.published,
  instructor: r.instructor,
  instructorId: r.instructorId,
  category: r.category,
  createdAt: r.createdAt.toISOString(),
});
const COURSE_CATEGORIES = ["general", "fundamentos", "web", "windows", "redes", "reversing", "bug_bounty", "certificacion"];
function cleanCategory(v: unknown): string {
  const s = String(v ?? "").trim().toLowerCase();
  return COURSE_CATEGORIES.includes(s) ? s : "general";
}
const toPayment = (r: typeof paymentsTable.$inferSelect) => ({
  id: r.id,
  subscriberId: r.subscriberId,
  subscriberName: r.subscriberName,
  amount: Number(r.amount),
  method: r.method,
  status: r.status,
  reference: r.reference,
  bank: r.bank,
  createdAt: r.createdAt.toISOString(),
});
const toMachine = (r: typeof machinesTable.$inferSelect) => ({
  id: r.id,
  name: r.name,
  platform: r.platform,
  difficulty: r.difficulty,
  status: r.status,
  points: r.points,
  ip: r.ip,
  os: r.os,
  techniques: r.techniques,
  writeupUrl: r.writeupUrl,
  videoUrl: r.videoUrl,
  createdAt: r.createdAt.toISOString(),
});

// Summary
const PACK_EUR_CENTS: Record<string, number> = { STARTER: 100, HACKER: 450, ELITE: 1000, MASTER: 2000 };

router.get("/admin/summary", async (_req, res) => {
  const [subs, courses, payments, machines, wallets, spcTx] = await Promise.all([
    db.select().from(subscribersTable),
    db.select().from(coursesTable),
    db.select().from(paymentsTable),
    db.select().from(machinesTable),
    db.select().from(spettroWalletsTable),
    db.select().from(spettroTransactionsTable),
  ]);
  const recent = [...subs].sort((a, b) => +b.joinedAt - +a.joinedAt).slice(0, 5).map(toSubscriber);

  const subscriptionRevenue = payments.filter((p) => p.status === "pagado").reduce((s, p) => s + Number(p.amount), 0);

  const spcRevenueCents = spcTx
    .filter((t) => t.type === "purchase")
    .reduce((s, t) => {
      const match = /^Pack (\w+):/.exec(t.description);
      const label = match?.[1];
      return s + (label && PACK_EUR_CENTS[label] ? PACK_EUR_CENTS[label] : 0);
    }, 0);
  const spcRevenue = spcRevenueCents / 100;

  const totalSpcBalance = wallets.reduce((s, w) => s + w.balance, 0);
  const totalGhcBalance = wallets.reduce((s, w) => s + w.ghcBalance, 0);

  res.json({
    totalSubscribers: subs.length,
    activeSubscribers: subs.filter((s) => s.status === "active").length,
    totalCourses: courses.length,
    totalRevenue: subscriptionRevenue + spcRevenue,
    subscriptionRevenue,
    spcRevenue,
    totalSpcBalance,
    totalGhcBalance,
    pendingPayments: payments.filter((p) => p.status === "pendiente").length,
    paidPayments: payments.filter((p) => p.status === "pagado").length,
    machinesCompleted: machines.filter((m) => m.status === "completada").length,
    machinesInProgress: machines.filter((m) => m.status === "en_progreso").length,
    machinesPlanned: machines.filter((m) => m.status === "planificada").length,
    recentSubscribers: recent,
  });
});

// GhostCoin stats (moneda interna, separada de los euros)
router.get("/admin/ghc/stats", async (_req, res) => {
  const a = await db.execute(sql`SELECT COALESCE(SUM(ghc_balance), 0)::bigint AS v FROM spettro_wallets`);
  const b = await db.execute(sql`SELECT COALESCE(SUM(amount), 0)::bigint AS v FROM ghc_transactions WHERE amount > 0 AND description NOT LIKE '[envío]%'`);
  res.json({
    inCirculation: Number((a.rows[0] as { v: string }).v),
    totalCredited: Number((b.rows[0] as { v: string }).v),
  });
});

// Subscribers
router.get("/admin/subscribers", async (_req, res) => {
  const rows = await db.select().from(subscribersTable).orderBy(desc(subscribersTable.joinedAt));
  res.json(rows.map(toSubscriber));
});
router.post("/admin/subscribers", async (req, res) => {
  const body = CreateSubscriberBody.parse(req.body);
  const [row] = await db.insert(subscribersTable).values({
    name: body.name,
    email: body.email,
    status: body.status ?? "active",
    plan: body.plan ?? "eJPTv2",
    notes: body.notes ?? null,
  }).returning();
  res.status(201).json(toSubscriber(row));
});
router.patch("/admin/subscribers/:id", async (req, res) => {
  const id = Number(req.params.id);
  const body = UpdateSubscriberBody.parse(req.body);
  const [row] = await db.update(subscribersTable).set(body).where(eq(subscribersTable.id, id)).returning();
  if (!row) return res.status(404).json({ error: "not found" });
  try {
    const { syncSubscriberToUser } = await import("./membership");
    await syncSubscriberToUser(row);
  } catch (e) { req.log.error(e); }
  res.json(toSubscriber(row));
});
router.delete("/admin/subscribers/:id", async (req, res) => {
  await db.delete(subscribersTable).where(eq(subscribersTable.id, Number(req.params.id)));
  res.status(204).end();
});

// Courses
router.get("/admin/courses", async (_req, res) => {
  const rows = await db.select().from(coursesTable).orderBy(desc(coursesTable.createdAt));
  res.json(rows.map(toCourse));
});
router.post("/admin/courses", async (req, res) => {
  const body = CreateCourseBody.parse(req.body);
  const [row] = await db.insert(coursesTable).values({
    title: body.title,
    description: body.description,
    price: String(body.price),
    level: body.level,
    durationHours: body.durationHours,
    videoUrl: body.videoUrl ?? null,
    published: body.published ?? false,
    category: cleanCategory((req.body as Record<string, unknown>)?.category),
  }).returning();
  res.status(201).json(toCourse(row));
});
router.patch("/admin/courses/:id", async (req, res) => {
  const id = Number(req.params.id);
  const body = UpdateCourseBody.parse(req.body);
  const update: Record<string, unknown> = { ...body };
  if (body.price !== undefined) update.price = String(body.price);
  const rawCategory = (req.body as Record<string, unknown>)?.category;
  if (rawCategory !== undefined) update.category = cleanCategory(rawCategory);
  const [row] = await db.update(coursesTable).set(update).where(eq(coursesTable.id, id)).returning();
  if (!row) return res.status(404).json({ error: "not found" });
  res.json(toCourse(row));
});
router.delete("/admin/courses/:id", async (req, res) => {
  await db.delete(coursesTable).where(eq(coursesTable.id, Number(req.params.id)));
  res.status(204).end();
});

// ── Cursos: lecciones y examenes (control total admin, sin restriccion de dueno) ──
function adminIntId(v: unknown): number {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : 0;
}
function adminCleanUrl(v: unknown): { ok: boolean; value: string | null } {
  if (v === undefined || v === null) return { ok: true, value: null };
  if (typeof v !== "string") return { ok: false, value: null };
  const u = v.trim().slice(0, 500);
  if (!u) return { ok: true, value: null };
  if (!/^https?:\/\/[^\s]+$/i.test(u)) return { ok: false, value: null };
  const yt = u.match(/(?:youtube\.com\/watch\?(?:[^#\s]*&)?v=|youtu\.be\/)([\w-]{11})/i);
  return { ok: true, value: yt ? "https://www.youtube.com/embed/" + yt[1] : u };
}
async function adminRefreshLessonCount(courseId: number) {
  const [r] = await db.select({ n: sql<number>`count(*)::int` })
    .from(courseLessonsTable).where(eq(courseLessonsTable.courseId, courseId));
  await db.update(coursesTable).set({ totalLessons: r?.n ?? 0 }).where(eq(coursesTable.id, courseId));
}

// Lecciones
router.get("/admin/courses/:id/lessons", async (req, res) => {
  const courseId = adminIntId(req.params.id);
  const rows = await db.select().from(courseLessonsTable)
    .where(eq(courseLessonsTable.courseId, courseId)).orderBy(asc(courseLessonsTable.order), asc(courseLessonsTable.id));
  res.json(rows);
});

router.post("/admin/courses/:id/lessons", async (req, res) => {
  const courseId = adminIntId(req.params.id);
  const [c] = await db.select().from(coursesTable).where(eq(coursesTable.id, courseId)).limit(1);
  if (!c) { res.status(404).json({ error: "Curso no encontrado" }); return; }
  const b = req.body as Record<string, unknown>;
  const title = sanitizeStr(b.title, 150);
  const description = sanitizeStr(b.description, 1000);
  const content = typeof b.content === "string" ? b.content.slice(0, 20000) : "";
  const vid = adminCleanUrl(b.videoUrl);
  if (title.length < 2) { res.status(400).json({ error: "Falta el titulo de la leccion" }); return; }
  if (!vid.ok) { res.status(400).json({ error: "Enlace invalido (debe empezar por http o https)" }); return; }
  const [mx] = await db.select({ m: sql<number>`coalesce(max(${courseLessonsTable.order}), 0)::int` })
    .from(courseLessonsTable).where(eq(courseLessonsTable.courseId, courseId));
  const [l] = await db.insert(courseLessonsTable).values({
    courseId,
    order: (mx?.m ?? 0) + 1,
    title, description, content: content || null,
    videoUrl: vid.value,
    videoUrls: vid.value ? JSON.stringify({ es: vid.value }) : null,
    duration: Math.min(Math.max(Math.floor(Number(b.durationMinutes) || 0), 0), 600) * 60,
    isFree: b.isFree === true,
  }).returning();
  await adminRefreshLessonCount(courseId);
  res.status(201).json(l);
});

router.patch("/admin/lessons/:id", async (req, res) => {
  const id = adminIntId(req.params.id);
  const [l] = await db.select().from(courseLessonsTable).where(eq(courseLessonsTable.id, id)).limit(1);
  if (!l) { res.status(404).json({ error: "Leccion no encontrada" }); return; }
  const b = req.body as Record<string, unknown>;
  const upd: Record<string, unknown> = {};
  if (b.title !== undefined) { const t = sanitizeStr(b.title, 150); if (t.length < 2) { res.status(400).json({ error: "Titulo invalido" }); return; } upd.title = t; }
  if (b.description !== undefined) upd.description = sanitizeStr(b.description, 1000);
  if (b.content !== undefined) upd.content = typeof b.content === "string" ? b.content.slice(0, 20000) : null;
  if (b.videoUrl !== undefined) {
    const v = adminCleanUrl(b.videoUrl);
    if (!v.ok) { res.status(400).json({ error: "Enlace invalido" }); return; }
    upd.videoUrl = v.value;
    upd.videoUrls = v.value ? JSON.stringify({ es: v.value }) : null;
  }
  if (b.durationMinutes !== undefined) upd.duration = Math.min(Math.max(Math.floor(Number(b.durationMinutes) || 0), 0), 600) * 60;
  if (b.isFree !== undefined) upd.isFree = b.isFree === true;
  if (b.order !== undefined) upd.order = Math.max(0, Math.floor(Number(b.order) || 0));
  if (Object.keys(upd).length === 0) { res.status(400).json({ error: "Nada que actualizar" }); return; }
  const [row] = await db.update(courseLessonsTable).set(upd as never).where(eq(courseLessonsTable.id, l.id)).returning();
  res.json(row);
});

router.delete("/admin/lessons/:id", async (req, res) => {
  const id = adminIntId(req.params.id);
  const [l] = await db.select().from(courseLessonsTable).where(eq(courseLessonsTable.id, id)).limit(1);
  if (!l) { res.status(404).json({ error: "Leccion no encontrada" }); return; }
  await db.delete(courseLessonsTable).where(eq(courseLessonsTable.id, l.id));
  await adminRefreshLessonCount(l.courseId);
  res.json({ ok: true });
});

// Examenes
router.get("/admin/courses/:id/exams", async (req, res) => {
  const courseId = adminIntId(req.params.id);
  const rows = await db.select().from(examsTable).where(eq(examsTable.courseId, courseId)).orderBy(asc(examsTable.id));
  res.json(rows);
});

router.post("/admin/courses/:id/exams", async (req, res) => {
  const courseId = adminIntId(req.params.id);
  const [c] = await db.select().from(coursesTable).where(eq(coursesTable.id, courseId)).limit(1);
  if (!c) { res.status(404).json({ error: "Curso no encontrado" }); return; }
  const b = req.body as Record<string, unknown>;
  const title = sanitizeStr(b.title, 150);
  const passScore = Math.min(Math.max(Math.floor(Number(b.passScore) || 60), 1), 100);
  if (title.length < 2) { res.status(400).json({ error: "Falta el titulo del examen" }); return; }
  const [x] = await db.insert(examsTable).values({ courseId, title, passScore }).returning();
  res.status(201).json(x);
});

router.delete("/admin/exams/:id", async (req, res) => {
  const id = adminIntId(req.params.id);
  const [x] = await db.select().from(examsTable).where(eq(examsTable.id, id)).limit(1);
  if (!x) { res.status(404).json({ error: "Examen no encontrado" }); return; }
  await db.delete(examAttemptsTable).where(eq(examAttemptsTable.examId, x.id));
  await db.delete(examQuestionsTable).where(eq(examQuestionsTable.examId, x.id));
  await db.delete(examsTable).where(eq(examsTable.id, x.id));
  res.json({ ok: true });
});

router.get("/admin/exams/:id/questions", async (req, res) => {
  const id = adminIntId(req.params.id);
  const rows = await db.select().from(examQuestionsTable)
    .where(eq(examQuestionsTable.examId, id)).orderBy(asc(examQuestionsTable.position), asc(examQuestionsTable.id));
  res.json(rows.map((q) => {
    let options: string[] = [];
    try { options = JSON.parse(q.options); } catch { options = []; }
    return { id: q.id, question: q.question, options, correctIndex: q.correctIndex };
  }));
});

router.post("/admin/exams/:id/questions", async (req, res) => {
  const examId = adminIntId(req.params.id);
  const [x] = await db.select().from(examsTable).where(eq(examsTable.id, examId)).limit(1);
  if (!x) { res.status(404).json({ error: "Examen no encontrado" }); return; }
  const b = req.body as Record<string, unknown>;
  const question = sanitizeStr(b.question, 500);
  const options = Array.isArray(b.options)
    ? b.options.map((o) => sanitizeStr(o, 200)).filter((o) => o.length > 0).slice(0, 6)
    : [];
  const correctIndex = Math.floor(Number(b.correctIndex));
  if (question.length < 3) { res.status(400).json({ error: "Escribe la pregunta" }); return; }
  if (options.length < 2) { res.status(400).json({ error: "Pon al menos 2 opciones" }); return; }
  if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= options.length) {
    res.status(400).json({ error: "Respuesta correcta invalida" }); return;
  }
  const [mx] = await db.select({ m: sql<number>`coalesce(max(${examQuestionsTable.position}), 0)::int` })
    .from(examQuestionsTable).where(eq(examQuestionsTable.examId, examId));
  const [q] = await db.insert(examQuestionsTable).values({
    examId, position: (mx?.m ?? 0) + 1, question, options: JSON.stringify(options), correctIndex,
  }).returning();
  res.status(201).json({ id: q.id, question: q.question, options, correctIndex });
});

router.delete("/admin/questions/:id", async (req, res) => {
  const id = adminIntId(req.params.id);
  const [q] = await db.select().from(examQuestionsTable).where(eq(examQuestionsTable.id, id)).limit(1);
  if (!q) { res.status(404).json({ error: "Pregunta no encontrada" }); return; }
  await db.delete(examQuestionsTable).where(eq(examQuestionsTable.id, q.id));
  res.json({ ok: true });
});

// Lista de usuarios con rol instructor (para asignar a un curso)
router.get("/admin/instructor-users", async (_req, res) => {
  const rows = await db.select({ id: usersTable.id, username: usersTable.username })
    .from(usersTable).where(eq(usersTable.role, "instructor")).orderBy(usersTable.username);
  res.json(rows);
});

// Asignar/cambiar el profesor de un curso
router.patch("/admin/courses/:id/instructor", async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body as Record<string, unknown>;
  const instructorId = b.instructorId === null || b.instructorId === undefined ? null : Number(b.instructorId) || null;
  let instructorName = "SpettroWeb";
  if (instructorId) {
    const [u] = await db.select({ username: usersTable.username }).from(usersTable).where(eq(usersTable.id, instructorId)).limit(1);
    if (!u) { res.status(404).json({ error: "Usuario no encontrado" }); return; }
    instructorName = u.username;
  }
  const [row] = await db.update(coursesTable).set({ instructorId, instructor: instructorName }).where(eq(coursesTable.id, id)).returning();
  if (!row) { res.status(404).json({ error: "Curso no encontrado" }); return; }
  res.json(toCourse(row));
});

// Payments
router.get("/admin/payments", async (_req, res) => {
  const rows = await db.select().from(paymentsTable).orderBy(desc(paymentsTable.createdAt));
  res.json(rows.map(toPayment));
});
router.post("/admin/payments", async (req, res) => {
  const body = CreatePaymentBody.parse(req.body);
  const [row] = await db.insert(paymentsTable).values({
    subscriberId: body.subscriberId ?? null,
    subscriberName: body.subscriberName,
    amount: String(body.amount),
    method: body.method,
    status: body.status ?? "pendiente",
    reference: body.reference ?? "",
    bank: body.bank ?? null,
  }).returning();
  res.status(201).json(toPayment(row));
});
router.patch("/admin/payments/:id", async (req, res) => {
  const id = Number(req.params.id);
  const body = UpdatePaymentBody.parse(req.body);
  const update: Record<string, unknown> = { ...body };
  if (body.amount !== undefined) update.amount = String(body.amount);
  const [row] = await db.update(paymentsTable).set(update).where(eq(paymentsTable.id, id)).returning();
  if (!row) return res.status(404).json({ error: "not found" });
  if ((body as { status?: string }).status === "pagado" && row.subscriberId) {
    const [sub] = await db.update(subscribersTable)
      .set({ status: "active" })
      .where(eq(subscribersTable.id, row.subscriberId))
      .returning();
    if (sub) {
      try {
        const pl = String(sub.plan ?? "").toUpperCase();
        const tierKey = pl.includes("ELITE") ? "elite" : pl.includes("HACKER") ? "hacker" : null;
        if (tierKey) {
          const days = String(sub.notes ?? "").includes("Anual") ? 365 : 30;
          await db.execute(sql`UPDATE users SET subscription_tier = ${tierKey}, subscription_expires_at = now() + make_interval(days => ${days}::int)
            WHERE lower(email) = ${sub.email.trim().toLowerCase()}
            AND NOT (subscription_tier <> 'libre' AND subscription_expires_at IS NULL)`);
        }
      } catch (e) { console.error("tier sync error", e); }
      try {
        await notifyEmail(sub.email, "¡Tu suscripción está activa!", `Hemos confirmado tu pago. Tu plan ${sub.plan} ya está activo. ¡Bienvenido a la academia!`, "videos/recluta.png", "/lab");
      } catch (e) { console.error("notify error", e); }
      try {
        const pl2 = String(sub.plan ?? "").toUpperCase();
        const ghcAmount = pl2.includes("ELITE") ? 15000 : pl2.includes("HACKER") ? 10000 : 0;
        if (ghcAmount > 0) {
          const [u] = await db.select({ id: usersTable.id }).from(usersTable)
            .where(eq(usersTable.email, sub.email.trim().toLowerCase())).limit(1);
          if (u) {
            await creditGhc(u.id, ghcAmount, `Bono de bienvenida por suscripción ${sub.plan}`);
          }
        }
      } catch (e) { console.error("ghc credit error", e); }
    }
  }
  res.json(toPayment(row));
});
router.delete("/admin/payments/:id", async (req, res) => {
  await db.delete(paymentsTable).where(eq(paymentsTable.id, Number(req.params.id)));
  res.status(204).end();
});

// Backfill: acredita el bono de bienvenida GHC a suscriptores activos que
// quedaron sin acreditar por bugs anteriores. Idempotente: salta a quien
// ya tenga una transaccion "Bono de bienvenida%".
router.post("/admin/ghc/backfill-subscriptions", async (req, res) => {
  try {
    const subs = await db.select().from(subscribersTable).where(eq(subscribersTable.status, "active"));
    const credited: { email: string; amount: number }[] = [];
    const skipped: { email: string; reason: string }[] = [];
    for (const sub of subs) {
      const pl = String(sub.plan ?? "").toUpperCase();
      const amount = pl.includes("ELITE") ? 15000 : pl.includes("HACKER") ? 10000 : 0;
      if (!amount) { skipped.push({ email: sub.email, reason: "plan sin bono" }); continue; }
      const [u] = await db.select({ id: usersTable.id }).from(usersTable)
        .where(eq(usersTable.email, sub.email.trim().toLowerCase())).limit(1);
      if (!u) { skipped.push({ email: sub.email, reason: "sin cuenta de usuario" }); continue; }
      const already = await db.select().from(ghcTransactionsTable)
        .where(and(eq(ghcTransactionsTable.userId, u.id), like(ghcTransactionsTable.description, "Bono de bienvenida%")))
        .limit(1);
      if (already.length > 0) { skipped.push({ email: sub.email, reason: "ya tenia bono" }); continue; }
      await creditGhc(u.id, amount, `Bono de bienvenida por suscripción ${sub.plan} (backfill)`);
      credited.push({ email: sub.email, amount });
    }
    res.json({ ok: true, credited, skipped });
  } catch (e) {
    req.log.error(e);
    res.status(500).json({ error: "Error interno" });
  }
});

// Machines
router.get("/admin/machines", async (_req, res) => {
  const rows = await db.select().from(machinesTable).orderBy(desc(machinesTable.createdAt));
  res.json(rows.map(toMachine));
});
router.post("/admin/machines", async (req, res) => {
  const body = CreateMachineBody.parse(req.body);
  const [row] = await db.insert(machinesTable).values({
    name: body.name,
    platform: body.platform,
    difficulty: body.difficulty,
    status: body.status ?? "planificada",
    points: body.points ?? 0,
    ip: body.ip ?? null,
    os: body.os ?? null,
    techniques: body.techniques ?? null,
    writeupUrl: body.writeupUrl ?? null,
    videoUrl: body.videoUrl ?? null,
  }).returning();
  res.status(201).json(toMachine(row));
});
router.patch("/admin/machines/:id", async (req, res) => {
  const id = Number(req.params.id);
  const body = UpdateMachineBody.parse(req.body);
  const [row] = await db.update(machinesTable).set(body).where(eq(machinesTable.id, id)).returning();
  if (!row) return res.status(404).json({ error: "not found" });
  res.json(toMachine(row));
});
router.delete("/admin/machines/:id", async (req, res) => {
  await db.delete(machinesTable).where(eq(machinesTable.id, Number(req.params.id)));
  res.status(204).end();
});

// ── Lab Machines (public lab) ─────────────────────────────────
router.get("/admin/lab-machines", async (_req, res) => {
  const rows = await db.select().from(labMachinesTable).orderBy(desc(labMachinesTable.createdAt));
  res.json(rows);
});
router.post("/admin/lab-machines", async (req, res) => {
  const b = req.body;
  const slug = b.slug || b.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const [row] = await db.insert(labMachinesTable).values({
    name: b.name,
    slug,
    os: b.os || "Linux",
    difficulty: b.difficulty || "facil",
    characterType: b.characterType || "skull",
    points: Number(b.points || 20),
    price: Math.max(0, Math.floor(Number(b.price) || 0)),
    priceCurrency: b.priceCurrency === "SPC" ? "SPC" : "GHC",
    description: b.description || "",
    vulnerability: b.vulnerability || "",
    techniques: b.techniques || "",
    hints: b.hints || null,
    userFlag: b.userFlag?.trim() || null,
    rootFlag: b.rootFlag?.trim() || null,
    ip: b.ip || null,
    thumbnailUrl: b.thumbnailUrl || null,
    downloadUrl: b.downloadUrl || null,
    writeupUrl: b.writeupUrl || null,
    videoUrl: b.videoUrl || null,
    isActive: b.isActive !== false,
  }).returning();
  res.status(201).json(row);
});
router.patch("/admin/lab-machines/:id", async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body;
  const updateData: Partial<typeof labMachinesTable.$inferInsert> = {};
  if (b.name !== undefined) updateData.name = b.name;
  if (b.slug !== undefined) updateData.slug = b.slug;
  if (b.os !== undefined) updateData.os = b.os;
  if (b.difficulty !== undefined) updateData.difficulty = b.difficulty;
  if (b.characterType !== undefined) updateData.characterType = b.characterType;
  if (b.points !== undefined) updateData.points = Number(b.points);
  if (b.price !== undefined) updateData.price = Math.max(0, Math.floor(Number(b.price) || 0));
  if (b.priceCurrency !== undefined) updateData.priceCurrency = b.priceCurrency === "SPC" ? "SPC" : "GHC";
  if (b.description !== undefined) updateData.description = b.description;
  if (b.vulnerability !== undefined) updateData.vulnerability = b.vulnerability;
  if (b.techniques !== undefined) updateData.techniques = b.techniques;
  if (b.hints !== undefined) updateData.hints = b.hints;
  if (b.userFlag !== undefined) updateData.userFlag = b.userFlag?.trim() || null;
  if (b.rootFlag !== undefined) updateData.rootFlag = b.rootFlag?.trim() || null;
  if (b.ip !== undefined) updateData.ip = b.ip || null;
  if (b.thumbnailUrl !== undefined) updateData.thumbnailUrl = b.thumbnailUrl;
  if (b.downloadUrl !== undefined) updateData.downloadUrl = b.downloadUrl;
  if (b.writeupUrl !== undefined) updateData.writeupUrl = b.writeupUrl;
  if (b.videoUrl !== undefined) updateData.videoUrl = b.videoUrl;
  if (b.isActive !== undefined) updateData.isActive = b.isActive;
  const [row] = await db.update(labMachinesTable).set(updateData).where(eq(labMachinesTable.id, id)).returning();
  if (!row) return res.status(404).json({ error: "not found" });
  res.json(row);
});
router.delete("/admin/lab-machines/:id", async (req, res) => {
  await db.delete(labMachinesTable).where(eq(labMachinesTable.id, Number(req.params.id)));
  res.status(204).end();
});

// ── Affiliates ────────────────────────────────────────────────
const toAffiliate = (r: typeof affiliatesTable.$inferSelect) => ({
  id: r.id, name: r.name, email: r.email, referralCode: r.referralCode,
  referredCount: r.referredCount, commissionRate: Number(r.commissionRate),
  totalEarned: Number(r.totalEarned), status: r.status,
  payoutIban: r.payoutIban, payoutPaypal: r.payoutPaypal, notes: r.notes,
  createdAt: r.createdAt.toISOString(),
});

router.get("/admin/affiliates", async (_req, res) => {
  const rows = await db.select().from(affiliatesTable).orderBy(desc(affiliatesTable.createdAt));
  res.json(rows.map(toAffiliate));
});
router.post("/admin/affiliates", async (req, res) => {
  const { name, email, referralCode, commissionRate, payoutIban, payoutPaypal, notes } = req.body as Record<string, string>;
  if (!name || !email || !referralCode) { res.status(400).json({ error: "Faltan campos" }); return; }
  try {
    const [row] = await db.insert(affiliatesTable).values({
      name, email, referralCode: referralCode.toUpperCase(),
      commissionRate: String(commissionRate || "15"),
      payoutIban: payoutIban || null, payoutPaypal: payoutPaypal || null,
      notes: notes || null,
    }).returning();
    res.status(201).json(toAffiliate(row));
  } catch (e) { req.log.error(e); res.status(500).json({ error: "Error interno" }); }
});
router.patch("/admin/affiliates/:id", async (req, res) => {
  const id = Number(req.params.id);
  const { name, email, referralCode, commissionRate, referredCount, totalEarned, status, payoutIban, payoutPaypal, notes } = req.body as Record<string, string>;
  const update: Record<string, unknown> = {};
  if (name) update.name = name;
  if (email) update.email = email;
  if (referralCode) update.referralCode = referralCode.toUpperCase();
  if (commissionRate) update.commissionRate = String(commissionRate);
  if (referredCount !== undefined) update.referredCount = Number(referredCount);
  if (totalEarned !== undefined) update.totalEarned = String(totalEarned);
  if (status) update.status = status;
  if (payoutIban !== undefined) update.payoutIban = payoutIban || null;
  if (payoutPaypal !== undefined) update.payoutPaypal = payoutPaypal || null;
  if (notes !== undefined) update.notes = notes || null;
  const [row] = await db.update(affiliatesTable).set(update).where(eq(affiliatesTable.id, id)).returning();
  if (!row) { res.status(404).json({ error: "not found" }); return; }
  res.json(toAffiliate(row));
});
router.delete("/admin/affiliates/:id", async (req, res) => {
  await db.delete(affiliatesTable).where(eq(affiliatesTable.id, Number(req.params.id)));
  res.status(204).end();
});

// ── Alumnos ───────────────────────────────────────────────────
router.get("/admin/alumnos", async (_req, res) => {
  const rows = await db.select().from(usersTable).orderBy(desc(usersTable.createdAt));
  res.json(rows.map(r => ({
    id: r.id, username: r.username, email: r.email, avatarType: r.avatarType,
    rank: r.rank, totalPoints: r.totalPoints, machinesSolved: r.machinesSolved,
    paymentMethodJson: r.paymentMethodJson, createdAt: r.createdAt.toISOString(),
  })));
});

// ── Instructores (applications) ───────────────────────────────
router.get("/admin/instructores", async (_req, res) => {
  const rows = await db.select().from(applicationsTable).orderBy(desc(applicationsTable.createdAt));
  res.json(rows.map(r => ({
    id: r.id, name: r.name, email: r.email, role: r.role,
    experience: r.experience, links: r.links, message: r.message,
    payoutIban: r.payoutIban, payoutPaypal: r.payoutPaypal,
    status: r.status, createdAt: r.createdAt.toISOString(),
  })));
});
router.patch("/admin/instructores/:id", async (req, res) => {
  const id = Number(req.params.id);
  const { status, payoutIban, payoutPaypal } = req.body as Record<string, string>;
  const update: Record<string, unknown> = {};
  if (status) update.status = status;
  if (payoutIban !== undefined) update.payoutIban = payoutIban || null;
  if (payoutPaypal !== undefined) update.payoutPaypal = payoutPaypal || null;
  const [row] = await db.update(applicationsTable).set(update).where(eq(applicationsTable.id, id)).returning();
  if (!row) { res.status(404).json({ error: "not found" }); return; }
  // Sincroniza el rol de la cuenta con la solicitud (solo solicitudes de tipo instructor)
  if (row.role === "instructor" && status) {
    try {
      const mail = row.email.trim().toLowerCase();
      if (row.status === "aprobado") {
        await db.update(usersTable).set({ role: "instructor" })
          .where(sqlRole`lower(${usersTable.email}) = ${mail} and coalesce(${usersTable.role}, '') <> 'admin'`);
      } else {
        const [other] = await db.select({ id: applicationsTable.id }).from(applicationsTable)
          .where(sqlRole`lower(${applicationsTable.email}) = ${mail} and ${applicationsTable.role} = 'instructor' and ${applicationsTable.status} = 'aprobado' and ${applicationsTable.id} <> ${row.id}`)
          .limit(1);
        if (!other) {
          await db.update(usersTable).set({ role: "student" })
            .where(sqlRole`lower(${usersTable.email}) = ${mail} and ${usersTable.role} = 'instructor'`);
        }
      }
    } catch (e) { console.error("sync rol instructor", e); }
  }
  res.json({ id: row.id, status: row.status });
});

// ── Course Submissions ────────────────────────────────────────
router.get("/admin/submissions", async (_req, res) => {
  const rows = await db.select().from(courseSubmissionsTable).orderBy(desc(courseSubmissionsTable.createdAt));
  res.json(rows.map(r => ({
    id: r.id, userId: r.userId, title: r.title, description: r.description,
    level: r.level, price: r.price, durationHours: r.durationHours,
    videoUrl: r.videoUrl, syllabus: r.syllabus, status: r.status,
    createdAt: r.createdAt.toISOString(),
  })));
});
router.patch("/admin/submissions/:id", async (req, res) => {
  const id = Number(req.params.id);
  const { status } = req.body as Record<string, string>;
  if (!status) { res.status(400).json({ error: "status requerido" }); return; }
  const [row] = await db.update(courseSubmissionsTable).set({ status }).where(eq(courseSubmissionsTable.id, id)).returning();
  if (!row) { res.status(404).json({ error: "not found" }); return; }
  res.json({ id: row.id, status: row.status });
});

// ── CTF Missions (admin) ──────────────────────────────────────
router.get("/admin/ctf-missions", async (_req, res) => {
  const rows = await db.select().from(ctfMissionsTable).orderBy(desc(ctfMissionsTable.createdAt));
  res.json(rows.map(r => ({
    id: r.id, name: r.name, description: r.description, difficulty: r.difficulty,
    points: r.points, targetIp: r.targetIp, flagFormat: r.flagFormat,
    flagValue: r.flagValue, downloadUrl: r.downloadUrl,
    hints: r.hints, isActive: r.isActive, createdAt: r.createdAt.toISOString(),
  })));
});
router.post("/admin/ctf-missions", async (req, res) => {
  const b = req.body as Record<string, unknown>;
  if (!b.name || !b.description) { res.status(400).json({ error: "nombre y descripción requeridos" }); return; }
  const [row] = await db.insert(ctfMissionsTable).values({
    name: String(b.name), description: String(b.description),
    difficulty: String(b.difficulty || "medio"),
    points: Number(b.points) || 100,
    targetIp: String(b.targetIp || "10.10.0.1"),
    flagFormat: String(b.flagFormat || "SpettroWeb{...}"),
    flagValue: b.flagValue ? String(b.flagValue) : null,
    downloadUrl: b.downloadUrl ? String(b.downloadUrl) : null,
    hints: b.hints ? String(b.hints) : null,
    isActive: b.isActive !== false,
  }).returning();
  res.status(201).json({ id: row.id });
});
router.patch("/admin/ctf-missions/:id", async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body as Record<string, unknown>;
  const update: Record<string, unknown> = {};
  if (b.name !== undefined) update.name = String(b.name);
  if (b.description !== undefined) update.description = String(b.description);
  if (b.difficulty !== undefined) update.difficulty = String(b.difficulty);
  if (b.points !== undefined) update.points = Number(b.points);
  if (b.targetIp !== undefined) update.targetIp = String(b.targetIp);
  if (b.flagFormat !== undefined) update.flagFormat = String(b.flagFormat);
  if (b.flagValue !== undefined) update.flagValue = b.flagValue ? String(b.flagValue) : null;
  if (b.downloadUrl !== undefined) update.downloadUrl = b.downloadUrl ? String(b.downloadUrl) : null;
  if (b.hints !== undefined) update.hints = b.hints ? String(b.hints) : null;
  if (b.isActive !== undefined) update.isActive = Boolean(b.isActive);
  const [row] = await db.update(ctfMissionsTable).set(update).where(eq(ctfMissionsTable.id, id)).returning();
  if (!row) { res.status(404).json({ error: "not found" }); return; }
  res.json({ id: row.id });
});
router.delete("/admin/ctf-missions/:id", async (req, res) => {
  const id = Number(req.params.id);
  await db.delete(ctfMissionsTable).where(eq(ctfMissionsTable.id, id));
  res.status(204).end();
});

// ── Squads (admin) ────────────────────────────────────────────
router.get("/admin/squads", async (_req, res) => {
  const rows = await db.select().from(squadsTable).orderBy(desc(squadsTable.totalPoints));
  res.json(rows.map(r => ({
    id: r.id, name: r.name, slug: r.slug, captainName: r.captainName,
    description: r.description, emblem: r.emblem, memberCount: r.memberCount,
    totalPoints: r.totalPoints, level: r.level, wins: r.wins, losses: r.losses,
    status: r.status, isBot: r.isBot, aiDifficulty: r.aiDifficulty,
    createdAt: r.createdAt.toISOString(),
  })));
});
router.post("/admin/squads", async (req, res) => {
  const b = req.body as Record<string, unknown>;
  if (!b.name || !b.captainName) { res.status(400).json({ error: "nombre y capitán requeridos" }); return; }
  const slug = String(b.name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  const [row] = await db.insert(squadsTable).values({
    name: String(b.name), slug, captainName: String(b.captainName),
    description: b.description ? String(b.description) : null,
    emblem: String(b.emblem || "skull"),
    status: String(b.status || "activa"),
    isBot: Boolean(b.isBot),
    aiDifficulty: b.aiDifficulty ? String(b.aiDifficulty) : null,
  }).returning();
  res.status(201).json({ id: row.id });
});
router.patch("/admin/squads/:id", async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body as Record<string, unknown>;
  const update: Record<string, unknown> = {};
  if (b.name !== undefined) update.name = String(b.name);
  if (b.captainName !== undefined) update.captainName = String(b.captainName);
  if (b.description !== undefined) update.description = b.description ? String(b.description) : null;
  if (b.emblem !== undefined) update.emblem = String(b.emblem);
  if (b.status !== undefined) update.status = String(b.status);
  if (b.isBot !== undefined) update.isBot = Boolean(b.isBot);
  if (b.aiDifficulty !== undefined) update.aiDifficulty = b.aiDifficulty ? String(b.aiDifficulty) : null;
  if (b.totalPoints !== undefined) update.totalPoints = Number(b.totalPoints);
  if (b.wins !== undefined) update.wins = Number(b.wins);
  if (b.losses !== undefined) update.losses = Number(b.losses);
  const [row] = await db.update(squadsTable).set(update).where(eq(squadsTable.id, id)).returning();
  if (!row) { res.status(404).json({ error: "not found" }); return; }
  res.json({ id: row.id });
});
router.delete("/admin/squads/:id", async (req, res) => {
  const id = Number(req.params.id);
  await db.delete(squadsTable).where(eq(squadsTable.id, id));
  res.status(204).end();
});

// ── Tournament Rooms (admin) ──────────────────────────────────
router.get("/admin/tournament-rooms", async (_req, res) => {
  const rows = await db.select().from(tournamentRoomsTable).orderBy(desc(tournamentRoomsTable.createdAt));
  res.json(rows.map(r => ({
    id: r.id, tournamentName: r.tournamentName, round: r.round,
    squad1Name: r.squad1Name, squad2Name: r.squad2Name,
    squad1Score: r.squad1Score, squad2Score: r.squad2Score,
    machineName: r.machineName, machineIp: r.machineIp,
    machineDownloadUrl: r.machineDownloadUrl,
    flagFormat: r.flagFormat, flagValue: r.flagValue,
    difficulty: r.difficulty, status: r.status,
    maxParticipants: r.maxParticipants, currentParticipants: r.currentParticipants,
    startedAt: r.startedAt?.toISOString() ?? null,
    endedAt: r.endedAt?.toISOString() ?? null,
    winnerName: r.winnerName,
    createdAt: r.createdAt.toISOString(),
  })));
});
router.post("/admin/tournament-rooms", async (req, res) => {
  const b = req.body as Record<string, unknown>;
  if (!b.squad1Name || !b.squad2Name) { res.status(400).json({ error: "dos squads requeridos" }); return; }
  const [row] = await db.insert(tournamentRoomsTable).values({
    tournamentName: String(b.tournamentName || "Infiltration Cup 2026"),
    round: String(b.round || "fase de grupos"),
    squad1Name: String(b.squad1Name), squad2Name: String(b.squad2Name),
    machineName: String(b.machineName || "Unknown"),
    machineIp: String(b.machineIp || "10.10.0.1"),
    machineDownloadUrl: b.machineDownloadUrl ? String(b.machineDownloadUrl) : null,
    flagFormat: String(b.flagFormat || "SpettroWeb{...}"),
    flagValue: b.flagValue ? String(b.flagValue) : null,
    difficulty: String(b.difficulty || "medio"),
    status: "esperando",
    maxParticipants: Number(b.maxParticipants) || 20,
  }).returning();
  res.status(201).json({ id: row.id });
});
router.patch("/admin/tournament-rooms/:id", async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body as Record<string, unknown>;
  const update: Record<string, unknown> = {};
  if (b.tournamentName !== undefined) update.tournamentName = String(b.tournamentName);
  if (b.round !== undefined) update.round = String(b.round);
  if (b.squad1Name !== undefined) update.squad1Name = String(b.squad1Name);
  if (b.squad2Name !== undefined) update.squad2Name = String(b.squad2Name);
  if (b.squad1Score !== undefined) update.squad1Score = Number(b.squad1Score);
  if (b.squad2Score !== undefined) update.squad2Score = Number(b.squad2Score);
  if (b.machineName !== undefined) update.machineName = String(b.machineName);
  if (b.machineIp !== undefined) update.machineIp = String(b.machineIp);
  if (b.machineDownloadUrl !== undefined) update.machineDownloadUrl = b.machineDownloadUrl ? String(b.machineDownloadUrl) : null;
  if (b.flagFormat !== undefined) update.flagFormat = String(b.flagFormat);
  if (b.flagValue !== undefined) update.flagValue = b.flagValue ? String(b.flagValue) : null;
  if (b.difficulty !== undefined) update.difficulty = String(b.difficulty);
  if (b.status !== undefined) update.status = String(b.status);
  if (b.winnerName !== undefined) update.winnerName = b.winnerName ? String(b.winnerName) : null;
  if (b.maxParticipants !== undefined) update.maxParticipants = Number(b.maxParticipants);
  const [row] = await db.update(tournamentRoomsTable).set(update).where(eq(tournamentRoomsTable.id, id)).returning();
  if (!row) { res.status(404).json({ error: "not found" }); return; }
  res.json({ id: row.id });
});
router.delete("/admin/tournament-rooms/:id", async (req, res) => {
  const id = Number(req.params.id);
  await db.delete(tournamentRoomsTable).where(eq(tournamentRoomsTable.id, id));
  res.status(204).end();
});

// -- Usuarios (panel admin: ficha completa por usuario) --------
router.get("/admin/users", async (_req, res) => {
  const rows = await db
    .select({
      id: usersTable.id,
      username: usersTable.username,
      email: usersTable.email,
      rank: usersTable.rank,
      totalPoints: usersTable.totalPoints,
      machinesSolved: usersTable.machinesSolved,
      createdAt: usersTable.createdAt,
      spcBalance: spettroWalletsTable.balance,
      ghcBalance: spettroWalletsTable.ghcBalance,
    })
    .from(usersTable)
    .leftJoin(spettroWalletsTable, eq(spettroWalletsTable.userId, usersTable.id))
    .orderBy(desc(usersTable.createdAt));

  const subs = await db.select().from(subscribersTable);
  const subByEmail = new Map(subs.map((s) => [s.email.toLowerCase(), s]));

  res.json(
    rows.map((r) => {
      const sub = subByEmail.get(r.email.toLowerCase());
      return {
        id: r.id,
        username: r.username,
        email: r.email,
        rank: r.rank,
        totalPoints: r.totalPoints,
        machinesSolved: r.machinesSolved,
        createdAt: r.createdAt.toISOString(),
        spcBalance: r.spcBalance ?? 0,
        ghcBalance: r.ghcBalance ?? 0,
        subscriptionStatus: sub?.status ?? null,
        subscriptionPlan: sub?.plan ?? null,
      };
    })
  );
});

router.get("/admin/users/:id", async (req, res) => {
  const id = Number(req.params.id);
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, id)).limit(1);
  if (!user) { res.status(404).json({ error: "usuario no encontrado" }); return; }

  const [wallet] = await db.select().from(spettroWalletsTable).where(eq(spettroWalletsTable.userId, id)).limit(1);
  const spcTx = await db
    .select()
    .from(spettroTransactionsTable)
    .where(eq(spettroTransactionsTable.userId, id))
    .orderBy(desc(spettroTransactionsTable.createdAt))
    .limit(100);
  const ghcTx = await db
    .select()
    .from(ghcTransactionsTable)
    .where(eq(ghcTransactionsTable.userId, id))
    .orderBy(desc(ghcTransactionsTable.createdAt))
    .limit(100);
  const purchases = await db
    .select()
    .from(machinePurchasesTable)
    .where(eq(machinePurchasesTable.userId, id))
    .orderBy(desc(machinePurchasesTable.createdAt));

  const [sub] = await db.select().from(subscribersTable).where(eq(subscribersTable.email, user.email)).limit(1);

  res.json({
    user: {
      id: user.id, username: user.username, email: user.email, rank: user.rank,
      totalPoints: user.totalPoints, machinesSolved: user.machinesSolved,
      createdAt: user.createdAt.toISOString(), avatarType: user.avatarType,
      paymentMethodJson: user.paymentMethodJson, role: user.role,
    },
    wallet: wallet ? {
      balance: wallet.balance, totalEarned: wallet.totalEarned, totalSpent: wallet.totalSpent,
      ghcBalance: wallet.ghcBalance,
    } : null,
    subscription: sub ? {
      status: sub.status, plan: sub.plan, joinedAt: sub.joinedAt.toISOString(), notes: sub.notes,
    } : null,
    spcTransactions: spcTx.map((t) => ({
      id: t.id, amount: t.amount, type: t.type, description: t.description,
      createdAt: t.createdAt.toISOString(),
    })),
    ghcTransactions: ghcTx.map((t) => ({
      id: t.id, amount: t.amount, description: t.description, createdAt: t.createdAt.toISOString(),
    })),
    machinePurchases: purchases.map((p) => ({
      id: p.id, machineId: p.machineId, price: p.price, currency: p.currency,
      createdAt: p.createdAt.toISOString(),
    })),
  });
});

router.patch("/admin/users/:id/role", async (req, res) => {
  const id = Number(req.params.id);
  const role = String((req.body as Record<string, unknown> | undefined)?.role ?? "");
  if (!Number.isInteger(id) || id <= 0 || !["student", "instructor"].includes(role)) {
    res.status(400).json({ error: "datos invalidos" }); return;
  }
  await db.update(usersTable).set({ role }).where(eq(usersTable.id, id));
  res.json({ ok: true, role });
});

router.get("/admin/course-list", async (_req, res) => {
  const rows = await db
    .select({
      id: coursesTable.id,
      title: coursesTable.title,
      instructor: coursesTable.instructor,
      instructorId: coursesTable.instructorId,
      published: coursesTable.published,
    })
    .from(coursesTable)
    .orderBy(coursesTable.id);
  res.json(rows);
});

router.patch("/admin/courses/:id/instructor", async (req, res) => {
  const id = Number(req.params.id);
  const userId = Number((req.body as Record<string, unknown> | undefined)?.userId ?? 0);
  if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(userId) || userId < 0) {
    res.status(400).json({ error: "datos invalidos" }); return;
  }
  if (userId === 0) {
    await db.update(coursesTable).set({ instructorId: null }).where(eq(coursesTable.id, id));
    res.json({ ok: true }); return;
  }
  const [u] = await db.select({ username: usersTable.username, role: usersTable.role })
    .from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  if (!u || u.role !== "instructor") { res.status(400).json({ error: "ese usuario no es profesor" }); return; }
  await db.update(coursesTable).set({ instructorId: userId, instructor: u.username }).where(eq(coursesTable.id, id));
  res.json({ ok: true });
});

void sql;

export default router;
