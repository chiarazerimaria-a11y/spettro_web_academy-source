import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { PublicNav } from "@/components/PublicNav";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { BookOpen, Lock, CheckCircle } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";

const BASE = import.meta.env.BASE_URL;

interface Course {
  id: number;
  title: string;
  level: string;
  instructor: string;
  totalLessons: number;
  isPremium: boolean;
  thumbnailUrl?: string | null;
}

interface Enrollment {
  courseId: number;
  progress: number;
  completed: boolean;
}

export default function MisClases() {
  const { user } = useAuth();
  const tier = user?.subscriptionTier ?? "libre";

  const { data: courses = [], isLoading: loadingCourses } = useQuery<Course[]>({
    queryKey: ["mis-clases-courses"],
    queryFn: () => fetch(BASE + "api/public/courses").then((r) => r.json()),
  });

  const { data: enrollments = [], isLoading: loadingEnr } = useQuery<Enrollment[]>({
    queryKey: ["enrollments", user?.id],
    enabled: !!user,
    queryFn: () => fetch(BASE + "api/public/enrollments/" + user!.id).then((r) => r.json()),
  });

  const mine = enrollments
    .map((e) => ({ e, c: courses.find((c) => c.id === e.courseId) }))
    .filter((x): x is { e: Enrollment; c: Course } => !!x.c);

  return (
    <div className="min-h-screen bg-background">
      <PublicNav />
      <div className="max-w-4xl mx-auto px-4 pt-24 pb-16 space-y-6">
        <div>
          <h1 className="text-3xl font-mono font-bold text-primary flex items-center gap-2">
            <BookOpen className="h-7 w-7" /> Mis clases
          </h1>
          <p className="text-sm text-muted-foreground mt-1">Tus cursos, tu avance y el acceso a cada uno.</p>
        </div>

        {!user ? (
          <div className="rounded-lg border border-border/30 p-6 text-center font-mono text-sm text-muted-foreground">
            Inicia sesion para ver tus clases.
          </div>
        ) : loadingCourses || loadingEnr ? (
          <div className="text-center font-mono text-sm text-muted-foreground p-6">Cargando...</div>
        ) : mine.length === 0 ? (
          <div className="rounded-lg border border-border/30 p-6 text-center space-y-3">
            <p className="font-mono text-sm text-muted-foreground">Todavia no estas inscrito en ningun curso.</p>
            <Link href="/cursos">
              <Button size="sm" className="font-mono text-xs font-bold">VER CURSOS</Button>
            </Link>
          </div>
        ) : (
          <div className="space-y-3">
            {mine.map(({ e, c }) => {
              const locked = c.isPremium && tier === "libre";
              const pct = Math.max(0, Math.min(100, e.progress));
              return (
                <Link key={c.id} href={"/cursos/" + c.id}>
                  <div className="cursor-pointer rounded-lg border border-border/30 hover:border-primary/50 p-4 flex flex-col sm:flex-row sm:items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="font-mono font-bold truncate flex items-center gap-2">
                        {locked && <Lock className="h-4 w-4 text-yellow-400 shrink-0" />}
                        {c.title}
                      </div>
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        {c.instructor} - {c.level} - {c.totalLessons} lecciones
                      </div>
                      <div className="mt-2 h-1.5 w-full rounded bg-border/30 overflow-hidden">
                        <div className="h-full bg-primary" style={{ width: pct + "%" }} />
                      </div>
                      <div className="text-[10px] text-muted-foreground mt-1 font-mono">{pct}% completado</div>
                    </div>
                    <div className="shrink-0">
                      {e.completed ? (
                        <Badge variant="outline" className="border-green-500/30 text-green-400 gap-1">
                          <CheckCircle className="h-3 w-3" /> completado
                        </Badge>
                      ) : locked ? (
                        <Badge variant="outline" className="border-yellow-500/30 text-yellow-400">bloqueado</Badge>
                      ) : (
                        <Badge variant="outline">en curso</Badge>
                      )}
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        )}

        {mine.length > 0 && (
          <div className="rounded-lg border border-border/30 p-4 space-y-2">
            <div className="text-xs font-mono text-primary/70 tracking-widest">EXAMENES</div>
            {mine.map(({ c }) => (
              <Link key={c.id} href={"/examenes/" + c.id}>
                <div className="cursor-pointer flex items-center justify-between rounded-md border border-border/20 hover:border-primary/40 px-3 py-2 text-sm font-mono">
                  <span className="truncate">{c.title}</span>
                  <span className="text-primary text-xs shrink-0 ml-3">Ver examenes &gt;</span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
