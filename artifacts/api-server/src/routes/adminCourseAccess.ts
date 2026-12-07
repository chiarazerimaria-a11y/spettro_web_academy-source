import { Router } from "express";
import { db, coursesTable } from "@workspace/db";
import { eq } from "drizzle-orm";

const router = Router();

router.get("/admin/courses-access", async (_req, res) => {
  const rows = await db.select({ id: coursesTable.id, isPremium: coursesTable.isPremium }).from(coursesTable);
  res.json(rows);
});

router.patch("/admin/courses/:id/access", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: "Curso no encontrado" }); return; }
  const isPremium = req.body?.isPremium === true;
  const [row] = await db.update(coursesTable).set({ isPremium }).where(eq(coursesTable.id, id))
    .returning({ id: coursesTable.id, isPremium: coursesTable.isPremium });
  if (!row) { res.status(404).json({ error: "Curso no encontrado" }); return; }
  res.json(row);
});

export default router;
