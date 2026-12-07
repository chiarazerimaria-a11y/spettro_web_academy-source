import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

let ready: Promise<void> | null = null;

export function ensureQuestionCols(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await db.execute(sql`ALTER TABLE exam_questions ADD COLUMN IF NOT EXISTS qtype text NOT NULL DEFAULT 'multiple'`);
      await db.execute(sql`ALTER TABLE exam_questions ADD COLUMN IF NOT EXISTS code text`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS exam_open_answers (
        id serial PRIMARY KEY,
        exam_id integer NOT NULL,
        question_id integer NOT NULL,
        user_id integer NOT NULL,
        attempt_id integer,
        answer text NOT NULL DEFAULT '',
        grade integer,
        created_at timestamptz NOT NULL DEFAULT now()
      )`);
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

export async function questionMeta(examId: number) {
  await ensureQuestionCols();
  const r = await db.execute(sql`SELECT id, qtype, code FROM exam_questions WHERE exam_id = ${examId}`);
  const map = new Map<number, { qtype: string; code: string | null }>();
  for (const row of r.rows as { id: number; qtype: string; code: string | null }[]) {
    map.set(Number(row.id), { qtype: row.qtype, code: row.code });
  }
  return map;
}

export async function setQuestionMeta(id: number, qtype: string, code: string | null) {
  await ensureQuestionCols();
  await db.execute(sql`UPDATE exam_questions SET qtype = ${qtype}, code = ${code} WHERE id = ${id}`);
}
